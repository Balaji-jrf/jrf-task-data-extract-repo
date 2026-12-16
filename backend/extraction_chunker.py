"""
extraction_chunker.py — layout-aware, page-anchored OCR chunker (v2).

Input: the OCR JSON the Textract starter Lambda writes to
`processed/{document_id}/ocr.json`:

    elements  OCR LINEs      {page, text, confidence, bbox}
    layout    LAYOUT blocks  {type, page, text, bbox}   type: text, title,
              section_header, header, footer, page_number, list, table, figure, ...
    tables    TABLE blocks   {page, bbox, rows: [[cell, ...], ...]}
    figures   figure crops   {page, bbox, image_s3_key, crop_status}

Strategy
--------
1. Build each page in reading order from LAYOUT blocks (paragraphs, headings,
   lists, key-values). Running heads, footers and page numbers are dropped from
   the text; the printed page number is kept as metadata. If a page has no
   layout analysis, its OCR lines are used instead.
2. Tables are rendered as pipe tables with a stable id (T<page>.<n>) so the
   model can cite them; figures are listed as [FIGURE F<page>.<n>] markers.
   Table cells are NOT repeated as loose lines (the old chunker sent them twice).
3. Every page starts with a `[[PAGE n]]` marker, so the model can say on which
   page an item appears and the pipeline can check the quotation on that page.
4. Whole pages are packed into chunks up to MAX_CHUNK_CHARS. A page that is
   larger than the budget is split at block boundaries (big tables at row
   boundaries, repeating the header row), carrying the current section heading.

Each chunk:
    {document_id, chunk_index, page, page_end, pages, text, char_count,
     table_ids, figure_ids, units}
`units` are the blocks in the chunk ({page, kind, text, bbox, ref}) and are used
to validate quotations per page and to attach a bounding box to evidence.

`build_pages()` returns the same per-page text for Q&A retrieval.
"""
from __future__ import annotations

import math
import os
import re

CHUNKER_VERSION = "layout-v2"
MAX_CHARS = int(os.environ.get("MAX_CHUNK_CHARS", "14000"))
MIN_CHARS = 200  # below this a chunk is merged with the next page where possible

HEADING_TYPES = {"title", "section_header", "section-header"}
FURNITURE_TYPES = {"header", "footer", "page_number", "page-number"}
SKIP_LAYOUT_TYPES = {"table", "figure", "image"}  # rendered from tables / figures


def _clean(text) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def _page(value) -> int:
    try:
        return max(1, int(value or 1))
    except (TypeError, ValueError):
        return 1


def valid_bbox(bbox):
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        return None
    try:
        vals = [float(v) for v in bbox]
    except (TypeError, ValueError):
        return None
    return vals if all(math.isfinite(v) for v in vals) else None


def _sort_key(unit):
    b = unit.get("bbox")
    return (b[1] if b else 1.0, b[0] if b else 0.0)


def _inside(inner, outer, slack=0.005):
    return bool(inner and outer
                and inner[0] >= outer[0] - slack and inner[1] >= outer[1] - slack
                and inner[2] <= outer[2] + slack and inner[3] <= outer[3] + slack)


def _table_markdown(rows: list[list[str]]) -> list[str]:
    width = max((len(r) for r in rows), default=0)
    lines = []
    for i, row in enumerate(rows):
        cells = [_clean(c).replace("|", "/") for c in row] + [""] * (width - len(row))
        lines.append("| " + " | ".join(cells) + " |")
        if i == 0 and len(rows) > 1:
            lines.append("|" + "---|" * width)
    return lines


def normalise_for_match(text: str) -> str:
    """Lowercase, drop table pipes and punctuation noise, collapse spaces."""
    t = str(text or "").lower()
    t = t.replace("|", " ").replace("—", "-").replace("–", "-").replace("’", "'").replace("‘", "'")
    t = re.sub(r"[“”]", '"', t)
    t = re.sub(r"[^\w\s'\".,;:%()/-]", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def build_page_units(ocr: dict) -> dict[int, dict]:
    """Return {page: {"units": [...], "printed": str|None}} in reading order."""
    elements = ocr.get("elements") or []
    layout = ocr.get("layout") or []
    tables = ocr.get("tables") or []
    figures = ocr.get("figures") or []
    pages: dict[int, dict] = {}

    def page_entry(p):
        return pages.setdefault(p, {"units": [], "printed": None})

    # Running heads/footers repeat across pages; a one-off "header" block is
    # usually a real title (e.g. on a cover page), so keep those as text.
    furniture_pages: dict[str, set] = {}
    for block in layout:
        kind = str(block.get("type") or "").lower()
        if kind in {"header", "footer"}:
            key = re.sub(r"[\d\W_]+", " ", str(block.get("text") or "").lower()).strip()
            furniture_pages.setdefault(key, set()).add(_page(block.get("page")))

    layout_pages = set()
    for block in layout:
        p = _page(block.get("page"))
        kind = str(block.get("type") or "text").lower()
        text = _clean(block.get("text"))
        layout_pages.add(p)
        if kind in SKIP_LAYOUT_TYPES or not text:
            continue
        if kind in {"header", "footer"}:
            key = re.sub(r"[\d\W_]+", " ", text.lower()).strip()
            if not key or len(furniture_pages.get(key, ())) > 1:
                continue
            kind = "text"
        if kind in FURNITURE_TYPES:
            if "page" in kind and not page_entry(p)["printed"] and re.fullmatch(r"[\divxlcdmIVXLCDM.\-– ]{1,10}", text):
                page_entry(p)["printed"] = re.sub(r"[.\s]", "", text)
            continue
        page_entry(p)["units"].append({
            "page": p,
            "kind": "heading" if kind in HEADING_TYPES else ("list" if kind == "list" else "text"),
            "text": text,
            "bbox": valid_bbox(block.get("bbox")),
        })

    table_boxes: dict[int, list] = {}
    counters: dict[int, int] = {}
    for table in tables:
        p = _page(table.get("page"))
        rows = [[_clean(c) for c in r] for r in (table.get("rows") or []) if isinstance(r, list)]
        rows = [r for r in rows if any(r)]
        if not rows:
            continue
        counters[p] = counters.get(p, 0) + 1
        ref = f"T{p}.{counters[p]}"
        bbox = valid_bbox(table.get("bbox"))
        if bbox:
            table_boxes.setdefault(p, []).append(bbox)
        page_entry(p)["units"].append({"page": p, "kind": "table", "ref": ref, "rows": rows, "bbox": bbox,
                                       "text": "\n".join(_table_markdown(rows))})

    # Pages without layout analysis: fall back to OCR lines (minus table cells).
    for el in elements:
        p = _page(el.get("page"))
        if p in layout_pages:
            continue
        text = _clean(el.get("text"))
        bbox = valid_bbox(el.get("bbox"))
        if not text or any(_inside(bbox, tb) for tb in table_boxes.get(p, [])):
            continue
        page_entry(p)["units"].append({"page": p, "kind": "text", "text": text, "bbox": bbox})

    fig_counters: dict[int, int] = {}
    for fig in figures:
        p = _page(fig.get("page"))
        fig_counters[p] = fig_counters.get(p, 0) + 1
        ref = f"F{p}.{fig_counters[p]}"
        caption = _clean(fig.get("caption"))
        page_entry(p)["units"].append({"page": p, "kind": "figure", "ref": ref, "bbox": valid_bbox(fig.get("bbox")),
                                       "image_s3_key": fig.get("image_s3_key"), "text": caption})

    for entry in pages.values():
        entry["units"].sort(key=_sort_key)
    return dict(sorted(pages.items()))


def _render_unit(unit: dict) -> str:
    kind = unit["kind"]
    if kind == "heading":
        return f"## {unit['text']}"
    if kind == "table":
        return f"[TABLE {unit['ref']} | page {unit['page']}]\n{unit['text']}\n[END TABLE {unit['ref']}]"
    if kind == "figure":
        return f"[FIGURE {unit['ref']} | page {unit['page']}]" + (f" {unit['text']}" if unit.get("text") else "")
    if kind == "list":
        return f"- {unit['text']}"
    return unit["text"]


def _page_marker(page: int, printed: str | None, part: str = "") -> str:
    label = f"[[PAGE {page}"
    if printed and printed != str(page):
        label += f" | printed p. {printed}"
    return label + (f" | {part}" if part else "") + "]]"


def _split_table(unit: dict, budget: int) -> list[dict]:
    """Split an oversized table at row boundaries, repeating the header row."""
    rows = unit["rows"]
    header, body = rows[0], rows[1:]
    pieces, current = [], []
    for row in body:
        candidate = "\n".join(_table_markdown([header] + current + [row]))
        if current and len(candidate) > budget:
            pieces.append(current)
            current = []
        current.append(row)
    if current or not pieces:
        pieces.append(current)
    out = []
    for i, part in enumerate(pieces, start=1):
        sub = dict(unit)
        sub["rows"] = [header] + part
        sub["text"] = "\n".join(_table_markdown(sub["rows"]))
        if len(pieces) > 1:
            sub["text"] += f"\n(table {unit['ref']} continues: part {i} of {len(pieces)})"
        out.append(sub)
    return out


def _split_text(unit: dict, budget: int) -> list[dict]:
    words, parts, cur = unit["text"].split(), [], []
    for w in words:
        if cur and len(" ".join(cur + [w])) > budget:
            parts.append(" ".join(cur))
            cur = []
        cur.append(w)
    if cur:
        parts.append(" ".join(cur))
    return [{**unit, "text": p} for p in parts]


def chunk_ocr(ocr: dict, document_id: str, max_chars: int = MAX_CHARS, **_ignored):
    """Yield page-anchored chunks (see module docstring)."""
    pages = build_page_units(ocr)
    budget = max(1500, int(max_chars))
    chunk_index = 0
    cur_parts: list[str] = []
    cur_units: list[dict] = []
    cur_pages: list[int] = []

    def emit():
        nonlocal chunk_index, cur_parts, cur_units, cur_pages
        if not cur_parts:
            return None
        chunk_index += 1
        text = "\n\n".join(cur_parts)
        chunk = {
            "document_id": document_id,
            "chunk_index": chunk_index,
            "page": cur_pages[0],
            "page_end": cur_pages[-1],
            "pages": sorted(set(cur_pages)),
            "text": text,
            "char_count": len(text),
            "table_ids": [u["ref"] for u in cur_units if u["kind"] == "table"],
            "figure_ids": [u["ref"] for u in cur_units if u["kind"] == "figure"],
            "units": cur_units,
            "content_type": "mixed" if any(u["kind"] == "table" for u in cur_units) else "text",
        }
        cur_parts, cur_units, cur_pages = [], [], []
        return chunk

    for page, entry in pages.items():
        units = entry["units"]
        if not units:
            continue
        rendered = [_render_unit(u) for u in units]
        page_text = "\n".join([_page_marker(page, entry["printed"])] + rendered)
        current_len = sum(len(p) + 2 for p in cur_parts)

        if len(page_text) <= budget:
            if cur_parts and current_len + len(page_text) > budget:
                chunk = emit()
                if chunk:
                    yield chunk
            cur_parts.append(page_text)
            cur_units.extend(units)
            cur_pages.append(page)
            continue

        # Page larger than the budget: close the open chunk, then split this page.
        chunk = emit()
        if chunk:
            yield chunk
        heading = ""
        part_no = 1
        buf = [_page_marker(page, entry["printed"])]
        buf_units: list[dict] = []
        for unit in units:
            pieces = (_split_table(unit, budget - 400) if unit["kind"] == "table" else
                      _split_text(unit, budget - 400) if len(unit["text"]) > budget - 400 else [unit])
            for piece in pieces:
                piece_text = _render_unit(piece)
                if buf_units and sum(len(b) + 1 for b in buf) + len(piece_text) > budget:
                    cur_parts, cur_units, cur_pages = ["\n".join(buf)], buf_units, [page]
                    yield emit()
                    part_no += 1
                    buf = [_page_marker(page, entry["printed"], f"part {part_no}")]
                    if heading:
                        buf.append(f"(continuing section: {heading})")
                    buf_units = []
                buf.append(piece_text)
                buf_units.append(piece)
                if piece["kind"] == "heading":
                    heading = piece["text"]
        if buf_units:
            cur_parts, cur_units, cur_pages = ["\n".join(buf)], buf_units, [page]
            if part_no > 1:
                yield emit()

    chunk = emit()
    if chunk:
        yield chunk


def build_pages(ocr: dict) -> list[dict]:
    """Per-page text (with tables) for question answering and citations."""
    out = []
    for page, entry in build_page_units(ocr).items():
        if not entry["units"]:
            continue
        out.append({
            "page": page,
            "printed": entry["printed"],
            "text": "\n".join(_render_unit(u) for u in entry["units"]),
            "tables": [{"ref": u["ref"], "rows": u["rows"], "bbox": u["bbox"]} for u in entry["units"] if u["kind"] == "table"],
            "headings": [u["text"] for u in entry["units"] if u["kind"] == "heading"],
        })
    return out
