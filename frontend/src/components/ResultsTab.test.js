import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ResultsTab from './ResultsTab';
import { fetchDocuments, fetchExtractionModels, fetchExtractionResults, fetchFullResult, fetchSourceDocument } from '../api';

jest.mock('../api', () => ({
  chatWithDocument: jest.fn(),
  fetchDocuments: jest.fn(),
  fetchExtractionModels: jest.fn(),
  fetchExtractionResults: jest.fn(),
  fetchFullResult: jest.fn(),
  fetchSourceDocument: jest.fn(),
}));

beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
});

test('shows interactive relationship and event details with source-page preview', async () => {
  fetchDocuments.mockResolvedValue([{ document_id: 'doc-1', doc_name: 'Historical report' }]);
  fetchExtractionModels.mockResolvedValue([]);
  fetchExtractionResults.mockResolvedValue([]);
  fetchSourceDocument.mockResolvedValue({ s3_presigned_url: 'https://source.example/report.pdf?token=test' });
  fetchFullResult.mockResolvedValue({
    document_id: 'doc-1',
    doc_name: 'Historical report',
    ocr_filename: 'report.pdf',
    model_id: 'us.anthropic.claude-sonnet-4-6',
    relationships: [{
      rel_id: 'R0001',
      subject: 'District officer',
      action: 'authorized repairs to',
      object: 'Kere tank',
      quotation: 'The district officer authorized repairs to the Kere tank.',
      page: 4,
    }],
    events: [{
      event_id: 'EV0001',
      date: '1892',
      description: 'Tank repairs were authorized',
      actors: ['District officer'],
      location: 'Kere',
      page: 4,
    }],
  });

  const { container } = render(<ResultsTab initialResult={{ documentId: 'doc-1', jobId: 'job-1' }} />);
  await waitFor(() => expect(fetchFullResult).toHaveBeenCalledWith('doc-1', 'job-1'));
  fireEvent.click(await screen.findByRole('button', { name: 'Relationships' }));

  expect(screen.getByRole('group', { name: 'Interactive graph of extracted relationships and dated events' })).toBeInTheDocument();
  expect(screen.getAllByText('District officer').length).toBeGreaterThan(0);
  expect(screen.getAllByText('1892').length).toBeGreaterThan(0);

  const entityNode = screen.getByRole('button', { name: 'Entity: District officer' });
  fireEvent.mouseEnter(entityNode);
  expect(screen.getByRole('complementary', { name: 'Selected entity or event details' }))
    .toHaveTextContent('Hover preview · click to pin');
  expect(screen.getByRole('complementary', { name: 'Selected entity or event details' }))
    .toHaveTextContent('authorized repairs to');
  fireEvent.click(entityNode);
  const detailsPanel = screen.getByRole('complementary', { name: 'Selected entity or event details' });
  expect(detailsPanel).toHaveTextContent('Selected · pinned');
  expect(detailsPanel).toHaveTextContent('authorized repairs to');
  fireEvent.mouseLeave(container.querySelector('.relationship-workspace'));
  expect(detailsPanel).toHaveTextContent('Selected · pinned');
  const detailResize = screen.getByRole('separator', { name: 'Resize relationship details panel' });
  fireEvent.keyDown(detailResize, { key: 'ArrowLeft' });
  expect(detailResize).toHaveAttribute('aria-valuenow', '370');
  fireEvent.click(screen.getAllByRole('button', { name: /View source page 4, R0001/ })[0]);

  expect(fetchSourceDocument).toHaveBeenCalledWith('doc-1');
  expect(await screen.findByTitle('report.pdf page 4')).toHaveAttribute(
    'src',
    'https://source.example/report.pdf?token=test#page=4',
  );
  expect(container.querySelector('.relationship-source-preview')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Event: 1892: Tank repairs were authorized/ }));
  expect(screen.getByRole('complementary', { name: 'Selected entity or event details' })).toHaveTextContent('Involved: District officer');
  fireEvent.click(screen.getByRole('button', { name: '💬 Chat' }));
  const chatResize = screen.getByRole('separator', { name: 'Resize document chat panel' });
  fireEvent.keyDown(chatResize, { key: 'ArrowLeft' });
  expect(chatResize).toHaveAttribute('aria-valuenow', '380');
});

test('resizes the document list with the keyboard', async () => {
  fetchDocuments.mockResolvedValue([]);
  fetchExtractionModels.mockResolvedValue([]);
  fetchExtractionResults.mockResolvedValue([]);

  render(<ResultsTab />);
  await screen.findByText('No documents found');
  const separator = screen.getByRole('separator', { name: 'Resize document list' });
  fireEvent.keyDown(separator, { key: 'ArrowRight' });

  expect(separator).toHaveAttribute('aria-valuenow', '280');
});

test('shows extraction runs as expandable children of their document', async () => {
  fetchDocuments.mockResolvedValue([{
    document_id: 'doc-2',
    doc_name: 'Annual report',
    total_pages: 12,
    doc_tag: 'Historical Document',
  }]);
  fetchExtractionModels.mockResolvedValue([]);
  fetchExtractionResults.mockResolvedValue([{
    document_id: 'doc-2',
    job_id: 'job-claude',
    model_id: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
    evidence_count: 7,
    entity_count: 4,
    completed_at: '2026-11-30T12:00:00Z',
  }]);

  render(<ResultsTab />);
  const documentRow = await screen.findByRole('button', { name: /Annual report/ });
  expect(documentRow).toHaveAttribute('aria-expanded', 'false');
  expect(document.getElementById(documentRow.getAttribute('aria-controls'))).toBeInTheDocument();

  fireEvent.click(documentRow);

  expect(documentRow).toHaveAttribute('aria-expanded', 'true');
  expect(await screen.findByRole('button', { name: /View run: Claude haiku 4.5/ })).toHaveTextContent('7 evidence');
  expect(screen.getByText('Experiments for this document')).toBeInTheDocument();

  fireEvent.click(documentRow);

  expect(documentRow).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('button', { name: /View run: Claude haiku 4.5/ })).not.toBeInTheDocument();
});

test.each([
  ['Themes', /View source page 2, theme T01/, 2],
  ['Evidence', /View source page 3, E0001/, 3],
  ['Entities', /View source page 5, entity District officer/, 5],
  ['Relationships', /View source page 4, R0001/, 4],
  ['Timeline', /View source page 6, EV0001/, 6],
  ['Governance', /View source page 7, M0001/, 7],
])('%s page references open the matching source page', async (tab, sourceButtonName, page) => {
  fetchDocuments.mockResolvedValue([]);
  fetchExtractionModels.mockResolvedValue([]);
  fetchExtractionResults.mockResolvedValue([]);
  fetchSourceDocument.mockResolvedValue({ s3_presigned_url: 'https://source.example/report.pdf?token=test' });
  fetchFullResult.mockResolvedValue({
    document_id: 'doc-1',
    doc_name: 'Historical report',
    ocr_filename: 'report.pdf',
    themes: [{
      theme_id: 'T01',
      theme_name: 'Governance',
      status: 'PRESENT',
      summary: 'The document describes governance decisions.',
      page_refs: [2],
    }],
    evidence: [{
      evidence_id: 'E0001',
      theme_id: 'T01',
      statement: 'The officer approved the repair.',
      quotation: 'The officer approved the repair.',
      confidence: 0.9,
      page: 3,
    }],
    entities: [{
      entity_id: 'EN0001',
      entity_type: 'officer',
      name: 'District officer',
      description: 'Authorized repairs.',
      pages: [4, 5],
    }],
    relationships: [{
      rel_id: 'R0001',
      subject: 'District officer',
      action: 'authorized',
      object: 'repairs',
      quotation: 'The officer approved the repair.',
      page: 4,
    }],
    events: [{
      event_id: 'EV0001',
      date: '1892',
      description: 'The officer approved the repair.',
      quotation: 'The officer approved the repair.',
      actors: ['District officer'],
      page: 6,
    }],
    governance_matrix: [{
      matrix_id: 'M0001',
      resource: 'Tank',
      actor: 'District officer',
      arrangement: 'The officer arranged for repairs.',
      page: 7,
    }],
  });

  const { container } = render(<ResultsTab initialResult={{ documentId: 'doc-1', jobId: 'job-1' }} />);
  await waitFor(() => expect(fetchFullResult).toHaveBeenCalledWith('doc-1', 'job-1'));
  fireEvent.click(await screen.findByRole('button', { name: tab }));
  fireEvent.click(screen.getByRole('button', { name: sourceButtonName }));

  const sourceFrame = await screen.findByTitle(`report.pdf page ${page}`);
  expect(sourceFrame).toHaveAttribute(
    'src',
    `https://source.example/report.pdf?token=test#page=${page}`,
  );
  expect(container.querySelector('.results-content.has-source')).toBeInTheDocument();
  expect(screen.getByRole('complementary', { name: 'Source document preview' })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('separator', { name: 'Resize source document panel' })).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Loading PDF preview');
  fireEvent.load(sourceFrame);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(fetchSourceDocument).toHaveBeenCalledWith('doc-1');
});
