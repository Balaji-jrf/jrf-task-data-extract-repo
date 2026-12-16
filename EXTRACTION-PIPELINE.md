# Extraction pipeline (v2)

How a digitised document becomes research data, what the model is asked for, how
answers are checked, and how questions are answered. OCR itself is done by the
main app (Textract with LAYOUT and TABLES, figure crops); this pipeline starts
from that OCR JSON.

## 1. Input: the OCR JSON

The main app writes one JSON per document to S3 (`processed/…`) and its key to the
`jrf-task-ocr-DocumentOCR` row. The fields used here:

| Field | Content |
|---|---|
| `elements` | OCR lines: `page`, `text`, `confidence`, `bbox` |
| `layout` | Textract layout blocks: `text`, `title`, `section_header`, `header`, `footer`, `page_number`, `list`, `table`, `figure`, each with `page`, `bbox`, `text` |
| `tables` | `page`, `bbox`, `rows` (list of cell lists) |
| `figures` | `page`, `bbox`, `image_s3_key`, `crop_status` |

The worker reads the row and the JSON directly (DynamoDB + S3). If the IAM reads
are missing it falls back to the OCR API (`GET /document/{id}` → presigned URL).

## 2. Chunking (`extraction_chunker.py`, `layout-v2`)

Each page is rebuilt in reading order from its layout blocks:

- `title` and `section_header` become `## Heading`; `list` items become `- item`.
- `header` / `footer` blocks are dropped only when the same text repeats on more
  than one page (running heads). A one-off header is kept as text.
- `page_number` blocks give the printed page number, which is kept beside the
  PDF page: `[[PAGE 41 | printed p. 37]]`.
- Tables are rendered once, as pipe tables between
  `[TABLE T41.1 | page 41]` and `[END TABLE T41.1]`. OCR lines that fall inside a
  table's box are not repeated as text.
- Figures become `[FIGURE F41.1 | page 41]` markers with their caption if any.
- A page with no layout blocks falls back to its OCR lines in position order.

Whole pages are packed into chunks of up to `MAX_CHUNK_CHARS` (14,000). A page
that is too long on its own is split into parts; a long table is split by rows
with its header row repeated, and the current section heading is carried into
the next part so the model keeps context.

Each chunk records `document_id, chunk_index, page, page_end, pages, text,
char_count, table_ids, figure_ids, units, content_type`. `units` keeps the
position of every block, so quotes can be traced back to a page and box.

Example: the 259-page Dasara Assembly Vol 2 produced 133 chunks with the old
chunker and 89 with v2 (about 12k characters each, 115 tables), built in 0.07 s.

`build_pages(ocr)` also produces a per-page index (`page, printed, text, tables,
headings`) used by Q&A. It is cached at `jrf-task/extractions/{doc}/pages-layout-v2.json`.

## 3. Themes (`extraction_themes.py`)

The 18 BREATHE research themes T01–T18 are the fixed theme set for the evaluation study.
They are rows in the Entity Schema table (DynamoDB `jrf-task-data-EntityTaxonomy`), and the
live processor reads them there (`THEME_SOURCE=dynamodb`). Only active rows are used, and keys
starting with `__` (settings) are skipped. Each theme's name, description (with its research
questions), keywords and guidance are written into the prompt. With `THEME_SOURCE=builtin`, or
if the table can't be read, the same 18 names are used from code, without descriptions. Every
result records `theme_source` and the `theme_catalogue` it was run with, so old runs stay
interpretable.

## 4. Per-chunk extraction (`extraction_pipeline.py`)

One Bedrock Converse call per chunk, up to `EXTRACTION_MAX_CONCURRENCY` (4) in
parallel, temperature 0.1. botocore retries are off so there is a single retry
layer (the pipeline's own, with back-off on throttling).

The system prompt lists the themes and asks for one JSON object:

| Key | Content |
|---|---|
| `themes_found` | `theme_id`, status `PRESENT / PARTIAL / LIMITED / UNCERTAIN`, 2–3 sentence summary |
| `evidence` | `theme_id`, `page`, `source` (`text` or `table`), `table_id`, statement, 8–40 word exact quotation, confidence |
| `entities` | type, name as written, page, one-line context |
| `relationships` | subject, action, object, page, exact quotation |
| `events` | date of the event (not of publication), actors, location, page, exact quotation |
| `governance` | resource, actor, `theme_id`, arrangement (rights, access, financing, maintenance, revenue), page, quotation |

For table evidence the model copies a row's cell text in order, so it can be
matched back to the table.

### Cut-off and unreadable answers

Each model gets an output budget of `min(CHUNK_MAX_TOKENS, model limit)`: 10K for Nova
Lite/Pro, 16K for Nova 2 Lite and Claude, 8K for Ministral. (The earlier 3,500-token budget cut
Claude off on every chunk, so its runs came back empty while showing "completed".)

- **Cut off** (stop reason `max_tokens`): the excerpt is split in two at the page marker nearest
  the middle and each half is asked again. If a half is still cut off, the items it finished are
  kept (`salvage_json`).
- **Not JSON** (prose, reasoning, fences): asked once more with a reminder to return only JSON.
- **Small slips** in otherwise complete JSON (a list closed with `}`, trailing commas) are
  repaired (`repair_json`) before anything is retried. Nova 2 Lite does this on some chunks.
- The two document-level calls (theme summaries, 4,000 tokens; document understanding,
  1,500 tokens) go through `ask_json`: parse, repair or salvage, else ask once more.
- **Inference profiles:** a model with no on-demand access in the region carries an
  `invoke_id` in `extraction_models.py`. Nova 2 Lite is called as
  `global.amazon.nova-2-lite-v1:0`; the Lambda role must allow that inference profile ARN and
  the region-less foundation-model ARN `arn:aws:bedrock:::foundation-model/amazon.nova-2-lite-v1:0`.
- Each chunk is recorded as `ok`, `recovered` or `failed`. If more than half the chunks failed
  (`MAX_FAILED_CHUNK_SHARE`), the job is marked failed and the run is listed as `unreliable`, so an
  unusable run is never mistaken for "the model found nothing".

The result's `quality` block records, per section, how many items the model proposed, how many
survived validation and the rejection rate, plus failed / recovered / truncated chunk counts and
model calls. These are the numbers to report when comparing models.

## 5. Validation

`validate_chunk_result` keeps only what the source supports:

- Every quotation is searched on the cited page (whitespace and case
  normalised). If it is found on another page of the chunk, the page is
  corrected; if it is not found at all, the record is dropped.
- Evidence that matches a table row is tagged `source_type: "table"` with its
  `table_id` and box.
- Theme ids must exist in the catalogue; evidence below `MIN_EVIDENCE_CONFIDENCE`
  (0.6) is dropped.
- Entities must appear in the chunk text; governance rows need a quotation.

Chunk stats record proposed vs kept counts, tokens, and whether the output was
truncated.

## 6. Assembly

- Evidence, relationships, events and governance are de-duplicated and numbered
  (`E0001`, `R0001`, `EV0001`, `M0001`); entities (`EN0001`) are merged by type and name with
  their pages.
- Theme status is grounded: `PRESENT` needs at least 3 evidence items on at least
  2 pages; a theme claimed with no surviving evidence becomes `UNCERTAIN`; themes
  never mentioned are `NOT_FOUND`. Each theme has `evidence_count`, `page_refs`
  and `table_refs`.
- One synthesis call writes each found theme's summary from its chunk summaries.
- One document-understanding call reads a sample (opening pages, outline of
  headings, a middle and the end) and returns type, title, authority,
  publication date, period covered, subject, geography and structure.
- Every table cited by evidence is stored in `tables` (id, page, up to 60 rows, box)
  so the UI can show the rows inline.

Result JSON (top level): `document_id, doc_name, doc_tag, model_id, total_pages,
chunk_count, chunking {strategy, chunks, avg_chars, truncated_chunks,
failed_chunks}, theme_source, theme_catalogue, document_understanding, themes,
evidence, entities, relationships, events, governance_matrix, tables, usage
{input_tokens, output_tokens}, duration_seconds, completed_at`.

## 7. Resumable worker (`lambda_extraction_processor.py`)

`POST /process` writes a queued job and invokes the function asynchronously. The
worker:

1. Exits if the job is already completed/failed or the event's segment is stale.
2. Loads the OCR, themes and chunks, plus any saved progress from
   `jrf-task/extractions/_state/{job}.json`.
3. Extracts chunks until `WORKER_SAFETY_SECONDS` (330 s; a long answer can take ~5 min) before the Lambda timeout,
   saving progress and updating `chunks_done / chunks_total / stage` on the job.
4. If chunks remain, it invokes itself with `segment + 1` (at most
   `WORKER_MAX_SEGMENTS`, 12) and stops. Otherwise it assembles, saves the result,
   writes the Results row and deletes the state file.

Lambda's own async retries are set to 0, so a failure is reported once instead of
re-running the whole job. A payment error on a Marketplace model is reported in
plain words.

## 8. Q&A (`POST /api/extraction/chat`)

Q&A reads the whole document, not only extracted records:

1. Load the page index for each selected document (1–4) and, when present, the
   run's evidence.
2. Expand the question with keywords of themes whose names it mentions, then rank
   all pages and evidence with BM25.
3. Take the best pages per document within `CHAT_CONTEXT_CHARS` (42,000), plus the
   top evidence, and label each source `[S1]`, `[S2]`, … with document, PDF page and
   printed page.
4. The model answers in JSON with inline `[S#]` markers, key facts, entities and a
   quotation per cited source.
5. Each citation's quotation is checked word for word against its source;
   a quote that is not found is blanked and marked `quotation_verified: false`.

Response: `answer, key_facts, entities_mentioned, confidence, citations[{source_id,
kind, document_id, document_name, page, printed_page, evidence_id, theme_id,
tables, quotation, quotation_verified}], cited_evidence_ids, sources_considered,
usage`. A run is optional; without one, Q&A uses the pages only.

## 9. Comparing runs

`GET /api/extraction/compare/{document_id}?jobs=a,b` returns up to 6 runs keyed by
job id (so two runs of the same model stay separate) with their model, run time,
chunker, theme source, usage, counts and a per-theme comparison across runs.

## 10. Tests

`backend/test_extraction_features.py` (20 tests, no AWS needed) covers chunking
(layout headings, running heads, tables once, splits), validation (page
correction, table tagging, dropped quotes), grounded theme status, worker
continuation and resume, Q&A citation checks and run comparison.

```bash
cd backend && python -m unittest -q test_extraction_features
```
