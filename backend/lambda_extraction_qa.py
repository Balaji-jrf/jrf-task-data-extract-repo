"""
lambda_extraction_qa.py — jrf-task-extraction-qa

POST /api/extraction/qa  → answer a research question using extracted evidence

Environment variables:
  RESULTS_TABLE  = jrf-task-extraction-Results
  S3_BUCKET      = jrf-task-ocr-931092012939-ap-southeast-2
  ALLOWED_ORIGIN = *
"""
from __future__ import annotations

import json
import logging
import os

import boto3
from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError

from extraction_models import DEFAULT_MODEL_ID, get_model
from extraction_pipeline import _converse

LOGGER = logging.getLogger(__name__)
LOGGER.setLevel(logging.INFO)

AWS_REGION = os.environ.get("AWS_REGION", "ap-southeast-2")
RESULTS_TABLE_NAME = os.environ.get("RESULTS_TABLE", "jrf-task-extraction-Results")
S3_BUCKET = os.environ.get("S3_BUCKET", "jrf-task-ocr-931092012939-ap-southeast-2")
ALLOWED_ORIGIN = os.environ.get("ALLOWED_ORIGIN", "*")

dynamo = boto3.resource("dynamodb", region_name=AWS_REGION)
results_table = dynamo.Table(RESULTS_TABLE_NAME)
s3 = boto3.client("s3", region_name=AWS_REGION)


def _cors():
    return {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "POST,OPTIONS",
        "Access-Control-Allow-Headers": "content-type,authorization",
    }


def _resp(status: int, body: dict) -> dict:
    return {"statusCode": status, "headers": _cors(), "body": json.dumps(body, default=str)}


def _load_result(document_id: str, job_id: str | None) -> dict | None:
    if job_id:
        items = results_table.query(
            KeyConditionExpression=Key("document_id").eq(document_id) & Key("job_id").eq(job_id)
        ).get("Items", [])
    else:
        items = results_table.query(
            KeyConditionExpression=Key("document_id").eq(document_id),
            Limit=1,
            ScanIndexForward=False,
        ).get("Items", [])
    if not items:
        return None
    s3_key = items[0].get("s3_key")
    if not s3_key:
        return None
    obj = s3.get_object(Bucket=S3_BUCKET, Key=s3_key)
    return json.loads(obj["Body"].read())


QA_SYSTEM = """You are a historical research assistant. Answer the researcher's question using ONLY the provided extracted evidence.
For each claim in your answer, cite the evidence_id and page number.
If the evidence does not support the answer, clearly state that the available corpus does not establish it.
Do not interpret missing evidence as proof that an event or practice did not exist.

Return a JSON object:
{
  "answer": "your answer text",
  "citations": [{"evidence_id": "E001", "quotation": "...", "page": 1, "theme_id": "T01"}],
  "entities_mentioned": ["entity name 1"],
  "confidence": "high|medium|low|insufficient_evidence"
}"""


def _build_evidence_context(result: dict, question: str) -> str:
    evidence = result.get("evidence", [])
    entities = result.get("entities", [])
    relationships = result.get("relationships", [])

    # Simple keyword relevance filter
    q_words = set(question.lower().split())
    def relevance(item):
        text = " ".join([
            str(item.get("statement", "")),
            str(item.get("quotation", "")),
        ]).lower()
        return sum(1 for w in q_words if w in text)

    top_evidence = sorted(evidence, key=relevance, reverse=True)[:15]
    top_rels = sorted(relationships, key=lambda r: relevance({"statement": r.get("action",""), "quotation": r.get("quotation","")}), reverse=True)[:8]

    ev_text = "\n".join(
        f"[{e['evidence_id']} | Page {e['page']} | {e['theme_id']}] {e['statement']}\nQuotation: \"{e['quotation']}\""
        for e in top_evidence
    )
    rel_text = "\n".join(
        f"[{r['rel_id']} | Page {r['page']}] {r['subject']} → {r['action']} → {r['object']}"
        for r in top_rels
    )
    ent_text = ", ".join(e["name"] for e in entities[:20])

    return f"EVIDENCE:\n{ev_text}\n\nRELATIONSHIPS:\n{rel_text}\n\nKNOWN ENTITIES: {ent_text}"


def lambda_handler(event, context):
    method = (event.get("requestContext") or {}).get("http", {}).get("method", "").upper()

    if method == "OPTIONS":
        return _resp(200, {})

    if method != "POST":
        return _resp(405, {"detail": "Method not allowed"})

    try:
        body = event.get("body") or "{}"
        if event.get("isBase64Encoded"):
            import base64
            body = base64.b64decode(body).decode()
        body = json.loads(body) if isinstance(body, str) else body

        question = (body.get("question") or "").strip()
        document_id = (body.get("document_id") or "").strip()
        job_id = (body.get("job_id") or "").strip() or None
        model_id = (body.get("model_id") or DEFAULT_MODEL_ID).strip()

        if not question:
            return _resp(400, {"detail": "question is required"})
        if not document_id:
            return _resp(400, {"detail": "document_id is required"})
        try:
            get_model(model_id)
        except ValueError as e:
            return _resp(400, {"detail": str(e)})

        result = _load_result(document_id, job_id)
        if not result:
            return _resp(404, {"detail": "No extraction result found for this document. Run extraction first."})

        context_text = _build_evidence_context(result, question)
        user_text = f"QUESTION: {question}\n\n{context_text}"

        try:
            raw = _converse(model_id, QA_SYSTEM, user_text, max_tokens=2000)
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code", "BedrockError")
            message = exc.response.get("Error", {}).get("Message", "")
            LOGGER.exception("Bedrock Q&A invocation failed")
            if "INVALID_PAYMENT_INSTRUMENT" in message:
                return _resp(503, {
                    "detail": "AWS Marketplace payment validation is blocking this Bedrock model. Update the account payment instrument."
                })
            return _resp(502, {"detail": f"Bedrock model invocation failed ({code})."})

        # Parse JSON answer
        import json as _json
        answer_obj = None
        cleaned = raw.strip()
        if cleaned.startswith("```"):
            cleaned = cleaned.split("\n", 1)[-1]
            if cleaned.rstrip().endswith("```"):
                cleaned = cleaned.rstrip()[:-3].strip()
        s = cleaned.find("{")
        e = cleaned.rfind("}")
        if s >= 0 and e > s:
            try:
                answer_obj = _json.loads(cleaned[s:e + 1])
            except _json.JSONDecodeError:
                pass

        if not answer_obj:
            answer_obj = {"answer": raw, "citations": [], "entities_mentioned": [], "confidence": "low"}

        return _resp(200, {
            "document_id": document_id,
            "question": question,
            "model_id": model_id,
            **answer_obj,
        })

    except Exception:
        LOGGER.exception("QA request failed")
        return _resp(500, {"detail": "Research Q&A failed"})
