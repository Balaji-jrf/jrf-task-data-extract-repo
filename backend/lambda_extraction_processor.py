"""
lambda_extraction_processor.py — jrf-task-extraction-processor

Routes:
  POST /api/extraction/process   → start an extraction job (async worker, resumable)
  GET  /api/extraction/models    → list available models
  GET  /api/extraction/documents → list OCR documents (optional ?tag= filter)
  POST /api/extraction/chat      → research Q&A over all pages of 1-4 documents
                                   (text and tables), plus extracted evidence if any

Worker: the HTTP call stores a queued job and invokes this function again with
InvocationType=Event. The worker reads the OCR JSON straight from S3, chunks it
(extraction_chunker), extracts chunks in parallel, and — if the Lambda is close
to its time limit — saves progress to S3 and re-invokes itself to continue.
A retried or stale invocation (lower `segment` than the job's) exits.

Environment variables:
  JOBS_TABLE        = jrf-task-extraction-Jobs
  RESULTS_TABLE     = jrf-task-extraction-Results
  DOCUMENTS_TABLE   = jrf-task-ocr-DocumentOCR        (direct OCR read)
  TAXONOMY_TABLE    = jrf-task-data-EntityTaxonomy    (themes)
  S3_BUCKET         = jrf-task-ocr-931092012939-ap-southeast-2
  OCR_API_BASE_URL  = https://o0dqnexpsg.execute-api.ap-southeast-2.amazonaws.com/prod  (fallback)
  MAX_CHUNK_CHARS, EXTRACTION_MAX_CONCURRENCY, CHUNK_MAX_TOKENS, MIN_EVIDENCE_CONFIDENCE
  ALLOWED_ORIGIN    = *
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import time
import urllib.request
import uuid
from collections import Counter
from datetime import datetime, timezone
from decimal import Decimal

import boto3
from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError

from extraction_chunker import CHUNKER_VERSION, build_pages, chunk_ocr, normalise_for_match
from extraction_models import DEFAULT_MODEL_ID, get_model, list_models
from extraction_pipeline import assemble_result, converse, extract_chunks, parse_json
from extraction_themes import load_themes
import extraction_evaluation as ev

LOGGER = logging.getLogger(__name__)
LOGGER.setLevel(logging.INFO)

AWS_REGION         = os.environ.get("AWS_REGION", "ap-southeast-2")
JOBS_TABLE_NAME    = os.environ.get("JOBS_TABLE", "jrf-task-extraction-Jobs")
RESULTS_TABLE_NAME = os.environ.get("RESULTS_TABLE", "jrf-task-extraction-Results")
DOCUMENTS_TABLE    = os.environ.get("DOCUMENTS_TABLE", "jrf-task-ocr-DocumentOCR")
S3_BUCKET          = os.environ.get("S3_BUCKET", "jrf-task-ocr-931092012939-ap-southeast-2")
OCR_API_BASE       = os.environ.get("OCR_API_BASE_URL",
                                    "https://o0dqnexpsg.execute-api.ap-southeast-2.amazonaws.com/prod")
ALLOWED_ORIGIN     = os.environ.get("ALLOWED_ORIGIN", "*")
SAFETY_MS          = int(os.environ.get("WORKER_SAFETY_SECONDS", "330")) * 1000  # a 16K-token answer can take ~5 min
MAX_SEGMENTS       = int(os.environ.get("WORKER_MAX_SEGMENTS", "12"))
STATE_PREFIX       = "jrf-task/extractions/_state"

dynamo        = boto3.resource("dynamodb", region_name=AWS_REGION)
jobs_table    = dynamo.Table(JOBS_TABLE_NAME)
results_table = dynamo.Table(RESULTS_TABLE_NAME)
docs_table    = dynamo.Table(DOCUMENTS_TABLE)
s3            = boto3.client("s3", region_name=AWS_REGION)
lambda_client = boto3.client("lambda", region_name=AWS_REGION)


def _cors(methods="GET,POST,OPTIONS"):
    return {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": methods,
        "Access-Control-Allow-Headers": "content-type,authorization",
    }


def _resp(status: int, body: dict) -> dict:
    return {"statusCode": status, "headers": _cors(), "body": json.dumps(body, default=str)}


def _ddb_safe(v):
    if isinstance(v, float):
        return Decimal(str(v)) if math.isfinite(v) else None
    if isinstance(v, list):
        return [_ddb_safe(i) for i in v]
    if isinstance(v, dict):
        return {k: _ddb_safe(x) for k, x in v.items()}
    return v


def _parse_body(event):
    body = event.get("body") or "{}"
    if event.get("isBase64Encoded"):
        import base64
        body = base64.b64decode(body).decode()
    return json.loads(body) if isinstance(body, str) else body


def _auth_token(event) -> str | None:
    headers = event.get("headers") or {}
    auth = next((v for k, v in headers.items() if k.lower() == "authorization"), "")
    token = auth.replace("Bearer ", "").strip()
    return token or None


# ── OCR + document metadata ──────────────────────────────────────────────────

def _fetch_ocr(document_id: str, auth_token: str | None = None) -> dict:
    """Read the OCR JSON straight from S3 via the DocumentOCR row; fall back to the public API."""
    try:
        item = docs_table.get_item(Key={"document_id": document_id}).get("Item")
        if item and item.get("ocr_s3_key"):
            obj = s3.get_object(Bucket=item.get("s3_bucket") or S3_BUCKET, Key=item["ocr_s3_key"])
            ocr = json.loads(obj["Body"].read())
            for k in ("doc_name", "doc_tag", "filename", "total_pages"):
                if item.get(k) and not ocr.get(k):
                    ocr[k] = item[k]
            return ocr
        if item and item.get("status") != "completed":
            raise ValueError(f"Document {document_id} OCR not ready (status={item.get('status')})")
    except ClientError as exc:
        LOGGER.warning("Direct OCR read failed for %s (%s); using the API", document_id,
                       exc.response.get("Error", {}).get("Code"))
    headers = {"Accept": "application/json"}
    if auth_token:
        headers["Authorization"] = f"Bearer {auth_token}"
    req = urllib.request.Request(f"{OCR_API_BASE}/document/{document_id}", headers=headers)
    with urllib.request.urlopen(req, timeout=30) as r:
        meta = json.loads(r.read())
    ocr_url = meta.get("ocr_presigned_url")
    if not ocr_url:
        raise ValueError(f"Document {document_id} OCR not ready (status={meta.get('status')})")
    with urllib.request.urlopen(urllib.request.Request(ocr_url), timeout=60) as r2:
        ocr = json.loads(r2.read())
    for k in ("doc_name", "doc_tag", "filename"):
        if meta.get(k) and not ocr.get(k):
            ocr[k] = meta[k]
    return ocr


def _fetch_documents(auth_token: str | None) -> list[dict]:
    headers = {"Accept": "application/json"}
    if auth_token:
        headers["Authorization"] = f"Bearer {auth_token}"
    req = urllib.request.Request(f"{OCR_API_BASE}/documents", headers=headers)
    with urllib.request.urlopen(req, timeout=15) as r:
        data = json.loads(r.read())
    return data.get("documents", [])


def _s3_json(key: str):
    try:
        return json.loads(s3.get_object(Bucket=S3_BUCKET, Key=key)["Body"].read())
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in ("NoSuchKey", "404", "AccessDenied"):
            return None
        raise


def _put_json(key: str, value) -> None:
    s3.put_object(Bucket=S3_BUCKET, Key=key, Body=json.dumps(value, default=str), ContentType="application/json")


def _pages_key(document_id: str) -> str:
    return f"jrf-task/extractions/{document_id}/pages-{CHUNKER_VERSION}.json"


def _load_pages(document_id: str, auth_token: str | None = None, ocr: dict | None = None) -> dict:
    """Per-page text (with tables) used by Q&A; built once from the OCR and cached in S3."""
    cached = None if ocr else _s3_json(_pages_key(document_id))
    if cached:
        return cached
    ocr = ocr or _fetch_ocr(document_id, auth_token)
    data = {"document_id": document_id, "doc_name": ocr.get("doc_name") or ocr.get("filename") or document_id,
            "total_pages": ocr.get("total_pages"), "pages": build_pages(ocr)}
    try:
        _put_json(_pages_key(document_id), data)
    except ClientError:
        LOGGER.warning("Could not cache page index for %s", document_id)
    return data


def _save_result_to_s3(job_id: str, document_id: str, model_id: str, result: dict) -> str:
    key = (f"jrf-task/extractions/{document_id}/"
           f"{model_id.replace(':', '_').replace('.', '-')}/{job_id}.json")
    _put_json(key, result)
    return key


def _update_job(job_id: str, **kwargs):
    expr_parts, attr_vals = [], {}
    for k, v in kwargs.items():
        expr_parts.append(f"#{k} = :{k}")
        attr_vals[f":{k}"] = _ddb_safe(v)
    jobs_table.update_item(
        Key={"job_id": job_id},
        UpdateExpression="SET " + ", ".join(expr_parts),
        ExpressionAttributeNames={f"#{k}": k for k in kwargs},
        ExpressionAttributeValues=attr_vals,
    )


# ── Async worker (resumable) ─────────────────────────────────────────────────

def _remaining_ms(context) -> int:
    try:
        return int(context.get_remaining_time_in_millis())
    except Exception:
        return 15 * 60 * 1000


def _continue(job_id: str, payload: dict, segment: int) -> None:
    lambda_client.invoke(
        FunctionName=os.environ["AWS_LAMBDA_FUNCTION_NAME"],
        InvocationType="Event",
        Payload=json.dumps({**payload, "segment": segment}).encode(),
    )


def _run_worker(event: dict, context=None) -> None:
    job_id, document_id, model_id = event["job_id"], event["document_id"], event["model_id"]
    segment = int(event.get("segment") or 0)
    job = jobs_table.get_item(Key={"job_id": job_id}).get("Item") or {}
    if job.get("status") in ("completed", "failed"):
        LOGGER.info("job=%s already %s; nothing to do", job_id, job.get("status"))
        return
    if int(job.get("segment") or 0) > segment:
        LOGGER.info("job=%s stale invocation (segment %s < %s); exiting", job_id, segment, job.get("segment"))
        return

    deadline_ms = _remaining_ms(context) - SAFETY_MS
    started_clock = time.time()
    state_key = f"{STATE_PREFIX}/{job_id}.json"
    try:
        now = datetime.now(timezone.utc).isoformat()
        _update_job(job_id, status="running", segment=segment, stage="reading OCR", heartbeat_at=now,
                    **({"started_at": now} if segment == 0 else {}))
        ocr = _fetch_ocr(document_id, event.get("auth_token"))
        chunks = list(chunk_ocr(ocr, document_id))
        if not chunks:
            raise ValueError("The OCR output has no text to extract from.")

        state = _s3_json(state_key) if segment else None
        if state:
            themes, theme_source, done = state["themes"], state["theme_source"], state["done"]
            started_at = state.get("started_at", started_clock)
        else:
            themes, theme_source = load_themes()
            done, started_at = {}, started_clock
            _update_job(job_id, chunks_total=len(chunks), chunks_done=0, theme_source=theme_source,
                        theme_count=len(themes), chunker=CHUNKER_VERSION)

        last_beat = [0.0]

        def progress(n_done, n_total):
            if time.time() - last_beat[0] > 8 or n_done == n_total:
                last_beat[0] = time.time()
                _update_job(job_id, chunks_done=n_done, chunks_total=n_total,
                            stage=f"extracting {n_done}/{n_total}", heartbeat_at=datetime.now(timezone.utc).isoformat())

        _update_job(job_id, stage=f"extracting {len(done)}/{len(chunks)}")
        t0 = time.time()
        extract_chunks(chunks, model_id, themes, done,
                       should_stop=lambda: (time.time() - t0) * 1000 > deadline_ms,
                       on_progress=progress)

        if len(done) < len(chunks):
            if segment + 1 >= MAX_SEGMENTS:
                raise RuntimeError(f"Stopped after {MAX_SEGMENTS} segments with {len(done)}/{len(chunks)} chunks done.")
            _put_json(state_key, {"themes": themes, "theme_source": theme_source, "done": done, "started_at": started_at})
            _update_job(job_id, segment=segment + 1, stage=f"continuing ({len(done)}/{len(chunks)} chunks)")
            _continue(job_id, {k: v for k, v in event.items() if k != "segment"}, segment + 1)
            LOGGER.info("job=%s segment %d saved %d/%d chunks; continuing", job_id, segment, len(done), len(chunks))
            return

        _update_job(job_id, stage="summarising")
        result = assemble_result(chunks, done, model_id, themes, theme_source, started_at)
        result.update({
            "document_id": document_id, "job_id": job_id,
            "ocr_filename": ocr.get("filename", ""),
            "doc_name": ocr.get("doc_name", "") or ocr.get("filename", ""),
            "doc_tag": ocr.get("doc_tag", ""),
            "total_pages": ocr.get("total_pages", 0),
            "segments": segment + 1,
            "completed_at": datetime.now(timezone.utc).isoformat(),
        })
        s3_key = _save_result_to_s3(job_id, document_id, model_id, result)
        try:
            _load_pages(document_id, ocr=ocr)  # warm the Q&A page index
        except Exception:
            LOGGER.warning("Page index not cached for %s", document_id)

        quality = result.get("quality") or {}
        counts = {
            "theme_count": len(result["themes"]),
            "themes_found": sum(1 for t in result["themes"] if t["status"] not in ("NOT_FOUND", "UNCERTAIN")),
            "evidence_count": len(result["evidence"]),
            "entity_count": len(result["entities"]),
            "relationship_count": len(result["relationships"]),
            "event_count": len(result["events"]),
            "governance_count": len(result["governance_matrix"]),
            "table_evidence_count": sum(1 for e in result["evidence"] if e.get("source_type") == "table"),
        }
        results_table.put_item(Item=_ddb_safe({
            "document_id": document_id, "job_id": job_id, "model_id": model_id, "s3_key": s3_key,
            "doc_name": result["doc_name"], "doc_tag": result["doc_tag"],
            "completed_at": result["completed_at"], "started_at": job.get("started_at"),
            "duration_seconds": result.get("duration_seconds"),
            "chunk_count": len(chunks), "chunker": CHUNKER_VERSION, "theme_source": theme_source,
            "input_tokens": result["usage"].get("input_tokens", 0),
            "output_tokens": result["usage"].get("output_tokens", 0),
            "total_pages": result["total_pages"], **counts,
            "run_status": "ok" if quality.get("reliable", True) else "unreliable",
            "chunks_failed": quality.get("chunks_failed", 0),
            "chunks_recovered": quality.get("chunks_recovered", 0),
        }))
        if quality.get("reliable", True):
            _update_job(job_id, status="completed", stage="done", completed_at=result["completed_at"], s3_key=s3_key,
                        chunks_done=len(chunks), duration_seconds=result.get("duration_seconds"), **counts)
        else:
            # Most of the model's answers could not be read: say so instead of showing an empty "success".
            detail = (f"{get_model(model_id)['label']} returned unusable answers on {quality['chunks_failed']} of "
                      f"{quality['chunks']} chunks, so this run is not a fair measure of the model.")
            _update_job(job_id, status="failed", stage="failed", error=detail, completed_at=result["completed_at"],
                        s3_key=s3_key, chunks_done=len(chunks), **counts)
        try:
            s3.delete_object(Bucket=S3_BUCKET, Key=state_key)
        except ClientError:
            pass
        LOGGER.info("job=%s completed in %s segment(s)", job_id, segment + 1)

    except ClientError as exc:
        LOGGER.exception("job=%s failed", job_id)
        err = exc.response.get("Error", {})
        message = err.get("Message", "")
        if "INVALID_PAYMENT_INSTRUMENT" in message:
            detail = "AWS Marketplace payment validation is blocking this Bedrock model."
        elif err.get("Code") in ("ThrottlingException", "TooManyRequestsException"):
            detail = (f"Bedrock kept rate-limiting {get_model(model_id)['label']} (ThrottlingException), even after "
                      "slowing down. Run fewer documents at once, or try again in a few minutes.")
        else:
            detail = f"{err.get('Code', 'AWS error')}: {message}"
        _update_job(job_id, status="failed", stage="failed", error=detail[:500])
    except Exception as exc:
        LOGGER.exception("job=%s failed", job_id)
        _update_job(job_id, status="failed", stage="failed", error=str(exc)[:500])


def _run_async(job_id: str, document_id: str, model_id: str, auth_token: str | None = None):
    """Backwards-compatible entry point (single invocation, no context)."""
    _run_worker({"job_id": job_id, "document_id": document_id, "model_id": model_id, "auth_token": auth_token})


# ── Research Q&A over every page of the selected documents ──────────────────

STOPWORDS = set("""a an the of in on at to for from by with and or but is are was were be been being it its this that these those
what which who whom whose when where why how did does do done has have had can could should would may might will shall
there their they them he she his her we our you your i me my not no yes as than then so such into about over under
between during after before also any all each other more most some many much very only own same just""".split())


def _tokens(text: str) -> list[str]:
    return [w for w in re.findall(r"[a-z0-9]+", normalise_for_match(text)) if len(w) > 2 and w not in STOPWORDS]


def _bm25_rank(query_terms: list[str], passages: list[dict], k1: float = 1.4, b: float = 0.75) -> list[tuple[float, dict]]:
    if not passages or not query_terms:
        return []
    docs = [Counter(_tokens(p["text"])) for p in passages]
    lengths = [sum(d.values()) or 1 for d in docs]
    avg = sum(lengths) / len(lengths)
    n = len(docs)
    df = Counter(t for d in docs for t in set(d) if t in set(query_terms))
    scored = []
    for p, d, ln in zip(passages, docs, lengths):
        score = 0.0
        for t in set(query_terms):
            if t not in d:
                continue
            idf = math.log(1 + (n - df[t] + 0.5) / (df[t] + 0.5))
            score += idf * d[t] * (k1 + 1) / (d[t] + k1 * (1 - b + b * ln / avg))
        if score > 0:
            scored.append((score, p))
    return sorted(scored, key=lambda x: -x[0])


CHAT_SYSTEM = """You are a historical research assistant for the BREATHE project.
Answer the researcher's question using ONLY the numbered sources: OCR pages (text and tables) from the selected
documents and evidence already extracted from them. Cite sources inline as [S3], [S7].
Use tables for figures and name the table id when you use one. Compare documents when more than one is given.
If the sources do not answer the question, say so plainly. Never invent facts, figures, names or dates.
Return ONLY a JSON object:
{
  "answer": "clear answer in short paragraphs with inline [S#] citations",
  "key_facts": ["short fact with [S#]"],
  "citations": [{"source": "S3", "quotation": "exact words copied from that source that support the answer"}],
  "entities_mentioned": ["name"],
  "confidence": "high|medium|low|insufficient_evidence"
}"""

CHAT_CONTEXT_CHARS = int(os.environ.get("CHAT_CONTEXT_CHARS", "42000"))


def _load_result_from_s3(document_id: str, job_id: str | None) -> dict | None:
    from boto3.dynamodb.conditions import Key
    if job_id:
        items = results_table.query(
            KeyConditionExpression=Key("document_id").eq(document_id) & Key("job_id").eq(job_id)
        ).get("Items", [])
    else:
        items = results_table.query(KeyConditionExpression=Key("document_id").eq(document_id)).get("Items", [])
        items.sort(key=lambda x: x.get("completed_at", ""), reverse=True)
    if not items or not items[0].get("s3_key"):
        return None
    return _s3_json(items[0]["s3_key"])


def _chat(question: str, docs: list[dict], model_id: str) -> dict:
    """docs: [{document_id, doc_name, pages: [...], result: dict|None}]"""
    terms = _tokens(question)
    # Expand the query with theme keywords whose theme name matches the question.
    for d in docs:
        for t in (d.get("result") or {}).get("theme_catalogue", []):
            if set(_tokens(t.get("theme_name", ""))) & set(terms):
                terms += [w for k in t.get("keywords", []) for w in _tokens(k)]

    sources, budget = [], CHAT_CONTEXT_CHARS
    per_doc_budget = budget // max(1, len(docs))
    for d in docs:
        passages = [{**p, "document_id": d["document_id"], "doc_name": d["doc_name"]} for p in d["pages"]]
        ranked = _bm25_rank(terms, passages)
        picked = [p for _, p in ranked[:14]] or passages[:3]
        used = 0
        for p in picked:
            text = p["text"][:6000]
            if used + len(text) > per_doc_budget and used:
                break
            used += len(text)
            sources.append({"kind": "page", "document_id": d["document_id"], "doc_name": d["doc_name"],
                            "page": p["page"], "printed": p.get("printed"), "text": text,
                            "tables": [t["ref"] for t in p.get("tables", [])]})
        ev = (d.get("result") or {}).get("evidence") or []
        ev_ranked = _bm25_rank(terms, [{**e, "text": f"{e.get('statement', '')} {e.get('quotation', '')}"} for e in ev])
        for _, e in ev_ranked[:8]:
            sources.append({"kind": "evidence", "document_id": d["document_id"], "doc_name": d["doc_name"],
                            "page": e.get("page"), "evidence_id": e.get("evidence_id"), "theme_id": e.get("theme_id"),
                            "text": f"{e.get('statement', '')}\nQuote: \"{e.get('quotation', '')}\"",
                            "quotation": e.get("quotation", "")})

    for i, s in enumerate(sources, start=1):
        s["source_id"] = f"S{i}"
    context = "\n\n".join(
        f"[{s['source_id']}] {s['doc_name']} — page {s['page']}"
        + (f" (printed p. {s['printed']})" if s.get("printed") else "")
        + (f" — extracted evidence {s['evidence_id']} ({s['theme_id']})" if s["kind"] == "evidence" else "")
        + f"\n{s['text']}"
        for s in sources)
    raw, usage = converse(model_id, CHAT_SYSTEM, f"QUESTION: {question}\n\nSOURCES:\n{context}", max_tokens=2500)
    obj = parse_json(raw, None)
    if not isinstance(obj, dict):
        obj = {"answer": raw, "key_facts": [], "citations": [], "entities_mentioned": [], "confidence": "low"}

    by_id = {s["source_id"]: s for s in sources}
    cited_ids = list(dict.fromkeys(re.findall(r"\[(S\d+)\]", obj.get("answer", "") + " " + " ".join(map(str, obj.get("key_facts") or [])))))
    quotes = {}
    for c in obj.get("citations") or []:
        if isinstance(c, dict) and c.get("source") in by_id:
            quotes.setdefault(c["source"], c.get("quotation") or "")
            if c["source"] not in cited_ids:
                cited_ids.append(c["source"])
    citations = []
    for sid in cited_ids:
        src = by_id.get(sid)
        if not src:
            continue
        q = " ".join(str(quotes.get(sid) or src.get("quotation") or "").split())
        verified = bool(q) and normalise_for_match(q) in normalise_for_match(src["text"])
        citations.append({
            "source_id": sid, "kind": src["kind"], "document_id": src["document_id"], "document_name": src["doc_name"],
            "page": src["page"], "printed_page": src.get("printed"), "evidence_id": src.get("evidence_id"),
            "theme_id": src.get("theme_id"), "tables": src.get("tables", []),
            "quotation": q if verified else "", "quotation_verified": verified,
        })
    obj["citations"] = citations
    obj["cited_evidence_ids"] = [f"{c['document_id']}:{c['evidence_id']}" for c in citations if c.get("evidence_id")]
    obj["sources_considered"] = {"pages": sum(1 for s in sources if s["kind"] == "page"),
                                 "evidence": sum(1 for s in sources if s["kind"] == "evidence")}
    obj["usage"] = usage
    return obj


# ── Lambda handler ────────────────────────────────────────────────────────────


# ── Evaluation ───────────────────────────────────────────────────────────────

from concurrent.futures import ThreadPoolExecutor  # noqa: E402


def _all_results(document_id: str | None = None) -> list[dict]:
    items, kwargs = [], {}
    while True:
        if document_id:
            resp = results_table.query(KeyConditionExpression=Key("document_id").eq(document_id), **kwargs)
        else:
            resp = results_table.scan(**kwargs)
        items.extend(resp.get("Items", []))
        if "LastEvaluatedKey" not in resp:
            break
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]
    return sorted(items, key=lambda x: str(x.get("completed_at") or ""), reverse=True)


def _plain(v):
    """DynamoDB Decimals to int/float."""
    if isinstance(v, Decimal):
        return int(v) if v == v.to_integral_value() else float(v)
    if isinstance(v, dict):
        return {k: _plain(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_plain(x) for x in v]
    return v


def _list_keys(prefix: str) -> list[str]:
    keys, token = [], None
    while True:
        kw = {"Bucket": S3_BUCKET, "Prefix": prefix}
        if token:
            kw["ContinuationToken"] = token
        resp = s3.list_objects_v2(**kw)
        keys += [o["Key"] for o in resp.get("Contents", [])]
        token = resp.get("NextContinuationToken")
        if not token:
            return keys


def _run_metrics_cached(summary: dict) -> dict | None:
    """Metrics for one run, computed once from its result JSON and cached in S3."""
    job_id = summary.get("job_id")
    key = f"{ev.EVAL_PREFIX}/metrics/{job_id}.json"
    cached = _s3_json(key)
    if cached and cached.get("version") == ev.METRICS_VERSION:
        return cached
    if not summary.get("s3_key"):
        return None
    result = _s3_json(summary["s3_key"])
    if not result:
        return None
    metrics = ev.run_metrics(result, summary)
    sig = ev.run_signature(result)
    metrics["_signature"] = {k: sorted([list(x) if isinstance(x, tuple) else x for x in v], key=str) for k, v in sig.items()}
    try:
        _put_json(key, metrics)
    except Exception:  # noqa: BLE001
        LOGGER.warning("Could not cache metrics for %s", job_id)
    return metrics


def _signature_sets(metrics: dict) -> dict:
    sig = metrics.get("_signature") or {}
    return {k: {tuple(x) if isinstance(x, list) else x for x in sig.get(k, [])} for k in ("evidence", "entities", "events")}


def _human_for(document_id: str, job_id: str, review_keys: list[str] | None = None) -> list[dict]:
    prefix = f"{ev.EVAL_PREFIX}/reviews/{document_id}/{job_id}/"
    keys = [k for k in (review_keys if review_keys is not None else _list_keys(prefix)) if k.startswith(prefix)]
    out = []
    for k in keys:
        r = _s3_json(k)
        if r and r.get("metrics"):
            out.append({**r["metrics"], "reviewer": r.get("reviewer"), "updated_at": r.get("updated_at")})
    return out


def _evaluation_table(document_id: str | None = None) -> dict:
    summaries = [_plain(x) for x in _all_results(document_id)]
    with ThreadPoolExecutor(max_workers=8) as pool:
        metrics = list(pool.map(_run_metrics_cached, summaries))
    judge_keys = set(_list_keys(f"{ev.EVAL_PREFIX}/judge/"))
    review_prefix = f"{ev.EVAL_PREFIX}/reviews/" + (f"{document_id}/" if document_id else "")
    review_keys = _list_keys(review_prefix)

    runs = []
    for summary, m in zip(summaries, metrics):
        if not m:
            continue
        job_id, doc_id = summary["job_id"], summary["document_id"]
        jk = f"{ev.EVAL_PREFIX}/judge/{job_id}.json"
        judge = _s3_json(jk) if jk in judge_keys else None
        humans = _human_for(doc_id, job_id, review_keys)
        runs.append({
            **{k: v for k, v in m.items() if not k.startswith("_")},
            "job_id": job_id, "document_id": doc_id, "doc_name": summary.get("doc_name") or m.get("doc_name"),
            "run_status": "unreliable" if summary.get("run_status") == "unreliable" else m.get("run_status", "unknown"),
            "blind_label": ev.blind_label(job_id, doc_id),
            "judge": {k: v for k, v in (judge or {}).items() if k != "items"} or None,
            "human": ev.combine_human(humans),
            "reviewers": [h.get("reviewer") for h in humans],
        })

    # Consistency: repeated runs of one model on one document, same theme set.
    def group_key(m):
        return f"{m.get('document_id')}|{m.get('model_id')}|{m.get('theme_source')}|{m.get('theme_count')}"
    groups: dict[str, list] = {}
    for m in metrics:
        if m and m.get("run_status") == "ok":
            groups.setdefault(group_key(m), []).append(m)
    cons = {k: ev.consistency([_signature_sets(x) for x in ms]) for k, ms in groups.items()}
    for r in runs:
        r["consistency"] = cons.get(group_key(r)) if r.get("run_status") == "ok" else None
    return {"document_id": document_id, "runs": runs, "count": len(runs),
            "models": [{"model_id": k, "label": v.get("label"), "price_in": v.get("price_in"),
                        "price_out": v.get("price_out")} for k, v in ev.MODEL_REGISTRY.items()]}


def _run_judge(event: dict) -> None:
    document_id, job_id = event["document_id"], event["job_id"]
    key = f"{ev.EVAL_PREFIX}/judge/{job_id}.json"
    try:
        result = _load_result_from_s3(document_id, job_id)
        if not result:
            raise ValueError("result not found")
        out = ev.judge_run(result, job_id, event.get("judge_model") or None)
        out["status"] = "done"
        out["document_id"] = document_id
        _put_json(key, out)
    except Exception as exc:  # noqa: BLE001
        LOGGER.exception("Judge failed for %s", job_id)
        _put_json(key, {"job_id": job_id, "document_id": document_id, "status": "failed",
                        "error": str(exc)[:300], "judged_at": ev._now()})


def _signed_in_user(token: str | None) -> str | None:
    """Username for a BREATHE token, checked with the main app's GET /auth/me."""
    if not token:
        return None
    req = urllib.request.Request(f"{OCR_API_BASE}/auth/me", headers={"Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return (json.loads(resp.read()).get("username") or "").strip() or None
    except Exception:  # noqa: BLE001  (401, network)
        return None


def _mark_ai_seen(document_id: str, reviewer: str) -> dict:
    """Record the first time this reviewer saw AI output for the document. Reference
    items added or edited after it don't count toward recall."""
    key = f"{ev.EVAL_PREFIX}/references/{document_id}/{reviewer}.json"
    reference = _s3_json(key) or {"items": [], "pages_done": [], "reviewer": reviewer, "document_id": document_id}
    if not reference.get("first_review_at"):
        reference["first_review_at"] = ev._now()
        _put_json(key, reference)
    return reference


def _evaluation_route(method: str, raw_path: str, event: dict):
    """/api/extraction/evaluation[...] routes. Returns a response, or None when the path is not one of them."""
    path = raw_path.rstrip("/")
    if not re.search(r"/api/extraction/evaluation(/|$)", path):
        return None
    parts = [p for p in path.split("/api/extraction/evaluation", 1)[1].split("/") if p]
    try:
        if method == "GET" and not parts:
            return _resp(200, _evaluation_table())
        if method == "GET" and len(parts) == 1:
            return _resp(200, _evaluation_table(parts[0]))
        if method == "GET" and len(parts) == 2 and parts[1] == "pages":
            # OCR text per page, so the PDF viewer can search scanned (image-only) PDFs.
            data = _load_pages(parts[0], _auth_token(event))
            return _resp(200, {"document_id": parts[0], "total_pages": data.get("total_pages"),
                               "pages": [{"page": p.get("page"), "printed": p.get("printed"), "text": p.get("text", "")}
                                         for p in data.get("pages", [])]})
        if len(parts) == 3 and parts[2] == "judge":
            document_id, job_id = parts[0], parts[1]
            key = f"{ev.EVAL_PREFIX}/judge/{job_id}.json"
            if method == "GET":
                return _resp(200, {"judge": _s3_json(key)})
            if method == "POST":
                if not _signed_in_user(_auth_token(event)):
                    return _resp(401, {"detail": "Sign in to the BREATHE app to run the AI check."})
                body = _parse_body(event) or {}
                judge_model = (body.get("judge_model") or "").strip() or None
                if judge_model:
                    get_model(judge_model)
                _put_json(key, {"job_id": job_id, "document_id": document_id, "status": "running", "judged_at": ev._now()})
                lambda_client.invoke(FunctionName=os.environ["AWS_LAMBDA_FUNCTION_NAME"], InvocationType="Event",
                                     Payload=json.dumps({"eval_judge": True, "document_id": document_id,
                                                         "job_id": job_id, "judge_model": judge_model}).encode())
                return _resp(202, {"judge": {"status": "running", "job_id": job_id}})
        if len(parts) == 2 and parts[1] == "reference":
            document_id = parts[0]
            account = _signed_in_user(_auth_token(event))
            if not account:
                return _resp(401, {"detail": "Sign in to the BREATHE app to use the reference."})
            reviewer = ev.clean_reviewer(account)
            key = f"{ev.EVAL_PREFIX}/references/{document_id}/{reviewer}.json"
            if method == "GET":
                return _resp(200, {"reference": _s3_json(key), "reviewer": reviewer})
            if method == "POST":
                now = ev._now()
                ref = ev.stamp_reference(ev.clean_reference(_parse_body(event) or {}), _s3_json(key), now)
                ref.update({"reviewer": reviewer, "document_id": document_id, "updated_at": now})
                _put_json(key, ref)
                return _resp(200, {"reference": ref})
        if len(parts) == 3 and parts[2] == "reviews":
            document_id, job_id = parts[0], parts[1]
            prefix = f"{ev.EVAL_PREFIX}/reviews/{document_id}/{job_id}/"
            if method == "GET":
                account = _signed_in_user(_auth_token(event))
                reviewer = ev.clean_reviewer(account) if account else None
                if reviewer:
                    _mark_ai_seen(document_id, reviewer)  # opening a run shows its AI output
                reviews = [r for r in (_s3_json(k) for k in _list_keys(prefix)) if r]
                mine = next((r for r in reviews if reviewer and r.get("reviewer") == reviewer), None)
                return _resp(200, {"reviews": [{k: v for k, v in r.items() if k in ("reviewer", "updated_at", "metrics")}
                                               for r in reviews], "mine": mine, "reviewer": reviewer})
            if method == "POST":
                body = _parse_body(event) or {}
                account = _signed_in_user(_auth_token(event))
                if not account:
                    return _resp(401, {"detail": "Sign in to the BREATHE app to save a review."})
                reviewer = ev.clean_reviewer(account)
                result = _load_result_from_s3(document_id, job_id)
                if not result:
                    return _resp(404, {"detail": "Run not found"})
                review = ev.clean_review(body)
                reference = _mark_ai_seen(document_id, reviewer)
                blind_ids = set(ev.blind_reference_ids(reference))
                review["reference_found"] = {k: v for k, v in review["reference_found"].items() if k in blind_ids}
                review["reference_total"] = len(blind_ids)
                review.update({"reviewer": reviewer, "document_id": document_id, "job_id": job_id,
                               "model_id": result.get("model_id"), "updated_at": ev._now()})
                review["metrics"] = ev.human_metrics(review, result)
                _put_json(f"{prefix}{reviewer}.json", review)
                return _resp(200, {"review": review})
        return _resp(404, {"detail": "Not found"})
    except ValueError as exc:
        return _resp(400, {"detail": str(exc)})
    except Exception:
        LOGGER.exception("Evaluation request failed: %s %s", method, raw_path)
        return _resp(500, {"detail": "Evaluation request failed"})


def lambda_handler(event, context):
    # Async worker mode
    if event.get("async_worker"):
        _run_worker(event, context)
        return
    if event.get("eval_judge"):
        _run_judge(event)
        return

    method   = (event.get("requestContext") or {}).get("http", {}).get("method", "").upper()
    raw_path = event.get("rawPath", "")

    if method == "OPTIONS":
        return _resp(200, {})

    evaluation = _evaluation_route(method, raw_path, event)
    if evaluation is not None:
        return evaluation

    # GET /api/extraction/models
    if method == "GET" and raw_path.rstrip("/").endswith("/api/extraction/models"):
        return _resp(200, {"models": list_models()})

    # GET /api/extraction/documents  (with optional ?tag= filter)
    if method == "GET" and raw_path.rstrip("/").endswith("/api/extraction/documents"):
        try:
            token = _auth_token(event)
            docs = _fetch_documents(token)
            tag_filter = (event.get("queryStringParameters") or {}).get("tag", "").strip()
            if tag_filter == "__untagged__":
                docs = [d for d in docs if not (d.get("doc_tag") or "").strip()]
            elif tag_filter and tag_filter != "all":
                docs = [d for d in docs if (d.get("doc_tag") or "").strip() == tag_filter]
            # Only completed OCR docs
            docs = [d for d in docs if d.get("status") == "completed"]
            return _resp(200, {"documents": docs, "count": len(docs)})
        except Exception:
            LOGGER.exception("Failed to fetch documents")
            return _resp(500, {"detail": "Failed to fetch documents"})

    # POST /api/extraction/process
    if method == "POST" and raw_path.rstrip("/").endswith("/api/extraction/process"):
        try:
            body = _parse_body(event)
            document_id = (body.get("document_id") or "").strip()
            model_id    = (body.get("model_id") or DEFAULT_MODEL_ID).strip()
            if not document_id:
                return _resp(400, {"detail": "document_id is required"})
            try:
                get_model(model_id)
            except ValueError as e:
                return _resp(400, {"detail": str(e)})

            token  = _auth_token(event)
            job_id = str(uuid.uuid4())
            now    = datetime.now(timezone.utc).isoformat()
            jobs_table.put_item(Item={
                "job_id": job_id, "document_id": document_id, "model_id": model_id,
                "status": "queued", "created_at": now,
                "ttl": int(datetime.now(timezone.utc).timestamp()) + 86400 * 7,
            })
            lambda_client.invoke(
                FunctionName=os.environ["AWS_LAMBDA_FUNCTION_NAME"],
                InvocationType="Event",
                Payload=json.dumps({
                    "async_worker": True, "job_id": job_id,
                    "document_id": document_id, "model_id": model_id,
                    "auth_token": token,
                }).encode(),
            )
            return _resp(202, {"job_id": job_id, "status": "queued",
                               "document_id": document_id, "model_id": model_id})
        except Exception:
            LOGGER.exception("Process request failed")
            return _resp(500, {"detail": "Failed to start extraction job"})

    # POST /api/extraction/chat
    if method == "POST" and raw_path.rstrip("/").endswith("/api/extraction/chat"):
        try:
            body = _parse_body(event)
            question = (body.get("question") or "").strip()
            model_id = (body.get("model_id") or DEFAULT_MODEL_ID).strip()
            if not question:
                return _resp(400, {"detail": "question is required"})

            refs = body.get("documents")
            if refs is None:
                refs = [{
                    "document_id": body.get("document_id"),
                    "job_id": body.get("job_id"),
                }]
            if not isinstance(refs, list) or not refs:
                return _resp(400, {"detail": "documents must contain 1 to 4 document references"})
            if len(refs) > 4:
                return _resp(400, {"detail": "A research question can include at most 4 documents"})

            document_refs = []
            seen_document_ids = set()
            for ref in refs:
                if not isinstance(ref, dict):
                    return _resp(400, {"detail": "Each document reference must be an object"})
                document_id = str(ref.get("document_id") or "").strip()
                job_id = str(ref.get("job_id") or "").strip() or None
                if not document_id:
                    return _resp(400, {"detail": "Each document reference needs a document_id"})
                if document_id not in seen_document_ids:
                    document_refs.append({"document_id": document_id, "job_id": job_id})
                    seen_document_ids.add(document_id)
            if not document_refs:
                return _resp(400, {"detail": "At least one unique document is required"})

            try:
                get_model(model_id)
            except ValueError as e:
                return _resp(400, {"detail": str(e)})

            token = _auth_token(event)
            docs = []
            for ref in document_refs:
                try:
                    pages = _load_pages(ref["document_id"], token)
                except Exception:
                    LOGGER.exception("Could not load pages for %s", ref["document_id"])
                    return _resp(404, {"detail": f"OCR for document {ref['document_id']} is not available yet.",
                                       "document_id": ref["document_id"]})
                result = None
                try:
                    result = _load_result_from_s3(ref["document_id"], ref["job_id"])
                except Exception:
                    LOGGER.warning("No extraction result loaded for %s", ref["document_id"])
                docs.append({
                    "document_id": ref["document_id"],
                    "doc_name": (result or {}).get("doc_name") or pages.get("doc_name") or ref["document_id"],
                    "job_id": (result or {}).get("job_id"),
                    "pages": pages.get("pages", []),
                    "result": result,
                })

            try:
                answer = _chat(question, docs, model_id)
            except ClientError as exc:
                code = exc.response.get("Error", {}).get("Code", "BedrockError")
                message = exc.response.get("Error", {}).get("Message", "")
                LOGGER.exception("Bedrock chat invocation failed")
                if "INVALID_PAYMENT_INSTRUMENT" in message:
                    return _resp(503, {
                        "detail": "AWS Marketplace payment validation is blocking this Bedrock model. Update the account payment instrument."
                    })
                return _resp(502, {"detail": f"Bedrock model invocation failed ({code})."})
            return _resp(200, {
                               "document_id": document_refs[0]["document_id"],
                               "documents": [{
                                   "document_id": d["document_id"],
                                   "document_name": d["doc_name"],
                                   "job_id": d["job_id"],
                                   "pages_indexed": len(d["pages"]),
                               } for d in docs],
                               "question": question,
                               "model_id": model_id, **answer})
        except Exception:
            LOGGER.exception("Chat request failed")
            return _resp(500, {"detail": "Chat failed"})

    return _resp(404, {"detail": "Not found"})
