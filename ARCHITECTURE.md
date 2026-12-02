# JRF Task – Data Extraction: Architecture & Deployment

## AWS Resources Created

| Resource | Name | Type |
|---|---|---|
| Lambda | `jrf-task-extraction-processor` | python3.12, 512MB, 300s |
| Lambda | `jrf-task-extraction-retrieval` | python3.12, 256MB, 30s |
| Lambda | `jrf-task-extraction-qa` | python3.12, 256MB, 60s |
| DynamoDB | `jrf-task-extraction-Jobs` | PAY_PER_REQUEST, TTL=7d |
| DynamoDB | `jrf-task-extraction-Results` | PAY_PER_REQUEST |
| IAM Role | `jrf-task-extraction-role` | DynamoDB + S3 + Bedrock + Lambda invoke |
| API Routes | 8 new routes on `jrf-task-ocr-api` | HTTP API `o0dqnexpsg` |

## Reused Resources (unchanged)

| Resource | Name |
|---|---|
| S3 Bucket | `jrf-task-ocr-931092012939-ap-southeast-2` (prefix `jrf-task/extractions/`) |
| API Gateway | `jrf-task-ocr-api` (`o0dqnexpsg`) |
| OCR API | `GET /document/{id}` → `ocr_presigned_url` |
| Auth | `jrf-task-BreatheUsers` + JWT via `breathe_auth` localStorage |

## API Endpoints

Base URL: `https://o0dqnexpsg.execute-api.ap-southeast-2.amazonaws.com/prod`

| Method | Path | Lambda | Description |
|---|---|---|---|
| GET | `/api/extraction/health` | retrieval | Health check |
| GET | `/api/extraction/models` | processor | List available Bedrock models |
| POST | `/api/extraction/process` | processor | Start extraction job (async) |
| GET | `/api/extraction/jobs/{job_id}` | retrieval | Poll job status |
| GET | `/api/extraction/results/{document_id}` | retrieval | List all results for a document |
| GET | `/api/extraction/results/{document_id}/{job_id}` | retrieval | Full result from S3 |
| GET | `/api/extraction/compare/{document_id}` | retrieval | Side-by-side model comparison |
| POST | `/api/extraction/qa` | qa | Research Q&A against extracted evidence |

## Bedrock Models (ap-southeast-2)

- `amazon.nova-lite-v1:0` — Amazon Nova Lite
- `amazon.nova-pro-v1:0` — Amazon Nova Pro
- `amazon.nova-2-lite-v1:0` — Amazon Nova 2 Lite
- `anthropic.claude-haiku-4-5-20251001-v1:0` — Claude Haiku 4.5
- `anthropic.claude-sonnet-4-6` — Claude Sonnet 4.6
- `mistral.ministral-3-8b-instruct` — Mistral Ministral 3 8B

Add new models in `backend/extraction_models.py` only — no pipeline changes needed.

## Extraction Pipeline (7 Stages)

1. **Document Understanding** — type, title, author, publication date, historical period
2. **Theme Identification** — 18 research themes, each with PRESENT/PARTIAL/LIMITED/NOT_FOUND/UNCERTAIN
3. **Evidence Extraction** — statement + exact verbatim quotation + page + confidence
4. **Entity Extraction** — people, institutions, locations, water bodies, infrastructure
5. **Relationship Extraction** — subject → action → object with supporting quotation
6. **Events & Chronology** — dated historical events, actors, locations
7. **Governance & Resource Matrix** — resource, institution, rights, financing, maintenance, outcome

## S3 Storage Layout

```
jrf-task-ocr-931092012939-ap-southeast-2/
└── jrf-task/
    └── extractions/
        └── {document_id}/
            └── {model_id}/
                └── {job_id}.json   ← full extraction result
```

## Frontend

```
jrf-task-dataextraction/frontend/
├── src/
│   ├── App.js                  ← shell + 4-tab navigation
│   ├── App.css                 ← BREATHE design system (Fraunces + DM Mono)
│   ├── api.js                  ← OCR + extraction API client
│   └── components/
│       ├── ExtractTab.js       ← document selection + model selection + run
│       ├── ResultsTab.js       ← 7-stage results viewer
│       ├── CompareTab.js       ← theme comparison matrix across models
│       └── QATab.js            ← research Q&A interface
└── .env                        ← REACT_APP_API_URL
```

## Local Development

```bash
cd jrf-task-dataextraction/frontend
npm install
npm start          # http://localhost:3000
```

## Redeploy Backend After Changes

```bash
cd jrf-task-dataextraction/backend

# Processor (includes chunker, models, pipeline)
zip -q processor.zip lambda_extraction_processor.py extraction_chunker.py extraction_models.py extraction_pipeline.py
aws lambda update-function-code --function-name jrf-task-extraction-processor --zip-file fileb://processor.zip --region ap-southeast-2

# Retrieval
zip -q retrieval.zip lambda_extraction_retrieval.py
aws lambda update-function-code --function-name jrf-task-extraction-retrieval --zip-file fileb://retrieval.zip --region ap-southeast-2

# QA
zip -q qa.zip lambda_extraction_qa.py extraction_models.py extraction_pipeline.py
aws lambda update-function-code --function-name jrf-task-extraction-qa --zip-file fileb://qa.zip --region ap-southeast-2
```
