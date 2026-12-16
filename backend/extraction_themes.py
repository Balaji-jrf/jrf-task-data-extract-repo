"""
extraction_themes.py — the research themes an extraction run looks for.

By default every run uses the 18 BREATHE research themes below (T01-T18), the
fixed theme set for the evaluation study, and records `theme_source: "builtin"`.

Set THEME_SOURCE=dynamodb to read themes from the table the main app's Entity
Schema edits (`jrf-task-data-EntityTaxonomy`, env TAXONOMY_TABLE) instead. Only
rows with `is_active == true` are used; rows whose key starts with "__" are app
settings. If that table cannot be read or has no active theme, the built-in list
is used.
"""
from __future__ import annotations

import logging
import os

import boto3

_LOG = logging.getLogger(__name__)

AWS_REGION = os.environ.get("AWS_REGION", "ap-southeast-2")
TAXONOMY_TABLE = os.environ.get("TAXONOMY_TABLE", "jrf-task-data-EntityTaxonomy")
THEME_SOURCE = os.environ.get("THEME_SOURCE", "builtin").strip().lower()

BUILTIN_THEMES = [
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


def _theme_from_row(row: dict) -> dict | None:
    key = str(row.get("entity_key") or "").strip().upper()
    if not key or key.startswith("__") or row.get("is_active") is not True:
        return None
    keywords = row.get("keywords") or []
    if not isinstance(keywords, list):
        keywords = []
    return {
        "id": key,
        "name": str(row.get("display_name") or key).strip(),
        "description": str(row.get("description") or "").strip(),
        "keywords": [str(k).strip() for k in keywords if str(k).strip()][:30],
        "guidance": str(row.get("extraction_guidance") or "").strip(),
    }


def themes_from_rows(rows: list[dict]) -> list[dict]:
    themes = [t for t in (_theme_from_row(r) for r in rows if isinstance(r, dict)) if t]
    return sorted(themes, key=lambda t: t["id"])


def load_themes(table=None) -> tuple[list[dict], str]:
    """Return (themes, source) where source is "dynamodb" or "builtin"."""
    if THEME_SOURCE != "dynamodb":
        return [dict(t) for t in BUILTIN_THEMES], "builtin"
    try:
        table = table or boto3.resource("dynamodb", region_name=AWS_REGION).Table(TAXONOMY_TABLE)
        rows, kwargs = [], {}
        while True:
            resp = table.scan(**kwargs)
            rows.extend(resp.get("Items", []))
            if "LastEvaluatedKey" not in resp:
                break
            kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]
        themes = themes_from_rows(rows)
        if themes:
            _LOG.info("Loaded %d active themes from %s", len(themes), TAXONOMY_TABLE)
            return themes, "dynamodb"
        _LOG.warning("No active themes in %s; using built-in themes", TAXONOMY_TABLE)
    except Exception as exc:  # AccessDenied, missing table, network
        _LOG.warning("Could not read themes from %s (%s); using built-in themes", TAXONOMY_TABLE, exc)
    return [dict(t) for t in BUILTIN_THEMES], "builtin"


def theme_catalogue_text(themes: list[dict]) -> str:
    lines = []
    for t in themes:
        line = f"- {t['id']}: {t['name']}"
        if t.get("description"):
            line += f" — {t['description']}"
        if t.get("keywords"):
            line += f" (signals: {', '.join(t['keywords'][:15])})"
        if t.get("guidance"):
            line += f" [capture: {t['guidance']}]"
        lines.append(line)
    return "\n".join(lines)
