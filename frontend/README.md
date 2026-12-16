# Knowledge Vault frontend

React 19 (Create React App 5) with react-pdf 9 for source pages. No UI framework:
one stylesheet (`src/App.css`) with design tokens at the top and responsive rules
at the bottom (1200 px, 900 px, 560 px).

## Run and test

```bash
npm ci
npm start                 # http://localhost:3000; use PORT=3001 beside the main app
CI=true npm test          # jest + Testing Library
npm run build             # production build in build/
```

`REACT_APP_API_URL` overrides the API base URL (default: the shared
`jrf-task-ocr-api` in ap-southeast-2). Deployed by Amplify from `main` to
https://data-extract.skillrouteai.com.

## Embedding

When the main app shows this site in its Knowledge Vault tab, `lib/embed.js`
performs the handshake: the iframe posts `BREATHE_EXTRACTION_READY`, the parent
answers with `BREATHE_EXTRACTION_AUTH` (token and user), and `api.js` sends that
token as `Authorization: Bearer …`. Standalone, the token is read from
`localStorage.breathe_auth`.

## Structure

```
src/
  App.js                    Shell: sidebar, top bar (breadcrumb, view switch, Run), views
  api.js                    API client; fetchDocumentTags() reads the shared tag list
  App.css                   All styles
  lib/
    format.js               Titles, model names, dates, durations, status tones, page density
    useResult.js            Cached hooks: useRuns(documentId), useResult(documentId, jobId)
    embed.js                Parent-frame handshake
    useSourceUrl.js         Presigned source PDF URL for a document
    metrics.js              Plain-language definitions of every evaluation metric, ratings, error types
  components/
    Sidebar.js              Documents grouped by tag, search, New extraction, Evaluation
    NewExtraction.js        Pick documents and a model, start runs, live progress (stage, chunks)
    RunsPanel.js            Every run of the open document, model filter chips
    sections.js             Overview, Themes, Evidence, Entities, Relationships, Timeline,
                            Governance, plus PageChip, StatusPill, TableBlock
    RelationGraph.js        Interactive relationship network
    Panel.js                Dock / pop-out / full-view container (used for the PDF)
    PdfViewer.js            react-pdf viewer with zoom, page strip and quote highlight
    Icon.js                 Inline stroke icon set
    views/
      LibraryView.js        All documents, tag filter (shared tags + custom + Untagged)
      ResultsView.js        Section rail + runs, section content, PDF panel
      ReaderView.js         PDF with everything cited on the current page
      CompareView.js        Two runs or two documents side by side, theme alignment strip
      AskView.js            Q&A with inline [S#] citations and verified quotations
      EvaluationView.js     Evaluation: model table, bar charts, theme heatmap, every run, metric guide
      HumanReview.js        Step 1 historian reference, step 2 blind item-by-item review beside the PDF
      Evaluation.css        Styles for the two files above
```

## Behaviour notes

- **Evaluation**: opened from the sidebar (all documents) or the **Evaluate** view of a
  document. Saving a reference, a review or starting the AI check needs the BREATHE
  token, so use it inside Knowledge Vault in the main app. Formulas: `../EVALUATION.md`.

- **Runs**: listed under the section rail, newest first, with model, date and
  time, evidence count, themes found, run time and tokens when the backend
  recorded them. Chips filter by model. The selected run drives every section.
- **Document tags**: the list comes from `GET /api/database/taxonomy`
  (`settings.document_tags`, edited in the main app's Entity Schema tab). Tags on
  documents that are not in the list show as custom (dashed chip); documents with
  no tag (or the legacy value "Untagged") show under Untagged.
- **Relationship network** (`RelationGraph.js`): nodes are subjects and objects of
  relationships, coloured by entity type (People, Institutions, Places &
  communities, Water, Land & infrastructure, Other) and sized by number of links.
  A small force layout runs once and is fitted to the canvas; up to 70 of the most
  connected entities are drawn. Drag nodes, drag the background to pan, scroll or
  use the buttons to zoom. Clicking a node opens a side panel with its
  description, pages, linked themes (by shared pages), relationships with
  quotations and events. The theme selector keeps only relationships cited on that
  theme's pages. The expand button opens the map as a full-screen pop-up (Esc closes).
- **Evidence and tables**: evidence from a table shows its table id; clicking it
  shows the stored rows inline. Themes list the tables they cite.
- **Governance**: grouped by resource, actor and arrangement per row, optional
  quotations.
- **Ask**: works with or without a run. Citation numbers in the answer open the
  cited page; each source shows its page, printed page and whether the quotation
  was verified. Answers from the older backend (evidence ids only) still render.
- **Small screens**: the document sidebar becomes an overlay with a scrim; the
  section rail and runs become a drawer opened from the section title button.
