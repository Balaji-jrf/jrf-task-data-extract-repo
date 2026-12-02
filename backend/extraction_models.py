"""
extraction_models.py — Bedrock model registry for jrf-task-extraction.

All models use the Bedrock Converse API.
Add new models here; the pipeline never needs to change.
"""
from __future__ import annotations

MODEL_REGISTRY: dict[str, dict] = {
    "amazon.nova-lite-v1:0": {
        "label": "Amazon Nova Lite",
        "region": "ap-southeast-2",
        "max_tokens": 4096,
    },
    "amazon.nova-pro-v1:0": {
        "label": "Amazon Nova Pro",
        "region": "ap-southeast-2",
        "max_tokens": 4096,
    },
    "amazon.nova-2-lite-v1:0": {
        "label": "Amazon Nova 2 Lite",
        "region": "ap-southeast-2",
        "max_tokens": 4096,
    },
    "us.anthropic.claude-haiku-4-5-20251001-v1:0": {
        "label": "Claude Haiku 4.5 (US)",
        "region": "us-east-1",
        "max_tokens": 4096,
    },
    "us.anthropic.claude-sonnet-4-6": {
        "label": "Claude Sonnet 4.6 (US)",
        "region": "us-east-1",
        "max_tokens": 4096,
        "availability_note": "AWS currently rejects invocation: INVALID_PAYMENT_INSTRUMENT.",
    },
    "mistral.ministral-3-8b-instruct": {
        "label": "Mistral Ministral 3 8B",
        "region": "ap-southeast-2",
        "max_tokens": 2048,
    },
}

DEFAULT_MODEL_ID = "amazon.nova-lite-v1:0"


def get_model(model_id: str) -> dict:
    if model_id not in MODEL_REGISTRY:
        raise ValueError(f"Unsupported model: {model_id}. Allowed: {list(MODEL_REGISTRY)}")
    return MODEL_REGISTRY[model_id]


def list_models() -> list[dict]:
    return [
        {"model_id": mid, **cfg}
        for mid, cfg in MODEL_REGISTRY.items()
    ]
