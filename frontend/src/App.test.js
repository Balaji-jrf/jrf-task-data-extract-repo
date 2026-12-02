import { fireEvent, render, screen } from '@testing-library/react';
import App from './App';

jest.mock('./components/ExtractTab', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('./components/ResultsTab', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('./components/CompareTab', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('./components/QATab', () => ({
  __esModule: true,
  default: () => <div>Research Q&amp;A content</div>,
}));

test('opens the cross-document research Q&A tab', () => {
  render(<App />);

  expect(screen.getByRole('heading', { name: 'Data Extraction' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Research Q&A' }));

  expect(screen.getByText('Research Q&A content')).toBeInTheDocument();
});
