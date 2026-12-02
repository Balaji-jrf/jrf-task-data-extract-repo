import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ExtractTab from './ExtractTab';
import { fetchDocuments, fetchExtractionModels, fetchExtractionResults, pollJobUntilDone, startExtraction } from '../api';

jest.mock('../api', () => ({
  fetchDocuments: jest.fn(),
  fetchExtractionModels: jest.fn(),
  fetchExtractionResults: jest.fn(),
  pollJobUntilDone: jest.fn(),
  startExtraction: jest.fn(),
}));

test('queues and polls one extraction job for each selected document', async () => {
  const docs = [
    { document_id: 'doc-1', doc_name: 'Report one', doc_tag: 'Historical Document', total_pages: 2, status: 'completed' },
    { document_id: 'doc-2', doc_name: 'Report two', doc_tag: 'Historical Document', total_pages: 3, status: 'completed' },
  ];
  fetchDocuments.mockResolvedValue(docs);
  fetchExtractionModels.mockResolvedValue([{ model_id: 'amazon.nova-lite-v1:0', label: 'Nova Lite' }]);
  fetchExtractionResults.mockResolvedValue([]);
  startExtraction.mockImplementation(async document_id => ({ job_id: `job-${document_id}` }));
  pollJobUntilDone.mockImplementation(async job_id => ({ status: 'completed', job_id }));
  const onResultReady = jest.fn();

  render(<ExtractTab onResultReady={onResultReady} />);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Report one' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Report two' }));
  fireEvent.click(screen.getByRole('button', { name: /Extract 2 documents/ }));

  await waitFor(() => expect(onResultReady).toHaveBeenCalled());
  expect(startExtraction).toHaveBeenCalledTimes(2);
  expect(startExtraction).toHaveBeenCalledWith('doc-1', 'amazon.nova-lite-v1:0');
  expect(startExtraction).toHaveBeenCalledWith('doc-2', 'amazon.nova-lite-v1:0');
  expect(pollJobUntilDone).toHaveBeenCalledTimes(2);
});

test('limits an extraction batch to four documents', async () => {
  fetchDocuments.mockResolvedValue(Array.from({ length: 5 }, (_, index) => ({
    document_id: `doc-${index + 1}`,
    doc_name: `Report ${index + 1}`,
    doc_tag: 'Historical Document',
    total_pages: 1,
  })));
  fetchExtractionModels.mockResolvedValue([]);
  fetchExtractionResults.mockResolvedValue([]);

  render(<ExtractTab />);
  for (let index = 1; index <= 5; index += 1) {
    fireEvent.click(await screen.findByRole('checkbox', { name: `Select Report ${index}` }));
  }

  await waitFor(() => expect(fetchExtractionResults).toHaveBeenCalledTimes(4));
  expect(screen.getByText('Select up to four documents per extraction batch.')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'Select Report 5' })).not.toBeChecked();
});

test('puts Run Extraction first and selects the Bedrock model from a dropdown', async () => {
  fetchDocuments.mockResolvedValue([]);
  fetchExtractionModels.mockResolvedValue([
    { model_id: 'amazon.nova-lite-v1:0', label: 'Nova Lite', region: 'ap-southeast-2' },
    {
      model_id: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
      label: 'Claude Haiku 4.5 (US)',
      region: 'us-east-1',
      availability_note: 'Model access is subject to account availability.',
    },
  ]);
  fetchExtractionResults.mockResolvedValue([]);

  render(<ExtractTab />);
  expect(await screen.findByRole('heading', { name: 'Run Extraction' })).toBeInTheDocument();
  const modelSelect = await screen.findByRole('combobox', { name: 'Bedrock Model' });
  expect(modelSelect).toHaveValue('amazon.nova-lite-v1:0');

  fireEvent.change(modelSelect, { target: { value: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' } });

  expect(modelSelect).toHaveValue('us.anthropic.claude-haiku-4-5-20251001-v1:0');
  expect(screen.getByRole('status')).toHaveTextContent('Model access is subject to account availability.');
});
