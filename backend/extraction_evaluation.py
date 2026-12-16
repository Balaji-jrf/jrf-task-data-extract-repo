"""
extraction_evaluation.py — automated and human evaluation of extraction runs.

Three kinds of numbers, kept apart so each can be explained on its own:

1. Run metrics (no reference needed), from the stored result JSON:
   grounding rate (quotes found on the page), rejected share, reliability,
   theme coverage, time, tokens and estimated cost.
2. LLM-judge metrics (RAGAS-style), from a second model that reads a sample of
   evidence items: faithfulness (statement supported by its quotation) and
   theme relevance (quotation really about the theme it was filed under).
3. Human metrics, from the historian's review of a run: precision, recall, F1,
   chronology accuracy, hallucination rate and 1-5 ratings.

Storage (S3, under jrf-task/evaluation/):
   metrics/{job_id}.json                    cached run metrics
   judge/{job_id}.json                      LLM-judge verdicts
   reviews/{document_id}/{job_id}/{reviewer}.json   one historian's review
"""
from __future__ import annotations

import hashlib
import json
import logging
import random
import re
import time
from datetime import datetime, timezone

from extraction_models import MODEL_REGISTRY, get_model
from extraction_pipeline import converse, parse_json, salvage_json

_LOG = logging.getLogger(__name__)

EVAL_PREFIX = "jrf-task/evaluation"
METRICS_VERSION = 3
SECTIONS = ("evidence", "entities", "relationships", "events", "governance")
REVIEW_SECTIONS = ("evidence", "events", "entities", "relationships")
RATING_KEYS = ("accuracy", "interpretation", "completeness", "evidence_support")
VERDICTS = ("correct", "partial", "wrong")
ERROR_TYPES = ("not_in_document", "wrong_theme", "wrong_date", "wrong_entity", "misread_ocr",
               "over_interpretation", "other")
JUDGE_SAMPLE = 20


# ── 1. Run metrics ───────────────────────────────────────────────────────────

def _ratio(a, b):
    return round(a / b, 4) if b else None


def estimate_cost(model_id: str, input_tokens: int, output_tokens: int) -> float | None:
    cfg = MODEL_REGISTRY.get(model_id) or {}
    pin, pout = cfg.get("price_in"), cfg.get("price_out")
    if pin is None or pout is None:
        return None
    return round(input_tokens / 1e6 * pin + output_tokens / 1e6 * pout, 4)


def run_metrics(result: dict, summary: dict | None = None) -> dict:
    """Numbers that need no reference: computed from one stored result."""
    summary = summary or {}
    q = result.get("quality") or {}
    usage = result.get("usage") or {}
    model_id = result.get("model_id") or summary.get("model_id") or ""
    pages = int(summary.get("total_pages") or result.get("total_pages") or 0)
    counts = {
        "evidence": len(result.get("evidence") or []),
        "entities": len(result.get("entities") or []),
        "relationships": len(result.get("relationships") or []),
        "events": len(result.get("events") or []),
        "governance": len(result.get("governance_matrix") or []),
    }
    proposed, kept = q.get("proposed") or {}, q.get("kept") or {}
    total_proposed = sum(int(proposed.get(k, 0) or 0) for k in SECTIONS)
    total_kept = sum(int(kept.get(k, 0) or 0) for k in SECTIONS)
    themes = result.get("themes") or []
    with_evidence = sum(1 for t in themes if (t.get("evidence_count") or 0) > 0)
    ev = result.get("evidence") or []
    conf = [float(e.get("confidence") or 0) for e in ev]
    in_tok, out_tok = int(usage.get("input_tokens", 0) or 0), int(usage.get("output_tokens", 0) or 0)
    duration = result.get("duration_seconds") or summary.get("duration_seconds")
    duration = float(duration) if duration not in (None, "") else None
    cost = estimate_cost(model_id, in_tok, out_tok)
    chunks = int(q.get("chunks") or result.get("chunk_count") or 0)
    if q:
        status = "ok" if q.get("reliable", True) else "unreliable"
    else:
        # Runs made before answers were checked: no record of failed parts. Mark the
        # ones that were mostly cut off as unreliable; the rest as unknown.
        truncated = int((result.get("chunking") or {}).get("truncated_chunks") or 0)
        status = "unreliable" if chunks and truncated / chunks > 0.5 else "unknown"
    return {
        "run_status": status,
        "version": METRICS_VERSION,
        "job_id": summary.get("job_id") or result.get("job_id"),
        "document_id": summary.get("document_id") or result.get("document_id"),
        "doc_name": summary.get("doc_name") or result.get("doc_name"),
        "model_id": model_id,
        "model_label": (MODEL_REGISTRY.get(model_id) or {}).get("label") or model_id,
        "completed_at": summary.get("completed_at") or result.get("completed_at"),
        "theme_source": result.get("theme_source") or summary.get("theme_source") or "builtin",
        "theme_count": len(result.get("theme_catalogue") or themes),
        "chunker": (result.get("chunking") or {}).get("strategy") or summary.get("chunker"),
        "pages": pages,
        "counts": counts,
        "themes_with_evidence": with_evidence,
        "theme_evidence": {t.get("theme_id"): int(t.get("evidence_count") or 0) for t in themes if t.get("theme_id")},
        "theme_names": {t.get("theme_id"): t.get("theme_name") for t in (result.get("theme_catalogue") or themes)
                        if t.get("theme_id")},
        "theme_coverage": _ratio(with_evidence, len(result.get("theme_catalogue") or themes)),
        # Share of the model's proposals that pointed at text really on the page.
        "has_quality": bool(q),
        "proposed": total_proposed if q else None,
        "kept": total_kept if q else None,
        "grounding_rate": _ratio(total_kept, total_proposed) if q else None,
        "evidence_grounding_rate": _ratio(int(kept.get("evidence", 0) or 0), int(proposed.get("evidence", 0) or 0)) if q else None,
        "rejected_by_section": q.get("rejected") or {},
        "chunks": chunks,
        "chunks_failed": int(q.get("chunks_failed", 0) or 0),
        "chunks_recovered": int(q.get("chunks_recovered", 0) or 0),
        "reliable": status == "ok",
        "mean_confidence": round(sum(conf) / len(conf), 3) if conf else None,
        "duration_seconds": duration,
        "seconds_per_page": round(duration / pages, 2) if duration and pages else None,
        "input_tokens": in_tok,
        "output_tokens": out_tok,
        "cost_usd": cost,
        "cost_per_page_usd": round(cost / pages, 5) if cost is not None and pages else None,
    }


def _jaccard(a: set, b: set):
    if not a and not b:
        return None
    return round(len(a & b) / len(a | b), 4)


def _norm(text) -> str:
    return re.sub(r"[^a-z0-9 ]+", "", str(text or "").lower()).strip()


def run_signature(result: dict) -> dict:
    """Sets used to compare two runs: which (page, theme) evidence pairs and which entity names."""
    return {
        "evidence": {(int(e.get("page") or 0), e.get("theme_id")) for e in result.get("evidence") or []},
        "entities": {_norm(e.get("name")) for e in result.get("entities") or [] if e.get("name")},
        "events": {(int(e.get("page") or 0), _norm(e.get("date"))) for e in result.get("events") or []},
    }


def consistency(signatures: list[dict]) -> dict | None:
    """Mean pairwise overlap between repeated runs of one model on one document."""
    if len(signatures) < 2:
        return None
    out = {}
    for key in ("evidence", "entities", "events"):
        vals = []
        for i in range(len(signatures)):
            for j in range(i + 1, len(signatures)):
                v = _jaccard(signatures[i][key], signatures[j][key])
                if v is not None:
                    vals.append(v)
        out[key] = round(sum(vals) / len(vals), 4) if vals else None
    out["runs"] = len(signatures)
    return out


# ── 2. LLM judge ─────────────────────────────────────────────────────────────

JUDGE_SYSTEM = """You are a strict evaluator of information extracted from historical documents.
For each numbered item you get: the theme it was filed under (name and description), the model's STATEMENT,
and the QUOTATION it cited from the source document.
Judge two things, using ONLY the quotation:
1. supported: is every claim in the statement backed by the quotation? "yes", "partial" (some of it), or "no".
2. on_theme: is the quotation really evidence about the named theme? "yes" or "no".
Return ONLY JSON: {"verdicts": [{"n": 1, "supported": "yes", "on_theme": "yes", "reason": "<= 20 words"}]}"""


def default_judge(model_id: str) -> str:
    """A different model from the one being judged, so a model never marks its own work."""
    haiku = "us.anthropic.claude-haiku-4-5-20251001-v1:0"
    return "amazon.nova-pro-v1:0" if model_id == haiku else haiku


def sample_evidence(result: dict, n: int = JUDGE_SAMPLE, seed: str = "") -> list[dict]:
    ev = list(result.get("evidence") or [])
    rnd = random.Random(int(hashlib.sha1(seed.encode()).hexdigest()[:8], 16))
    rnd.shuffle(ev)
    return ev[:n]


def judge_run(result: dict, job_id: str, judge_model: str | None = None, n: int = JUDGE_SAMPLE) -> dict:
    model_id = result.get("model_id") or ""
    judge_model = judge_model or default_judge(model_id)
    get_model(judge_model)
    themes = {t.get("theme_id"): t for t in result.get("theme_catalogue") or []}
    items = sample_evidence(result, n, job_id)
    started = time.time()
    if not items:
        return {"job_id": job_id, "judge_model": judge_model, "items": [], "sample": 0,
                "faithfulness": None, "theme_relevance": None, "judged_at": _now()}
    blocks = []
    for i, e in enumerate(items, start=1):
        t = themes.get(e.get("theme_id")) or {}
        desc = t.get("description") or ", ".join(t.get("keywords") or [])
        blocks.append(f"ITEM {i}\nTHEME: {e.get('theme_id')} {t.get('theme_name') or ''}"
                      f"{(' - ' + desc[:300]) if desc else ''}\nSTATEMENT: {e.get('statement')}\n"
                      f"QUOTATION (p. {e.get('page')}): {str(e.get('quotation') or '')[:900]}")
    raw, usage = converse(judge_model, JUDGE_SYSTEM, "\n\n".join(blocks), max_tokens=4000)
    parsed = parse_json(raw, None)
    if not isinstance(parsed, dict):
        parsed = salvage_json(raw) or {}
    verdicts = {int(v.get("n", 0)): v for v in parsed.get("verdicts") or [] if isinstance(v, dict) and str(v.get("n", "")).isdigit()}
    out_items, sup, on = [], 0.0, 0
    judged = 0
    for i, e in enumerate(items, start=1):
        v = verdicts.get(i)
        if not v:
            continue
        s = str(v.get("supported", "")).lower()
        o = str(v.get("on_theme", "")).lower()
        if s not in ("yes", "partial", "no"):
            continue
        judged += 1
        sup += 1 if s == "yes" else 0.5 if s == "partial" else 0
        on += 1 if o == "yes" else 0
        out_items.append({"evidence_id": e.get("evidence_id"), "theme_id": e.get("theme_id"), "page": e.get("page"),
                          "statement": e.get("statement"), "quotation": e.get("quotation"),
                          "supported": s, "on_theme": o == "yes", "reason": str(v.get("reason") or "")[:200]})
    return {
        "job_id": job_id, "model_id": model_id, "judge_model": judge_model,
        "judge_label": (MODEL_REGISTRY.get(judge_model) or {}).get("label") or judge_model,
        "sample": len(items), "judged": judged,
        "faithfulness": round(sup / judged, 4) if judged else None,
        "theme_relevance": round(on / judged, 4) if judged else None,
        "items": out_items, "usage": usage, "seconds": round(time.time() - started, 1), "judged_at": _now(),
    }


# ── 3. Human review ──────────────────────────────────────────────────────────

def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def clean_reviewer(name) -> str:
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", str(name or "").strip())[:60].strip("-")
    return name or "reviewer"


def clean_review(body: dict) -> dict:
    """Keep only known fields and values, so stored reviews stay analysable."""
    ratings = {}
    for k in RATING_KEYS:
        try:
            v = int((body.get("ratings") or {}).get(k))
        except (TypeError, ValueError):
            continue
        if 1 <= v <= 5:
            ratings[k] = v
    items = {}
    for key, val in (body.get("items") or {}).items():
        if not isinstance(val, dict) or ":" not in str(key):
            continue
        section = str(key).split(":", 1)[0]
        verdict = str(val.get("verdict") or "")
        if section not in REVIEW_SECTIONS or verdict not in VERDICTS:
            continue
        error = str(val.get("error") or "")
        items[str(key)[:80]] = {"verdict": verdict, "error": error if error in ERROR_TYPES else "",
                                "note": str(val.get("note") or "")[:500]}
    missing = []
    for m in (body.get("missing") or [])[:200]:
        if not isinstance(m, dict) or str(m.get("section")) not in REVIEW_SECTIONS or not str(m.get("text") or "").strip():
            continue
        try:
            page = int(m.get("page") or 0) or None
        except (TypeError, ValueError):
            page = None
        missing.append({"section": m["section"], "text": str(m["text"]).strip()[:1000], "page": page,
                        "theme_id": str(m.get("theme_id") or "")[:20]})
    return {"ratings": ratings, "items": items, "missing": missing,
            "notes": str(body.get("notes") or "")[:4000], "blind": bool(body.get("blind", True)),
            "complete": bool(body.get("complete", False)),
            "reference_found": {re.sub(r"[^A-Za-z0-9_-]", "", str(k))[:40]: v
                                for k, v in (body.get("reference_found") or {}).items()
                                if v in ("yes", "partial", "no")},
            "seconds_spent": int(body.get("seconds_spent") or 0) if str(body.get("seconds_spent") or "0").isdigit() else 0}


def clean_reference(body: dict) -> dict:
    """The historian's own answers for a document, written before seeing any AI output."""
    items = []
    for i, m in enumerate((body.get("items") or [])[:500]):
        if not isinstance(m, dict) or str(m.get("section")) not in REVIEW_SECTIONS or not str(m.get("text") or "").strip():
            continue
        try:
            page = int(m.get("page") or 0) or None
        except (TypeError, ValueError):
            page = None
        rid = re.sub(r"[^A-Za-z0-9_-]", "", str(m.get("id") or ""))[:40] or f"R{i + 1:03d}"
        items.append({"id": rid, "section": m["section"], "text": str(m["text"]).strip()[:1000], "page": page,
                      "theme_id": str(m.get("theme_id") or "")[:20]})
    pages = []
    for p in (body.get("pages_done") or [])[:2000]:
        if str(p).isdigit():
            pages.append(int(p))
    return {"items": items, "pages_done": sorted(set(pages)), "notes": str(body.get("notes") or "")[:4000]}


def blind_reference_ids(reference: dict) -> list[str]:
    """Reference items written before the historian first reviewed any AI run of the
    document. Items added later may have been prompted by AI output, so recall leaves them out."""
    cutoff = reference.get("first_review_at")
    return [it["id"] for it in reference.get("items") or []
            if not cutoff or not it.get("added_at") or it["added_at"] <= cutoff]


def stamp_reference(new: dict, old: dict | None, now: str) -> dict:
    """Keep when each reference item was first added."""
    before = {it["id"]: it for it in (old or {}).get("items") or []}
    for it in new["items"]:
        prev = before.get(it["id"])
        same = prev and prev.get("added_at") and all(prev.get(k) == it.get(k) for k in ("text", "section", "page", "theme_id"))
        it["added_at"] = prev["added_at"] if same else now  # an edited item counts as new
    new["first_review_at"] = (old or {}).get("first_review_at")
    new["created_at"] = (old or {}).get("created_at") or now
    return new


def human_metrics(review: dict, result: dict | None = None) -> dict:
    """Precision, recall, F1 and more from one review.

    precision  = correct (+ half of partly correct) / items reviewed
    recall     = correct items / (correct items + items the historian added as missing)
    chronology = reviewed events without a wrong-date error / reviewed events"""
    items = review.get("items") or {}
    missing = review.get("missing") or []
    by = {s: {"correct": 0, "partial": 0, "wrong": 0} for s in REVIEW_SECTIONS}
    errors: dict[str, int] = {}
    events_reviewed = events_date_ok = 0
    for key, val in items.items():
        section = key.split(":", 1)[0]
        if section not in by:
            continue
        by[section][val["verdict"]] += 1
        if val.get("error"):
            errors[val["error"]] = errors.get(val["error"], 0) + 1
        if section == "events":
            events_reviewed += 1
            events_date_ok += 0 if val.get("error") == "wrong_date" else 1
    miss_by = {s: sum(1 for m in missing if m["section"] == s) for s in REVIEW_SECTIONS}

    def prf(c, p, w, m):
        reviewed = c + p + w
        prec = (c + 0.5 * p) / reviewed if reviewed else None
        rec = (c + 0.5 * p) / (c + 0.5 * p + m) if (c + p + m) else None
        if prec is None or rec is None:
            f1 = None
        else:
            f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
        return {"reviewed": reviewed, "correct": c, "partial": p, "wrong": w, "missing": m,
                "precision": round(prec, 4) if prec is not None else None,
                "recall": round(rec, 4) if rec is not None else None,
                "f1": round(f1, 4) if f1 is not None else None}

    sections = {s: prf(by[s]["correct"], by[s]["partial"], by[s]["wrong"], miss_by[s]) for s in REVIEW_SECTIONS}
    tot = prf(sum(v["correct"] for v in by.values()), sum(v["partial"] for v in by.values()),
              sum(v["wrong"] for v in by.values()), len(missing))
    reviewed_total = tot["reviewed"]
    complete = bool(review.get("complete"))
    if not complete:
        # Recall needs the full list of what was missed: only a finished review has it.
        for d in [tot, *sections.values()]:
            d["recall"] = d["f1"] = None
    total_items = sum(len((result or {}).get(s if s != "governance" else "governance_matrix") or []) for s in REVIEW_SECTIONS) if result else None
    # Recall against the historian's independent reference, once every reference item is marked.
    found = review.get("reference_found") or {}
    ref_total = int(review.get("reference_total") or 0)
    ref_recall = None
    if ref_total and len(found) >= ref_total:
        ref_recall = round(sum(1 if v == "yes" else 0.5 if v == "partial" else 0 for v in found.values()) / len(found), 4)
        tot["recall"] = ref_recall
        p = tot["precision"]
        tot["f1"] = round(2 * p * ref_recall / (p + ref_recall), 4) if p is not None and (p + ref_recall) else (0.0 if p is not None else None)
    ratings = review.get("ratings") or {}
    return {
        "recall_source": "reference" if ref_recall is not None else ("missed_items" if complete else None),
        "reference_items": ref_total,
        **{k: tot[k] for k in ("reviewed", "correct", "partial", "wrong", "missing", "precision", "recall", "f1")},
        "sections": sections,
        "complete": complete,
        "chronology_accuracy": round(events_date_ok / events_reviewed, 4) if events_reviewed else None,
        "hallucination_rate": round(errors.get("not_in_document", 0) / reviewed_total, 4) if reviewed_total else None,
        "errors": errors,
        "ratings": ratings,
        "rating_mean": round(sum(ratings.values()) / len(ratings), 2) if ratings else None,
        "coverage": round(reviewed_total / total_items, 4) if total_items else None,
    }


def combine_human(metric_list: list[dict]) -> dict | None:
    """Average several reviewers' numbers for one run (empty reviews are skipped)."""
    metric_list = [m for m in metric_list if (m.get("reviewed") or 0) > 0 or m.get("ratings")]
    if not metric_list:
        return None
    keys = ("precision", "recall", "f1", "chronology_accuracy", "hallucination_rate", "rating_mean", "coverage")
    out = {"reviewers": len(metric_list)}
    for k in keys:
        vals = [m[k] for m in metric_list if m.get(k) is not None]
        out[k] = round(sum(vals) / len(vals), 4) if vals else None
    ratings = {}
    for rk in RATING_KEYS:
        vals = [m["ratings"][rk] for m in metric_list if (m.get("ratings") or {}).get(rk)]
        ratings[rk] = round(sum(vals) / len(vals), 2) if vals else None
    out["ratings"] = ratings
    out["reviewed"] = sum(m.get("reviewed") or 0 for m in metric_list)
    out["missing"] = sum(m.get("missing") or 0 for m in metric_list)
    errors: dict[str, int] = {}
    for m in metric_list:
        for e, n in (m.get("errors") or {}).items():
            errors[e] = errors.get(e, 0) + n
    out["errors"] = errors
    return out


def blind_label(job_id: str, document_id: str) -> str:
    """Stable neutral name for a run in blind review ("Output 3F"), same for every reviewer."""
    h = hashlib.sha1(f"{document_id}/{job_id}".encode()).hexdigest()
    return f"Output {h[:2].upper()}"


def json_dumps(obj) -> bytes:
    return json.dumps(obj, default=str).encode()
