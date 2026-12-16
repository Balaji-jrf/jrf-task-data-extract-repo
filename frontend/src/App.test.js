import { render, screen, waitFor } from '@testing-library/react';
import App from './App';

jest.mock('react-pdf', () => ({
  __esModule: true,
  Document: () => null,
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: {} },
}));
jest.mock('react-pdf/dist/Page/TextLayer.css', () => ({}), { virtual: true });
jest.mock('react-pdf/dist/Page/AnnotationLayer.css', () => ({}), { virtual: true });

jest.mock('./api', () => ({
  setEmbeddedToken: () => {},
  fetchDocuments: () => Promise.resolve([
    { document_id: 'd1', doc_name: 'Dewan Address 1913', doc_tag: 'Historical Document', total_pages: 17, uploaded_at: '2026-12-01' },
  ]),
  fetchExtractionModels: () => Promise.resolve([{ model_id: 'amazon.nova-lite-v1:0', label: 'Amazon Nova Lite' }]),
  fetchExtractionResults: () => Promise.resolve([]),
  fetchFullResult: () => Promise.resolve(null),
  fetchSourceDocument: () => Promise.resolve({}),
  chatWithDocument: () => Promise.resolve({}),
  startExtraction: () => Promise.resolve({}),
  pollJobUntilDone: () => Promise.resolve({}),
}));

beforeEach(() => localStorage.clear());

test('shows the document library with documents from the API', async () => {
  render(<App />);
  expect(screen.getByRole('heading', { name: 'Document library' })).toBeInTheDocument();
  await waitFor(() => expect(screen.getAllByText('Dewan Address 1913').length).toBeGreaterThan(0));
  expect(screen.getAllByRole("button", { name: /New extraction/ }).length).toBe(2);
});
