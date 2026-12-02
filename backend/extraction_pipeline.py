"""
extraction_pipeline.py — Single-pass unified extraction per chunk.

Key design change from v1:
  BEFORE: 7 separate Bedrock calls per chunk (document understanding, themes,
          evidence, entities, relationships, events, governance) = very slow.
  NOW:    1 Bedrock call per chunk extracts ALL stages at once.
          A final lightweight aggregation pass runs on the full-document text
          for document-level understanding and theme status.

This mirrors the proven approach in ai_extractor.py:
  - One prompt per chunk, returns structured JSON
  - Strict validation (quotation must exist verbatim in chunk text)
  - Exponential backoff on throttling
  - Converse API for all models
"""
from __future__ import annotations

import json
import logging
import math
import os
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from extraction_models import get_model, DEFAULT_MODEL_ID

_LOG = logging.getLogger(__name__)

RESEARCH_THEMES = [
    {"id": "T01", "name": "Princely-state governance and political authority"},
    {"id": "T02", "name": "Administrative and institutional transformations"},
    {"id": "T03", "name": "Historical systems of environmental governance"},
    {"id": "T04", "name": "Colonial knowledge production and classification"},
    {"id": "T05", "name": "Land and water rights, including customary rights"},
    {"id": "T06", "name": "Commons and collective resource management"},
    {"id": "T07", "name": "Institutional actors and local powerholders"},
    {"id": "T08", "name": "Negotiations, petitions and contestations"},
    {"id": "T09", "name": "Differential resource access and social hierarchy"},
    {"id": "T10", "name": "Financing and maintenance of environmental infrastructure"},
    {"id": "T11", "name": "Revenue extraction and agrarian obligations"},
    {"id": "T12", "name": "Historical experiences of environmental distress"},
    {"id": "T13", "name": "Sanitation, conservancy and environmental health"},
    {"id": "T14", "name": "Cultural, customary and spiritual practices"},
    {"id": "T15", "name": "Historical settlement transformation"},
    {"id": "T16", "name": "State interventions and differentiated beneficiaries"},
    {"id": "T17", "name": "Historical continuities and institutional change"},
    {"id": "T18", "name": "Historical representations of populations and environments"},
]

THEME_IDS = {t["id"] for t in RESEARCH_THEMES}
THEME_STATUSES = {"PRESENT", "PARTIAL", "LIMITED", "NOT_FOUND", "UNCERTAIN"}
_THEME_LIST = "\n".join(f"{t['id']}: {t['name']}" for t in RESEARCH_THEMES)

_bedrock_clients: dict[str, Any] = {}
MAX_PARALLEL_CHUNKS = int(os.environ.get("EXTRACTION_MAX_CONCURRENCY", "4"))
if not 1 <= MAX_PARALLEL_CHUNKS <= 8:
    raise ValueError("EXTRACTION_MAX_CONCURRENCY must be between 1 and 8")


def _bedrock(region: str):
    if region not in _bedrock_clients:
        _bedrock_clients[region] = boto3.client(
            "bedrock-runtime",
            region_name=region,
            config=Config(
                retries={"mode": "adaptive", "total_max_attempts": 5},
                connect_timeout=10,
                read_timeout=120,
            ),
        )
    return _bedrock_clients[region]


def _converse(model_id: str, system_text: str, user_text: str, max_tokens: int = 2500) -> str:
    cfg = get_model(model_id)
    client = _bedrock(cfg["region"])
    for attempt in range(6):
        try:
            resp = client.converse(
                modelId=model_id,
                system=[{"text": system_text}],
                messages=[{"role": "user", "content": [{"text": user_text}]}],
                inferenceConfig={
                    "maxTokens": min(max_tokens, cfg["max_tokens"]),
                    "temperature": 0.1,
                },
            )
            content = resp["output"]["message"]["content"]
            return next((p["text"] for p in content if p.get("text")), "")
        except ClientError as e:
            code = e.response.get("Error", {}).get("Code", "")
            if code not in {"ThrottlingException", "TooManyRequestsException",
                            "ServiceUnavailableException"} or attempt == 5:
                raise
            import random
            sleep = min(2 ** (attempt + 1), 30) + random.uniform(0, 2)
            _LOG.info("Throttled attempt %d — sleeping %.1fs", attempt + 1, sleep)
            time.sleep(sleep)
    return ""


def _parse_json(text: str, fallback):
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("\n", 1)[-1]
        if cleaned.rstrip().endswith("```"):
            cleaned = cleaned.rstrip()[:-3].strip()
    for start_char, end_char in [('{', '}'), ('[', ']')]:
        s = cleaned.find(start_char)
        e = cleaned.rfind(end_char)
        if s >= 0 and e > s:
            try:
                return json.loads(cleaned[s:e + 1])
            except json.JSONDecodeError:
                pass
    _LOG.warning("Could not parse JSON: %.300s", text)
    return fallback


# ── Single unified prompt per chunk ──────────────────────────────────────────

CHUNK_SYSTEM = f"""You are a senior historical research analyst for the BREATHE project studying South Asian administrative and environmental history (1800-1948).
Given an OCR text chunk, perform deep structured extraction and return ONE JSON object.

RESEARCH THEMES (use exact IDs):
{_THEME_LIST}

Return ONLY this JSON object (no markdown, no preamble):
{{
  "themes_found": [
    {{
      "theme_id": "T01",
      "status": "PRESENT|PARTIAL|LIMITED|NOT_FOUND|UNCERTAIN",
      "summary": "2-4 sentence description explaining HOW this theme appears in the text, what specific aspects are covered, and why it is relevant to the research"
    }}
  ],
  "evidence": [
    {{
      "theme_id": "T01",
      "statement": "A clear, specific statement (2-3 sentences) explaining what the document says about this theme, naming specific actors, places, institutions, or practices mentioned",
      "quotation": "exact verbatim words copied from the OCR text, 8-35 words, that directly support the statement above",
      "confidence": 0.85
    }}
  ],
  "entities": [
    {{
      "type": "person|officer|institution|community|village|location|water_body|land|infrastructure|event",
      "name": "exact name as it appears in the document",
      "context": "1-2 sentences describing this entity's role or significance in the document"
    }}
  ],
  "relationships": [
    {{
      "subject": "actor or institution name",
      "action": "specific action or relationship verb phrase",
      "object": "target entity, resource, or institution",
      "quotation": "exact supporting words from OCR 8-30 words"
    }}
  ],
  "events": [
    {{
      "description": "exact verbatim source wording for this event (same text as quotation)",
      "date": "specific date or period when the event occurred — NOT the publication date",
      "actors": ["name of person or institution involved"],
      "location": "specific place name or null",
      "quotation": "exact supporting words from OCR 8-30 words"
    }}
  ],
  "governance": [
    {{
      "resource": "specific resource, infrastructure, or land type",
      "actor": "institution or person responsible",
      "arrangement": "2-3 sentence description of the governance arrangement including rights, access rules, financing, or maintenance responsibilities"
    }}
  ]
}}

RULES:
- every relationship and event must have a non-empty quotation copied EXACTLY from the OCR text
- quotation fields are required strings — never use null, an empty string, a paraphrase, or a summary
- omit any relationship or event if you cannot copy an exact 8-30 word quotation from the OCR text
- do not add a purpose, significance, cause, or consequence unless the source states it
- event descriptions must be exact source quotations, not model-written summaries
- summaries and statements must be descriptive and specific — avoid vague generalisations
- only include themes_found where status is PRESENT, PARTIAL, LIMITED, or UNCERTAIN
- only include evidence where confidence >= 0.65
- return empty arrays [] for sections with no findings
- preserve original spellings of place names, personal names, and institutional names
- do NOT invent or infer information not explicitly stated in the text"""


def _validate_quotation(quotation: str, chunk_text: str) -> bool:
    """Quotation must appear verbatim (case-insensitive) in the chunk."""
    q = " ".join(quotation.split()).lower()
    t = " ".join(chunk_text.split()).lower()
    return q in t


def _extract_chunk(chunk: dict, model_id: str) -> dict:
    """Single Bedrock call extracting all stages from one chunk."""
    page_info = f"Pages {chunk['page']}-{chunk.get('page_end', chunk['page'])}"
    user_text = f"{page_info} OCR excerpt:\n\n{chunk['text']}"
    raw = _converse(model_id, CHUNK_SYSTEM, user_text, max_tokens=2500)
    result = _parse_json(raw, {})
    if not isinstance(result, dict):
        return {}
    return result


def _validate_chunk_result(result: dict, chunk: dict) -> dict:
    """Validate and clean a single chunk's extraction result."""
    chunk_text = chunk.get("text", "")
    page = chunk.get("page", 1)

    # Themes
    themes = []
    for t in (result.get("themes_found") or []):
        if not isinstance(t, dict):
            continue
        tid = str(t.get("theme_id", "")).strip().upper()
        status = str(t.get("status", "")).strip().upper()
        if tid not in THEME_IDS or status not in THEME_STATUSES:
            continue
        themes.append({
            "theme_id": tid,
            "status": status,
            "summary": str(t.get("summary", ""))[:300],
            "page": page,
        })

    # Evidence
    evidence = []
    for e in (result.get("evidence") or []):
        if not isinstance(e, dict):
            continue
        quotation = " ".join(str(e.get("quotation", "")).split())
        statement = " ".join(str(e.get("statement", "")).split())
        tid = str(e.get("theme_id", "")).strip().upper()
        if not quotation or not statement or tid not in THEME_IDS:
            continue
        if not _validate_quotation(quotation, chunk_text):
            continue
        try:
            conf = float(e.get("confidence", 0))
        except (TypeError, ValueError):
            continue
        if not math.isfinite(conf) or conf < 0.65:
            continue
        evidence.append({
            "theme_id": tid,
            "statement": statement[:300],
            "quotation": quotation[:400],
            "page": page,
            "chunk_index": chunk.get("chunk_index", 0),
            "bbox": chunk.get("bbox"),
            "confidence": round(conf, 3),
        })

    # Entities
    entities = []
    valid_types = {"person", "officer", "institution", "community", "village",
                   "location", "water_body", "land", "infrastructure", "event"}
    for en in (result.get("entities") or []):
        if not isinstance(en, dict):
            continue
        name = " ".join(str(en.get("name", "")).split())
        etype = str(en.get("type", "")).strip().lower()
        if not name or etype not in valid_types:
            continue
        entities.append({
            "type": etype,
            "name": name[:200],
            "context": str(en.get("context", ""))[:200],
            "page": page,
        })

    # Relationships
    relationships = []
    for r in (result.get("relationships") or []):
        if not isinstance(r, dict):
            continue
        subject = " ".join(str(r.get("subject", "")).split())
        action = " ".join(str(r.get("action", "")).split())
        obj = " ".join(str(r.get("object", "")).split())
        quotation = " ".join(str(r.get("quotation", "")).split())
        if not (subject and action and obj and quotation):
            continue
        if not _validate_quotation(quotation, chunk_text):
            continue
        relationships.append({
            "subject": subject[:200],
            "action": action[:200],
            "object": obj[:200],
            "quotation": quotation[:400],
            "page": page,
        })

    # Events
    events = []
    for ev in (result.get("events") or []):
        if not isinstance(ev, dict):
            continue
        description = " ".join(str(ev.get("description", "")).split())
        quotation = " ".join(str(ev.get("quotation", "")).split())
        if not description or not quotation:
            continue
        if not _validate_quotation(quotation, chunk_text):
            continue
        events.append({
            "description": quotation[:300],
            "date": str(ev.get("date", "") or "")[:100],
            "actors": [str(a) for a in (ev.get("actors") or []) if a][:8],
            "location": str(ev.get("location", "") or "")[:200],
            "quotation": quotation[:400],
            "page": page,
        })

    # Governance
    governance = []
    for g in (result.get("governance") or []):
        if not isinstance(g, dict):
            continue
        resource = " ".join(str(g.get("resource", "")).split())
        if not resource:
            continue
        governance.append({
            "resource": resource[:200],
            "actor": str(g.get("actor", "") or "")[:200],
            "arrangement": str(g.get("arrangement", "") or "")[:300],
            "page": page,
        })

    return {
        "themes": themes,
        "evidence": evidence,
        "entities": entities,
        "relationships": relationships,
        "events": events,
        "governance": governance,
    }


# ── Document-level aggregation ────────────────────────────────────────────────

DOC_UNDERSTANDING_SYSTEM = """You are a historical document analyst. Analyse this OCR text and return ONLY a JSON object:
{
  "document_type": "Government Report|Gazetteer|Census|Petition|Letter|Revenue Record|Policy Document|Research Paper|Book|Other",
  "title": "full title as it appears in the document, or null",
  "author_or_authority": "author name or issuing authority, or null",
  "publication_date": "date of publication of this document (not historical events described within it), or null",
  "historical_period_covered": "the historical time period described or analysed in the document, e.g. 1850-1900, or null",
  "main_subject": "2-3 sentence description of the document's primary subject matter and research relevance",
  "geographic_focus": "specific region, district, or place names covered, or null",
  "document_structure": "brief description of how the document is organised, e.g. chapters, sections, tables"
}
Return ONLY the JSON object. Do not invent information not present in the text."""


def _document_understanding(chunks: list[dict], model_id: str) -> dict:
    # Use first 2 chunks only — fast, cheap
    sample = " ".join(c["text"] for c in chunks[:2])[:4000]
    raw = _converse(model_id, DOC_UNDERSTANDING_SYSTEM, f"OCR TEXT:\n{sample}", max_tokens=600)
    result = _parse_json(raw, {})
    return result if isinstance(result, dict) else {}


def _aggregate_themes(all_chunk_themes: list[list[dict]]) -> list[dict]:
    """Merge per-chunk theme findings into document-level theme summary."""
    STATUS_RANK = {"PRESENT": 5, "PARTIAL": 4, "LIMITED": 3, "UNCERTAIN": 2, "NOT_FOUND": 1}
    theme_map: dict[str, dict] = {}

    for chunk_themes in all_chunk_themes:
        for t in chunk_themes:
            tid = t["theme_id"]
            if tid not in theme_map:
                theme_map[tid] = {
                    "theme_id": tid,
                    "theme_name": next((x["name"] for x in RESEARCH_THEMES if x["id"] == tid), tid),
                    "status": t["status"],
                    "summaries": [t["summary"]] if t.get("summary") else [],
                    "page_refs": [t["page"]],
                }
            else:
                existing = theme_map[tid]
                # Keep highest-ranked status
                if STATUS_RANK.get(t["status"], 0) > STATUS_RANK.get(existing["status"], 0):
                    existing["status"] = t["status"]
                if t.get("summary"):
                    existing["summaries"].append(t["summary"])
                if t["page"] not in existing["page_refs"]:
                    existing["page_refs"].append(t["page"])

    # Fill in NOT_FOUND for themes with no evidence
    for theme in RESEARCH_THEMES:
        if theme["id"] not in theme_map:
            theme_map[theme["id"]] = {
                "theme_id": theme["id"],
                "theme_name": theme["name"],
                "status": "NOT_FOUND",
                "summaries": [],
                "page_refs": [],
            }

    result = []
    for t in theme_map.values():
        result.append({
            "theme_id": t["theme_id"],
            "theme_name": t["theme_name"],
            "status": t["status"],
            "summary": t["summaries"][0] if t["summaries"] else "",
            "page_refs": sorted(set(t["page_refs"])),
        })
    return sorted(result, key=lambda x: x["theme_id"])


def _deduplicate_entities(all_entities: list[dict]) -> list[dict]:
    """Merge duplicate entity names across chunks."""
    seen: dict[str, dict] = {}
    counter = 0
    for en in all_entities:
        key = f"{en['type']}:{en['name'].lower()}"
        if key not in seen:
            counter += 1
            seen[key] = {
                "entity_id": f"EN{counter:04d}",
                "entity_type": en["type"],
                "name": en["name"],
                "description": en.get("context", ""),
                "pages": [en["page"]],
            }
        else:
            if en["page"] not in seen[key]["pages"]:
                seen[key]["pages"].append(en["page"])
    return list(seen.values())


def _extract_and_validate_chunk(task: tuple[int, dict, str, int]) -> dict:
    index, chunk, model_id, total = task
    _LOG.info("Chunk %d/%d pages %s-%s", index, total,
              chunk["page"], chunk.get("page_end", chunk["page"]))
    validated = _validate_chunk_result(_extract_chunk(chunk, model_id), chunk)
    _LOG.info("Chunk %d/%d complete", index, total)
    return validated


# ── Main pipeline entry point ─────────────────────────────────────────────────

def run_extraction_pipeline(chunks: list[dict], model_id: str = DEFAULT_MODEL_ID) -> dict:
    """
    Run unified single-pass extraction across all chunks.
    One Bedrock call per chunk (not 7). Then aggregate.
    """
    all_themes: list[list[dict]] = []
    all_evidence: list[dict] = []
    all_entities: list[dict] = []
    all_relationships: list[dict] = []
    all_events: list[dict] = []
    all_governance: list[dict] = []

    worker_count = min(MAX_PARALLEL_CHUNKS, len(chunks))
    _LOG.info("Starting extraction: %d chunks, model=%s, concurrency=%d",
              len(chunks), model_id, worker_count)

    if chunks:
        _bedrock(get_model(model_id)["region"])
        tasks = (
            (index, chunk, model_id, len(chunks))
            for index, chunk in enumerate(chunks, start=1)
        )
        with ThreadPoolExecutor(max_workers=worker_count, thread_name_prefix="extraction") as pool:
            for validated in pool.map(_extract_and_validate_chunk, tasks):
                all_themes.append(validated["themes"])
                all_evidence.extend(validated["evidence"])
                all_entities.extend(validated["entities"])
                all_relationships.extend(validated["relationships"])
                all_events.extend(validated["events"])
                all_governance.extend(validated["governance"])

    _LOG.info("Chunks done. Running document understanding...")
    doc_understanding = _document_understanding(chunks, model_id)

    # Number evidence and relationships
    for idx, ev in enumerate(all_evidence, start=1):
        ev["evidence_id"] = f"E{idx:04d}"
    for idx, r in enumerate(all_relationships, start=1):
        r["rel_id"] = f"R{idx:04d}"
    for idx, ev in enumerate(all_events, start=1):
        ev["event_id"] = f"EV{idx:04d}"
    for idx, g in enumerate(all_governance, start=1):
        g["matrix_id"] = f"M{idx:04d}"

    return {
        "model_id": model_id,
        "chunk_count": len(chunks),
        "document_understanding": doc_understanding,
        "themes": _aggregate_themes(all_themes),
        "evidence": all_evidence,
        "entities": _deduplicate_entities(all_entities),
        "relationships": all_relationships,
        "events": all_events,
        "governance_matrix": all_governance,
    }
