"""
extraction_models.py — Bedrock model registry for jrf-task-extraction.

All models use the Bedrock Converse API.
Add new models here; the pipeline never needs to change.

max_tokens is the model's real output ceiling on Bedrock (model cards, Dec 2026):
Nova Lite/Pro 10K, Nova 2 Lite 64K, Claude Haiku 4.5 / Sonnet 4.6 64K, Ministral 3 8B 8K.
We cap it at 16K: a chunk never needs more, and long outputs cost time and money.

price_in / price_out: USD per million tokens, on-demand list prices (Dec 2026,
approximate; Ministral is the Sydney price). Used only for the cost estimate in
the Evaluation tab: check https://aws.amazon.com/bedrock/pricing/ before quoting.
"""
from __future__ import annotations

MODEL_REGISTRY: dict[str, dict] = {
    "amazon.nova-lite-v1:0": {
        "label": "Amazon Nova Lite",
        "region": "ap-southeast-2",
        "max_tokens": 10000,
        "price_in": 0.06,
        "price_out": 0.24,
    },
    "amazon.nova-pro-v1:0": {
        "label": "Amazon Nova Pro",
        "region": "ap-southeast-2",
        "max_tokens": 10000,
        "price_in": 0.8,
        "price_out": 3.2,
    },
    "amazon.nova-2-lite-v1:0": {
        "label": "Amazon Nova 2 Lite",
        "region": "ap-southeast-2",
        "max_tokens": 16000,
        "price_in": 0.3,
        "price_out": 2.5,
        # No on-demand access in ap-southeast-2: Bedrock only serves it through the
        # global cross-region inference profile. The registry key stays the same,
        # so stored runs and the UI keep working.
        "invoke_id": "global.amazon.nova-2-lite-v1:0",
    },
    "us.anthropic.claude-haiku-4-5-20251001-v1:0": {
        "label": "Claude Haiku 4.5 (US)",
        "region": "us-east-1",
        "max_tokens": 16000,
        "price_in": 1.0,
        "price_out": 5.0,
    },
    "us.anthropic.claude-sonnet-4-6": {
        "label": "Claude Sonnet 4.6 (US)",
        "region": "us-east-1",
        "max_tokens": 16000,
        "price_in": 3.0,
        "price_out": 15.0,
        "availability_note": "AWS currently rejects invocation: INVALID_PAYMENT_INSTRUMENT.",
    },
    "mistral.ministral-3-8b-instruct": {
        "label": "Mistral Ministral 3 8B",
        "region": "ap-southeast-2",
        "max_tokens": 8000,
        "price_in": 0.1545,
        "price_out": 0.1545,
    },
}

DEFAULT_MODEL_ID = "amazon.nova-lite-v1:0"


def get_model(model_id: str) -> dict:
    if model_id not in MODEL_REGISTRY:
        raise ValueError(f"Unsupported model: {model_id}. Allowed: {list(MODEL_REGISTRY)}")
    return MODEL_REGISTRY[model_id]


def invoke_id(model_id: str) -> str:
    """The id Bedrock is called with: an inference profile where the model needs one."""
    return get_model(model_id).get("invoke_id") or model_id


def list_models() -> list[dict]:
    return [
        {"model_id": mid, **cfg}
        for mid, cfg in MODEL_REGISTRY.items()
    ]
