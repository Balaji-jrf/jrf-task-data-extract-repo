# JRF Task – Historical Document Data Extraction Micro Frontend

## 1. Project Overview

Develop an independent micro frontend application for extracting structured historical information from digitised archival and historical documents.

This application will be part of the existing micro frontend ecosystem. It must integrate with the existing OCR service and use Amazon Bedrock for document understanding, evidence extraction, relationship identification, and historical data analysis.

The application should support different document types and multiple foundation models.

## 2. Existing Project Inspection – Mandatory First Step

Before development, inspect the existing project and AWS environment.

### Existing project folder

Locate and inspect:

`JRF task LLM AWS plan`

This folder contains existing frontend and backend implementations and APIs.

In particular:

- Identify the existing OCR API.
- Understand its request and response formats.
- Identify how documents are submitted.
- Understand how OCR text, page numbers, layout blocks, tables, and metadata are returned.
- Identify existing authentication and API integration methods.
- Check whether existing services can be reused.

### Existing micro frontend applications

Inspect other micro frontend applications and their associated backend code.

Understand:

- Frontend framework and project structure.
- Shared components and design conventions.
- Routing and navigation.
- Authentication and authorization.
- API integration patterns.
- AWS resource configurations.
- Existing deployment approach.

Reuse existing patterns where appropriate. Do not unnecessarily duplicate existing functionality.

**Important:** The new extraction application must remain an independent micro frontend. Do not modify or disrupt existing applications.

## 3. New Application Folder

The new application folder is:

`GRF task data extraction`

Keep all new application code, configuration, documentation, and supporting files within this project structure, unless an existing shared repository convention requires otherwise.

## 4. AWS Architecture and Resource Naming

Use AWS managed services.

### Backend architecture

- Amazon API Gateway – backend API endpoints.
- AWS Lambda – backend business logic and processing orchestration.
- Amazon Bedrock – LLM-based document analysis and extraction.
- Existing dedicated Amazon S3 bucket – document and processing data storage.
- Database – structured extraction results, metadata, entities, relationships, and historical events. Inspect existing database resources before selecting or creating one.
- Existing OCR API – document OCR and layout extraction.

Do not introduce FastAPI or another dedicated backend server.

### Resource naming convention

Use the prefix:

`jrf-task`

Apply this prefix consistently to newly created:

- API Gateway APIs and stages.
- Lambda functions.
- IAM roles and policies where naming permits.
- Database resources.
- S3 folders or prefixes.
- CloudWatch log groups.
- Other AWS resources.

Do not use `GRF` as the resource naming prefix.

### AWS resource reuse

Before creating a resource:

1. Inspect whether an appropriate resource already exists.
2. Check whether it can be reused safely.
3. Reuse existing dedicated storage and shared infrastructure where appropriate.
4. Create new resources only when necessary.
5. Document all newly created resources.

Do not create duplicate S3 buckets or duplicate OCR services.

## 5. Overall Application Workflow

The application should follow this processing flow:

1. User uploads or selects a document through the React micro frontend.
2. The frontend calls the existing OCR API.
3. The OCR API processes the document and returns OCR text and associated metadata.
4. The new backend receives the OCR response.
5. The backend prepares the document for LLM processing.
6. Amazon Bedrock processes the document using the selected foundation model.
7. The application extracts themes, entities, evidence, relationships, events, and chronology.
8. The extraction output is validated and stored.
9. The frontend displays the structured results.
10. Researchers can compare model outputs, explore relationships, and ask questions about the documents.

Do not repeat OCR processing when OCR results are already available.

## 6. OCR Input and Document Handling

The application must not be designed for only one specific document format or structure.

It should support different types of historical and administrative documents, including:

- Historical books.
- Government reports.
- Administrative records.
- Census documents.
- Gazetteers.
- Speeches.
- Petitions and letters.
- Court and revenue records.
- Policy documents.
- Financial reports.
- Research papers.
- Documents containing tables and lists.

Preserve the OCR response and its original structure.

Important metadata includes:

- Document identifier.
- Original filename.
- Page number.
- OCR text.
- Text block identifier.
- Reading order.
- Layout information.
- Heading and paragraph information.
- Table content.
- OCR confidence, when available.

The application must maintain the relationship between extracted information and its original document and page.

Use dynamic, token-aware chunking. Do not assume that every document has the same number of pages or that a fixed number of pages should form one chunk.

## 7. Amazon Bedrock – Multi-Model Processing

Integrate Amazon Bedrock through AWS Lambda.

The architecture should allow multiple supported foundation models to process the same OCR input.

Initial model integration should consider:

- Amazon Nova models.
- Anthropic Claude models.
- Meta Llama models, where available and enabled.

Inspect the current AWS account, region, model availability, and permissions before implementation.

Create a common model integration layer so that models can be selected and compared without changing the extraction pipeline.

Where supported, use the Amazon Bedrock Converse API for consistent model interaction.

### Model comparison

Allow researchers to:

- Select a model.
- Process the same document or document section with different models.
- Compare extracted themes.
- Compare evidence and quotations.
- Compare entities and relationships.
- Identify missing or conflicting information.

Do not automatically merge conflicting model outputs. Preserve each model's result separately and make differences visible.

## 8. LLM Extraction Pipeline

Use a common extraction workflow for every document.

### Stage 1 – Document understanding

Identify:

- Document type.
- Title.
- Author or issuing authority.
- Publication date.
- Historical period covered.
- Document structure.
- Main subject.

Keep publication date separate from historical event dates.

### Stage 2 – Theme identification

Assess the document against the following 18 research themes:

1. Princely-state governance and political authority.
2. Administrative and institutional transformations.
3. Historical systems of environmental governance.
4. Colonial knowledge production and classification.
5. Land and water rights, including customary rights.
6. Commons and collective resource management.
7. Institutional actors and local powerholders.
8. Negotiations, petitions and contestations.
9. Differential resource access and social hierarchy.
10. Financing and maintenance of environmental infrastructure.
11. Revenue extraction and agrarian obligations.
12. Historical experiences of environmental distress.
13. Sanitation, conservancy and environmental health.
14. Cultural, customary and spiritual practices.
15. Historical settlement transformation.
16. State interventions and differentiated beneficiaries.
17. Historical continuities and institutional change.
18. Historical representations of populations and environments.

For each theme, return one status:

- PRESENT
- PARTIAL
- LIMITED
- NOT_FOUND
- UNCERTAIN

Include supporting evidence and page references wherever available.

### Stage 3 – Evidence extraction

For each relevant finding, capture:

- Evidence ID.
- Theme.
- Extracted statement.
- Exact source quotation.
- Document identifier.
- Page number.
- Relevant text block.
- Evidence status.
- Model name.
- Confidence, if provided.

Do not invent information or paraphrase a quotation as if it were the original text.

### Stage 4 – Entity extraction

Identify relevant entities, including:

- People.
- Administrative officers.
- Institutions.
- Communities.
- Villages and settlements.
- Geographic locations.
- Water bodies.
- Land and property.
- Infrastructure.
- Historical events.

Preserve the original names and spellings from the document.

### Stage 5 – Relationship extraction

Focus on relationships and actions, not only lists of named entities.

Examples:

- An officer authorized the repair of a tank.
- A cultivator submitted a petition requesting irrigation access.
- A community was assigned maintenance responsibility.
- An institution collected land revenue.
- An authority granted land to a particular institution.

For every relationship, capture:

- Subject.
- Action or relationship.
- Object.
- Supporting quotation.
- Page number.
- Document identifier.
- Evidence status.

Only extract relationships supported by the source.

### Stage 6 – Events and chronology

Identify:

- Historical event.
- Event date or period.
- Actors involved.
- Location.
- Action or change.
- Supporting evidence.
- Source page.

Do not confuse the date of publication with the date of the historical event.

### Stage 7 – Governance and resource matrix

Where the source provides sufficient evidence, identify:

- Resource.
- Responsible institution or actor.
- Rights or access arrangements.
- Financing.
- Maintenance responsibilities.
- Petition or dispute.
- Administrative response.
- Outcome.

Do not infer an outcome, power relationship, or beneficiary when the document does not establish it.

## 9. Research Priorities

The initial extraction should prioritise:

1. Administrative and institutional change.
2. Historical actors and authorities.
3. Land and water rights.
4. Commons and collective resource management.
5. Petitions and disputes.
6. Irrigation financing and maintenance.
7. Differential access to resources.
8. Historical chronology.

Later development can expand to:

- Comparative historical analysis.
- Place-name matching.
- Cultural and spiritual practices.
- Institutional continuity.

The main historical research period is 1800–1948.

Documents published after 1948 may contain retrospective historical information. Preserve their actual publication date and separately record the historical period or event described.

## 10. Data Storage

Use the existing dedicated S3 bucket wherever appropriate.

Organise stored data using clear prefixes, for example:

- `jrf-task/documents/`
- `jrf-task/ocr-results/`
- `jrf-task/processing/`
- `jrf-task/extractions/`
- `jrf-task/model-comparisons/`

Adapt these paths to the existing bucket structure rather than creating another bucket.

Store structured extraction results in an appropriate database. Inspect existing database resources before deciding whether a new database is required.

The data model should support:

- Documents.
- Pages and text chunks.
- Themes.
- Evidence records.
- Entities.
- Relationships.
- Historical events.
- Model outputs.
- Model comparisons.

A graph database may be used for entity relationships and historical knowledge graph exploration, subject to inspection of existing resources and project requirements.

## 11. Frontend Requirements

Develop the frontend using the framework and conventions identified from the existing micro frontends.

The application should provide:

1. Document dashboard.
2. Document upload or selection.
3. OCR result preview.
4. Model selection.
5. Model comparison.
6. Theme extraction results.
7. Evidence and quotation viewer.
8. Entity and relationship viewer.
9. Historical timeline.
10. Governance and resource matrix.
11. Knowledge graph exploration.
12. Research question-and-answer interface.

Every extracted finding should allow the researcher to trace it back to its original document and page.

## 12. Backend API Requirements

Use API Gateway with Lambda integrations.

Design APIs for:

- Document ingestion and registration.
- OCR API integration.
- Document processing.
- Extraction job status.
- Theme results.
- Evidence records.
- Entities.
- Relationships.
- Historical events.
- Knowledge graph data.
- Governance matrix.
- Model comparison.
- Research questions and answers.

Use consistent API naming with the `jrf-task` resource prefix where applicable.

Define request and response structures clearly. Include validation, error handling, and processing status.

## 13. Research Question and Answer

Provide a research interface where users can ask questions about the processed document collection.

Answers should use relevant document evidence and provide:

- Answer.
- Supporting quotation.
- Document title.
- Page number.
- Relevant entities and relationships.
- Source references.

Use suitable retrieval methods, such as keyword, vector, and graph retrieval, depending on the available infrastructure.

If the documents do not contain sufficient evidence, clearly state that the available corpus does not establish the answer. Do not interpret missing evidence as proof that an event or practice did not exist.

## 14. Reliability and Security

- Preserve original OCR responses.
- Maintain document and page-level provenance.
- Validate structured LLM output.
- Use controlled JSON schemas.
- Handle model errors and incomplete responses.
- Keep AWS credentials out of frontend code.
- Use IAM roles and least-privilege permissions.
- Keep model outputs traceable.
- Do not treat model confidence as proof of historical accuracy.
- Do not modify existing micro frontend applications without approval.

## 15. Development Phases

### Phase 1 – Inspect existing infrastructure

- Inspect the existing project folders.
- Identify the OCR API.
- Inspect other micro frontends.
- Identify reusable frontend and backend components.
- Inspect AWS resources, S3 bucket, database, and permissions.
- Document the proposed architecture.

### Phase 2 – Application foundation

- Create the independent micro frontend.
- Configure API Gateway.
- Create required Lambda functions using the `jrf-task` prefix.
- Connect to the existing S3 bucket.
- Establish frontend-to-backend communication.

### Phase 3 – OCR integration and Bedrock

- Connect to the existing OCR API.
- Accept OCR text and metadata.
- Implement document preparation and chunking.
- Integrate the first available Bedrock model.
- Validate the complete processing flow.

### Phase 4 – Structured extraction

- Implement theme identification.
- Implement evidence extraction.
- Implement entities and relationships.
- Implement event and chronology extraction.
- Validate and store results.

### Phase 5 – Model comparison and research interface

- Add additional supported Bedrock models.
- Implement model comparison.
- Build evidence and relationship views.
- Build the timeline and governance matrix.
- Implement research Q&A.

### Phase 6 – Testing and deployment

- Test with the initial Bidar documents.
- Expand testing to Mysore and Kolar documents.
- Check extraction accuracy and evidence traceability.
- Test API errors and model failures.
- Verify integration with the existing micro frontend ecosystem.
- Document deployment and operation.

## 16. First Demonstration

The first working demonstration should:

1. Select one existing document or upload a document.
2. Call the existing OCR API.
3. Receive OCR text and page metadata.
4. Send the OCR content to one Amazon Bedrock model.
5. Extract the research themes and supporting evidence.
6. Return structured JSON.
7. Display the findings in the React frontend.
8. Show the exact source quotation and page number.

Once this works reliably, add more extraction stages and additional models.

## 17. Final Development Instruction

Inspect first, reuse existing resources, and build incrementally.

The new application must remain an independent micro frontend, use API Gateway and Lambda for backend functionality, integrate with the existing OCR API, reuse the dedicated S3 bucket, and follow the `jrf-task` naming convention.

Do not create duplicate infrastructure or make assumptions about existing APIs and AWS resources. Verify their actual structure and availability before implementation.