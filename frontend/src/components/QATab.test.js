import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import QATab from './QATab';
import { chatWithDocuments, fetchDocuments, fetchExtractionModels, fetchExtractionResults } from '../api';

jest.mock('../api', () => ({
  chatWithDocuments: jest.fn(),
  fetchDocuments: jest.fn(),
  fetchExtractionModels: jest.fn(),
  fetchExtractionResults: jest.fn(),
}));

test('sends Q&A references for multiple selected extraction runs', async () => {
  fetchDocuments.mockResolvedValue([
    { document_id: 'doc-1', doc_name: 'Report one' },
    { document_id: 'doc-2', doc_name: 'Report two' },
  ]);
  fetchExtractionModels.mockResolvedValue([
    { model_id: 'us.anthropic.claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (US)' },
  ]);
  fetchExtractionResults.mockImplementation(async documentId => [{
    document_id: documentId,
    job_id: `job-${documentId}`,
    model_id: 'us.anthropic.claude-sonnet-4-6',
    completed_at: '2026-12-01T00:00:00Z',
  }]);
  chatWithDocuments.mockResolvedValue({ answer: 'Both records describe irrigation.', confidence: 'high' });

  render(<QATab />);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Include Report one' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include Report two' }));
  await waitFor(() => expect(fetchExtractionResults).toHaveBeenCalledTimes(2));

  fireEvent.change(screen.getByPlaceholderText('Ask a question across the selected documents…'), {
    target: { value: 'Compare irrigation access.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

  await waitFor(() => expect(chatWithDocuments).toHaveBeenCalledWith([
    { document_id: 'doc-1', job_id: 'job-doc-1' },
    { document_id: 'doc-2', job_id: 'job-doc-2' },
  ], 'Compare irrigation access.', 'us.anthropic.claude-sonnet-4-6'));
});
