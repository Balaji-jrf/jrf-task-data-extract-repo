# Knowledge Vault: architecture and deployment

All resources are in AWS account `931092012939`, region `ap-southeast-2`.

## Components

```mermaid
flowchart LR
    subgraph Browser
      M[Main app<br/>breathe-task1.skillrouteai.com] -->|iframe + token handshake| K[Knowledge Vault UI<br/>data-extract.skillrouteai.com]
    end
    K --> G[API Gateway jrf-task-ocr-api]
    M --> G
    G --> P[jrf-task-extraction-processor]
    G --> R[jrf-task-extraction-retrieval]
    G --> MA[Main-app Lambdas<br/>upload, OCR, auth, taxonomy]
    P --> BR[Amazon Bedrock]
    P --> DOC[(jrf-task-ocr-DocumentOCR)]
    P --> TAX[(jrf-task-data-EntityTaxonomy)]
    P --> JOB[(jrf-task-extraction-Jobs)]
    P --> RES[(jrf-task-extraction-Results)]
    P --> S3[(S3 jrf-task-ocr-931092012939-ap-southeast-2)]
    R --> JOB
    R --> RES
    R --> S3
    MA --> TAX
    MA --> DOC
```

| Resource | Name | Notes |
|---|---|---|
| Lambda | `jrf-task-extraction-processor` | Python 3.12, 3008 MB, 900 s (as set by `deploy_infra.sh`). API routes plus the async worker. Async retries set to 0 |
| Lambda | `jrf-task-extraction-retrieval` | Python 3.12, 256 MB, 30 s. Read-only API |
| DynamoDB | `jrf-task-extraction-Jobs` | Job status and progress, TTL 7 days |
| DynamoDB | `jrf-task-extraction-Results` | One row per completed run (pk `document_id`, sk `job_id`) |
| DynamoDB (shared) | `jrf-task-ocr-DocumentOCR` | Written by the main app; read for OCR S3 keys and metadata |
| DynamoDB (shared) | `jrf-task-data-EntityTaxonomy` | Themes from the Entity Schema tab, plus `__SETTING__*` rows (document tags) |
| S3 (shared) | `jrf-task-ocr-931092012939-ap-southeast-2` | OCR under `processed/`, extraction output under `jrf-task/extractions/` |
| IAM role | `jrf-task-extraction-role` | Policies below |
| API | `jrf-task-ocr-api` (`o0dqnexpsg`) | HTTP API shared with the main app |

The old `jrf-task-extraction-qa` Lambda and its `/api/extraction/qa` route are no
longer used; Q&A is served by the processor at `/api/extraction/chat`.

## API

Base URL: `https://o0dqnexpsg.execute-api.ap-southeast-2.amazonaws.com/prod`

| Method | Path | Lambda | Purpose |
|---|---|---|---|
| GET | `/api/extraction/health` | retrieval | Health check |
| GET | `/api/extraction/models` | processor | Allow-listed Bedrock models |
| GET | `/api/extraction/documents?tag=` | processor | Documents whose OCR is complete |
| POST | `/api/extraction/process` | processor | Start a run: `{document_id, model_id}` or `{documents:[…], model_id}` |
| GET | `/api/extraction/jobs/{job_id}` | retrieval | Status, stage, `chunks_done/chunks_total`, error |
| GET | `/api/extraction/results/{document_id}` | retrieval | Run summaries, newest first |
| GET | `/api/extraction/results/{document_id}/{job_id}` | retrieval | Full result JSON |
| GET | `/api/extraction/compare/{document_id}?jobs=a,b` | retrieval | Up to 6 runs side by side, keyed by job |
| POST | `/api/extraction/chat` | processor | Q&A over 1–4 documents: `{question, model_id, document_id[, job_id]}` or `{documents:[{document_id, job_id?}]}` |
| GET | `/api/extraction/evaluation` | processor | Every run with evaluation metrics (see [EVALUATION.md](./EVALUATION.md)) |
| GET, POST | `/api/extraction/evaluation/{proxy+}` | processor | Per-document metrics, AI judge, historian reference and reviews; saving needs a BREATHE token |
| GET | `/api/database/taxonomy` | main app | Read by the UI for `settings.document_tags` |

API Gateway routes are explicit: a new path returns `404 {"message":"Not Found"}`
until a route is added. CORS on the API allows the two skillrouteai.com origins.

## Results table row

`document_id, job_id, model_id, s3_key, doc_name, doc_tag, started_at, completed_at,
duration_seconds, chunk_count, chunker, theme_source, input_tokens, output_tokens,
total_pages, evidence_count, entity_count, relationship_count, event_count,
governance_count, themes_found, table_evidence_count, run_status, chunks_failed,
chunks_recovered`.
Rows written before v2 have no duration or token fields; the UI shows what is there.

## S3 layout

```
jrf-task-ocr-931092012939-ap-southeast-2/
├── processed/…                                   OCR JSON written by the main app
└── jrf-task/extractions/
    ├── {document_id}/{model}/{job_id}.json       full result
    ├── {document_id}/pages-layout-v2.json        cached page index used by Q&A
    └── _state/{job_id}.json                      worker checkpoint, deleted on completion
└── jrf-task/evaluation/
    ├── metrics/{job_id}.json                     cached run metrics
    ├── judge/{job_id}.json                       AI judge verdicts
    ├── references/{document_id}/{reviewer}.json  historian's own answers
    └── reviews/{document_id}/{job_id}/{reviewer}.json  historian's review of a run
```

## IAM (role `jrf-task-extraction-role`)

From `deploy_infra.sh`: read/write on the Jobs and Results tables, S3 read/write
under `jrf-task/extractions/*`, `bedrock:InvokeModel` on foundation models and
inference profiles (including the US Claude profiles and
`global.amazon.nova-2-lite-v1:0` with the region-less `amazon.nova-2-lite-v1:0`
foundation model), `lambda:InvokeFunction` on itself. A fresh `deploy_infra.sh`
already includes the v2 reads below.

Added for v2 by `update_lambdas.sh` (inline policy `jrf-task-extraction-v2-reads`):
`dynamodb:GetItem, Scan` on DocumentOCR and EntityTaxonomy, `s3:GetObject` on
`processed/*`, `s3:DeleteObject` on `jrf-task/extractions/_state/*`. Without these
the worker still runs: it falls back to the OCR API for the document and to the
built-in theme list.

## Environment variables (processor)

| Variable | Default | Meaning |
|---|---|---|
| `JOBS_TABLE`, `RESULTS_TABLE` | `jrf-task-extraction-Jobs`, `-Results` | Tables |
| `DOCUMENTS_TABLE` | `jrf-task-ocr-DocumentOCR` | OCR metadata |
| `TAXONOMY_TABLE` | `jrf-task-data-EntityTaxonomy` | Theme source |
| `THEME_SOURCE` | `builtin` (live: `dynamodb`) | `dynamodb` reads the 18 research themes T01-T18, with descriptions and keywords, from the Entity Schema table. `builtin` uses the same 18 names from code, without descriptions |
| `S3_BUCKET` | shared bucket | |
| `OCR_API_BASE_URL` | the API base URL | Fallback OCR fetch |
| `MAX_CHUNK_CHARS` | `14000` | Chunk size |
| `EXTRACTION_MAX_CONCURRENCY` | `4` | Parallel Bedrock calls |
| `CHUNK_MAX_TOKENS` | `12000` | Output budget per chunk call, capped by each model's own limit in `extraction_models.py` |
| `MAX_FAILED_CHUNK_SHARE` | `0.5` | A run with more unreadable chunks than this is marked failed (`run_status: unreliable`) |
| `MIN_EVIDENCE_CONFIDENCE` | `0.6` | Evidence below this is dropped |
| `WORKER_SAFETY_SECONDS` | `330` | Stop and hand over this long before the Lambda timeout |
| `WORKER_MAX_SEGMENTS` | `12` | Maximum hand-overs per job |
| `CHAT_CONTEXT_CHARS` | `42000` | Source text budget per question |

## Deploying

**Backend code** (existing Lambdas): `./infra/update_lambdas.sh`. It builds
`backend/dist/processor.zip` and `retrieval.zip`, adds the v2 IAM policy, updates
both functions and sets async retries to 0. Use `--dry-run` to only build the zips.
Requires AWS CLI credentials with IAM and Lambda permissions.

**First-time provisioning**: `./infra/deploy_infra.sh` creates the tables, role,
Lambdas and routes. Review it before running against an account that already has them.

**Frontend**: the Amplify app `jrf-task-data-extract` (`dky6xgmkywjbd`) builds `frontend/`
from `main`; https://data-extract.skillrouteai.com points to it through CloudFront. Merging
a pull request into `main` deploys.

**New API routes** must be added to the API Gateway and the `prod` stage redeployed
(the stage does not auto-deploy). `deploy_infra.sh` lists every route.

**S3 CORS**: for pdf.js to load source PDFs with highlights, the bucket's CORS
must allow `https://breathe-task1.skillrouteai.com` and
`https://data-extract.skillrouteai.com` (GET, HEAD). Without it the viewer falls
back to the browser's PDF iframe without highlights.

## Models

Defined in `backend/extraction_models.py` (id, label, region, inference profile
`invoke_id`, output limit, list prices). Add a model there; no pipeline change is
needed. See [AI-AND-MODELS.md](./AI-AND-MODELS.md).
