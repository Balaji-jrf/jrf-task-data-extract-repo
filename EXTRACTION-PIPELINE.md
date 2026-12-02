# Data extraction pipeline

This guide explains what happens after OCR has finished, what the language model
is asked to return, and how the application turns those results into a reviewable
document view. OCR is performed by the existing OCR service; this project starts
from its completed document and OCR output.

## At a glance

```mermaid
flowchart TD
    A[Researcher selects a completed OCR document and model] --> B[React frontend]
    B -->|Start extraction| C[Shared API Gateway]
    C --> D[Extraction Processor Lambda]
    D -->|Read document metadata and signed OCR URL| E[Existing OCR API]
    E -->|OCR JSON URL| F[(Existing OCR JSON in S3)]
    D -->|Download OCR JSON| F
    D --> G[Page-aware chunker]
    G -->|Text and table chunks| H[Amazon Bedrock Converse]
    H -->|Structured JSON per chunk| I[Validate and merge]
    I -->|Full result JSON| J[(Extraction results in S3)]
    I -->|Job status and result summary| K[(DynamoDB)]
    B -->|Poll and load completed result| L[Retrieval Lambda]
    L --> J
    L --> K
    B --> M[Results, relationship map, timeline, and Q and A]
```

The model extracts records; it does not draw the relationship map. The frontend
renders the map and timeline from the returned relationships, events, entities,
and their source pages.

## Step by step

1. **Choose a document and model.** The frontend lists documents whose OCR has
   completed. The user selects a document and an allow-listed model, then starts
   an extraction. No file is uploaded again and OCR is not repeated.
2. **Create a job.** The API Gateway routes the request to the Extraction
   Processor Lambda. It creates a job record and starts the longer extraction
   work asynchronously. The frontend uses the returned job ID to check progress.
3. **Get the OCR material.** The worker calls the existing OCR API at
   `/document/{document_id}`. It uses the returned OCR JSON presigned URL to read
   recognized text, page numbers, bounding boxes, and tables from the existing
   OCR S3 storage. The same document endpoint can provide a presigned URL for the
   original file when the frontend needs to show a cited source page.
4. **Build text chunks.** The chunker normalizes OCR text, orders items on each
   page from top to bottom and left to right when bounding boxes are available,
   and    formats table rows as text. It groups pages and bounds chunks by the
   configured character limit (10,000 characters by default). Chunk metadata
   keeps the document ID, page range, chunk number, content type, and available
   bounding box.
5. **Ask the model for records.** The Processor makes one Bedrock Converse call
   per text chunk, with up to four chunks processed concurrently by default.
   Results are combined in source order. The prompt asks for the research
   categories below in one JSON object. A separate, smaller call produces
   document-level metadata from the first two chunks (up to 4,000 characters).
6. **Check and combine the answer.** The backend parses the JSON, validates
   fields, rejects unsupported quotations, numbers records, merges duplicate
   entity names, and combines theme findings across chunks. The returned pages
   come from the OCR chunk that supported each finding.
7. **Save and display.** The complete result is written to the extraction S3
   prefix. DynamoDB stores job progress and a compact result index. The Retrieval
   Lambda serves job status, result summaries, complete results, and comparisons.
   The frontend displays the records and uses their page references to open the
   original document at a cited page.

## What the model is instructed to extract

Each chunk prompt tells the model to act as a historical research analyst for
South Asian administrative and environmental history (1800–1948). It requests:

| Output | What it means |
|---|---|
| `themes_found` | Findings for the configured research themes, with a status (`PRESENT`, `PARTIAL`, `LIMITED`, or `UNCERTAIN`) and a short explanation. Themes not found in any chunk are added during aggregation as `NOT_FOUND`. |
| `evidence` | A specific statement tied to a theme, an exact source quotation, and a confidence score. Evidence below 0.65 confidence is excluded. |
| `entities` | People, officers, institutions, communities, villages, locations, water bodies, land, infrastructure, and events, with the name as printed and its context. |
| `relationships` | A subject, an action or relationship, an object, and the exact words supporting that relationship. |
| `events` | A source-worded event description, the event date or period (not the document's publication date), actors, location, and the supporting quotation. |
| `governance` | The resource, responsible actor, and a description of stated access, rights, financing, or maintenance arrangements. |

Important instructions in the prompt:

- Keep names and place spellings as they appear in the OCR.
- Do not invent facts, causes, purposes, or consequences.
- Use exact quotations: evidence quotations are 8–35 words; relationship and
  event quotations are 8–30 words.
- Omit a relationship or event if a valid exact quotation cannot be supplied.
- An event description must be the source wording, not a model-written summary.
- Return empty arrays for sections with no findings, and return JSON without
  surrounding prose or Markdown.

The document-understanding call separately requests the document type, title,
author or issuing authority, publication date, historical period covered, main
subject, geographic focus, and document structure. The prompt distinguishes the
publication date from the dates of events described in the document.

## Result shape

The saved result has a document-level summary and arrays for the extracted
records. A simplified example is:

```json
{
  "document_understanding": {
    "document_type": "Government Report",
    "title": "Example report",
    "historical_period_covered": "1880-1900"
  },
  "themes": [
    {
      "theme_id": "T10",
      "theme_name": "Financing and maintenance of environmental infrastructure",
      "status": "PRESENT",
      "summary": "The report describes repair work and its funding.",
      "page_refs": [4]
    }
  ],
  "evidence": [
    {
      "evidence_id": "E0001",
      "theme_id": "T10",
      "statement": "The district officer authorized repairs to a tank.",
      "quotation": "The district officer authorized repairs to the tank.",
      "page": 4,
      "confidence": 0.9
    }
  ],
  "entities": [
    {
      "entity_id": "EN0001",
      "entity_type": "officer",
      "name": "District officer",
      "description": "Authorized repairs to the tank.",
      "pages": [4]
    }
  ],
  "relationships": [
    {
      "rel_id": "R0001",
      "subject": "District officer",
      "action": "authorized repairs to",
      "object": "Kere tank",
      "quotation": "The district officer authorized repairs to the Kere tank.",
      "page": 4
    }
  ],
  "events": [
    {
      "event_id": "EV0001",
      "date": "1892",
      "description": "The district officer authorized repairs to the Kere tank.",
      "actors": ["District officer"],
      "location": "Kere",
      "quotation": "The district officer authorized repairs to the Kere tank.",
      "page": 4
    }
  ],
  "governance_matrix": []
}
```

The example is illustrative, not a prediction of what a particular document will
contain. The backend attaches IDs and page numbers to records; the model does not
choose those IDs.

## Validation and display

- The backend checks that evidence, relationship, and event quotations are
  present in the OCR text for their source chunk. Matching normalizes whitespace
  and ignores letter case; it does not prove that the interpretation is correct.
- Invalid or unsupported records are not treated as verified facts. Researchers
  should review the original source before relying on an interpretation.
- Duplicate entities are merged by entity type and case-insensitive name, with
  their source pages retained.
- The frontend builds relationship edges from `subject`, `action`, and `object`,
  links event actors and places to the chronological event line, and shows
  related facts and page references when an entity or event is selected.
- Selecting a source page asks the OCR API for the document's temporary signed
  URL and opens that page in the browser's PDF viewer. It does not expose a
  permanent public S3 URL.

Research Q&A searches the selected extraction records using keyword overlap,
then asks the chosen Bedrock model to answer from that context. Citations
identify the source document, evidence record, and page. Q&A currently uses the
extracted records rather than vector embeddings or a fresh search of the full
OCR text.

## Large-document runtime settings

The processor uses 10,000-character chunks and processes up to four chunks at a
time by default. `MAX_CHUNK_CHARS` and `EXTRACTION_MAX_CONCURRENCY` can tune
those settings; concurrency is intentionally capped at eight to limit bursts
against Bedrock. The processor Lambda is configured with 3,008 MB of memory and
a 900-second timeout, and the frontend polls for up to 16 minutes so it can
observe the Lambda's terminal state. These settings reduce serial wait time and
give the worker more memory/CPU, but do not guarantee every very large document
will finish within one invocation. Higher memory and parallel calls can increase
AWS and model usage costs.

## Code and storage map

| Component | Responsibility |
|---|---|
| `backend/lambda_extraction_processor.py` | API routing, OCR metadata retrieval, asynchronous job work, and Q&A requests. |
| `backend/extraction_chunker.py` | Orders and formats OCR text and tables into bounded chunks with page metadata (10,000 characters by default). |
| `backend/extraction_pipeline.py` | Bedrock prompts, bounded parallel chunk calls, JSON parsing, quotation checks, IDs, and aggregation. |
| `backend/extraction_models.py` | Allow-listed model IDs, labels, regions, and token limits. |
| `backend/lambda_extraction_retrieval.py` | Job status, result listing/loading, health, and model comparison. |
| `backend/lambda_extraction_qa.py` | Separate evidence-Q&A API route. |
| `jrf-task/extractions/{document_id}/{model_id}/{job_id}.json` | S3 location for a complete result. |
| DynamoDB Jobs and Results tables | Job progress and compact indexes for completed results. |
