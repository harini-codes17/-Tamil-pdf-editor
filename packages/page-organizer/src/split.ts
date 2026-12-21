import {
  createPdfLibDocument,
  extractPdfjsOutlines,
  loadPdfLibDocument,
  openPdfjsDocument,
} from '@chuvadi/pdf-engine-adapters';
import type { PDFDocument } from 'pdf-lib';
import { InvalidPageSelectionError } from './errors';

export type SplitStrategy =
  | { readonly kind: 'ranges'; readonly ranges: string | ReadonlyArray<readonly [number, number]> }
  | { readonly kind: 'every_n'; readonly n: number }
  | { readonly kind: 'max_bytes'; readonly maxBytes: number }
  | { readonly kind: 'bookmarks' };

export interface SplitChunkResult {
  readonly index: number;
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly pageNumbers: readonly number[];
  readonly byteLength: number;
  readonly oversizedWarning?: boolean;
}

export function parsePageRanges(
  ranges: string | ReadonlyArray<readonly [number, number]>,
  totalPages: number
): number[][] {
  if (Array.isArray(ranges)) {
    const out: number[][] = [];
    for (const [start, end] of ranges) {
      const s = Math.max(1, Math.min(totalPages, Math.floor(start)));
      const e = Math.max(1, Math.min(totalPages, Math.floor(end)));
      const lo = Math.min(s, e);
      const hi = Math.max(s, e);
      const group: number[] = [];
      for (let p = lo; p <= hi; p++) group.push(p);
      if (group.length > 0) out.push(group);
    }
    if (out.length === 0) {
      throw new InvalidPageSelectionError('No valid page ranges provided.');
    }
    return out;
  }

  const text = String(ranges).trim();
  if (!text) {
    throw new InvalidPageSelectionError('Page range expression cannot be empty.');
  }

  const groups: number[][] = [];
  for (const rawPart of text.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    const dashMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (dashMatch) {
      const a = Number.parseInt(dashMatch[1], 10);
      const b = Number.parseInt(dashMatch[2], 10);
      if (a < 1 || b < 1 || a > totalPages || b > totalPages) {
        throw new InvalidPageSelectionError(
          `Range "${part}" exceeds document page count (${totalPages}).`
        );
      }
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const pages: number[] = [];
      for (let p = lo; p <= hi; p++) pages.push(p);
      groups.push(pages);
    } else if (/^\d+$/.test(part)) {
      const p = Number.parseInt(part, 10);
      if (p < 1 || p > totalPages) {
        throw new InvalidPageSelectionError(
          `Page ${p} exceeds document page count (${totalPages}).`
        );
      }
      groups.push([p]);
    } else {
      throw new InvalidPageSelectionError(`Invalid range token: "${part}"`);
    }
  }

  if (groups.length === 0) {
    throw new InvalidPageSelectionError('No valid page ranges parsed.');
  }
  return groups;
}

async function buildChunkPdf(
  srcDoc: PDFDocument,
  pageNumbers1Based: readonly number[]
): Promise<Uint8Array> {
  const chunkDoc = await createPdfLibDocument();
  const copied = await chunkDoc.copyPages(
    srcDoc,
    pageNumbers1Based.map((n) => n - 1)
  );
  for (const page of copied) {
    chunkDoc.addPage(page);
  }
  return chunkDoc.save({ useObjectStreams: false });
}

export async function splitPdf(
  docBytes: Uint8Array,
  strategy: SplitStrategy,
  baseFilename = 'document'
): Promise<SplitChunkResult[]> {
  const srcDoc = await loadPdfLibDocument(docBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  if (totalPages === 0) {
    throw new InvalidPageSelectionError('Cannot split an empty PDF.');
  }

  const stem = baseFilename.replace(/\.pdf$/i, '');

  if (strategy.kind === 'ranges') {
    const groups = parsePageRanges(strategy.ranges, totalPages);
    const results: SplitChunkResult[] = [];
    for (let i = 0; i < groups.length; i++) {
      const pages = groups[i];
      const bytes = await buildChunkPdf(srcDoc, pages);
      results.push({
        index: i,
        name: `${stem}_part_${i + 1}.pdf`,
        bytes,
        pageNumbers: pages,
        byteLength: bytes.byteLength,
      });
    }
    return results;
  }

  if (strategy.kind === 'every_n') {
    const n = Math.max(1, Math.floor(strategy.n));
    const results: SplitChunkResult[] = [];
    let part = 0;
    for (let start = 1; start <= totalPages; start += n) {
      const pages: number[] = [];
      for (let p = start; p < start + n && p <= totalPages; p++) {
        pages.push(p);
      }
      const bytes = await buildChunkPdf(srcDoc, pages);
      results.push({
        index: part,
        name: `${stem}_part_${part + 1}.pdf`,
        bytes,
        pageNumbers: pages,
        byteLength: bytes.byteLength,
      });
      part += 1;
    }
    return results;
  }

  if (strategy.kind === 'max_bytes') {
    const maxBytes = Math.max(1, Math.floor(strategy.maxBytes));
    const results: SplitChunkResult[] = [];
    let currentPages: number[] = [];
    let currentBytes: Uint8Array | null = null;
    let part = 0;

    for (let p = 1; p <= totalPages; p++) {
      const candidatePages = [...currentPages, p];
      const candidateBytes = await buildChunkPdf(srcDoc, candidatePages);

      if (candidateBytes.byteLength <= maxBytes) {
        currentPages = candidatePages;
        currentBytes = candidateBytes;
        continue;
      }

      // Candidate exceeded maxBytes
      if (currentPages.length > 0 && currentBytes) {
        results.push({
          index: part++,
          name: `${stem}_part_${part}.pdf`,
          bytes: currentBytes,
          pageNumbers: currentPages,
          byteLength: currentBytes.byteLength,
        });
        currentPages = [];
        currentBytes = null;

        // Try page p alone
        const singleBytes = await buildChunkPdf(srcDoc, [p]);
        if (singleBytes.byteLength > maxBytes) {
          results.push({
            index: part++,
            name: `${stem}_part_${part}.pdf`,
            bytes: singleBytes,
            pageNumbers: [p],
            byteLength: singleBytes.byteLength,
            oversizedWarning: true,
          });
        } else {
          currentPages = [p];
          currentBytes = singleBytes;
        }
      } else {
        // Single page alone already exceeds maxBytes: emit with oversizedWarning
        results.push({
          index: part++,
          name: `${stem}_part_${part}.pdf`,
          bytes: candidateBytes,
          pageNumbers: [p],
          byteLength: candidateBytes.byteLength,
          oversizedWarning: true,
        });
        currentPages = [];
        currentBytes = null;
      }
    }

    if (currentPages.length > 0 && currentBytes) {
      results.push({
        index: part++,
        name: `${stem}_part_${part}.pdf`,
        bytes: currentBytes,
        pageNumbers: currentPages,
        byteLength: currentBytes.byteLength,
      });
    }

    return results;
  }

  // strategy.kind === 'bookmarks'
  const pdfjsDoc = await openPdfjsDocument(docBytes);
  let splitStarts: number[] = [];
  try {
    const pageIds = Array.from({ length: totalPages }, (_, i) => `p_${i + 1}`);
    const outlines = await extractPdfjsOutlines(pdfjsDoc, pageIds);
    const startSet = new Set<number>([1]);
    for (const node of outlines) {
      if (node.targetPageId) {
        const num = Number.parseInt(node.targetPageId.slice(2), 10);
        if (Number.isFinite(num) && num >= 1 && num <= totalPages) {
          startSet.add(num);
        }
      }
    }
    splitStarts = Array.from(startSet).sort((a, b) => a - b);
  } finally {
    await pdfjsDoc.destroy();
  }

  const results: SplitChunkResult[] = [];
  for (let i = 0; i < splitStarts.length; i++) {
    const start = splitStarts[i];
    const end = i + 1 < splitStarts.length ? splitStarts[i + 1] - 1 : totalPages;
    const pages: number[] = [];
    for (let p = start; p <= end; p++) pages.push(p);
    const bytes = await buildChunkPdf(srcDoc, pages);
    results.push({
      index: i,
      name: `${stem}_section_${i + 1}.pdf`,
      bytes,
      pageNumbers: pages,
      byteLength: bytes.byteLength,
    });
  }
  return results;
}

export interface SplitSpreadOptions {
  readonly direction?: 'ltr' | 'rtl';
  readonly axis?: 'auto' | 'horizontal' | 'vertical';
}

export interface SplitSpreadResult {
  readonly bytes: Uint8Array;
  readonly sourcePageCount: number;
  readonly outputPageCount: number;
}

/**
 * Cuts dual-page book spreads down the middle into separate single pages.
 */
export async function splitSpreadDownMiddle(
  docBytes: Uint8Array,
  directionOrOptions: 'ltr' | 'rtl' | SplitSpreadOptions = 'ltr'
): Promise<SplitSpreadResult> {
  const opts: SplitSpreadOptions =
    typeof directionOrOptions === 'string'
      ? { direction: directionOrOptions, axis: 'auto' }
      : directionOrOptions;
  const direction = opts.direction ?? 'ltr';
  const axisMode = opts.axis ?? 'auto';

  const srcDoc = await loadPdfLibDocument(docBytes, { ignoreEncryption: true });
  const outDoc = await createPdfLibDocument();
  const srcPages = srcDoc.getPages();

  for (let i = 0; i < srcPages.length; i++) {
    const srcPage = srcPages[i];
    const { width, height } = srcPage.getSize();
    const resolvedAxis: 'horizontal' | 'vertical' =
      axisMode === 'auto' ? (width >= height ? 'vertical' : 'horizontal') : axisMode;

    const embedded = await outDoc.embedPage(srcPage);

    if (resolvedAxis === 'vertical') {
      const halfW = width / 2;
      const drawLeft = () => {
        const p = outDoc.addPage([halfW, height]);
        p.drawPage(embedded, { x: 0, y: 0, width, height });
      };
      const drawRight = () => {
        const p = outDoc.addPage([halfW, height]);
        p.drawPage(embedded, { x: -halfW, y: 0, width, height });
      };
      if (direction === 'rtl') {
        drawRight();
        drawLeft();
      } else {
        drawLeft();
        drawRight();
      }
    } else {
      const halfH = height / 2;
      const drawTop = () => {
        const p = outDoc.addPage([width, halfH]);
        p.drawPage(embedded, { x: 0, y: -halfH, width, height });
      };
      const drawBottom = () => {
        const p = outDoc.addPage([width, halfH]);
        p.drawPage(embedded, { x: 0, y: 0, width, height });
      };
      if (direction === 'rtl') {
        drawBottom();
        drawTop();
      } else {
        drawTop();
        drawBottom();
      }
    }
  }

  const outBytes = await outDoc.save({ useObjectStreams: false });
  return {
    bytes: outBytes,
    sourcePageCount: srcPages.length,
    outputPageCount: outDoc.getPageCount(),
  };
}
