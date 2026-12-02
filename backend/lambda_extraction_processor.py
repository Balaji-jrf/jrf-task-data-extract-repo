"""
lambda_extraction_processor.py — jrf-task-extraction-processor

Routes:
  POST /api/extraction/process   → start extraction job (async)
  GET  /api/extraction/models    → list available models
  GET  /api/extraction/documents → list OCR documents with tag filter
  POST /api/extraction/chat      → chat against extracted evidence (replaces QA Lambda)

Environment variables:
  JOBS_TABLE       = jrf-task-extraction-Jobs
  RESULTS_TABLE    = jrf-task-extraction-Results
  S3_BUCKET        = jrf-task-ocr-931092012939-ap-southeast-2
  OCR_API_BASE_URL = https://o0dqnexpsg.execute-api.ap-southeast-2.amazonaws.com/prod
  ALLOWED_ORIGIN   = *
"""
from __future__ import annotations

import json
import logging
import os
import re
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import boto3
import urllib.request

from extraction_chunker import chunk_ocr
from extraction_models import DEFAULT_MODEL_ID, get_model, list_models
from extraction_pipeline import run_extraction_pipeline, _converse, RESEARCH_THEMES

LOGGER = logging.getLogger(__name__)
LOGGER.setLevel(logging.INFO)

AWS_REGION       = os.environ.get("AWS_REGION", "ap-southeast-2")
JOBS_TABLE_NAME  = os.environ.get("JOBS_TABLE", "jrf-task-extraction-Jobs")
RESULTS_TABLE_NAME = os.environ.get("RESULTS_TABLE", "jrf-task-extraction-Results")
S3_BUCKET        = os.environ.get("S3_BUCKET", "jrf-task-ocr-931092012939-ap-southeast-2")
OCR_API_BASE     = os.environ.get("OCR_API_BASE_URL",
                                   "https://o0dqnexpsg.execute-api.ap-southeast-2.amazonaws.com/prod")
ALLOWED_ORIGIN   = os.environ.get("ALLOWED_ORIGIN", "*")

dynamo        = boto3.resource("dynamodb", region_name=AWS_REGION)
jobs_table    = dynamo.Table(JOBS_TABLE_NAME)
results_table = dynamo.Table(RESULTS_TABLE_NAME)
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
        return Decimal(str(v))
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


def _fetch_ocr(document_id: str, auth_token: str | None) -> dict:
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
        return json.loads(r2.read())


def _fetch_documents(auth_token: str | None) -> list[dict]:
    headers = {"Accept": "application/json"}
    if auth_token:
        headers["Authorization"] = f"Bearer {auth_token}"
    req = urllib.request.Request(f"{OCR_API_BASE}/documents", headers=headers)
    with urllib.request.urlopen(req, timeout=15) as r:
        data = json.loads(r.read())
    return data.get("documents", [])


def _save_result_to_s3(job_id: str, document_id: str, model_id: str, result: dict) -> str:
    key = (f"jrf-task/extractions/{document_id}/"
           f"{model_id.replace(':', '_').replace('.', '-')}/{job_id}.json")
    s3.put_object(Bucket=S3_BUCKET, Key=key,
                  Body=json.dumps(result, default=str), ContentType="application/json")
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


def _run_async(job_id: str, document_id: str, model_id: str, auth_token: str | None):
    try:
        _update_job(job_id, status="running", started_at=datetime.now(timezone.utc).isoformat())
        ocr = _fetch_ocr(document_id, auth_token)
        chunks = list(chunk_ocr(ocr, document_id))
        LOGGER.info("job=%s doc=%s chunks=%d model=%s", job_id, document_id, len(chunks), model_id)

        result = run_extraction_pipeline(chunks, model_id)
        result["document_id"] = document_id
        result["job_id"] = job_id
        result["ocr_filename"] = ocr.get("filename", "")
        result["doc_name"] = ocr.get("doc_name", "") or ocr.get("filename", "")
        result["doc_tag"] = ocr.get("doc_tag", "")
        result["total_pages"] = ocr.get("total_pages", 0)
        result["completed_at"] = datetime.now(timezone.utc).isoformat()

        s3_key = _save_result_to_s3(job_id, document_id, model_id, result)

        results_table.put_item(Item=_ddb_safe({
            "document_id": document_id,
            "job_id": job_id,
            "model_id": model_id,
            "s3_key": s3_key,
            "doc_name": result["doc_name"],
            "doc_tag": result["doc_tag"],
            "theme_count": len(result.get("themes", [])),
            "evidence_count": len(result.get("evidence", [])),
            "entity_count": len(result.get("entities", [])),
            "relationship_count": len(result.get("relationships", [])),
            "event_count": len(result.get("events", [])),
            "governance_count": len(result.get("governance_matrix", [])),
            "completed_at": result["completed_at"],
        }))

        _update_job(job_id, status="completed", completed_at=result["completed_at"],
                    s3_key=s3_key,
                    theme_count=len(result.get("themes", [])),
                    evidence_count=len(result.get("evidence", [])))
        LOGGER.info("job=%s completed", job_id)

    except Exception as exc:
        LOGGER.exception("job=%s failed", job_id)
        _update_job(job_id, status="failed", error=str(exc)[:500])


# ── Chat against extracted evidence ──────────────────────────────────────────

CHAT_SYSTEM = """You are a historical research assistant for the BREATHE project.
Answer the researcher's question using ONLY the provided extracted evidence.
For each claim, cite the evidence_id and page number inline like [E0012, p.4].
If evidence is insufficient, clearly state that — do not guess.
Be specific: name actors, places, dates, and institutions from the evidence.
Return a JSON object:
{
  "answer": "your answer with inline citations",
  "key_facts": ["fact 1", "fact 2"],
  "cited_evidence_ids": ["E0001", "E0002"],
  "entities_mentioned": ["name1"],
  "confidence": "high|medium|low|insufficient_evidence"
}"""


def _chat_against_result(question: str, result: dict, model_id: str) -> dict:
    evidence = result.get("evidence", [])
    entities = result.get("entities", [])
    relationships = result.get("relationships", [])

    # Keyword relevance ranking
    q_words = set(re.findall(r"\w+", question.lower()))
    q_words -= {"what", "who", "when", "where", "how", "did", "was", "were",
                 "the", "a", "an", "of", "in", "to", "and", "or", "is", "are"}

    def score(text):
        words = set(re.findall(r"\w+", text.lower()))
        return len(q_words & words)

    top_ev = sorted(evidence,
                    key=lambda e: score(e.get("statement", "") + " " + e.get("quotation", "")),
                    reverse=True)[:20]
    top_rel = sorted(relationships,
                     key=lambda r: score(r.get("subject", "") + " " + r.get("object", "")),
                     reverse=True)[:8]

    ev_text = "\n".join(
        f"[{e['evidence_id']} | p.{e['page']} | {e['theme_id']}] "
        f"{e['statement']}\n  Quote: \"{e['quotation']}\""
        for e in top_ev
    )
    rel_text = "\n".join(
        f"[{r['rel_id']} | p.{r['page']}] {r['subject']} → {r['action']} → {r['object']}"
        for r in top_rel
    )
    ent_text = ", ".join(e["name"] for e in entities[:25])

    user_text = (f"QUESTION: {question}\n\n"
                 f"EVIDENCE:\n{ev_text}\n\n"
                 f"RELATIONSHIPS:\n{rel_text}\n\n"
                 f"KNOWN ENTITIES: {ent_text}")

    raw = _converse(model_id, CHAT_SYSTEM, user_text, max_tokens=2000)

    cleaned = raw.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("\n", 1)[-1]
        if cleaned.rstrip().endswith("```"):
            cleaned = cleaned.rstrip()[:-3].strip()
    s = cleaned.find("{")
    e = cleaned.rfind("}")
    if s >= 0 and e > s:
        try:
            obj = json.loads(cleaned[s:e + 1])
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            pass
    return {"answer": raw, "key_facts": [], "cited_evidence_ids": [],
            "entities_mentioned": [], "confidence": "low"}


def _load_result_from_s3(document_id: str, job_id: str | None) -> dict | None:
    from boto3.dynamodb.conditions import Key
    if job_id:
        items = results_table.query(
            KeyConditionExpression=Key("document_id").eq(document_id) & Key("job_id").eq(job_id)
        ).get("Items", [])
    else:
        items = results_table.query(
            KeyConditionExpression=Key("document_id").eq(document_id),
            ScanIndexForward=False, Limit=1
        ).get("Items", [])
    if not items or not items[0].get("s3_key"):
        return None
    obj = s3.get_object(Bucket=S3_BUCKET, Key=items[0]["s3_key"])
    return json.loads(obj["Body"].read())


# ── Lambda handler ────────────────────────────────────────────────────────────

def lambda_handler(event, context):
    # Async worker mode
    if event.get("async_worker"):
        _run_async(event["job_id"], event["document_id"],
                   event["model_id"], event.get("auth_token"))
        return

    method   = (event.get("requestContext") or {}).get("http", {}).get("method", "").upper()
    raw_path = event.get("rawPath", "")

    if method == "OPTIONS":
        return _resp(200, {})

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
            body        = _parse_body(event)
            question    = (body.get("question") or "").strip()
            document_id = (body.get("document_id") or "").strip()
            job_id      = (body.get("job_id") or "").strip() or None
            model_id    = (body.get("model_id") or DEFAULT_MODEL_ID).strip()
            if not question:
                return _resp(400, {"detail": "question is required"})
            if not document_id:
                return _resp(400, {"detail": "document_id is required"})
            try:
                get_model(model_id)
            except ValueError as e:
                return _resp(400, {"detail": str(e)})

            result = _load_result_from_s3(document_id, job_id)
            if not result:
                return _resp(404, {"detail": "No extraction result found. Run extraction first."})

            answer = _chat_against_result(question, result, model_id)
            return _resp(200, {"document_id": document_id, "question": question,
                               "model_id": model_id, **answer})
        except Exception:
            LOGGER.exception("Chat request failed")
            return _resp(500, {"detail": "Chat failed"})

    return _resp(404, {"detail": "Not found"})
