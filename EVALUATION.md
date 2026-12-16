# Evaluation: how the Evaluation tab measures each model

The Evaluation tab scores every extraction run in three ways, from cheapest to most trustworthy:

1. **Measured on every run**: computed from the stored result, with no reference needed.
2. **Checked by an AI judge**: a different Bedrock model reads a sample of 20 evidence items (RAGAS-style).
3. **Checked by the historian**: the historian's own reference answers and an item-by-item review.

Code: `backend/extraction_evaluation.py` (all the formulas), routes in
`backend/lambda_extraction_processor.py` (`_evaluation_route`), UI in
`frontend/src/components/views/EvaluationView.js` and `HumanReview.js`, and the
plain-language definitions in `frontend/src/lib/metrics.js`. Tests: `backend/test_evaluation.py`.

## Where to find it

- **Evaluation** in the sidebar shows every document. The **Evaluate** view inside a
  document shows only that document.
- Tabs: **Automated results**, **Human review**, **What the metrics mean**.
- The filter **Only runs with the 18 research themes** is on by default, so runs made
  with the old 7 themes don't mix in.

## Which runs count

| Run status | Meaning | In averages? |
|---|---|---|
| `ok` | The run recorded answer quality and most chunks were usable | Yes |
| `unreliable` | More than half the chunks gave unusable answers, or an old run was mostly cut off | No |
| `unknown` | Made before answer quality was recorded (before 16 Dec 2026) | No |

## 1. Measured on every run

| Metric | Formula | Notes |
|---|---|---|
| Evidence kept | number of evidence items in the result | The tab shows the average, with the lowest and highest of repeated runs in brackets |
| Checks passed | items kept ÷ items proposed, over all sections | An item fails if its quotation isn't found in the page text, its theme isn't one of the 18, its entity name isn't in the text, or its confidence is below 0.6 |
| Theme coverage | themes with at least one evidence item ÷ 18 | Low can mean a miss, or that the document doesn't cover the theme |
| Consistency | average Jaccard overlap between repeat runs of one model on one document with the same theme set | Compared on (page, theme) pairs for evidence. Only `ok` runs |
| Time per page | run seconds ÷ pages | Latency |
| Cost | input tokens × input price + output tokens × output price | List prices in `extraction_models.py` (`price_in`, `price_out`, USD per million tokens). An estimate |
| Run reliability | chunks failed, recovered, truncated | From the result's `quality` block |

## 2. AI judge (RAGAS-style)

Press **Run AI check** on a run in "Every run". The processor starts itself
asynchronously (`{"eval_judge": true, ...}`), so the page doesn't wait.

- 20 evidence items are sampled. The sample is the same every time for a given run.
- The judge is **Claude Haiku 4.5**, or **Nova Pro** when the run itself is Haiku, so a
  model never marks its own work.
- For each item the judge sees the theme (name and description), the statement and the
  quotation, and answers two questions:
  - **Faithfulness:** is the statement supported by the quotation? Yes counts 1, partly 0.5, no 0.
  - **Theme relevance:** is the quotation really about that theme? This is the extraction
    version of RAGAS context precision.
- Result stored in S3 at `jrf-task/evaluation/judge/{job_id}.json`, with each verdict and a short reason.
- Running it needs a BREATHE sign-in.

For the paper, report how often the judge agrees with the historian on the same items.

**Caveat:** Haiku runs are judged by Nova Pro and all other runs by Haiku, so the two groups
are not marked by the same judge. Compare Haiku's scores with the others' with care. A judge
that is not among the compared models would be fairer: Sonnet, once billing allows, or
judging every run with both models.

## 3. Historian review

The review needs a BREATHE sign-in. Open the tab through Knowledge Vault in the main app.
The reviewer's name comes from the account.

**Step 1, My reference** (per document): the historian reads the PDF and records the
correct evidence, events, entities and relationships, with page and theme, **before
opening any AI run**. Pages can be marked as fully read. The first time the historian
opens a run in step 2, that moment is stored (`first_review_at`). Reference items added
or changed after it don't count toward recall, because they may have been prompted by
AI output.

**Step 2, Review a run**: the PDF is on the left and the run's items on the right (the
list scrolls on its own). For each item: **Correct**, **Partly** or **Wrong**, and for
Partly or Wrong, what is wrong:

| Error type | Meaning |
|---|---|
| Not in the document | Invented or unsupported |
| Wrong theme | Filed under the wrong research theme |
| Wrong date | Date or order of an event is wrong |
| Wrong person, place or body | Entity misidentified |
| OCR misreading | The OCR text itself was wrong |
| Reads too much into it | Over-interpretation |

The historian also marks which reference items the run found, adds anything the run
missed, and gives four 1 to 5 ratings: factual accuracy, historical interpretation,
completeness and evidence support. **Blind review** (on by default) hides the model
name and shows a neutral label such as "Output 3F".

### Human metrics

| Metric | Formula |
|---|---|
| Precision | (correct + 0.5 × partly) ÷ items reviewed |
| Recall (from reference) | (found + 0.5 × partly found) ÷ reference items written before the first review |
| Recall (without reference) | (correct + 0.5 × partly) ÷ (that + items added as missed); only when the review is marked complete |
| F1 | 2 × precision × recall ÷ (precision + recall) |
| Chronology accuracy | reviewed events without a "wrong date" error ÷ reviewed events |
| Unsupported claims | items marked "not in the document" ÷ items reviewed |
| Historian rating | mean of the four 1 to 5 ratings |

Recall and F1 stay empty until every reference item is marked, or the review is marked
complete. Several reviewers of one run are averaged, and empty reviews are ignored.

## Storage (S3 bucket `jrf-task-ocr-931092012939-ap-southeast-2`)

```
jrf-task/evaluation/
├── metrics/{job_id}.json                         cached run metrics (recomputed when METRICS_VERSION changes)
├── judge/{job_id}.json                           AI judge verdicts
├── references/{document_id}/{reviewer}.json      historian's own answers + first_review_at
└── reviews/{document_id}/{job_id}/{reviewer}.json one review: items, missed, ratings, metrics
```

## API (processor Lambda)

| Method | Path | Sign-in | Purpose |
|---|---|---|---|
| GET | `/api/extraction/evaluation` | no | Every run with its metrics, judge and human summary |
| GET | `/api/extraction/evaluation/{document_id}` | no | The same for one document |
| GET | `/api/extraction/evaluation/{document_id}/{job_id}/judge` | no | AI judge result |
| POST | `/api/extraction/evaluation/{document_id}/{job_id}/judge` | yes | Start the AI judge |
| GET, POST | `/api/extraction/evaluation/{document_id}/{job_id}/reviews` | yes to save | Reviews of a run; GET also records that the reviewer has seen AI output |
| GET, POST | `/api/extraction/evaluation/{document_id}/reference` | yes | The reviewer's reference for a document |

Sign-in is checked by calling the main app's `GET /auth/me` with the caller's token.

## Recommended protocol for the paper

1. Fix the inputs: the 18 themes, the same prompt version and the same chunker for every run.
2. Run each model **3 times** per document. Repeat runs differ a lot: Nova Lite gave 6
   and then 22 evidence items on identical settings.
3. Soumya writes the reference for 2 or 3 documents (about 10 pages) first, then reviews
   runs blind. A second annotator repeats 20 to 30% of the work, for agreement.
4. Run the AI check on every run, and compare it with the historian's verdicts.
5. Report the means and spread over runs, and leave `unreliable` and `unknown` runs out.

## Not built yet

- Q&A metrics (answer relevancy, context precision, context recall). They need an agreed
  set of research questions, and reference answers, per document.
- The reason each item was rejected, plus a fuzzy match score, to separate near-verbatim
  quotes from invented ones.
- OCR error rate (CER and WER) against corrected transcripts.
