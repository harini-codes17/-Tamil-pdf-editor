import '@testing-library/jest-dom/vitest';
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import { ChuvadiLogo } from '../src/components/ChuvadiLogo';
import { SUPPORTED_LANGUAGES } from '../src/i18n/translations';
import { TOOL_CATALOG } from '../src/lib/toolCatalog';

function createMockFetch() {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    const jsonResponse = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    if (url.endsWith('/api/v1/health')) {
      return jsonResponse({
        status: 'ok',
        app: 'Chuvadi Studio',
        version: '1.0.0',
        pymupdf_version: '1.24.0',
        ocr_mode: 'in_process_word_boxes_only',
        limits: { max_file_size_mb: 100, max_request_mb: 200, max_pages: 500, job_ttl_seconds: 7200 },
      });
    }
    if (url.endsWith('/api/v1/jobs')) return jsonResponse({ count: 0, jobs: [] });
    if (url.endsWith('/api/v1/projects')) return jsonResponse({ count: 0, projects: [] });
    if (url.endsWith('/api/v1/agents')) return jsonResponse({ count: 0, agents: [] });
    if (url.endsWith('/api/v1/tasks/plan')) {
      return jsonResponse({
        waveCount: 3,
        waves: [
          { waveIndex: 0, taskIds: ['t1'] },
          { waveIndex: 1, taskIds: ['t2'] },
          { waveIndex: 2, taskIds: ['t3'] },
        ],
        assignments: [
          { taskId: 't1', title: 'Discover public endpoints', selectedAgent: 'recon' },
          { taskId: 't2', title: 'Analyze API schemas', selectedAgent: 'api' },
          { taskId: 't3', title: 'Compile technical report', selectedAgent: 'docs' },
        ],
      });
    }
    if (url.startsWith('/api/v1/tasks')) return jsonResponse({ count: 0, tasks: [] });
    if (url.startsWith('/api/v1/approvals')) return jsonResponse({ count: 0, approvals: [] });
    if (url.startsWith('/api/v1/evidence')) return jsonResponse({ count: 0, evidence: [] });
    if (url.startsWith('/api/v1/findings')) return jsonResponse({ count: 0, findings: [] });
    if (url.startsWith('/api/v1/reports')) return jsonResponse({ count: 0, reports: [] });
    if (url.endsWith('/api/v1/audit-events')) return jsonResponse({ count: 0, events: [] });
    if (url.endsWith('/api/v1/documents/upload')) {
      return jsonResponse({
        doc_id: 'doc-1234',
        filename: 'editor-sample.pdf',
        size: 1024,
        page_count: 1,
        encrypted: false,
        pages: [{ index: 0, page_num: 1, width: 595, height: 842, rotation: 0, has_text: true, image_count: 0, text_blocks: [] }],
        bookmarks: [],
        annotations: [],
        form_fields: [],
        links: [],
        is_scanned_candidate: false,
        metadata: { title: 'Sample', author: '', subject: '', keywords: '', creator: '', producer: '' },
      });
    }
    return jsonResponse({});
  });
}

describe('Chuvadi Studio Frontend Acceptance & Component Tests', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.pushState(null, '', '/');
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-flavor');
    document.documentElement.removeAttribute('dir');
    document.documentElement.removeAttribute('lang');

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
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:mock-url'),
      revokeObjectURL: vi.fn(),
    });
    vi.stubGlobal('fetch', createMockFetch());
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('displays Chuvadi Studio branding across App, ChuvadiLogo, and index.html with zero RevPDF/DocForge leftovers', () => {
    const htmlPath = path.resolve(__dirname, '../index.html');
    const html = fs.readFileSync(htmlPath, 'utf-8');
    expect(html).toContain('Chuvadi Studio');
    expect(html).not.toMatch(/revpdf|docforge/i);

    const { container } = render(<App />);
    expect(screen.getByText(/Chuvadi Studio • சுவடி ஸ்டுடியோ/i)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/revpdf|docforge/i);

    const logoRender = render(<ChuvadiLogo size={40} />);
    const svg = logoRender.container.querySelector('svg');
    expect(svg).toBeInTheDocument();
    expect(svg).toHaveAttribute('width', '40');
  });

  it('supports all 3 themes (graphite, matcha, coffee) and light/dark toggles', async () => {
    render(<App />);

    // Default theme attributes applied
    expect(document.documentElement.getAttribute('data-flavor')).toBe('graphite');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    // Quick header toggle to dark and back
    const toggleBtn = screen.getByLabelText('Toggle Light/Dark mode');
    fireEvent.click(toggleBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    // Open Settings view and switch across all 3 flavors + light/dark
    const nav = screen.getByLabelText('Primary navigation');
    expect(nav).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => {
      expect(screen.getByText('Theme & Flavor')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Matcha/i }));
    expect(document.documentElement.getAttribute('data-flavor')).toBe('matcha');

    fireEvent.click(screen.getByRole('button', { name: /Coffee/i }));
    expect(document.documentElement.getAttribute('data-flavor')).toBe('coffee');

    fireEvent.click(screen.getByRole('button', { name: /Graphite/i }));
    expect(document.documentElement.getAttribute('data-flavor')).toBe('graphite');

    fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('switches languages across 17 supported languages including Tamil (ta) and RTL Arabic (ar)', () => {
    expect(SUPPORTED_LANGUAGES).toHaveLength(17);
    render(<App />);

    const langSelect = screen.getByLabelText('Quick language selector') as HTMLSelectElement;
    expect(langSelect.options).toHaveLength(17);

    // Switch to Tamil
    fireEvent.change(langSelect, { target: { value: 'ta' } });
    expect(document.documentElement.getAttribute('lang')).toBe('ta');
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
    const nav = screen.getByLabelText('Primary navigation');
    expect(within(nav).getByText('தமிழ் ஸ்டுடியோ')).toBeInTheDocument();

    // Switch to Arabic (RTL)
    fireEvent.change(langSelect, { target: { value: 'ar' } });
    expect(document.documentElement.getAttribute('lang')).toBe('ar');
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');

    // Switch back to English (LTR)
    fireEvent.change(langSelect, { target: { value: 'en' } });
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
  });

  it('routes ToolsHub (all 21 PDF tools + Tamil routing), Flows, Jobs, Intelligence, Tamil Studio, Auth modal, Security/About, and Editor', async () => {
    expect(TOOL_CATALOG).toHaveLength(23);
    render(<App />);

    // Open Tools view and confirm all 23 catalog titles render
    const nav = screen.getByLabelText('Primary navigation');
    fireEvent.click(within(nav).getByRole('button', { name: 'Tools' }));
    for (const tool of TOOL_CATALOG) {
      expect(screen.getByRole('heading', { name: tool.title })).toBeInTheDocument();
    }

    // Clicking tamil_validate routes to TamilStudioView Validator tab
    fireEvent.click(screen.getByRole('heading', { name: 'Tamil Unicode Validator' }));
    expect(screen.getByRole('button', { name: /Validate Tamil Unicode & Fonts/i })).toBeInTheDocument();
    expect(window.location.pathname + window.location.search).toBe('/tamil?tab=validator');

    // Switching back to Tools & clicking tamil_pdf_to_word routes to TamilStudioView Converter tab
    fireEvent.click(within(nav).getByRole('button', { name: 'Tools' }));
    fireEvent.click(screen.getByRole('heading', { name: 'Tamil PDF to Word (.docx)' }));
    expect(screen.getByRole('button', { name: /Convert Tamil PDF to Word \(\.docx\)/i })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/tamil');

    // Clicking a core PDF tool opens ToolWorkspace
    fireEvent.click(within(nav).getByRole('button', { name: 'Tools' }));
    fireEvent.click(screen.getByRole('heading', { name: 'Merge PDFs' }));
    expect(window.location.pathname).toBe('/tools/merge');

    // Navigate to Flows, Jobs, Intelligence, Security, About
    fireEvent.click(within(nav).getByRole('button', { name: 'Flows' }));
    expect(window.location.pathname).toBe('/flows');

    fireEvent.click(within(nav).getByRole('button', { name: 'Jobs' }));
    await waitFor(() => expect(window.location.pathname).toBe('/jobs'));

    fireEvent.click(within(nav).getByRole('button', { name: 'Intelligence' }));
    await waitFor(() => expect(window.location.pathname).toBe('/intelligence'));

    fireEvent.click(screen.getByRole('button', { name: 'Security' }));
    expect(screen.getByText(/Security & Privacy by Design/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'About' }));
    expect(screen.getByText(/About Chuvadi Studio/i)).toBeInTheDocument();

    // Open Auth Modal
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    const dialog = screen.getByRole('dialog', { name: 'Chuvadi Studio Account' });
    expect(dialog).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Open PDF into Multi-Tab Editor
    const fileInput = document.querySelector('input[type="file"][accept=".pdf,application/pdf"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    const pdfFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'editor-sample.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(fileInput, { target: { files: [pdfFile] } });
    await waitFor(() => {
      expect(window.location.pathname).toBe('/editor');
      expect(screen.getByText('editor-sample.pdf')).toBeInTheDocument();
    });
  });

  it('renders IntelligenceDashboard Compute Waves topological plan without crashing', async () => {
    window.history.pushState(null, '', '/intelligence');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'DAG & Tasks' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'DAG & Tasks' }));

    const computeBtn = await screen.findByRole('button', { name: /Compute Waves/i });
    fireEvent.click(computeBtn);

    await waitFor(() => {
      expect(screen.getByText('Wave 1')).toBeInTheDocument();
      expect(screen.getByText('Discover public endpoints')).toBeInTheDocument();
      expect(screen.getByText('Analyze API schemas')).toBeInTheDocument();
      expect(screen.getByText('Compile technical report')).toBeInTheDocument();
    });
  });
});
