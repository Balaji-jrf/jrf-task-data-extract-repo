"""
lambda_extraction_retrieval.py — jrf-task-extraction-retrieval

Routes:
  GET /api/extraction/jobs/{job_id}                  → job status
  GET /api/extraction/results/{document_id}          → list results for a document
  GET /api/extraction/results/{document_id}/{job_id} → full result from S3
  GET /api/extraction/compare/{document_id}          → side-by-side model comparison
  GET /api/extraction/health                         → health check

Environment variables:
  JOBS_TABLE     = jrf-task-extraction-Jobs
  RESULTS_TABLE  = jrf-task-extraction-Results
  S3_BUCKET      = jrf-task-ocr-931092012939-ap-southeast-2
  ALLOWED_ORIGIN = *
"""
from __future__ import annotations

import json
import logging
import os
import re

import boto3
from boto3.dynamodb.conditions import Key

LOGGER = logging.getLogger(__name__)
LOGGER.setLevel(logging.INFO)

AWS_REGION = os.environ.get("AWS_REGION", "ap-southeast-2")
JOBS_TABLE_NAME = os.environ.get("JOBS_TABLE", "jrf-task-extraction-Jobs")
RESULTS_TABLE_NAME = os.environ.get("RESULTS_TABLE", "jrf-task-extraction-Results")
S3_BUCKET = os.environ.get("S3_BUCKET", "jrf-task-ocr-931092012939-ap-southeast-2")
ALLOWED_ORIGIN = os.environ.get("ALLOWED_ORIGIN", "*")

dynamo = boto3.resource("dynamodb", region_name=AWS_REGION)
jobs_table = dynamo.Table(JOBS_TABLE_NAME)
results_table = dynamo.Table(RESULTS_TABLE_NAME)
s3 = boto3.client("s3", region_name=AWS_REGION)


def _cors(methods="GET,OPTIONS"):
    return {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": methods,
        "Access-Control-Allow-Headers": "content-type,authorization",
    }


def _resp(status: int, body) -> dict:
    return {"statusCode": status, "headers": _cors("GET,POST,OPTIONS"), "body": json.dumps(body, default=str)}


def _get_job(job_id: str) -> dict | None:
    return jobs_table.get_item(Key={"job_id": job_id}).get("Item")


def _list_results(document_id: str) -> list[dict]:
    items, last_key = [], None
    while True:
        kwargs = {"KeyConditionExpression": Key("document_id").eq(document_id)}
        if last_key:
            kwargs["ExclusiveStartKey"] = last_key
        resp = results_table.query(**kwargs)
        items.extend(resp.get("Items", []))
        last_key = resp.get("LastEvaluatedKey")
        if not last_key:
            break
    return sorted(items, key=lambda x: x.get("completed_at", ""), reverse=True)


def _get_full_result(s3_key: str) -> dict:
    obj = s3.get_object(Bucket=S3_BUCKET, Key=s3_key)
    return json.loads(obj["Body"].read())


def _compare_results(document_id: str) -> dict:
    summaries = _list_results(document_id)
    if len(summaries) < 2:
        return {"document_id": document_id, "models": [], "comparison": None, "detail": "Need at least 2 model results to compare"}

    models_data = []
    for summary in summaries[:4]:  # max 4 models
        try:
            full = _get_full_result(summary["s3_key"])
            models_data.append({
                "model_id": summary["model_id"],
                "job_id": summary["job_id"],
                "completed_at": summary.get("completed_at"),
                "themes": full.get("themes", []),
                "evidence_count": len(full.get("evidence", [])),
                "entity_count": len(full.get("entities", [])),
                "relationship_count": len(full.get("relationships", [])),
            })
        except Exception as e:
            LOGGER.warning("Could not load result for job %s: %s", summary["job_id"], e)

    # Build theme comparison matrix
    theme_matrix: dict[str, dict] = {}
    for md in models_data:
        for theme in md["themes"]:
            tid = theme["theme_id"]
            if tid not in theme_matrix:
                theme_matrix[tid] = {"theme_id": tid, "theme_name": theme.get("theme_name", ""), "models": {}}
            theme_matrix[tid]["models"][md["model_id"]] = {
                "status": theme["status"],
                "summary": theme.get("summary", ""),
            }

    return {
        "document_id": document_id,
        "models": [{"model_id": m["model_id"], "job_id": m["job_id"], "completed_at": m.get("completed_at")} for m in models_data],
        "theme_comparison": list(theme_matrix.values()),
        "counts": {m["model_id"]: {
            "evidence": m["evidence_count"],
            "entities": m["entity_count"],
            "relationships": m["relationship_count"],
        } for m in models_data},
    }


def lambda_handler(event, context):
    method = (event.get("requestContext") or {}).get("http", {}).get("method", "").upper()
    raw_path = event.get("rawPath", "")
    path_params = event.get("pathParameters") or {}

    if method == "OPTIONS":
        return _resp(200, {})

    # GET /api/extraction/health
    if raw_path.rstrip("/").endswith("/api/extraction/health"):
        return _resp(200, {"status": "ok", "service": "jrf-task-extraction-retrieval"})

    # GET /api/extraction/jobs/{job_id}
    m = re.search(r"/api/extraction/jobs/([^/]+)/?$", raw_path)
    if m and method == "GET":
        job_id = path_params.get("job_id") or m.group(1)
        job = _get_job(job_id)
        if not job:
            return _resp(404, {"detail": "Job not found"})
        return _resp(200, job)

    # GET /api/extraction/compare/{document_id}
    m = re.search(r"/api/extraction/compare/([^/]+)/?$", raw_path)
    if m and method == "GET":
        document_id = path_params.get("document_id") or m.group(1)
        try:
            return _resp(200, _compare_results(document_id))
        except Exception:
            LOGGER.exception("Compare failed for %s", document_id)
            return _resp(500, {"detail": "Comparison failed"})

    # GET /api/extraction/results/{document_id}/{job_id}
    m = re.search(r"/api/extraction/results/([^/]+)/([^/]+)/?$", raw_path)
    if m and method == "GET":
        document_id = path_params.get("document_id") or m.group(1)
        job_id = path_params.get("job_id") or m.group(2)
        summary = results_table.get_item(
            Key={"document_id": document_id, "job_id": job_id}
        ).get("Item")
        if summary and summary.get("s3_key"):
            try:
                full = _get_full_result(summary["s3_key"])
                return _resp(200, {"result": full})
            except Exception:
                LOGGER.exception("Could not load result from S3 for job %s", job_id)
                return _resp(500, {"detail": "Could not load extraction result"})

        # Older or incomplete result indexes may not contain the S3 key.
        # Fall back to the job record when it is still available.
        job = _get_job(job_id)
        if not job or job.get("document_id") != document_id:
            return _resp(404, {"detail": "Result not found"})
        if job.get("status") != "completed" or not job.get("s3_key"):
            return _resp(200, {"job": job, "result": None})
        try:
            full = _get_full_result(job["s3_key"])
            return _resp(200, {"job": job, "result": full})
        except Exception:
            LOGGER.exception("Could not load result from S3 for job %s", job_id)
            return _resp(500, {"detail": "Could not load extraction result"})

    # GET /api/extraction/results/{document_id}
    m = re.search(r"/api/extraction/results/([^/]+)/?$", raw_path)
    if m and method == "GET":
        document_id = path_params.get("document_id") or m.group(1)
        try:
            items = _list_results(document_id)
            return _resp(200, {"document_id": document_id, "results": items, "count": len(items)})
        except Exception:
            LOGGER.exception("List results failed for %s", document_id)
            return _resp(500, {"detail": "Failed to list results"})

    return _resp(404, {"detail": "Not found"})
