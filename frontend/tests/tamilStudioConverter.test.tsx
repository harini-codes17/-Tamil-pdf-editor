import '@testing-library/jest-dom/vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'mock-worker.mjs' }));
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: vi.fn(() =>
        Promise.resolve({
          getViewport: () => ({ width: 595, height: 842 }),
          render: () => ({ promise: Promise.resolve() }),
        })
      ),
      destroy: vi.fn(),
    }),
  })),
}));

import App from '../src/App';
import { TamilMarkingPreview } from '../src/features/tamil/TamilMarkingPreview';
import { TamilStudioView } from '../src/features/tamil/TamilStudioView';
import type { TamilAnalysisPage, TamilAnalysisResponse } from '../src/types';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeSampleAnalysisResponse(options: { omitPageImages?: boolean } = {}): TamilAnalysisResponse {
  const page1: TamilAnalysisPage = {
    pageNum: 1,
    widthPt: 595,
    heightPt: 842,
    modeUsed: 'visual_ocr',
    regions: [
      {
        id: 'r1',
        kind: 'region',
        text: 'ஈ\nவந்து தமிழ்',
        bbox: [48, 48, 540, 140],
        confidence: 0.96,
        source: 'visual_ocr',
        align: 'left',
      },
    ],
    lines: [
      {
        id: 'l1',
        kind: 'line',
        text: 'ஈ',
        bbox: [48, 52, 90, 74],
        confidence: 0.98,
        source: 'visual_ocr',
      },
      {
        id: 'l2',
        kind: 'line',
        text: 'வந்து தமிழ்',
        bbox: [48, 86, 260, 110],
        confidence: 0.97,
        source: 'visual_ocr',
      },
    ],
    words: [
      {
        id: 'w1',
        kind: 'word',
        text: 'ஈ',
        bbox: [48, 52, 72, 74],
        confidence: 0.99,
        source: 'visual_ocr',
      },
      {
        id: 'w2',
        kind: 'word',
        text: 'வந்து',
        bbox: [48, 86, 132, 110],
        confidence: 0.97,
        source: 'visual_ocr',
      },
      {
        id: 'w3',
        kind: 'word',
        text: 'தமிழ்',
        bbox: [144, 86, 232, 110],
        confidence: 0.96,
        source: 'visual_ocr',
      },
    ],
    characters: [
      {
        id: 'c1',
        kind: 'character',
        text: 'ஈ',
        bbox: [48, 52, 70, 74],
        confidence: 0.99,
        source: 'visual_ocr',
        category: 'uyir',
        fontName: 'Nirmala UI',
        fontSize: 16,
      },
      {
        id: 'c2',
        kind: 'character',
        text: 'வ',
        bbox: [48, 86, 74, 110],
        confidence: 0.97,
        source: 'visual_ocr',
        category: 'uyirmei',
      },
      {
        id: 'c3',
        kind: 'character',
        text: 'ந்',
        bbox: [74, 86, 102, 110],
        confidence: 0.96,
        source: 'visual_ocr',
        category: 'mei',
      },
      {
        id: 'c4',
        kind: 'character',
        text: 'து',
        bbox: [102, 86, 132, 110],
        confidence: 0.97,
        source: 'visual_ocr',
        category: 'uyirmei',
      },
    ],
    plainText: 'ஈ\nவந்து தமிழ்',
    pageImageBase64: options.omitPageImages ? null : TINY_PNG_BASE64,
  };

  const page2: TamilAnalysisPage = {
    pageNum: 2,
    widthPt: 612,
    heightPt: 792,
    modeUsed: 'unicode_text',
    regions: [
      {
        id: 'p2_r1',
        kind: 'region',
        text: 'கொடை க்ஷ ஸ்ரீ',
        bbox: [60, 60, 420, 120],
        confidence: 1,
        source: 'unicode_text',
      },
    ],
    lines: [],
    words: [
      {
        id: 'p2_w1',
        kind: 'word',
        text: 'கொடை',
        bbox: [60, 64, 150, 88],
        confidence: 1,
        source: 'unicode_text',
      },
    ],
    characters: [
      {
        id: 'p2_c1',
        kind: 'character',
        text: 'கொ',
        bbox: [60, 64, 92, 88],
        confidence: 1,
        source: 'unicode_text',
        category: 'uyirmei',
      },
    ],
    plainText: 'கொடை க்ஷ ஸ்ரீ',
    pageImageBase64: null,
  };

  return {
    filename: 'sample_tamil.pdf',
    sizeBytes: 2048,
    pageCount: 2,
    modeUsed: 'auto',
    assessment: 'unicode_ready',
    convertedText: 'ஈ\nவந்து தமிழ்\n\nகொடை க்ஷ ஸ்ரீ',
    stats: {
      tamil_char_count: 14,
      pages_converted: 2,
      total_pages: 2,
    },
    pages: [page1, page2],
  };
}

function createFetchMock(analysisResponse: TamilAnalysisResponse) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const jsonResponse = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    if (url.includes('/api/v1/tamil/dataset')) {
      return jsonResponse({
        standard247Count: 247,
        uyirCount: 12,
        aythamCount: 1,
        meiCount: 18,
        uyirmeiCount: 216,
        granthaCount: 80,
        numeralCount: 13,
        symbolCount: 8,
        totalEntries: 358,
      });
    }

    if (url.endsWith('/api/v1/tamil/analyze')) {
      expect(init?.method).toBe('POST');
      return jsonResponse(analysisResponse);
    }

    if (url.endsWith('/api/v1/tamil/export/txt')) {
      expect(init?.method).toBe('POST');
      const encodedName = encodeURIComponent('sample_tamil_tamil.txt');
      return new Response('ஈ\nவந்து தமிழ்\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="sample_tamil_tamil.txt"; filename*=UTF-8''${encodedName}`,
          'X-Tamil-Conversion-Stats': JSON.stringify({ tamil_char_count: 14, pages_converted: 2 }),
        },
      });
    }

    if (url.endsWith('/api/v1/tamil/export/docx')) {
      expect(init?.method).toBe('POST');
      const encodedName = encodeURIComponent('sample_tamil_tamil.docx');
      return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Disposition': `attachment; filename="sample_tamil_tamil.docx"; filename*=UTF-8''${encodedName}`,
          'X-Tamil-Conversion-Stats': JSON.stringify({ tamil_char_count: 14, tables_written: 1 }),
        },
      });
    }

    if (url.endsWith('/api/v1/health')) {
      return jsonResponse({ status: 'ok', app: 'Chuvadi Studio', version: '1.0.0' });
    }
    if (url.endsWith('/api/v1/jobs') || url.endsWith('/api/v1/projects') || url.endsWith('/api/v1/agents')) {
      return jsonResponse({ count: 0, jobs: [], projects: [], agents: [] });
    }
    return jsonResponse({});
  });
}

describe('Tamil Studio Converter, Marking Preview & Exports', () => {
  let createObjectURLSpy: ReturnType<typeof vi.fn>;
  let revokeObjectURLSpy: ReturnType<typeof vi.fn>;
  let anchorClickSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    window.history.pushState(null, '', '/');

    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    );

    createObjectURLSpy = vi.fn(() => 'blob:tamil-download-url');
    revokeObjectURLSpy = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: createObjectURLSpy,
      revokeObjectURL: revokeObjectURLSpy,
    });
    anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders upload controls, dataset indicator, marking overlay, inspector, text preview, and functional .txt / .docx exports', async () => {
    const analysisPayload = makeSampleAnalysisResponse();
    const fetchMock = createFetchMock(analysisPayload);
    vi.stubGlobal('fetch', fetchMock);
    const onToast = vi.fn();

    render(<TamilStudioView onToast={onToast} />);

    // Built-in dataset badge appears from GET /api/v1/tamil/dataset
    const badge = await screen.findByTestId('tamil-dataset-badge');
    expect(badge).toHaveTextContent('247 Tamil Letters');
    expect(badge).toHaveTextContent('80 Grantha');
    expect(badge).toHaveTextContent('13 Numerals');

    const analyzeBtn = screen.getByTestId('analyze-tamil-pdf-btn');
    const txtBtn = screen.getByTestId('download-tamil-txt-btn');
    const docxBtn = screen.getByTestId('download-tamil-docx-btn');

    expect(analyzeBtn).toBeDisabled();
    expect(txtBtn).toBeDisabled();
    expect(docxBtn).toBeDisabled();

    // Select a mock Tamil PDF file
    const fileInput = document.querySelector('input[type="file"][accept=".pdf,application/pdf"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    const pdfFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'sample_tamil.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });

    expect(analyzeBtn).toBeEnabled();
    expect(txtBtn).toBeEnabled();
    expect(docxBtn).toBeEnabled();

    // Trigger Analyze & Convert PDF
    fireEvent.click(analyzeBtn);

    const svgOverlay = await screen.findByTestId('tamil-marking-overlay');
    expect(svgOverlay).toHaveAttribute('viewBox', '0 0 595 842');

    // Page 1 has pageImageBase64 -> renders <img>
    const previewImg = screen.getByAltText(/sample_tamil\.pdf — Page 1 preview/i);
    expect(previewImg).toHaveAttribute('src', expect.stringContaining('data:image/png;base64,'));

    // Converted Unicode Tamil text preview displays expected Tamil text
    const convertedPreview = screen.getByTestId('tamil-converted-text-preview') as HTMLTextAreaElement;
    expect(convertedPreview.value).toContain('ஈ');
    expect(convertedPreview.value).toContain('வந்து தமிழ்');

    // Region, word, and character markings render in SVG
    expect(svgOverlay.querySelectorAll('rect[data-marking-kind="region"]')).toHaveLength(1);
    expect(svgOverlay.querySelectorAll('rect[data-marking-kind="word"]')).toHaveLength(3);
    expect(svgOverlay.querySelectorAll('rect[data-marking-kind="character"]')).toHaveLength(4);

    // Click character 'ஈ' marking -> inspector shows details
    const charEeeRect = svgOverlay.querySelector('rect[data-marking-id="c1"]') as SVGRectElement;
    expect(charEeeRect).toBeTruthy();
    fireEvent.click(charEeeRect);

    const inspector = screen.getByTestId('tamil-marking-inspector');
    expect(inspector).toHaveTextContent('character');
    expect(inspector).toHaveTextContent('ஈ');
    expect(inspector).toHaveTextContent('uyir');
    expect(inspector).toHaveTextContent('99%');
    expect(inspector).toHaveTextContent('visual_ocr');

    // Click word 'வந்து' marking -> inspector updates
    const wordVanthuRect = svgOverlay.querySelector('rect[data-marking-id="w2"]') as SVGRectElement;
    expect(wordVanthuRect).toBeTruthy();
    fireEvent.click(wordVanthuRect);
    expect(inspector).toHaveTextContent('word');
    expect(inspector).toHaveTextContent('வந்து');
    expect(inspector).toHaveTextContent('97%');

    // Layer toggle buttons hide and restore markings
    const toggleRegions = screen.getByTestId('toggle-layer-regions');
    const toggleWords = screen.getByTestId('toggle-layer-words');
    const toggleChars = screen.getByTestId('toggle-layer-characters');

    fireEvent.click(toggleChars);
    expect(toggleChars).toHaveAttribute('aria-pressed', 'false');
    expect(svgOverlay.querySelectorAll('rect[data-marking-kind="character"]')).toHaveLength(0);

    fireEvent.click(toggleWords);
    expect(toggleWords).toHaveAttribute('aria-pressed', 'false');
    expect(svgOverlay.querySelectorAll('rect[data-marking-kind="word"]')).toHaveLength(0);

    fireEvent.click(toggleRegions);
    expect(toggleRegions).toHaveAttribute('aria-pressed', 'false');
    expect(svgOverlay.querySelectorAll('rect[data-marking-kind="region"]')).toHaveLength(0);

    fireEvent.click(toggleChars);
    expect(svgOverlay.querySelectorAll('rect[data-marking-kind="character"]')).toHaveLength(4);

    // Navigate to Page 2 (where pageImageBase64 is null) -> aspect-ratio fallback container renders with SVG
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByTestId('tamil-preview-page-indicator')).toHaveTextContent('Page 2 / 2');
    expect(screen.getByTestId('tamil-preview-aspect-fallback')).toBeInTheDocument();
    expect(screen.getByTestId('tamil-marking-overlay')).toHaveAttribute('viewBox', '0 0 612 792');
    expect(screen.getByTestId('tamil-preview-canvas-container')).toHaveStyle({ aspectRatio: '612 / 792' });

    // Trigger Download .txt
    fireEvent.click(txtBtn);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/v1/tamil/export/txt', expect.objectContaining({ method: 'POST' }));
    });
    await waitFor(() => {
      expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    });
    expect(onToast).toHaveBeenCalledWith('success', 'Downloaded sample_tamil_tamil.txt');

    // Change layout preset and trigger Download .docx
    fireEvent.change(screen.getByLabelText('Layout Preset'), { target: { value: 'book_qa' } });
    fireEvent.click(docxBtn);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/v1/tamil/export/docx', expect.objectContaining({ method: 'POST' }));
    });
    await waitFor(() => {
      expect(createObjectURLSpy).toHaveBeenCalledTimes(2);
      expect(anchorClickSpy).toHaveBeenCalledTimes(2);
    });
    expect(onToast).toHaveBeenCalledWith('success', 'Downloaded sample_tamil_tamil.docx');

    // Verify FormData sent to /api/v1/tamil/export/docx included selected style_preset
    const docxCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/v1/tamil/export/docx'));
    const docxBody = docxCall?.[1]?.body as FormData;
    expect(docxBody.get('style_preset')).toBe('book_qa');
    expect(docxBody.get('analysis_mode')).toBe('auto');
  });

  it('renders TamilMarkingPreview cleanly when pageImageBase64 is omitted', () => {
    const analysisWithoutImages = makeSampleAnalysisResponse({ omitPageImages: true });
    render(<TamilMarkingPreview pages={analysisWithoutImages.pages} filename="scan.pdf" />);

    expect(screen.getByTestId('tamil-preview-aspect-fallback')).toBeInTheDocument();
    expect(screen.getByTestId('tamil-preview-canvas-container')).toHaveStyle({ aspectRatio: '595 / 842' });
    const svg = screen.getByTestId('tamil-marking-overlay');
    expect(svg).toHaveAttribute('viewBox', '0 0 595 842');
    expect(svg.querySelectorAll('rect[data-marking-kind="character"]')).toHaveLength(4);
  });

  it('synchronizes /tamil converter & validator tabs and preserves Tamil Unicode Validator routing', async () => {
    vi.stubGlobal('fetch', createFetchMock(makeSampleAnalysisResponse()));
    window.history.pushState(null, '', '/tamil');
    render(<App />);

    // Default /tamil route lands on converter tab
    const converterTab = await screen.findByTestId('tamil-tab-converter');
    const validatorTab = screen.getByTestId('tamil-tab-validator');
    expect(converterTab).toHaveAttribute('aria-selected', 'true');
    expect(validatorTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByTestId('analyze-tamil-pdf-btn')).toBeInTheDocument();

    // Switching to Validator tab updates URL and shows validator button
    fireEvent.click(validatorTab);
    expect(validatorTab).toHaveAttribute('aria-selected', 'true');
    expect(window.location.pathname + window.location.search).toBe('/tamil?tab=validator');
    expect(screen.getByRole('button', { name: /Validate Tamil Unicode & Fonts/i })).toBeInTheDocument();

    // Switching back to Converter tab updates URL back to ?tab=converter
    fireEvent.click(converterTab);
    expect(converterTab).toHaveAttribute('aria-selected', 'true');
    expect(window.location.pathname + window.location.search).toBe('/tamil?tab=converter');
    expect(screen.getByTestId('analyze-tamil-pdf-btn')).toBeInTheDocument();
  });
});
