# BREATHE Knowledge Vault: historical document extraction

The Knowledge Vault is the extraction microfrontend of BREATHE. It starts from
documents that the main app has already digitised (Textract OCR with layout and
tables) and turns them into research data: themes, evidence with verbatim
quotations, entities, relationships, dated events and a governance matrix. It
also answers questions over one or several documents, with citations that open
the source page.

- Live site: https://data-extract.skillrouteai.com (built from branch `claude/project-thread-cusw5s`)
- Embedded in the main app as the **Knowledge Vault** tab: https://breathe-task1.skillrouteai.com
- Main app and its backend: `Balaji-jrf/jrf-task-main-application`

| Document | What it covers |
|---|---|
| [ARCHITECTURE.md](./ARCHITECTURE.md) | AWS resources, API routes, IAM, environment variables, storage layout, deployment |
| [EXTRACTION-PIPELINE.md](./EXTRACTION-PIPELINE.md) | Chunking, prompts, validation, themes, resumable worker, Q&A retrieval, result JSON |
| [frontend/README.md](./frontend/README.md) | UI structure, views, components, local development and tests |
| `READMe.md` | The original project brief (kept for reference) |

## End-to-end flow

```mermaid
flowchart TD
    U[Researcher picks a document and a model] --> F[Knowledge Vault UI]
    F -->|POST /api/extraction/process| P[Processor Lambda]
    P -->|job row| J[(Jobs table)]
    P -.async self-invoke.-> W[Worker segment]
    W -->|metadata + OCR key| D[(DocumentOCR table)]
    W -->|OCR JSON| S3[(S3: processed OCR)]
    W -->|active themes| T[(EntityTaxonomy table)]
    W --> C[Layout-aware chunker v2]
    C -->|page-packed chunks: text, headings, tables, figures| B[Bedrock Converse, 4 in parallel]
    B --> V[Validate: quote on page, entity in text, theme id known]
    V -->|state checkpoint| ST[(S3 _state)]
    ST -.time nearly up: next segment.-> W
    V --> A[Assemble: dedupe, grounded theme status, synthesis, document understanding]
    A -->|full result JSON| R3[(S3 extractions)]
    A -->|run summary| RT[(Results table)]
    F -->|runs, results, compare| RL[Retrieval Lambda]
    RL --> RT
    RL --> R3
    F -->|POST /api/extraction/chat| P
    P -->|BM25 over every page + evidence| B
```

1. The UI lists documents with completed OCR and starts a job with a model.
2. The Processor stores a queued job and invokes itself asynchronously.
3. The worker reads the OCR JSON directly from S3 using the DocumentOCR row, and
   loads the active themes from the Entity Schema (`jrf-task-data-EntityTaxonomy`).
   New or edited themes in the main app's Entity Schema tab are used by the next run.
4. The chunker builds each page from Textract layout blocks: headings, lists,
   paragraphs, tables rendered once as pipe tables, and figure markers. Running
   heads and footers that repeat across pages are removed, and printed page
   numbers are kept. Whole pages are packed into chunks of up to 14,000 characters.
5. Bedrock runs on up to four chunks at a time. Each answer is validated: every
   quotation must appear on the page it cites (the page is corrected when the
   quote is found on a neighbouring page), and table evidence carries its table id.
6. Long documents never hit the Lambda time limit: the worker saves progress to
   S3 and continues in a fresh invocation (up to 12 segments).
7. The full result goes to S3 and a summary row (model, run time, tokens,
   evidence, themes found) to the Results table. The UI lists every run.
8. Q&A ranks every page of the document (text, tables and layout) plus extracted
   evidence with BM25, sends the best sources to the model, and checks every
   quoted citation word for word.

## Using the app

- **Library**: every digitised document, filterable by the shared document tags
  (Historical Document, Policy Document, Archival Record, plus custom tags) that
  the main app stores in the database.
- **Results**: sections on the left (Overview, Themes, Evidence, Entities,
  Relationships, Timeline, Governance). Below them, **Runs** lists every
  extraction of this document with its model, date, run time and evidence count;
  filter by model and click a run to load it.
- **Relationships**: an interactive network. Drag, pan and zoom; colours show
  entity types; pick a theme to map only relationships on that theme's pages;
  click an entity to see its relationships, quotations, linked themes and events
  side by side; open it full screen.
- **Reader**: the PDF with everything the run found on each page.
- **Compare**: two runs or two documents side by side, with a theme alignment strip.
- **Ask**: research questions with numbered citations that open the cited page.

## Repository layout

```
backend/
  lambda_extraction_processor.py   API: documents, models, process, chat; async worker
  lambda_extraction_retrieval.py   API: health, jobs, results, compare
  extraction_chunker.py            Layout-aware chunker (layout-v2) and page index
  extraction_pipeline.py           Bedrock calls, prompts, validation, assembly
  extraction_themes.py             Themes from DynamoDB, built-in fallback
  extraction_models.py             Allow-listed Bedrock models
  test_extraction_features.py      Unit tests (no AWS needed)
frontend/                          React app (see frontend/README.md)
infra/
  deploy_infra.sh                  First-time provisioning of tables, role, Lambdas, routes
  update_lambdas.sh                Redeploy code + v2 IAM reads to the existing Lambdas
```

## Quick start

```bash
# frontend
cd frontend && npm ci && npm start          # http://localhost:3000 (PORT=3001 when run beside the main app)

# backend tests
cd backend && python -m unittest -q test_extraction_features

# deploy backend code to the existing Lambdas
./infra/update_lambdas.sh --dry-run         # build zips only
./infra/update_lambdas.sh                   # build, add IAM reads, update both Lambdas
```

Model notes: Claude Haiku 4.5 and Sonnet 4.6 use US inference profiles, so OCR
text is processed in a US region for those models. Sonnet 4.6 currently fails with
`INVALID_PAYMENT_INSTRUMENT` until the AWS Marketplace payment method is fixed.
