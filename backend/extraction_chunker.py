"""
extraction_chunker.py — Page-group OCR chunker.

Directly mirrors the proven strategy from ai_extractor.py (textract-backend):
  - Groups OCR elements by page
  - Batches pages in groups of PAGE_GROUP_SIZE (default 10)
  - Splits each group into bounded chunks of MAX_CHARS (default 10000)
  - Keeps each chunk within a page group and records the group page range
  - Includes table rows as readable text
  - Sorts elements by bbox (top→bottom, left→right) within each page
"""
from __future__ import annotations

import math
import os
import re

PAGE_GROUP_SIZE = int(os.environ.get("PAGE_GROUP_SIZE", "10"))
MAX_CHARS = int(os.environ.get("MAX_CHUNK_CHARS", "10000"))


def _valid_bbox(bbox):
    if not isinstance(bbox, list) or len(bbox) != 4:
        return None
    try:
        vals = [float(v) for v in bbox]
    except (TypeError, ValueError):
        return None
    return vals if all(math.isfinite(v) for v in vals) else None


def _merge_bboxes(items):
    boxes = [b for item in items if (b := _valid_bbox(item.get("bbox")))]
    if not boxes:
        return None
    return [min(b[0] for b in boxes), min(b[1] for b in boxes),
            max(b[2] for b in boxes), max(b[3] for b in boxes)]


def _split_text(text, max_chars):
    pieces, current = [], ""
    for word in text.split():
        if len(word) > max_chars:
            if current:
                pieces.append(current)
                current = ""
            pieces.extend(word[i:i + max_chars] for i in range(0, len(word), max_chars))
            continue
        candidate = f"{current} {word}".strip() if current else word
        if len(candidate) > max_chars and current:
            pieces.append(current)
            current = word
        else:
            current = candidate
    if current:
        pieces.append(current)
    return pieces


def chunk_ocr(ocr: dict, document_id: str, max_chars: int = MAX_CHARS,
              page_group_size: int = PAGE_GROUP_SIZE):
    """
    Yield chunk dicts from an OCR JSON object.
    Mirrors ai_extractor.page_chunks() exactly, adding table rows and bbox sorting.

    Each chunk: {document_id, page, page_end, chunk_index, text, content_type, bbox}
    """
    elements = ocr.get("elements", [])
    tables = ocr.get("tables", [])

    # Build per-page unit lists (text elements + table rows)
    by_page: dict[int, list[dict]] = {}

    for el in elements:
        text = re.sub(r"\s+", " ", str(el.get("text") or "")).strip()
        if not text:
            continue
        try:
            page = max(1, int(el.get("page") or 1))
        except (TypeError, ValueError):
            page = 1
        by_page.setdefault(page, []).append({
            "text": text,
            "bbox": _valid_bbox(el.get("bbox")),
            "content_type": "text",
        })

    for tbl_idx, tbl in enumerate(tables, start=1):
        try:
            page = max(1, int(tbl.get("page") or 1))
        except (TypeError, ValueError):
            page = 1
        for row in (tbl.get("rows") or []):
            if not isinstance(row, list):
                continue
            cells = [re.sub(r"\s+", " ", str(c or "")).strip() for c in row]
            if not any(cells):
                continue
            by_page.setdefault(page, []).append({
                "text": f"Table {tbl_idx}: " + " | ".join(cells),
                "bbox": _valid_bbox(tbl.get("bbox")),
                "content_type": "table",
            })

    # Sort each page's units top→bottom, left→right (same as LLM chunker)
    for units in by_page.values():
        units.sort(key=lambda u: (
            u["bbox"][1] if u["bbox"] else 1.0,
            u["bbox"][0] if u["bbox"] else 0.0,
        ))

    if not by_page:
        return

    sorted_pages = sorted(by_page)
    total_pages = max(sorted_pages)
    chunk_index = 0

    page_start = 1
    while page_start <= total_pages:
        page_end = page_start + page_group_size - 1
        group_pages = [p for p in sorted_pages if page_start <= p <= page_end]

        if group_pages:
            group_units = [u for p in group_pages for u in by_page[p]]
            current_parts: list[str] = []
            current_els: list[dict] = []
            current_len = 0

            def _emit():
                nonlocal chunk_index, current_parts, current_els, current_len
                if not current_parts:
                    return
                chunk_index += 1
                yield {
                    "document_id": document_id,
                    "page": page_start,
                    "page_end": min(page_end, total_pages),
                    "chunk_index": chunk_index,
                    "text": " ".join(current_parts),
                    "content_type": "mixed" if len({u["content_type"] for u in current_els}) > 1
                                    else (current_els[0]["content_type"] if current_els else "text"),
                    "bbox": _merge_bboxes(current_els),
                }
                current_parts.clear()
                current_els.clear()
                current_len = 0

            for unit in group_units:
                for piece in _split_text(unit["text"], max_chars):
                    extra = len(piece) + (1 if current_parts else 0)
                    if current_len + extra > max_chars:
                        yield from _emit()
                        extra = len(piece)
                    current_parts.append(piece)
                    current_els.append(unit)
                    current_len += extra
            yield from _emit()

        page_start += page_group_size
