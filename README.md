# BREATHE Historical Document Extraction

An independent microfrontend for analysing completed OCR documents. Researchers
can extract themes, evidence, entities, relationships, dated events, and governance
records; compare model runs; explore a relationship/event map; and ask
evidence-grounded questions across up to four documents.

## End-to-end flow

For a step-by-step explanation of the OCR input, chunking, model instructions,
validation, JSON result, and source-page display, see
[EXTRACTION-PIPELINE.md](./EXTRACTION-PIPELINE.md).

```mermaid
flowchart TD
    U[Researcher selects 1-4 OCR documents and a model] --> F[React frontend]
    F -->|List completed OCR documents| G[Shared API Gateway]
    G --> P[Extraction Processor Lambda]
    P -->|GET document metadata| O[Existing OCR API]
    O -->|Presigned OCR JSON URL| P
    P -->|Download OCR JSON| S3OCR[(Existing OCR S3 bucket)]
    P --> C[Page-aware chunker]
    C -->|Text and table chunks| B[Amazon Bedrock Converse]
    B -->|Structured extraction JSON| V[Validate quotes and fields]
    V -->|Full per-document result| S3R[(Extraction results in S3)]
    V -->|Job status and result summary| D[(DynamoDB Jobs and Results)]
    F -->|Poll job / load results / compare models| R[Retrieval Lambda]
    R --> D
    R --> S3R
    F -->|Question plus selected result references| P
    P -->|Rank evidence, relationships, and events| B
    B -->|Answer with source-qualified citations| F
```

### What happens after OCR

1. The frontend lists completed documents through the shared API. It sends selected
   document IDs and a model ID to the Processor Lambda; it does not upload documents
   or repeat OCR.
2. The Processor records a queued job, starts an asynchronous Lambda invocation,
   and returns the job ID. Each document in a batch receives its own job and result.
3. The worker calls the existing OCR API for document metadata and a presigned URL,
   then reads the OCR JSON from the existing S3 bucket.
4. The chunker orders OCR text by page position, includes table rows, and creates
   bounded page-group-aware chunks (10,000 characters by default). The extraction
   pipeline makes one Bedrock call per chunk, processing up to four chunks
   concurrently by default, for themes, verbatim evidence, entities, relationships,
   events, and governance, then makes a document-level understanding call.
5. Backend validation checks that evidence quotations appear in their source chunk.
   The full result JSON is written to S3; DynamoDB stores job status and a compact
   result summary for listing and model comparison.
6. The Retrieval Lambda serves job status, result summaries, complete results, and
   model comparisons. The frontend lets researchers choose a document and a run to
   inspect its own results.
7. Research Q&A ranks extracted evidence and related records for each selected
   document, sends that context to Bedrock, and returns citations qualified by
   document ID, evidence ID, and page. Q&A accepts up to four completed documents.

Q&A retrieval currently uses keyword overlap against extracted evidence,
relationships, and events; it is not vector/embedding search and does not reread the
full OCR text. Claude is used for the answer generation and can also be selected
for the extraction run itself.

## Services and responsibilities

| Service | Responsibility |
|---|---|
| React frontend | Document selection, model selection, batch job progress, per-document results, comparisons, graph/timeline, and Q&A. |
| Shared API Gateway | Routes extraction requests alongside the existing OCR application APIs. |
| Processor Lambda | Lists OCR documents, starts and runs extraction jobs, calls the OCR API and Bedrock, persists results, and answers `/chat` requests. |
| Retrieval Lambda | Reads DynamoDB and S3 to return job status, results, and model comparisons. |
| QA Lambda | Maintains the separate `/api/extraction/qa` evidence-Q&A route. |
| Amazon Bedrock | Runs the selected model through the Converse API; model output is structured data, not a rendered graph. |
| DynamoDB Jobs table | Tracks queued/running/completed/failed extraction jobs and their status. |
| DynamoDB Results table | Indexes completed runs by document and job. |
| Existing OCR API and S3 | Provide completed OCR metadata and its presigned OCR JSON. |
| Extraction S3 prefix | Stores complete extraction JSON at `jrf-task/extractions/{document_id}/{model_id}/{job_id}.json`. |

Claude Haiku 4.5 and Sonnet 4.6 use the active US inference profiles from
`us-east-1`; this sends OCR text to US-region inference. Amazon Nova and Mistral
entries remain available in the model selector. Model access and profile availability
are account- and region-dependent. A live Haiku 4.5 extraction smoke test succeeded.
Sonnet 4.6 is listed as authorized, but its live invocation currently fails with
`INVALID_PAYMENT_INSTRUMENT`; the AWS Marketplace payment instrument must be fixed
before Sonnet can run.

The Relationships tab draws a compact, evidence-linked graph from extracted
subject/action/object relations and connects event actors to a chronological event
line. Event captions use the verified source quotation rather than a model-written
summary. The underlying relationship and event records remain available below the
graph and in their dedicated tabs; the graph is a view of model-extracted records,
not a claim that the source proves an unstated connection.

## Backend modules

| File | Responsibility |
|---|---|
| `backend/lambda_extraction_processor.py` | API routing, OCR retrieval, asynchronous job orchestration, S3/DynamoDB writes, and single-/multi-document Q&A. |
| `backend/extraction_chunker.py` | Sorts OCR text and table rows and emits bounded page-aware chunks. |
| `backend/extraction_pipeline.py` | Calls Bedrock, validates structured extraction and verbatim quotations, then aggregates document-level output. |
| `backend/extraction_models.py` | Allow-listed Bedrock model IDs, labels, regions, and token limits. |
| `backend/lambda_extraction_retrieval.py` | Job status, result listing/loading, health, and model-comparison endpoints. |
| `backend/lambda_extraction_qa.py` | Separate evidence-grounded `/api/extraction/qa` Lambda route. |
| `backend/*.zip` | Source bundles uploaded to the corresponding Lambda functions. |

Each Python module begins with a short module docstring describing its role.

## Frontend modules

| File | Responsibility |
|---|---|
| `frontend/src/App.js` | Navigation between Extract, Results, Research Q&A, and Compare Models. |
| `frontend/src/api.js` | HTTP client, including polling and multi-document chat requests. |
| `frontend/src/components/ExtractTab.js` | Selects up to four documents, chooses a model, starts jobs, and displays per-document status. |
| `frontend/src/components/ResultsTab.js` | Per-document result/run browser and tabs for themes, evidence, entities, relationships, timeline, governance, and chat. |
| `frontend/src/components/QATab.js` | Selects up to four extraction runs and asks a cross-document question. |
| `frontend/src/components/CompareTab.js` | Compares theme identification across model runs for a document. |

## Local frontend development

```bash
cd frontend
npm ci
npm start
```

The UI uses `REACT_APP_API_URL` when set; otherwise it calls the deployed extraction
API in `ap-southeast-2`. Ensure the API's CORS and authentication configuration
allows the local frontend origin.

## Backend deployment

The three Lambda bundles are `backend/processor.zip`, `backend/retrieval.zip`, and
`backend/qa.zip`. Build and update them from the `backend/` directory using the
function names and region in `ARCHITECTURE.md`. The infrastructure helper at
`infra/deploy_infra.sh` also provisions resources and API routes; review it before
running it against an account that already has these resources.

The frontend is intentionally not deployed by this workflow; verify it locally
before configuring its Amplify build.
