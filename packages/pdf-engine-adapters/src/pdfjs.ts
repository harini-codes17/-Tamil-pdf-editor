import {
  normalizeRotation,
  type BookmarkNode,
  type DocumentMetadata,
  type PageRotation,
  type Rect,
} from '@chuvadi/document-model';
import type {
  PDFDocumentProxy,
  PDFPageProxy,
} from 'pdfjs-dist/types/src/display/api';

export type PdfjsModule = typeof import('pdfjs-dist');

let cachedPdfjs: PdfjsModule | null = null;

function isNodeRuntime(): boolean {
  return (
    typeof process !== 'undefined' &&
    Boolean(process.versions?.node) &&
    typeof window === 'undefined'
  );
}

export async function getPdfjs(workerSrc?: string): Promise<PdfjsModule> {
  if (!cachedPdfjs) {
    if (isNodeRuntime()) {
      cachedPdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfjsModule;
    } else {
      cachedPdfjs = await import('pdfjs-dist');
    }
  }
  if (workerSrc && cachedPdfjs.GlobalWorkerOptions) {
    cachedPdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  }
  return cachedPdfjs;
}

export interface OpenPdfjsOptions {
  readonly password?: string;
  readonly workerSrc?: string;
  readonly standardFontDataUrl?: string;
  readonly disableWorker?: boolean;
}

export async function openPdfjsDocument(
  bytes: Uint8Array,
  options: OpenPdfjsOptions = {}
): Promise<PDFDocumentProxy> {
  const pdfjs = await getPdfjs(options.workerSrc);
  // Clone bytes so pdfjs worker transfer never mutates or detaches caller's buffer
  const dataCopy = bytes.slice();
  const params: Record<string, unknown> = {
    data: dataCopy,
    password: options.password,
    verbosity: 0,
    isEvalSupported: false,
  };
  if (options.standardFontDataUrl) {
    params.standardFontDataUrl = options.standardFontDataUrl;
  }
  if (options.disableWorker || isNodeRuntime()) {
    params.disableWorker = true;
  }
  const loadingTask = pdfjs.getDocument(params);
  return loadingTask.promise;
}

export function extractBoxRect(box: readonly number[] | undefined, fallback: Rect): Rect {
  if (!box || box.length < 4) return fallback;
  const x0 = Math.min(box[0], box[2]);
  const y0 = Math.min(box[1], box[3]);
  const x1 = Math.max(box[0], box[2]);
  const y1 = Math.max(box[1], box[3]);
  return {
    x: x0,
    y: y0,
    width: Math.max(0, x1 - x0),
    height: Math.max(0, y1 - y0),
  };
}

export function extractPageGeometry(page: PDFPageProxy): {
  readonly mediaBox: Rect;
  readonly cropBox: Rect;
  readonly rotation: PageRotation;
} {
  const view = page.view ?? [0, 0, 595, 842];
  const fallback: Rect = { x: 0, y: 0, width: 595, height: 842 };
  const cropBox = extractBoxRect(view, fallback);
  const pageInfo = (page as unknown as { _pageInfo?: { mediaBox?: number[]; view?: number[] } })._pageInfo;
  const mediaBox = extractBoxRect(pageInfo?.mediaBox ?? view, cropBox);
  const rotation = normalizeRotation(page.rotate ?? 0);
  return { mediaBox, cropBox, rotation };
}

export async function extractPdfjsMetadata(doc: PDFDocumentProxy): Promise<DocumentMetadata> {
  const meta = await doc.getMetadata().catch(() => null);
  const info = (meta?.info ?? {}) as Record<string, unknown>;
  return {
    title: typeof info.Title === 'string' ? info.Title : '',
    author: typeof info.Author === 'string' ? info.Author : '',
    subject: typeof info.Subject === 'string' ? info.Subject : '',
    keywords: typeof info.Keywords === 'string' ? info.Keywords : '',
    creator: typeof info.Creator === 'string' ? info.Creator : '',
    producer: typeof info.Producer === 'string' ? info.Producer : '',
  };
}

interface RawOutlineNode {
  title?: string;
  dest?: string | unknown[] | null;
  items?: RawOutlineNode[];
}

export async function extractPdfjsOutlines(
  doc: PDFDocumentProxy,
  pageIds: readonly string[]
): Promise<BookmarkNode[]> {
  const raw = (await doc.getOutline().catch(() => null)) as RawOutlineNode[] | null;
  if (!raw || raw.length === 0) return [];

  let counter = 0;
  const convert = async (nodes: RawOutlineNode[]): Promise<BookmarkNode[]> => {
    const out: BookmarkNode[] = [];
    for (const node of nodes) {
      counter += 1;
      let targetPageId: string | null = null;
      let targetDestName: string | undefined;
      if (typeof node.dest === 'string') {
        targetDestName = node.dest;
        const resolved = await doc.getDestination(node.dest).catch(() => null);
        if (Array.isArray(resolved) && resolved[0]) {
          const idx = await doc.getPageIndex(resolved[0] as never).catch(() => -1);
          if (idx >= 0 && idx < pageIds.length) {
            targetPageId = pageIds[idx];
          }
        }
      } else if (Array.isArray(node.dest) && node.dest[0]) {
        const idx = await doc.getPageIndex(node.dest[0] as never).catch(() => -1);
        if (idx >= 0 && idx < pageIds.length) {
          targetPageId = pageIds[idx];
        }
      }
      out.push({
        id: `bm_${counter}`,
        title: node.title ?? 'Untitled',
        targetPageId,
        targetDestName,
        children: node.items ? await convert(node.items) : [],
      });
    }
    return out;
  };

  return convert(raw);
}

export interface PdfjsPageSummary {
  readonly pageNumber: number;
  readonly mediaBox: Rect;
  readonly cropBox: Rect;
  readonly rotation: PageRotation;
  readonly text: string;
  readonly hasTextLayer: boolean;
}

export interface PdfjsDocumentSummary {
  readonly pageCount: number;
  readonly pages: readonly PdfjsPageSummary[];
  readonly metadata: DocumentMetadata;
  readonly bookmarks: readonly BookmarkNode[];
}

export async function extractPdfjsSummary(
  bytes: Uint8Array,
  options: OpenPdfjsOptions = {}
): Promise<PdfjsDocumentSummary> {
  const doc = await openPdfjsDocument(bytes, options);
  try {
    const pageCount = doc.numPages;
    const pageIds = Array.from({ length: pageCount }, (_, i) => `page_${i + 1}`);
    const pages: PdfjsPageSummary[] = [];

    for (let i = 1; i <= pageCount; i++) {
      const page = await doc.getPage(i);
      const geom = extractPageGeometry(page);
      const tc = await page.getTextContent();
      const text = tc.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      pages.push({
        pageNumber: i,
        mediaBox: geom.mediaBox,
        cropBox: geom.cropBox,
        rotation: geom.rotation,
        text,
        hasTextLayer: text.length > 0,
      });
      page.cleanup();
    }

    const [metadata, bookmarks] = await Promise.all([
      extractPdfjsMetadata(doc),
      extractPdfjsOutlines(doc, pageIds),
    ]);

    return { pageCount, pages, metadata, bookmarks };
  } finally {
    await doc.destroy();
  }
}

export async function extractPageTextAndOperators(
  doc: PDFDocumentProxy,
  pageNumber: number
): Promise<{
  readonly textContent: Awaited<ReturnType<PDFPageProxy['getTextContent']>>;
  readonly operatorList: Awaited<ReturnType<PDFPageProxy['getOperatorList']>>;
  readonly mediaBox: Rect;
  readonly cropBox: Rect;
  readonly rotation: PageRotation;
}> {
  const page = await doc.getPage(pageNumber);
  const geom = extractPageGeometry(page);
  const [textContent, operatorList] = await Promise.all([
    page.getTextContent(),
    page.getOperatorList(),
  ]);
  return {
    textContent,
    operatorList,
    ...geom,
  };
}
