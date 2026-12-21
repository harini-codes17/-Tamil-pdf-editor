import type { PdfDocumentModel } from '@chuvadi/document-model';
import { openPdfjsDocument } from '@chuvadi/pdf-engine-adapters';
import type { DocumentSearchIndex, SearchIndexPageEntry, SearchMatch } from './types';

export class SearchIndexCancelledError extends Error {
  constructor() {
    super('Search indexing was cancelled');
    this.name = 'SearchIndexCancelledError';
  }
}

export interface BuildSearchIndexOptions {
  readonly password?: string;
  readonly workerSrc?: string;
  readonly disableWorker?: boolean;
  readonly onProgress?: (progress: { currentPage: number; totalPages: number; ratio: number }) => void;
  readonly signal?: AbortSignal;
}

export async function buildSearchIndex(
  source: Uint8Array | PdfDocumentModel,
  optionsOrProgress?:
    | BuildSearchIndexOptions
    | ((progress: { currentPage: number; totalPages: number; ratio: number }) => void),
  maybeSignal?: AbortSignal
): Promise<DocumentSearchIndex> {
  const options: BuildSearchIndexOptions =
    typeof optionsOrProgress === 'function'
      ? { onProgress: optionsOrProgress, signal: maybeSignal }
      : optionsOrProgress ?? {};

  const signal = options.signal ?? maybeSignal;
  const checkCancelled = () => {
    if (signal?.aborted) {
      throw new SearchIndexCancelledError();
    }
  };

  checkCancelled();

  const bytes = source instanceof Uint8Array ? source : source.workingBytes;
  const docId = source instanceof Uint8Array ? `doc_${bytes.byteLength}` : source.docId;
  const revision = source instanceof Uint8Array ? 0 : source.revision;
  const knownPages = source instanceof Uint8Array ? null : source.pages;

  const pdfjsDoc = await openPdfjsDocument(bytes, {
    password: options.password,
    workerSrc: options.workerSrc,
    disableWorker: options.disableWorker,
  });

  try {
    const totalPages = pdfjsDoc.numPages;
    const entries: SearchIndexPageEntry[] = [];

    for (let i = 1; i <= totalPages; i++) {
      checkCancelled();
      const page = await pdfjsDoc.getPage(i);
      const tc = await page.getTextContent();
      const text = tc.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .normalize('NFC');
      page.cleanup();

      const pageId = knownPages?.[i - 1]?.id ?? `page_${i}`;
      entries.push({
        pageIndex: i - 1,
        pageId,
        pageNumber: i,
        text,
        normalizedText: text.toLowerCase(),
      });

      options.onProgress?.({
        currentPage: i,
        totalPages,
        ratio: totalPages > 0 ? i / totalPages : 1,
      });
    }

    return {
      docId,
      revision,
      pages: entries,
      builtAt: new Date().toISOString(),
    };
  } finally {
    await pdfjsDoc.destroy();
  }
}

export function searchDocumentIndex(
  index: DocumentSearchIndex,
  query: string,
  options: { readonly caseSensitive?: boolean; readonly maxMatches?: number } = {}
): SearchMatch[] {
  const trimmed = query.trim().normalize('NFC');
  if (!trimmed) return [];

  const caseSensitive = options.caseSensitive ?? false;
  const maxMatches = options.maxMatches ?? 500;
  const needle = caseSensitive ? trimmed : trimmed.toLowerCase();
  const matches: SearchMatch[] = [];

  for (const page of index.pages) {
    const haystack = caseSensitive ? page.text : page.normalizedText;
    let searchFrom = 0;
    let pageMatchIndex = 0;

    while (searchFrom < haystack.length) {
      const idx = haystack.indexOf(needle, searchFrom);
      if (idx === -1) break;
      const startCtx = Math.max(0, idx - 32);
      const endCtx = Math.min(page.text.length, idx + needle.length + 32);
      const snippet =
        (startCtx > 0 ? '...' : '') +
        page.text.slice(startCtx, endCtx) +
        (endCtx < page.text.length ? '...' : '');

      matches.push({
        pageIndex: page.pageIndex,
        pageId: page.pageId,
        pageNumber: page.pageNumber,
        matchIndex: pageMatchIndex,
        startOffset: idx,
        endOffset: idx + needle.length,
        snippet,
      });
      pageMatchIndex += 1;
      if (matches.length >= maxMatches) return matches;
      searchFrom = idx + Math.max(1, needle.length);
    }
  }

  return matches;
}
