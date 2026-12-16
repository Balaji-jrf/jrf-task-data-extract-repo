# How the AI is used

This page lists every place the Knowledge Vault calls an AI model, what the model sees and
returns, and what our own code checks afterwards. All calls go to **Amazon Bedrock** through
the Converse API, from the processor Lambda (`backend/extraction_pipeline.py`).

## In plain words

The model reads a few pages of OCR text together with our instructions and the 18 research
themes. It then writes its answer one word at a time, each time choosing a likely next word.
It does not look anything up and it does not remember earlier documents. Because it writes
likely text, it can change a word in a quotation, pick a nearby theme or miss something. Our
code therefore checks every quotation against the page text and drops what it cannot find.
The model's "confidence" is its own guess, not a measured accuracy.

## Models

Defined in `backend/extraction_models.py`. To add a model, add an entry there.

| Model | Registry id | Called as | Region | Output limit used | List price, USD per 1M tokens (in / out) |
|---|---|---|---|---|---|
| Amazon Nova Lite | `amazon.nova-lite-v1:0` | same | ap-southeast-2 | 10,000 | 0.06 / 0.24 |
| Amazon Nova Pro | `amazon.nova-pro-v1:0` | same | ap-southeast-2 | 10,000 | 0.80 / 3.20 |
| Amazon Nova 2 Lite | `amazon.nova-2-lite-v1:0` | `global.amazon.nova-2-lite-v1:0` (global inference profile) | global | 16,000 | 0.30 / 2.50 |
| Claude Haiku 4.5 | `us.anthropic.claude-haiku-4-5-20251001-v1:0` | US inference profile | us-east-1 and other US regions | 16,000 | 1.00 / 5.00 |
| Claude Sonnet 4.6 | `us.anthropic.claude-sonnet-4-6` | US inference profile | US | 16,000 | 3.00 / 15.00 |
| Mistral Ministral 3 8B | `mistral.ministral-3-8b-instruct` | same | ap-southeast-2 | 8,000 | 0.1545 / 0.1545 |

- Prices are approximate list prices (Dec 2026). They are used only for the cost estimate in
  the Evaluation tab. Check them against [Bedrock pricing](https://aws.amazon.com/bedrock/pricing/)
  and your bill before quoting them.
- **Data location:** Nova Lite, Nova Pro and Ministral run in Sydney. Claude runs in the US, and
  Nova 2 Lite on AWS's global service. Document text is processed there for those models.
- **Sonnet 4.6** is refused by AWS (`INVALID_PAYMENT_INSTRUMENT`) until the account has a valid
  payment method for AWS Marketplace.
- Temperature is 0.1 for every call. Runs still differ from one another, so run each model 3 times.

## Every AI call

| Call | When | Input | Output | Max tokens |
|---|---|---|---|---|
| Chunk extraction | Once per chunk (a few pages, up to 14,000 characters), 4 at a time | Instructions, the 18 themes (id, name, description, keywords, guidance), the OCR text with `[[PAGE n]]`, table and figure markers | JSON: themes found, evidence (statement + exact quotation + page + confidence), entities, relationships, events, governance | min(12,000, model limit) |
| Theme synthesis | Once per run, after all chunks | Up to 8 best evidence statements per theme | A 2 to 4 sentence summary per theme, with page citations | 4,000 |
| Document understanding | Once per run | Opening pages, heading outline, samples from the middle and end | Title, type, period, places, summary | 1,500 |
| Ask (Q&A) | Each question | The 14 best passages from all pages and evidence, ranked by BM25 (up to 42,000 characters) | Answer with `[S#]` citations, key facts | 2,500 |
| AI judge | "Run AI check" in the Evaluation tab | 20 sampled evidence items: theme, statement, quotation | For each: supported (yes, partly, no), on theme (yes, no), short reason | 4,000 |

The chunk prompt is in `build_chunk_system()` and the others are `THEME_SYNTHESIS_SYSTEM`,
`DOC_UNDERSTANDING_SYSTEM` (`extraction_pipeline.py`), `CHAT_SYSTEM`
(`lambda_extraction_processor.py`) and `JUDGE_SYSTEM` (`extraction_evaluation.py`).

Key rules in the chunk prompt:
- Quotations must be copied character for character.
- Table evidence carries the table id and the figures.
- Only themes the excerpt actually discusses.
- Original spellings are kept.
- No inferred causes.
- At most 30 evidence, 40 entities, 25 relationships, 25 events and 15 governance items per excerpt.
- Compact JSON only.

## Themes

The 18 BREATHE research themes (T01 to T18) are rows in DynamoDB `jrf-task-data-EntityTaxonomy`,
edited in the main app's **Entity Schema** tab. Each row has a name, a description (the
historical information to identify and the research questions), keywords and extraction
guidance, and all of these are written into the prompt. The processor reads them because
`THEME_SOURCE=dynamodb` is set on the Lambda. Without it, or if the table can't be read, it
uses the same 18 names built into `extraction_themes.py`, without descriptions. Every result
records `theme_source` and the full `theme_catalogue` it used.

## What our code checks after the model answers

1. **Cut off:** if the model stops at its output limit, the excerpt is split in two at a page
   marker and each half is asked again. If a half is still cut off, the finished items are kept.
2. **Not JSON:** small slips (a list closed with `}`, trailing commas) are repaired. Anything
   else is asked once more with "Return ONLY the JSON object".
3. **Grounding:** every quotation must be found in the page text (whitespace and OCR-style
   differences are normalised), and the page is corrected if the quote is on a neighbour.
   Entity names must appear in the text. Theme ids must be one of the 18. Evidence below 0.6
   confidence is dropped.
4. **Counting:** for each chunk we record how many items the model proposed and how many were
   kept. A run where more than half the chunks were unusable is marked `unreliable` and the job fails.
5. **Combining:** duplicates are removed, and a theme's status comes from its grounded evidence.

## Where AI output is stored

- The full result JSON goes to S3, under `jrf-task/extractions/{document_id}/{model}/{job_id}.json`.
- A summary row is written to DynamoDB `jrf-task-extraction-Results`.
- AI judge verdicts go to S3, under `jrf-task/evaluation/judge/{job_id}.json`.

The main app has a separate, older extraction path (`backend/ai_extractor.py` in
`jrf-task-main-application`). It writes `pending_review` records to `jrf-task-ocr-ExtractedRecords`
and also uses the Entity Schema themes.
