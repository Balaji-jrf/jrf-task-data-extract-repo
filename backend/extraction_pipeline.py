"""
extraction_pipeline.py — grounded, page-aware extraction (v2).

Flow for one document and one model
-----------------------------------
1. `extraction_chunker.chunk_ocr` packs whole pages (text in reading order,
   tables as pipe tables with ids, figure markers) into chunks with
   `[[PAGE n]]` markers.
2. One Bedrock Converse call per chunk returns themes, evidence, entities,
   relationships, events and governance arrangements as one JSON object.
   Every evidence, relationship, event and governance item carries a verbatim
   quotation and the page it came from (and the table id when it came from a
   table).
3. Validation keeps an item only if its quotation is found on that page of the
   chunk (or elsewhere in the chunk, in which case the page is corrected), and
   attaches the bounding box of the block that contains it.
4. Aggregation: theme status is grounded in validated evidence; one synthesis
   call writes a document-level summary per theme from its evidence; a document
   understanding call reads the opening pages, the outline and samples from the
   middle and end.

`extract_chunks` can stop at a deadline and resume later with the results so
far (`done`), so a long document can be processed across several Lambda
invocations without hitting the 15-minute limit.
"""
from __future__ import annotations

import json
import logging
import math
import os
import random
import re
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from typing import Any, Callable

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from extraction_chunker import CHUNKER_VERSION, normalise_for_match
from extraction_models import DEFAULT_MODEL_ID, get_model
from extraction_themes import BUILTIN_THEMES, theme_catalogue_text

_LOG = logging.getLogger(__name__)

# Kept for backwards compatibility with older imports.
RESEARCH_THEMES = BUILTIN_THEMES

THEME_STATUSES = ("PRESENT", "PARTIAL", "LIMITED", "UNCERTAIN", "NOT_FOUND")
STATUS_RANK = {"PRESENT": 5, "PARTIAL": 4, "LIMITED": 3, "UNCERTAIN": 2, "NOT_FOUND": 1}
ENTITY_TYPES = {"person", "officer", "institution", "community", "village", "location",
                "water_body", "land", "infrastructure", "event", "resource", "policy"}
MIN_EVIDENCE_CONFIDENCE = float(os.environ.get("MIN_EVIDENCE_CONFIDENCE", "0.6"))
# Output budget per chunk; the effective limit is min(this, the model's own ceiling).
# 3,500 cut Claude off on every chunk (its answers are longer), so runs came back empty.
CHUNK_MAX_TOKENS = int(os.environ.get("CHUNK_MAX_TOKENS", "12000"))
# A run is marked failed when more than this share of chunks produced no usable answer.
MAX_FAILED_CHUNK_SHARE = float(os.environ.get("MAX_FAILED_CHUNK_SHARE", "0.5"))

MAX_PARALLEL_CHUNKS = int(os.environ.get("EXTRACTION_MAX_CONCURRENCY", "4"))
if not 1 <= MAX_PARALLEL_CHUNKS <= 8:
    raise ValueError("EXTRACTION_MAX_CONCURRENCY must be between 1 and 8")

_bedrock_clients: dict[str, Any] = {}
_THROTTLE_CODES = {"ThrottlingException", "TooManyRequestsException", "ServiceUnavailableException"}
_RETRYABLE = _THROTTLE_CODES | {"ModelNotReadyException", "InternalServerException"}
# When a chunk is still throttled after converse()'s retries, extract_chunks puts it back,
# lowers the concurrency by one and pauses new calls for THROTTLE_COOLDOWN_S x (times throttled).
THROTTLE_REQUEUES = int(os.environ.get("THROTTLE_REQUEUES", "5"))
THROTTLE_COOLDOWN_S = float(os.environ.get("THROTTLE_COOLDOWN_S", "20"))


def _bedrock(region: str):
    if region not in _bedrock_clients:
        # One retry layer only: botocore does not retry; _converse backs off itself.
        _bedrock_clients[region] = boto3.client(
            "bedrock-runtime", region_name=region,
            config=Config(retries={"mode": "standard", "total_max_attempts": 1},
                          connect_timeout=10, read_timeout=300, max_pool_connections=16),
        )
    return _bedrock_clients[region]


def converse(model_id: str, system_text: str, user_text: str, max_tokens: int = 2500,
             attempts: int = 6) -> tuple[str, dict]:
    """Converse call with jittered backoff on throttling. Returns (text, usage)."""
    cfg = get_model(model_id)
    client = _bedrock(cfg["region"])
    for attempt in range(attempts):
        try:
            resp = client.converse(
                modelId=cfg.get("invoke_id") or model_id,
                system=[{"text": system_text}],
                messages=[{"role": "user", "content": [{"text": user_text}]}],
                inferenceConfig={"maxTokens": min(max_tokens, cfg["max_tokens"]), "temperature": 0.1},
            )
            content = resp["output"]["message"]["content"]
            usage = resp.get("usage") or {}
            text = next((p["text"] for p in content if p.get("text")), "")
            return text, {"input_tokens": int(usage.get("inputTokens", 0)),
                          "output_tokens": int(usage.get("outputTokens", 0)),
                          "stop_reason": resp.get("stopReason", "")}
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code", "")
            if code not in _RETRYABLE or attempt == attempts - 1:
                raise
            sleep = min(2 ** (attempt + 1), 30) + random.uniform(0, 2)
            _LOG.info("Bedrock %s (attempt %d); retrying in %.1fs", code, attempt + 1, sleep)
            time.sleep(sleep)
    return "", {}


def _converse(model_id: str, system_text: str, user_text: str, max_tokens: int = 2500) -> str:
    """Text-only wrapper kept for older callers."""
    return converse(model_id, system_text, user_text, max_tokens)[0]


def _strip_fences(text: str) -> str:
    cleaned = (text or "").strip()
    cleaned = re.sub(r"^<think>.*?</think>", "", cleaned, flags=re.S).strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("\n", 1)[-1]
        if cleaned.rstrip().endswith("```"):
            cleaned = cleaned.rstrip()[:-3].strip()
    return cleaned


def salvage_json(text: str):
    """Recover the complete part of a JSON object that was cut off mid-way.

    Walks the text once, remembers the last point where an item inside a top-level
    list had just closed, and closes every bracket still open at that point. A
    truncated answer then keeps all the items it finished, instead of being lost.
    Returns a dict, or None when nothing usable was written."""
    cleaned = _strip_fences(text)
    start = cleaned.find("{")
    if start < 0:
        return None
    stack, in_str, esc = [], False, False
    best = None  # (end index, closing suffix)
    for i in range(start, len(cleaned)):
        ch = cleaned[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch in "{[":
            stack.append("}" if ch == "{" else "]")
        elif ch in "}]":
            if not stack:
                break
            stack.pop()
            if not stack:
                best = (i + 1, "")
                break
            # an element of a list directly under the top-level object just closed
            if len(stack) == 2 and stack[1] == "]":
                best = (i + 1, "".join(reversed(stack)))
            elif len(stack) == 1:  # a whole top-level list just closed
                best = (i + 1, "}")
    if best is None:
        return None
    try:
        obj = json.loads(cleaned[start:best[0]] + best[1])
    except json.JSONDecodeError:
        return None
    return obj if isinstance(obj, dict) else None


def repair_json(text: str):
    """Fix the small slips models make in otherwise complete JSON: a list closed
    with } instead of ] (or the reverse), and trailing commas before a closer.
    Returns a dict or list, or None when the text still does not parse."""
    cleaned = _strip_fences(text)
    start = min([i for i in (cleaned.find("{"), cleaned.find("[")) if i >= 0], default=-1)
    if start < 0:
        return None
    out, stack, in_str, esc = [], [], False, False
    for ch in cleaned[start:]:
        if in_str:
            out.append(ch)
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch in "{[":
            stack.append("}" if ch == "{" else "]")
        elif ch in "}]":
            if not stack:
                break
            ch = stack.pop()  # the closer that was expected here
            while out and out[-1] in " \n\r\t":
                out.pop()
            if out and out[-1] == ",":
                out.pop()
        out.append(ch)
        if not stack:
            break
    out.extend(reversed(stack))
    try:
        return json.loads("".join(out))
    except json.JSONDecodeError:
        return None


def parse_json(text: str, fallback):
    cleaned = (text or "").strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("\n", 1)[-1]
        if cleaned.rstrip().endswith("```"):
            cleaned = cleaned.rstrip()[:-3].strip()
    cleaned = re.sub(r"^<think>.*?</think>", "", cleaned, flags=re.S).strip()
    for start_char, end_char in (("{", "}"), ("[", "]")):
        s, e = cleaned.find(start_char), cleaned.rfind(end_char)
        if s >= 0 and e > s:
            try:
                return json.loads(cleaned[s:e + 1])
            except json.JSONDecodeError:
                pass
        if start_char == "{":
            # A complete object with a slip in it (e.g. a list closed with "}"):
            # repair it before falling back to an inner list.
            repaired = repair_json(cleaned)
            if repaired is not None:
                return repaired
    _LOG.warning("Could not parse model JSON: %.300s", text)
    return fallback


_parse_json = parse_json  # backwards-compatible name


# ── Prompt ───────────────────────────────────────────────────────────────────

def build_chunk_system(themes: list[dict]) -> str:
    return f"""You are a senior historical research analyst for the BREATHE project (South Asian administrative and environmental history).
You receive OCR text from a historical or policy document. Pages start with [[PAGE n]] markers. Tables appear between
[TABLE id | page n] and [END TABLE id] as pipe tables; figures appear as [FIGURE id | page n] markers.

RESEARCH THEMES (use these exact theme_id values):
{theme_catalogue_text(themes)}

Return ONE JSON object and nothing else:
{{
  "themes_found": [
    {{"theme_id": "<id>", "status": "PRESENT|PARTIAL|LIMITED|UNCERTAIN", "summary": "2-3 sentences on how the theme appears in this excerpt: actors, places, practices, numbers"}}
  ],
  "evidence": [
    {{"theme_id": "<id>", "page": 12, "source": "text|table", "table_id": "T12.1 or null",
      "statement": "1-2 sentences saying what the source shows for this theme, naming actors, places, dates and figures",
      "quotation": "8-40 words copied EXACTLY from that page (for tables: copy a row's cell text in order)",
      "confidence": 0.0}}
  ],
  "entities": [
    {{"type": "person|officer|institution|community|village|location|water_body|land|infrastructure|resource|policy|event",
      "name": "name exactly as written", "page": 12, "context": "one sentence on its role here"}}
  ],
  "relationships": [
    {{"subject": "actor", "action": "verb phrase", "object": "target", "page": 12, "quotation": "exact 8-35 word quotation"}}
  ],
  "events": [
    {{"date": "date or period the event happened (not the publication date)", "actors": ["..."], "location": "place or null",
      "page": 12, "quotation": "exact 8-35 word quotation describing the event"}}
  ],
  "governance": [
    {{"resource": "resource, land or infrastructure", "actor": "responsible institution or person", "theme_id": "<id or null>",
      "arrangement": "1-2 sentences: rights, access rules, financing, maintenance or revenue as stated",
      "page": 12, "quotation": "exact 8-35 word quotation"}}
  ]
}}

RULES
- Use the [[PAGE n]] marker above the text you quote for "page".
- Every quotation must be copied character-for-character from the excerpt. Never paraphrase inside a quotation.
  If you cannot quote it, leave the item out.
- Tables carry the numbers: when a table supports a theme (revenue, rainfall, crops, population, expenditure...),
  add evidence with source "table" and its table_id, and state the figures with their units and years.
- Include only themes that the excerpt actually discusses. Do not list absent themes.
- confidence is how directly the quotation supports the statement (0.6 = indirect, 0.9 = explicit).
- Keep original spellings of names and places. Do not infer causes, purposes or outcomes the text does not state.
- Return [] for any section without findings. Prefer fewer, well-quoted items over many weak ones.
- Size limits per excerpt (keep the answer complete rather than long): at most 30 evidence, 40 entities,
  25 relationships, 25 events and 15 governance items. Keep each statement to 1-2 sentences.
- Output compact JSON only: no Markdown, no commentary, no reasoning before or after the object."""


DOC_UNDERSTANDING_SYSTEM = """You are a historical document analyst. From the excerpts (opening pages, outline and samples), return ONLY a JSON object:
{
  "document_type": "Government Report|Administration Report|Gazetteer|Census|Petition|Letter|Revenue Record|Policy Document|Speech|Research Paper|Book|Other",
  "title": "full title as written, or null",
  "author_or_authority": "author or issuing authority, or null",
  "publication_date": "publication date of this document (not of events inside it), or null",
  "historical_period_covered": "period described, e.g. 1881-1899, or null",
  "main_subject": "2-3 sentences on the subject and its research relevance",
  "geographic_focus": "regions, districts or places covered, or null",
  "document_structure": "how the document is organised (parts, chapters, tables, appendices)"
}
Do not invent anything that is not in the excerpts."""


THEME_SYNTHESIS_SYSTEM = """You write document-level research summaries. For each theme you get grounded evidence
statements (with pages) from one document. For each theme write a 2-4 sentence summary that says what the document
shows for that theme, citing pages like (p. 12). Use only the given statements.
Return ONLY JSON in exactly this shape, each summary a plain string:
{"summaries": [{"theme_id": "T01", "summary": "The document shows ... (p. 3)."}]}"""


# ── Validation helpers ───────────────────────────────────────────────────────

def _squash(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", normalise_for_match(text))


class ChunkIndex:
    """Normalised text per page / table / unit of one chunk, for quotation checks."""

    def __init__(self, chunk: dict):
        self.units = chunk.get("units") or []
        self.pages = chunk.get("pages") or [chunk.get("page", 1)]
        self.page_text: dict[int, str] = {}
        self.page_squash: dict[int, str] = {}
        self.unit_norm: list[tuple[dict, str]] = []
        for unit in self.units:
            norm = normalise_for_match(unit.get("text", ""))
            self.unit_norm.append((unit, norm))
            self.page_text[unit["page"]] = self.page_text.get(unit["page"], "") + " " + norm
        if not self.units:  # chunk from an older chunker: one block of text
            page = chunk.get("page", 1)
            self.page_text[page] = normalise_for_match(chunk.get("text", ""))
        self.page_squash = {p: _squash(t) for p, t in self.page_text.items()}

    def locate(self, quotation: str, page_hint=None):
        """Return (page, unit or None) where the quotation occurs, or None."""
        q = normalise_for_match(quotation)
        if len(q) < 12:
            return None
        qs = _squash(q)
        try:
            hint = int(page_hint) if page_hint is not None else None
        except (TypeError, ValueError):
            hint = None
        order = ([hint] if hint in self.page_text else []) + [p for p in self.page_text if p != hint]
        for page in order:
            if q in self.page_text[page] or (len(qs) >= 20 and qs in self.page_squash[page]):
                return page, self._unit_for(q, page)
        return None

    def _unit_for(self, q: str, page: int):
        head = " ".join(q.split()[:6])
        for unit, norm in self.unit_norm:
            if unit["page"] == page and head and head in norm:
                return unit
        return None

    def mentions(self, name: str):
        n = normalise_for_match(name)
        if len(n) < 2:
            return None
        for page, text in self.page_text.items():
            if n in text:
                return page
        return None


def _words(text, limit) -> str:
    return " ".join(str(text or "").split())[:limit]


def _ground(item: dict, idx: ChunkIndex) -> dict | None:
    quotation = _words(item.get("quotation"), 600)
    if not quotation:
        return None
    hit = idx.locate(quotation, item.get("page"))
    if not hit:
        return None
    page, unit = hit
    grounded = {"quotation": quotation, "page": page}
    if unit:
        grounded["bbox"] = unit.get("bbox")
        if unit.get("kind") == "table":
            grounded["source_type"] = "table"
            grounded["table_id"] = unit.get("ref")
    return grounded


def validate_chunk_result(result: dict, chunk: dict, theme_ids: set[str]) -> dict:
    """Keep only grounded items; fix pages from where the quotation was found."""
    idx = ChunkIndex(chunk)
    chunk_index = chunk.get("chunk_index", 0)
    out = {"themes": [], "evidence": [], "entities": [], "relationships": [], "events": [], "governance": []}
    if not isinstance(result, dict):
        return out

    for t in result.get("themes_found") or []:
        if not isinstance(t, dict):
            continue
        tid = str(t.get("theme_id", "")).strip().upper()
        status = str(t.get("status", "")).strip().upper()
        if tid in theme_ids and status in STATUS_RANK and status != "NOT_FOUND":
            out["themes"].append({"theme_id": tid, "status": status, "summary": _words(t.get("summary"), 600),
                                  "page": chunk.get("page", 1)})

    for e in result.get("evidence") or []:
        if not isinstance(e, dict):
            continue
        tid = str(e.get("theme_id", "")).strip().upper()
        statement = _words(e.get("statement"), 500)
        try:
            conf = float(e.get("confidence", 0))
        except (TypeError, ValueError):
            continue
        if tid not in theme_ids or not statement or not math.isfinite(conf) or conf < MIN_EVIDENCE_CONFIDENCE:
            continue
        grounded = _ground(e, idx)
        if not grounded:
            continue
        source_type = grounded.get("source_type") or ("table" if str(e.get("source", "")).lower() == "table" and e.get("table_id") in (chunk.get("table_ids") or []) else "text")
        out["evidence"].append({
            "theme_id": tid, "statement": statement, "confidence": round(min(conf, 1.0), 3),
            "chunk_index": chunk_index, "source_type": source_type,
            "table_id": grounded.get("table_id") or (e.get("table_id") if source_type == "table" else None),
            **{k: v for k, v in grounded.items() if k not in ("source_type", "table_id")},
        })

    for en in result.get("entities") or []:
        if not isinstance(en, dict):
            continue
        name = _words(en.get("name"), 200)
        etype = str(en.get("type", "")).strip().lower()
        if not name or etype not in ENTITY_TYPES:
            continue
        page = idx.mentions(name)
        if page is None:
            continue  # name not in the source text
        out["entities"].append({"type": etype, "name": name, "context": _words(en.get("context"), 300), "page": page})

    for r in result.get("relationships") or []:
        if not isinstance(r, dict):
            continue
        subject, action, obj = (_words(r.get(k), 200) for k in ("subject", "action", "object"))
        grounded = _ground(r, idx) if subject and action and obj else None
        if grounded:
            out["relationships"].append({"subject": subject, "action": action, "object": obj, **grounded})

    for ev in result.get("events") or []:
        if not isinstance(ev, dict):
            continue
        grounded = _ground(ev, idx)
        if not grounded:
            continue
        actors = [_words(a, 120) for a in (ev.get("actors") or []) if isinstance(a, str) and a.strip()][:8]
        out["events"].append({"description": grounded["quotation"][:400], "date": _words(ev.get("date"), 100),
                              "actors": actors, "location": _words(ev.get("location"), 200), **grounded})

    for g in result.get("governance") or []:
        if not isinstance(g, dict):
            continue
        resource = _words(g.get("resource"), 200)
        grounded = _ground(g, idx) if resource else None
        if not grounded:
            continue
        tid = str(g.get("theme_id") or "").strip().upper()
        out["governance"].append({"resource": resource, "actor": _words(g.get("actor"), 200),
                                  "arrangement": _words(g.get("arrangement"), 500),
                                  "theme_id": tid if tid in theme_ids else None, **grounded})
    return out


_validate_chunk_result = validate_chunk_result  # backwards-compatible name


# ── Per-chunk extraction with a deadline ─────────────────────────────────────

_SECTIONS = ("evidence", "entities", "relationships", "events", "governance")


def _split_text(text: str) -> list[str]:
    """Split an excerpt in two at the page marker nearest the middle (or the middle line)."""
    marks = [m.start() for m in re.finditer(r"\[\[PAGE ", text)]
    mid = len(text) // 2
    inner = [m for m in marks if 0 < m < len(text)]
    cut = min(inner, key=lambda m: abs(m - mid)) if inner else text.rfind("\n", 0, mid)
    if cut <= 0 or cut >= len(text) - 1:
        cut = mid
    return [text[:cut], text[cut:]]


def _merge_parsed(parts: list[dict]) -> dict:
    out = {"themes_found": [], **{k: [] for k in _SECTIONS}}
    for p in parts:
        for k, v in p.items():
            if isinstance(v, list):
                out.setdefault(k, []).extend(v)
    return out


def _ask_chunk(model_id: str, system: str, header: str, text: str, budget: int, depth: int = 0) -> tuple[dict, dict]:
    """One model answer for an excerpt, made robust:
    - not JSON at all: ask once more, reminding the model to return only JSON;
    - cut off (stop reason max_tokens): split the excerpt in two and ask for each half;
      if a half is still cut off, keep the items that were completed (salvage).
    Returns (parsed dict, stats)."""
    raw, usage = converse(model_id, system, f"{header}\n\n{text}", max_tokens=budget)
    stats = {"calls": 1, "input_tokens": usage.get("input_tokens", 0), "output_tokens": usage.get("output_tokens", 0),
             "truncated": 0, "salvaged": 0, "split": 0, "retried": 0, "parse_failed": 0}
    truncated = usage.get("stop_reason") in ("max_tokens", "length")

    if truncated and depth == 0 and len(text) > 3000:
        stats["truncated"] += 1
        stats["split"] += 1
        parts = []
        for i, half in enumerate(_split_text(text)):
            p, st = _ask_chunk(model_id, system, f"{header} (part {i + 1} of 2)", half, budget, depth + 1)
            parts.append(p)
            for k in ("calls", "input_tokens", "output_tokens", "truncated", "salvaged", "split", "retried", "parse_failed"):
                stats[k] += st.get(k, 0)
        return _merge_parsed(parts), stats

    parsed = parse_json(raw, None) if not truncated else None
    if truncated:
        stats["truncated"] += 1
        parsed = salvage_json(raw)
        if parsed is not None:
            stats["salvaged"] += 1
    elif not isinstance(parsed, dict):
        stats["retried"] += 1
        raw2, usage2 = converse(model_id, system,
                                f"{header}\n\n{text}\n\nReturn ONLY the JSON object described above. No other text.",
                                max_tokens=budget)
        stats["calls"] += 1
        stats["input_tokens"] += usage2.get("input_tokens", 0)
        stats["output_tokens"] += usage2.get("output_tokens", 0)
        parsed = parse_json(raw2, None) or salvage_json(raw2)
    if not isinstance(parsed, dict):
        stats["parse_failed"] += 1
        _LOG.warning("Unusable answer from %s for %s: %.300s", model_id, header, raw)
        parsed = {}
    return parsed, stats


def _extract_one(chunk: dict, model_id: str, system: str, theme_ids: set[str]) -> dict:
    started = time.time()
    header = f"Excerpt {chunk.get('chunk_index')} — pages {chunk['page']}-{chunk.get('page_end', chunk['page'])}"
    budget = min(CHUNK_MAX_TOKENS, get_model(model_id)["max_tokens"])
    parsed, st = _ask_chunk(model_id, system, header, chunk["text"], budget)
    validated = validate_chunk_result(parsed, chunk, theme_ids)
    proposed_by = {k: len(parsed.get(k) or []) for k in _SECTIONS}
    kept_by = {k: len(validated.get(k) or []) for k in _SECTIONS}
    status = ("failed" if st["parse_failed"] and not any(proposed_by.values())
              else "recovered" if (st["salvaged"] or st["split"] or st["retried"]) else "ok")
    validated["stats"] = {
        "seconds": round(time.time() - started, 2), "status": status,
        "proposed": sum(proposed_by[k] for k in ("evidence", "relationships", "events", "governance")),
        "kept": sum(kept_by[k] for k in ("evidence", "relationships", "events", "governance")),
        "proposed_by": proposed_by, "kept_by": kept_by,
        "truncated": bool(st["truncated"]), **{k: v for k, v in st.items() if k != "truncated"},
    }
    if status == "failed":
        validated["stats"]["error"] = "model answer could not be read"
    return validated


def extract_chunks(chunks: list[dict], model_id: str, themes: list[dict], done: dict | None = None,
                   should_stop: Callable[[], bool] | None = None,
                   on_progress: Callable[[int, int], None] | None = None) -> dict:
    """Extract every chunk not yet in `done` ({chunk_index: validated}). Stops starting
    new chunks once should_stop() is true; returns `done` (possibly incomplete)."""
    done = done if done is not None else {}
    pending = [c for c in chunks if str(c["chunk_index"]) not in done]
    if not pending:
        return done
    system = build_chunk_system(themes)
    theme_ids = {t["id"] for t in themes}
    workers = min(MAX_PARALLEL_CHUNKS, len(pending))
    _bedrock(get_model(model_id)["region"])
    _LOG.info("Extracting %d/%d chunks with %s (concurrency %d)", len(pending), len(chunks), model_id, workers)

    throttled: dict[str, int] = {}
    resume_at = 0.0  # no new chunk starts before this time (cool-down after throttling)

    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="extract") as pool:
        queue = list(pending)
        running = {}
        while queue or running:
            stopping = bool(should_stop and should_stop())
            if not running and queue and not stopping and time.time() < resume_at:
                time.sleep(min(1.0, resume_at - time.time()))
                continue
            while queue and len(running) < workers and time.time() >= resume_at and not stopping:
                chunk = queue.pop(0)
                running[pool.submit(_extract_one, chunk, model_id, system, theme_ids)] = chunk
            if not running:
                break
            finished, _ = wait(list(running), timeout=1.0, return_when=FIRST_COMPLETED)
            for fut in finished:
                chunk = running.pop(fut)
                key = str(chunk["chunk_index"])
                try:
                    done[key] = fut.result()
                except ClientError as exc:
                    code = exc.response.get("Error", {}).get("Code", "")
                    if code not in _THROTTLE_CODES:
                        raise
                    # Bedrock is still refusing after converse()'s own backoff. Keep every chunk
                    # already done, put this one back, slow down and try again later. Only give
                    # up when the same chunk has been throttled this way too many times.
                    throttled[key] = throttled.get(key, 0) + 1
                    if throttled[key] > THROTTLE_REQUEUES:
                        raise
                    workers = max(1, workers - 1)
                    pause = min(THROTTLE_COOLDOWN_S * throttled[key], 120) + random.uniform(0, 3)
                    resume_at = max(resume_at, time.time() + pause)
                    queue.insert(0, chunk)
                    _LOG.warning("Chunk %s throttled (%s, %d time(s)); concurrency now %d, pausing %.0fs",
                                 key, code, throttled[key], workers, pause)
                    continue
                except Exception as exc:  # malformed output etc.: record and move on
                    _LOG.warning("Chunk %s failed: %s", chunk["chunk_index"], exc)
                    done[key] = {"themes": [], "evidence": [], "entities": [], "relationships": [],
                                 "events": [], "governance": [], "stats": {"error": str(exc)[:200]}}
                if on_progress:
                    on_progress(len(done), len(chunks))
    return done


# ── Aggregation ──────────────────────────────────────────────────────────────

def _norm_name(name: str) -> str:
    n = normalise_for_match(name)
    n = re.sub(r"^(the|a|an)\s+", "", n)
    return re.sub(r"[^\w ]", "", n).strip()


def _dedupe_entities(items: list[dict]) -> list[dict]:
    merged: dict[str, dict] = {}
    for en in items:
        key = f"{en['type']}:{_norm_name(en['name'])}"
        if key not in merged:
            merged[key] = {"entity_type": en["type"], "name": en["name"], "description": en.get("context", ""),
                           "pages": [en["page"]], "mentions": 1}
        else:
            m = merged[key]
            m["mentions"] += 1
            if en["page"] not in m["pages"]:
                m["pages"].append(en["page"])
            if len(en.get("context", "")) > len(m["description"]):
                m["description"] = en["context"]
    out = sorted(merged.values(), key=lambda e: (-e["mentions"], e["name"].lower()))
    for i, e in enumerate(out, start=1):
        e["entity_id"] = f"EN{i:04d}"
        e["pages"].sort()
    return out


def _dedupe_by_quote(items: list[dict], key_fields=()) -> list[dict]:
    seen, out = set(), []
    for it in items:
        key = (_squash(it.get("quotation", ""))[:120],) + tuple(normalise_for_match(str(it.get(k, ""))) for k in key_fields)
        if key in seen:
            continue
        seen.add(key)
        out.append(it)
    return out


def _aggregate_themes(themes: list[dict], chunk_themes: list[dict], evidence: list[dict]) -> list[dict]:
    by_theme: dict[str, dict] = {t["id"]: {"claims": [], "evidence": []} for t in themes}
    for t in chunk_themes:
        if t["theme_id"] in by_theme:
            by_theme[t["theme_id"]]["claims"].append(t)
    for e in evidence:
        if e["theme_id"] in by_theme:
            by_theme[e["theme_id"]]["evidence"].append(e)

    out = []
    for theme in themes:
        data = by_theme[theme["id"]]
        ev = data["evidence"]
        claimed = max((STATUS_RANK[c["status"]] for c in data["claims"]), default=1)
        if ev:
            # Grounded: at least one verified quotation. Breadth decides between PRESENT and PARTIAL.
            pages = {e["page"] for e in ev}
            if len(ev) >= 3 and len(pages) >= 2:
                status = "PRESENT"
            elif claimed >= STATUS_RANK["PARTIAL"]:
                status = "PARTIAL"
            else:
                status = "LIMITED"
        else:
            status = "UNCERTAIN" if data["claims"] else "NOT_FOUND"
        summaries = sorted((c["summary"] for c in data["claims"] if c.get("summary")), key=len, reverse=True)
        out.append({
            "theme_id": theme["id"],
            "theme_name": theme["name"],
            "status": status,
            "summary": summaries[0] if summaries else "",
            "chunk_summaries": summaries[:6],
            "evidence_count": len(ev),
            "page_refs": sorted({e["page"] for e in ev} or {c["page"] for c in data["claims"]}),
            "table_refs": sorted({e["table_id"] for e in ev if e.get("table_id")}),
            "keywords": theme.get("keywords", []),
        })
    return out


def ask_json(model_id: str, system: str, text: str, max_tokens: int, usage: dict, what: str) -> dict:
    """A document-level call (theme summaries, document understanding) that must
    come back as a JSON object: parse, else repair or salvage, else ask once more."""
    raw, u = converse(model_id, system, text, max_tokens=max_tokens)
    _add_usage(usage, u)
    parsed = parse_json(raw, None)
    if not isinstance(parsed, dict):
        parsed = salvage_json(raw)
    if not isinstance(parsed, dict):
        raw, u = converse(model_id, system, f"{text}\n\nReturn ONLY the JSON object described above. No other text.",
                          max_tokens=max_tokens)
        _add_usage(usage, u)
        parsed = parse_json(raw, None)
        if not isinstance(parsed, dict):
            parsed = salvage_json(raw)
    if not isinstance(parsed, dict):
        _LOG.warning("%s: unusable answer from %s (stop %s): %.300s", what, model_id, u.get("stop_reason"), raw)
        return {}
    return parsed


def theme_summaries_from(answer) -> dict[str, str]:
    """Accept the shapes models actually return: {"summaries": [{theme_id, summary}]},
    a plain {theme_id: "text"} map, or {theme_id: {"summary": "text"}}."""
    out: dict[str, str] = {}
    if not isinstance(answer, dict):
        return out
    items = answer.get("summaries")
    if isinstance(items, list):
        for it in items:
            if isinstance(it, dict) and isinstance(it.get("summary"), str) and it.get("theme_id"):
                out[str(it["theme_id"])] = it["summary"].strip()
        return out
    for key, val in answer.items():
        if isinstance(val, dict):
            val = val.get("summary") or next((v for v in val.values() if isinstance(v, str)), None)
        if isinstance(val, str) and val.strip():
            out[str(key)] = val.strip()
    return out


def _synthesise_theme_summaries(themes_out: list[dict], evidence: list[dict], model_id: str, usage: dict):
    blocks = []
    for t in themes_out:
        if not t["evidence_count"]:
            continue
        ev = sorted((e for e in evidence if e["theme_id"] == t["theme_id"]), key=lambda e: -e["confidence"])[:8]
        lines = "\n".join(f"- (p. {e['page']}) {e['statement']}" for e in ev)
        blocks.append(f"THEME {t['theme_id']}: {t['theme_name']}\n{lines}")
    if not blocks:
        return
    try:
        summaries = ask_json(model_id, THEME_SYNTHESIS_SYSTEM, "\n\n".join(blocks)[:24000], 4000, usage,
                             "Theme synthesis")
        found = theme_summaries_from(summaries)
        for t in themes_out:
            text = found.get(t["theme_id"])
            if text:
                t["summary"] = _words(text, 1200)
    except Exception as exc:
        _LOG.warning("Theme synthesis skipped: %s", exc)


def _document_sample(chunks: list[dict], limit: int = 9000) -> str:
    if not chunks:
        return ""
    text_all = "\n\n".join(c["text"] for c in chunks)
    headings = []
    for c in chunks:
        headings += [u["text"] for u in (c.get("units") or []) if u.get("kind") == "heading"]
    opening = text_all[:4500]
    outline = "\n".join(f"- {h}" for h in headings[:40])
    mid = chunks[len(chunks) // 2]["text"][:1500] if len(chunks) > 2 else ""
    end = chunks[-1]["text"][-1200:] if len(chunks) > 1 else ""
    sample = f"OPENING PAGES:\n{opening}\n\nOUTLINE (headings):\n{outline}\n\nFROM THE MIDDLE:\n{mid}\n\nFROM THE END:\n{end}"
    return sample[:limit]


def _add_usage(total: dict, usage: dict):
    total["input_tokens"] = total.get("input_tokens", 0) + int(usage.get("input_tokens", 0) or 0)
    total["output_tokens"] = total.get("output_tokens", 0) + int(usage.get("output_tokens", 0) or 0)


def assemble_result(chunks: list[dict], done: dict, model_id: str, themes: list[dict], theme_source: str,
                    started_at: float | None = None) -> dict:
    ordered = [done.get(str(c["chunk_index"])) or {} for c in chunks]
    usage: dict = {}
    chunk_themes, evidence, entities, relationships, events, governance = [], [], [], [], [], []
    truncated = failed = recovered = 0
    proposed_by: dict[str, int] = {k: 0 for k in _SECTIONS}
    kept_by: dict[str, int] = {k: 0 for k in _SECTIONS}
    calls = 0
    for res in ordered:
        chunk_themes += res.get("themes", [])
        evidence += res.get("evidence", [])
        entities += res.get("entities", [])
        relationships += res.get("relationships", [])
        events += res.get("events", [])
        governance += res.get("governance", [])
        stats = res.get("stats") or {}
        _add_usage(usage, stats)
        truncated += 1 if stats.get("truncated") else 0
        failed += 1 if stats.get("error") or stats.get("status") == "failed" else 0
        recovered += 1 if stats.get("status") == "recovered" else 0
        calls += int(stats.get("calls", 1) or 1)
        for k in _SECTIONS:
            proposed_by[k] += int((stats.get("proposed_by") or {}).get(k, 0) or 0)
            kept_by[k] += int((stats.get("kept_by") or {}).get(k, 0) or 0)

    evidence = sorted(_dedupe_by_quote(evidence, ("theme_id",)), key=lambda e: (e["page"], -e["confidence"]))
    relationships = sorted(_dedupe_by_quote(relationships, ("subject", "object")), key=lambda r: r["page"])
    events = sorted(_dedupe_by_quote(events), key=lambda e: e["page"])
    governance = sorted(_dedupe_by_quote(governance, ("resource",)), key=lambda g: g["page"])
    for i, e in enumerate(evidence, start=1):
        e["evidence_id"] = f"E{i:04d}"
    for i, r in enumerate(relationships, start=1):
        r["rel_id"] = f"R{i:04d}"
    for i, e in enumerate(events, start=1):
        e["event_id"] = f"EV{i:04d}"
    for i, g in enumerate(governance, start=1):
        g["matrix_id"] = f"M{i:04d}"

    themes_out = _aggregate_themes(themes, chunk_themes, evidence)
    _synthesise_theme_summaries(themes_out, evidence, model_id, usage)

    understanding = {}
    try:
        understanding = ask_json(model_id, DOC_UNDERSTANDING_SYSTEM, _document_sample(chunks), 1500, usage,
                                 "Document understanding")
    except Exception as exc:
        _LOG.warning("Document understanding skipped: %s", exc)

    # Tables cited by evidence, so the UI can show the rows next to the finding.
    cited = {e["table_id"] for e in evidence if e.get("table_id")}
    tables = {}
    for c in chunks:
        for u in c.get("units") or []:
            if u.get("kind") == "table" and u.get("ref") in cited and u["ref"] not in tables:
                tables[u["ref"]] = {"table_id": u["ref"], "page": u["page"], "rows": u.get("rows", [])[:60], "bbox": u.get("bbox")}

    finished = time.time()
    return {
        "model_id": model_id,
        "chunk_count": len(chunks),
        "chunking": {"strategy": CHUNKER_VERSION, "chunks": len(chunks),
                     "avg_chars": round(sum(c.get("char_count", len(c["text"])) for c in chunks) / max(1, len(chunks))),
                     "truncated_chunks": truncated, "failed_chunks": failed},
        # How much of the model's answer survived: used to tell "found nothing" apart
        # from "answer unusable" and to report rejection rates per model.
        "quality": {
            "chunks": len(chunks), "chunks_failed": failed, "chunks_recovered": recovered,
            "chunks_truncated": truncated, "model_calls": calls,
            "failed_share": round(failed / max(1, len(chunks)), 3),
            "proposed": proposed_by, "kept": kept_by,
            "rejected": {k: max(0, proposed_by[k] - kept_by[k]) for k in _SECTIONS},
            "rejection_rate": {k: round(1 - kept_by[k] / proposed_by[k], 3) if proposed_by[k] else None
                               for k in _SECTIONS},
            "reliable": failed / max(1, len(chunks)) <= MAX_FAILED_CHUNK_SHARE,
        },
        "theme_source": theme_source,
        "theme_catalogue": [{"theme_id": t["id"], "theme_name": t["name"], "keywords": t.get("keywords", [])} for t in themes],
        "document_understanding": understanding,
        "themes": themes_out,
        "evidence": evidence,
        "entities": _dedupe_entities(entities),
        "relationships": relationships,
        "events": events,
        "governance_matrix": governance,
        "tables": list(tables.values()),
        "usage": usage,
        "duration_seconds": round(finished - started_at, 1) if started_at else None,
    }


def run_extraction_pipeline(chunks: list[dict], model_id: str = DEFAULT_MODEL_ID, themes: list[dict] | None = None,
                            theme_source: str = "builtin") -> dict:
    """Single-invocation convenience wrapper (tests, small documents)."""
    started = time.time()
    themes = themes or [dict(t) for t in BUILTIN_THEMES]
    done = extract_chunks(chunks, model_id, themes)
    return assemble_result(chunks, done, model_id, themes, theme_source, started)
