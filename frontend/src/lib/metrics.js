/**
 * Plain-language definitions of every evaluation metric, shown as tooltips,
 * column help and the Metric guide. `needs` says what the number depends on.
 */
export const METRICS = [
  // Measured on every run, no reference needed
  { id: 'grounding_rate', label: 'Checks passed', group: 'auto', needs: 'Nothing extra', unit: '%',
    text: 'Share of the items the model proposed that passed our automatic checks: the quotation was found in the page text, the theme is one of the 18, and the model was confident enough. Failed items are dropped before you see them.' },
  { id: 'theme_coverage', label: 'Theme coverage', group: 'auto', needs: 'Nothing extra', unit: '%',
    text: 'How many of the 18 research themes got at least one piece of evidence. A low number can mean the model missed things, or that the document is not about those themes.' },
  { id: 'evidence', label: 'Evidence kept', group: 'auto', needs: 'Nothing extra',
    text: 'Number of evidence items that passed the checks. More is not better by itself: only the historian can say how many are correct.' },
  { id: 'consistency', label: 'Consistency', group: 'auto', needs: 'Two or more runs of the same model', unit: '%',
    text: 'How much two runs of the same model on the same document agree (same pages and themes). Low consistency means a single run is not a reliable measure.' },
  { id: 'seconds_per_page', label: 'Time per page', group: 'auto', needs: 'Nothing extra',
    text: 'Processing time divided by the number of pages. Latency in the evaluation plan.' },
  { id: 'cost_usd', label: 'Cost per document', group: 'auto', needs: 'Nothing extra',
    text: 'Estimated AWS charge for the run, from tokens read and written times the list price. An estimate, not an invoice.' },
  { id: 'reliable', label: 'Run reliability', group: 'auto', needs: 'Nothing extra',
    text: 'Whether the model gave usable answers. A run where more than half of the parts failed is marked unreliable and left out of averages.' },
  // LLM judge (RAGAS-style)
  { id: 'faithfulness', label: 'Faithfulness', group: 'judge', needs: 'A second AI model as judge', unit: '%',
    text: 'For a sample of 20 evidence items, a different AI model checks whether each statement is actually supported by its quotation (RAGAS faithfulness). Partly supported counts half.' },
  { id: 'theme_relevance', label: 'Theme relevance', group: 'judge', needs: 'A second AI model as judge', unit: '%',
    text: 'For the same sample, whether the quotation really is evidence about the theme it was filed under. This is the extraction version of RAGAS context precision.' },
  // Historian
  { id: 'precision', label: 'Precision', group: 'human', needs: 'Historian review', unit: '%',
    text: 'Of the items the historian checked, how many were correct. Partly correct counts half.' },
  { id: 'recall', label: 'Recall', group: 'human', needs: 'Historian review', unit: '%',
    text: 'Of everything that should have been found, how much the model found. Measured against the historian\'s own reference, written before seeing any AI output, or else from the items she adds as missed once a run is fully checked.' },
  { id: 'f1', label: 'F1 score', group: 'human', needs: 'Historian review', unit: '%',
    text: 'One number that balances precision and recall. High only when the model is both correct and complete.' },
  { id: 'chronology_accuracy', label: 'Chronology accuracy', group: 'human', needs: 'Historian review', unit: '%',
    text: 'Share of reviewed events whose date the historian did not mark as wrong.' },
  { id: 'hallucination_rate', label: 'Unsupported claims', group: 'human', needs: 'Historian review', unit: '%',
    text: 'Share of reviewed items the historian marked as not in the document. Lower is better.' },
  { id: 'rating_mean', label: 'Historian rating', group: 'human', needs: 'Historian review',
    text: 'Average of the four 1 to 5 ratings: factual accuracy, historical interpretation, completeness and evidence support.' },
  // Q&A (Ask) metrics
  { id: 'answer_relevancy', label: 'Answer relevancy', group: 'qa', needs: 'A fixed set of research questions',
    text: 'For the Ask feature: does the answer address the question asked? Measured once a question set is agreed.' },
  { id: 'context_precision', label: 'Context precision', group: 'qa', needs: 'A fixed set of research questions',
    text: 'For the Ask feature: are the passages retrieved for an answer relevant to the question?' },
  { id: 'context_recall', label: 'Context recall', group: 'qa', needs: 'A fixed set of research questions and reference answers',
    text: 'For the Ask feature: do the retrieved passages contain everything needed for the correct answer?' },
];

export const METRIC = Object.fromEntries(METRICS.map(m => [m.id, m]));

export const GROUPS = {
  auto: { label: 'Measured on every run', note: 'Computed automatically from each run. No reference needed.' },
  judge: { label: 'Checked by an AI judge', note: 'A different AI model checks a sample of each run, as in RAGAS. Click “Run AI check” on a run.' },
  human: { label: 'Checked by the historian', note: 'Come from the Human review tab. These are the numbers to trust most.' },
  qa: { label: 'For the Ask feature (next step)', note: 'Need an agreed list of research questions per document.' },
};

export const RATINGS = [
  { id: 'accuracy', label: 'Factual accuracy', hint: 'Are the extracted facts true to the document?' },
  { id: 'interpretation', label: 'Historical interpretation', hint: 'Are themes, actors and relationships read correctly in context?' },
  { id: 'completeness', label: 'Completeness', hint: 'Is anything important missing?' },
  { id: 'evidence_support', label: 'Evidence support', hint: 'Does each item have a quotation that really supports it?' },
];

export const ERROR_TYPES = [
  { id: 'not_in_document', label: 'Not in the document' },
  { id: 'wrong_theme', label: 'Wrong theme' },
  { id: 'wrong_date', label: 'Wrong date' },
  { id: 'wrong_entity', label: 'Wrong person, place or body' },
  { id: 'misread_ocr', label: 'OCR misreading' },
  { id: 'over_interpretation', label: 'Reads too much into it' },
  { id: 'other', label: 'Other' },
];

export const pct = v => (v === null || v === undefined ? '–' : `${Math.round(v * 100)}%`);
export const usd = v => (v === null || v === undefined ? '–' : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);
export const secs = v => (v === null || v === undefined ? '–' : v < 10 ? `${v.toFixed(1)} s` : `${Math.round(v)} s`);
export const mean = xs => { const v = xs.filter(x => x !== null && x !== undefined); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
