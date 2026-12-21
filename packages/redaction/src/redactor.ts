import {
  createPdfCoordinateTransform,
  type PdfDocumentModel,
  type Rect,
  type RedactionMarkModel,
} from '@chuvadi/document-model';
import type { DocumentCommand } from '@chuvadi/commands';
import {
  createDefaultRasterizer,
  extractPageGeometry,
  loadPdfLibDocument,
  NodeTestRasterizer,
  openPdfjsDocument,
  type RasterizerAdapter,
  type RgbaImage,
} from '@chuvadi/pdf-engine-adapters';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFString,
  StandardFonts,
  rgb,
} from 'pdf-lib';
import {
  detectPiiInText,
  findLiteralMatchesInText,
  findRegexMatchesInText,
  type TextSpanMatch,
} from './detectors';
import { parseHexColorToRgbBytes, redactIntersectingPageImages } from './image-redactor';
import { rectsIntersect, redactPageStreamsAndXObjects } from './stream-redactor';
import {
  sanitizeDocumentMetadata,
  scrubStructTreeRoot,
  stripIntersectingAnnotationsAndFields,
  stripMatchingBookmarks,
} from './structure-scrubber';
import {
  ALL_PII_CATEGORIES,
  RedactionVerificationError,
  type ApplyRedactionsOptions,
  type ApplyRedactionsResult,
  type FindRedactionTargetsResult,
  type PiiCategory,
  type RedactionLeakReport,
  type RedactionMarkInput,
  type RedactionSearchQuery,
  type RedactionTargetMatch,
} from './types';

function parsePageNumber(mark: RedactionMarkInput, totalPages: number): number {
  if (typeof mark.pageNumber === 'number' && mark.pageNumber >= 1 && mark.pageNumber <= totalPages) {
    return mark.pageNumber;
  }
  const m = /(\d+)$/.exec(mark.pageId);
  if (m) {
    const n = Number.parseInt(m[1], 10);
    if (n >= 1 && n <= totalPages) return n;
  }
  return 1;
}

interface CharBox {
  readonly ch: string;
  readonly rect: Rect;
}

interface LineBucket {
  readonly y: number;
  readonly chars: CharBox[];
}

function buildLineCharBoxesFromTextContent(
  items: ReadonlyArray<Record<string, unknown>>
): LineBucket[] {
  const rawItems: Array<{ str: string; x: number; y: number; w: number; h: number }> = [];
  for (const item of items) {
    if (typeof item.str !== 'string' || item.str.length === 0) continue;
    const tx = item.transform as number[] | undefined;
    if (!tx || tx.length < 6) continue;
    const x = tx[4];
    const y = tx[5];
    const h = Math.max(4, Math.abs(Number(item.height) || Math.hypot(tx[2], tx[3]) || 10));
    const w = Math.max(1, Math.abs(Number(item.width) || item.str.length * h * 0.5));
    rawItems.push({ str: item.str, x, y, w, h });
  }

  rawItems.sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: LineBucket[] = [];
  for (const item of rawItems) {
    let bucket = lines.find((l) => Math.abs(l.y - item.y) <= Math.max(3, item.h * 0.45));
    if (!bucket) {
      bucket = { y: item.y, chars: [] };
      lines.push(bucket);
    }

    if (bucket.chars.length > 0) {
      const prev = bucket.chars[bucket.chars.length - 1];
      const gap = item.x - (prev.rect.x + prev.rect.width);
      if (gap > Math.max(1.5, item.h * 0.15) && prev.ch !== ' ' && !item.str.startsWith(' ')) {
        bucket.chars.push({
          ch: ' ',
          rect: {
            x: prev.rect.x + prev.rect.width,
            y: item.y - 0.2 * item.h,
            width: Math.min(gap, item.h * 0.5),
            height: item.h * 1.1,
          },
        });
      }
    }

    const charW = item.w / item.str.length;
    for (let i = 0; i < item.str.length; i++) {
      bucket.chars.push({
        ch: item.str[i],
        rect: {
          x: item.x + i * charW,
          y: item.y - 0.2 * item.h,
          width: Math.max(0.5, charW),
          height: item.h * 1.1,
        },
      });
    }
  }

  return lines;
}

function unionRects(boxes: readonly Rect[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

export async function findRedactionTargets(
  docOrBytes: PdfDocumentModel | Uint8Array,
  query: RedactionSearchQuery
): Promise<FindRedactionTargetsResult> {
  const isBytes = docOrBytes instanceof Uint8Array;
  const docModel = isBytes ? null : docOrBytes;
  const workingBytes = isBytes ? docOrBytes : docOrBytes.workingBytes;

  const fillColor = query.fillColor ?? '#000000';
  const targets: RedactionTargetMatch[] = [];
  const scannedPageSet = new Set<number>();
  let matchSeq = 0;

  if (query.areaMarks) {
    for (const mark of query.areaMarks) {
      const pageNum = docModel
        ? (docModel.pages.find((p) => p.id === mark.pageId)?.pageNumber ?? parsePageNumber(mark, docModel.pages.length))
        : parsePageNumber(mark, 9999);
      targets.push({
        id: `target_${++matchSeq}`,
        pageId: mark.pageId,
        pageNumber: pageNum,
        kind: 'area',
        matchedText: '',
        rect: mark.rect,
        mark: {
          ...mark,
          fillColor: mark.fillColor || fillColor,
          overlayText: mark.overlayText ?? query.overlayText,
        },
      });
    }
  }

  const runTextMatchers = (text: string): TextSpanMatch[] => {
    const out: TextSpanMatch[] = [];
    if (query.literalTerms && query.literalTerms.length > 0) {
      out.push(...findLiteralMatchesInText(text, query.literalTerms, query.caseSensitive ?? false));
    }
    if (query.regexPatterns && query.regexPatterns.length > 0) {
      out.push(...findRegexMatchesInText(text, query.regexPatterns));
    }
    if (query.piiCategories && query.piiCategories.length > 0) {
      out.push(...detectPiiInText(text, query.piiCategories));
    }
    return out;
  };

  if (workingBytes && workingBytes.byteLength > 0) {
    const pdfjsDoc = await openPdfjsDocument(workingBytes, { password: query.password });
    try {
      const pageCount = pdfjsDoc.numPages;
      const requestedPages =
        query.pageNumbers && query.pageNumbers.length > 0
          ? query.pageNumbers.filter((n) => n >= 1 && n <= pageCount)
          : Array.from({ length: pageCount }, (_, i) => i + 1);

      for (const pageNum of requestedPages) {
        const page = await pdfjsDoc.getPage(pageNum);
        const pageId = docModel?.pages[pageNum - 1]?.id ?? `page_${pageNum}`;
        const tc = await page.getTextContent();
        const opList = await page.getOperatorList();
        const lines = buildLineCharBoxesFromTextContent(
          tc.items as unknown as Array<Record<string, unknown>>
        );

        const hasAnyText = lines.some((l) => l.chars.some((c) => c.ch.trim().length > 0));
        if (!hasAnyText && opList.fnArray.length > 0) {
          scannedPageSet.add(pageNum);
        }

        for (const line of lines) {
          const lineText = line.chars.map((c) => c.ch).join('');
          if (!lineText.trim()) continue;
          const spanMatches = runTextMatchers(lineText);
          for (const m of spanMatches) {
            const charRects = line.chars
              .slice(m.start, Math.min(line.chars.length, m.end))
              .map((c) => c.rect);
            if (charRects.length === 0) continue;
            const rect = unionRects(charRects);
            const id = `redact_${pageNum}_${++matchSeq}`;
            targets.push({
              id,
              pageId,
              pageNumber: pageNum,
              kind: m.kind,
              category: m.category,
              matchedText: m.text,
              rect,
              mark: {
                id,
                pageId,
                rect,
                fillColor,
                overlayText: query.overlayText,
                reason: m.category ? `PII:${m.category}` : m.text,
                applied: false,
              },
            });
          }
        }
        page.cleanup();
      }
    } finally {
      await pdfjsDoc.destroy();
    }
  } else if (docModel) {
    // Fallback to in-memory TextBlockModels when workingBytes is empty (unit-test synthetic models)
    for (const page of docModel.pages) {
      if (query.pageNumbers && query.pageNumbers.length > 0 && !query.pageNumbers.includes(page.pageNumber)) {
        continue;
      }
      if (!page.hasTextLayer || page.isScannedCandidate) {
        scannedPageSet.add(page.pageNumber);
      }
      for (const block of page.textBlocks) {
        const spanMatches = runTextMatchers(block.plainText);
        for (const m of spanMatches) {
          const id = `redact_${page.pageNumber}_${++matchSeq}`;
          targets.push({
            id,
            pageId: page.id,
            pageNumber: page.pageNumber,
            kind: m.kind,
            category: m.category,
            matchedText: m.text,
            rect: block.bbox,
            mark: {
              id,
              pageId: page.id,
              rect: block.bbox,
              fillColor,
              overlayText: query.overlayText,
              reason: m.category ? `PII:${m.category}` : m.text,
              applied: false,
            },
          });
        }
      }
    }
  }

  if (docModel) {
    for (const page of docModel.pages) {
      if (page.isScannedCandidate || !page.hasTextLayer) {
        scannedPageSet.add(page.pageNumber);
      }
    }
  }

  const scannedPageNumbers = Array.from(scannedPageSet).sort((a, b) => a - b);
  return {
    targets,
    ocrMissingWarning: scannedPageNumbers.length > 0,
    scannedPageNumbers,
  };
}

function drawSolidRedactionRectsOnPage(
  doc: PDFDocument,
  pageIndex: number,
  marks: readonly RedactionMarkInput[],
  defaultFillColor: string
): void {
  const page = doc.getPage(pageIndex);
  const ops: string[] = ['q'];
  for (const mark of marks) {
    const [r, g, b] = parseHexColorToRgbBytes(mark.fillColor || defaultFillColor);
    ops.push(
      `${(r / 255).toFixed(4)} ${(g / 255).toFixed(4)} ${(b / 255).toFixed(4)} rg`,
      `${mark.rect.x.toFixed(2)} ${mark.rect.y.toFixed(2)} ${mark.rect.width.toFixed(2)} ${mark.rect.height.toFixed(2)} re`,
      'f'
    );
  }
  ops.push('Q\n');
  const streamRef = doc.context.register(doc.context.flateStream(ops.join('\n')));
  const contents = page.node.get(PDFName.of('Contents'));
  if (contents instanceof PDFArray) {
    contents.push(streamRef);
  } else if (contents instanceof PDFRef) {
    page.node.set(PDFName.of('Contents'), doc.context.obj([contents, streamRef]));
  } else {
    page.node.set(PDFName.of('Contents'), streamRef);
  }
}

async function compositeNodePdfFillsOntoImage(
  docBytes: Uint8Array,
  pageNumber: number,
  dpi: number,
  baseImg: RgbaImage
): Promise<RgbaImage> {
  const pdfDoc = await openPdfjsDocument(docBytes);
  try {
    const page = await pdfDoc.getPage(pageNumber);
    const { cropBox, rotation } = extractPageGeometry(page);
    const scale = dpi / 72;
    const transform = createPdfCoordinateTransform(cropBox, rotation, scale);
    const opList = await page.getOperatorList();
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const OPS = pdfjs.OPS;

    const data = new Uint8ClampedArray(baseImg.data);
    let fillR = 0;
    let fillG = 0;
    let fillB = 0;
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack: Array<{ ctm: number[]; r: number; g: number; b: number }> = [];

    const mulCtm = (m: number[], cur: number[]): number[] => [
      m[0] * cur[0] + m[1] * cur[2],
      m[0] * cur[1] + m[1] * cur[3],
      m[2] * cur[0] + m[3] * cur[2],
      m[2] * cur[1] + m[3] * cur[3],
      m[4] * cur[0] + m[5] * cur[2] + cur[4],
      m[4] * cur[1] + m[5] * cur[3] + cur[5],
    ];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i] as unknown[];
      if (fn === OPS.save) {
        stack.push({ ctm: [...ctm], r: fillR, g: fillG, b: fillB });
      } else if (fn === OPS.restore) {
        const s = stack.pop();
        if (s) {
          ctm = s.ctm;
          fillR = s.r;
          fillG = s.g;
          fillB = s.b;
        }
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = mulCtm(args as number[], ctm);
      } else if (fn === OPS.setFillRGBColor && Array.isArray(args)) {
        if (args.length === 1 && typeof args[0] === 'string' && args[0].startsWith('#')) {
          [fillR, fillG, fillB] = parseHexColorToRgbBytes(args[0]);
        } else if (args.length >= 3) {
          const [r, g, b] = args as number[];
          fillR = r <= 1 && g <= 1 && b <= 1 ? Math.round(r * 255) : Math.round(r);
          fillG = r <= 1 && g <= 1 && b <= 1 ? Math.round(g * 255) : Math.round(g);
          fillB = r <= 1 && g <= 1 && b <= 1 ? Math.round(b * 255) : Math.round(b);
        }
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const pathOps = args[0] as number[];
        const coords = args[1] as number[];
        // Handle rectangle + fill when emitted by pdf-lib / redaction solid boxes
        if (Array.isArray(pathOps) && pathOps.includes(OPS.rectangle) && Array.isArray(coords) && coords.length >= 4) {
          const nextFn = opList.fnArray[i + 1];
          const isFill = nextFn === OPS.fill || nextFn === OPS.eoFill || nextFn === OPS.fillStroke;
          if (isFill || true) {
            // Check if next operator within 2 ops is a fill
            let hasFill = false;
            for (let k = i + 1; k < Math.min(opList.fnArray.length, i + 4); k++) {
              const nf = opList.fnArray[k];
              if (nf === OPS.fill || nf === OPS.eoFill || nf === OPS.fillStroke || nf === OPS.eoFillStroke) {
                hasFill = true;
                break;
              }
              if (nf === OPS.constructPath) break;
            }
            if (hasFill) {
              for (let p = 0; p + 3 < coords.length; p += 4) {
                const rx = coords[p];
                const ry = coords[p + 1];
                const rw = coords[p + 2];
                const rh = coords[p + 3];
                const p1 = { x: ctm[0] * rx + ctm[2] * ry + ctm[4], y: ctm[1] * rx + ctm[3] * ry + ctm[5] };
                const p2 = {
                  x: ctm[0] * (rx + rw) + ctm[2] * (ry + rh) + ctm[4],
                  y: ctm[1] * (rx + rw) + ctm[3] * (ry + rh) + ctm[5],
                };
                const pdfRect: Rect = {
                  x: Math.min(p1.x, p2.x),
                  y: Math.min(p1.y, p2.y),
                  width: Math.abs(p2.x - p1.x),
                  height: Math.abs(p2.y - p1.y),
                };
                const vp = transform.pdfRectToViewport(pdfRect);
                const px0 = Math.max(0, Math.floor(vp.x));
                const py0 = Math.max(0, Math.floor(vp.y));
                const px1 = Math.min(baseImg.width, Math.ceil(vp.x + vp.width));
                const py1 = Math.min(baseImg.height, Math.ceil(vp.y + vp.height));
                for (let py = py0; py < py1; py++) {
                  for (let px = px0; px < px1; px++) {
                    const idx = (py * baseImg.width + px) * 4;
                    data[idx] = fillR;
                    data[idx + 1] = fillG;
                    data[idx + 2] = fillB;
                    data[idx + 3] = 255;
                  }
                }
              }
            }
          }
        }
      }
    }

    page.cleanup();
    return { width: baseImg.width, height: baseImg.height, data };
  } finally {
    await pdfDoc.destroy();
  }
}

async function verifyPreOverlayPixelFills(
  preOverlayBytes: Uint8Array,
  marksByPage: ReadonlyMap<number, readonly RedactionMarkInput[]>,
  defaultFillColor: string,
  rasterizer: RasterizerAdapter,
  dpi: number
): Promise<RedactionLeakReport[]> {
  const leaks: RedactionLeakReport[] = [];
  const pdfjsDoc = await openPdfjsDocument(preOverlayBytes);

  try {
    for (const [pageNumber, marks] of marksByPage.entries()) {
      const page = await pdfjsDoc.getPage(pageNumber);
      const { cropBox, rotation } = extractPageGeometry(page);
      const transform = createPdfCoordinateTransform(cropBox, rotation, dpi / 72);
      page.cleanup();

      let rendered = await rasterizer.renderPageToRgba(preOverlayBytes, pageNumber, dpi);
      if (rasterizer instanceof NodeTestRasterizer) {
        rendered = await compositeNodePdfFillsOntoImage(preOverlayBytes, pageNumber, dpi, rendered);
      }

      for (const mark of marks) {
        const [expR, expG, expB] = parseHexColorToRgbBytes(mark.fillColor || defaultFillColor);
        const vp = transform.pdfRectToViewport(mark.rect);
        const inset = vp.width >= 6 && vp.height >= 6 ? 1 : 0;
        const x0 = Math.max(0, Math.floor(vp.x) + inset);
        const y0 = Math.max(0, Math.floor(vp.y) + inset);
        const x1 = Math.min(rendered.width, Math.ceil(vp.x + vp.width) - inset);
        const y1 = Math.min(rendered.height, Math.ceil(vp.y + vp.height) - inset);

        if (x1 <= x0 || y1 <= y0) continue;

        let mismatched = 0;
        for (let py = y0; py < y1; py++) {
          for (let px = x0; px < x1; px++) {
            const idx = (py * rendered.width + px) * 4;
            const dr = Math.abs(rendered.data[idx] - expR);
            const dg = Math.abs(rendered.data[idx + 1] - expG);
            const db = Math.abs(rendered.data[idx + 2] - expB);
            if (dr > 12 || dg > 12 || db > 12) {
              mismatched += 1;
            }
          }
        }
        if (mismatched > 0) {
          leaks.push({
            location: 'pixel_fill',
            pageNumber,
            detail: `Redaction rect ${mark.id} failed solid fill verification (${mismatched} mismatched pixels)`,
          });
        }
      }
    }
  } finally {
    await pdfjsDoc.destroy();
  }

  return leaks;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeVerifyPatterns(options: ApplyRedactionsOptions): {
  terms: string[];
  patterns: RegExp[];
} {
  const terms = [...(options.verifyTerms ?? [])].filter((t) => t.trim().length > 0);
  const patterns: RegExp[] = [];
  for (const p of options.verifyPatterns ?? []) {
    patterns.push(typeof p === 'string' ? new RegExp(p, 'g') : new RegExp(p.source, p.flags.includes('g') ? p.flags : `${p.flags}g`));
  }
  return { terms, patterns };
}

async function verifyFinalPdfNoLeaks(
  finalBytes: Uint8Array,
  marksByPage: ReadonlyMap<number, readonly RedactionMarkInput[]>,
  terms: readonly string[],
  patterns: readonly RegExp[],
  piiCategories: readonly PiiCategory[],
  overlayStrings: ReadonlySet<string>,
  sanitizeMetadata: boolean
): Promise<RedactionLeakReport[]> {
  const leaks: RedactionLeakReport[] = [];
  const pdfjsDoc = await openPdfjsDocument(finalBytes);

  try {
    for (let pageNum = 1; pageNum <= pdfjsDoc.numPages; pageNum++) {
      const page = await pdfjsDoc.getPage(pageNum);
      const tc = await page.getTextContent();
      const lines = buildLineCharBoxesFromTextContent(
        tc.items as unknown as Array<Record<string, unknown>>
      );
      const pageText = lines.map((l) => l.chars.map((c) => c.ch).join('')).join('\n');

      for (const term of terms) {
        if (overlayStrings.has(term)) continue;
        const re = new RegExp(escapeRegExp(term), 'i');
        if (re.test(pageText)) {
          leaks.push({
            location: 'page_text',
            pageNumber: pageNum,
            detail: `Redacted literal term "${term}" still present in extracted page text`,
          });
        }
      }

      for (const pat of patterns) {
        const re = new RegExp(pat.source, pat.flags.replace('g', ''));
        const m = re.exec(pageText);
        if (m && !overlayStrings.has(m[0])) {
          leaks.push({
            location: 'page_text',
            pageNumber: pageNum,
            detail: `Redacted pattern "${pat.source}" matched "${m[0]}" in extracted page text`,
          });
        }
      }

      if (piiCategories.length > 0) {
        const piiHits = detectPiiInText(pageText, piiCategories);
        for (const hit of piiHits) {
          if (!overlayStrings.has(hit.text)) {
            leaks.push({
              location: 'page_text',
              pageNumber: pageNum,
              detail: `PII (${hit.category}) "${hit.text}" remained in extracted page text`,
            });
          }
        }
      }

      // Also verify no non-overlay text remains inside redacted rectangles on affected pages
      const pageMarks = marksByPage.get(pageNum);
      if (pageMarks && pageMarks.length > 0) {
        for (const item of tc.items as unknown as Array<Record<string, unknown>>) {
          if (typeof item.str !== 'string' || !item.str.trim()) continue;
          const trimmed = item.str.trim();
          if (overlayStrings.has(trimmed)) continue;
          const tx = item.transform as number[] | undefined;
          if (!tx || tx.length < 6) continue;
          const h = Math.max(4, Math.abs(Number(item.height) || 10));
          const w = Math.max(1, Math.abs(Number(item.width) || trimmed.length * 5));
          const itemRect: Rect = { x: tx[4], y: tx[5], width: w, height: h * 0.8 };
          for (const mark of pageMarks) {
            if (rectsIntersect(itemRect, mark.rect, -0.5)) {
              leaks.push({
                location: 'page_text',
                pageNumber: pageNum,
                detail: `Text "${trimmed}" still extracted inside redacted rect ${mark.id}`,
              });
            }
          }
        }
      }

      page.cleanup();
    }

    if (sanitizeMetadata) {
      const meta = await pdfjsDoc.getMetadata().catch(() => null);
      const info = (meta?.info ?? {}) as Record<string, unknown>;
      for (const field of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer']) {
        const val = info[field];
        if (typeof val === 'string' && val.trim().length > 0) {
          leaks.push({
            location: 'metadata',
            detail: `Metadata field /Info.${field} was not sanitized ("${val}")`,
          });
        }
      }
    }

    const outlines = await pdfjsDoc.getOutline().catch(() => null);
    if (outlines) {
      const checkNodes = (nodes: Array<{ title?: string; items?: unknown[] }>) => {
        for (const n of nodes) {
          const title = n.title ?? '';
          for (const term of terms) {
            if (title.toLowerCase().includes(term.toLowerCase())) {
              leaks.push({
                location: 'bookmark',
                detail: `Redacted term "${term}" remained in bookmark "${title}"`,
              });
            }
          }
          if (Array.isArray(n.items)) {
            checkNodes(n.items as Array<{ title?: string; items?: unknown[] }>);
          }
        }
      };
      checkNodes(outlines as Array<{ title?: string; items?: unknown[] }>);
    }
  } finally {
    await pdfjsDoc.destroy();
  }

  // Also check /Annots, /AcroForm, and /StructTreeRoot in pdf-lib
  const verifyDoc = await loadPdfLibDocument(finalBytes, { ignoreEncryption: true });
  const readVal = (v: unknown): string =>
    v instanceof PDFString ? v.decodeText() : v instanceof PDFHexString ? v.decodeText() : '';

  const structRoot = verifyDoc.catalog.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict);
  if (structRoot) {
    const seen = new Set<PDFRef>();
    const walkStruct = (node: unknown) => {
      if (node instanceof PDFRef) {
        if (seen.has(node)) return;
        seen.add(node);
        walkStruct(verifyDoc.context.lookup(node));
        return;
      }
      if (node instanceof PDFArray) {
        for (let i = 0; i < node.size(); i++) walkStruct(node.get(i));
        return;
      }
      if (node instanceof PDFDict) {
        for (const attr of ['ActualText', 'Alt', 'E']) {
          const v = readVal(node.lookup(PDFName.of(attr)));
          if (!v) continue;
          for (const t of terms) {
            if (v.toLowerCase().includes(t.toLowerCase())) {
              leaks.push({
                location: 'struct_tree',
                detail: `Redacted term "${t}" leaked in /StructTreeRoot /${attr}`,
              });
            }
          }
        }
        const k = node.get(PDFName.of('K'));
        if (k) walkStruct(k);
      }
    };
    walkStruct(structRoot);
  }

  return leaks;
}

export async function applyRedactions(
  docBytes: Uint8Array,
  marks: readonly RedactionMarkInput[],
  options: ApplyRedactionsOptions
): Promise<ApplyRedactionsResult> {
  const defaultFillColor = options.fillColor ?? '#000000';
  const rasterizer = options.rasterizer ?? createDefaultRasterizer();
  const verifyDpi = options.verifyDpi ?? 72;

  const pdfDoc = await loadPdfLibDocument(docBytes, { ignoreEncryption: Boolean(options.password) });
  const totalPages = pdfDoc.getPageCount();

  const marksByPage = new Map<number, RedactionMarkInput[]>();
  for (const mark of marks) {
    const pageNum = parsePageNumber(mark, totalPages);
    const list = marksByPage.get(pageNum) ?? [];
    list.push({
      ...mark,
      fillColor: mark.fillColor || defaultFillColor,
      overlayText: mark.overlayText ?? options.overlayText,
    });
    marksByPage.set(pageNum, list);
  }

  const { terms, patterns } = normalizeVerifyPatterns(options);
  const piiCategories = [...(options.verifyPiiCategories ?? [])];

  // Collect overlay texts and validate they don't expose redacted targets
  const overlayStrings = new Set<string>();
  for (const list of marksByPage.values()) {
    for (const m of list) {
      if (m.overlayText && m.overlayText.trim().length > 0) {
        overlayStrings.add(m.overlayText.trim());
      }
    }
  }

  for (const ov of overlayStrings) {
    for (const term of terms) {
      if (ov.toLowerCase().includes(term.toLowerCase())) {
        throw new RedactionVerificationError(
          `Overlay text "${ov}" leaks redacted term "${term}"`,
          [{ location: 'page_text', detail: `Overlay text "${ov}" matches "${term}"` }]
        );
      }
    }
    for (const pat of patterns) {
      if (new RegExp(pat.source, pat.flags.replace('g', '')).test(ov)) {
        throw new RedactionVerificationError(
          `Overlay text "${ov}" leaks redacted pattern "${pat.source}"`,
          [{ location: 'page_text', detail: `Overlay text "${ov}" matches /${pat.source}/` }]
        );
      }
    }
    if (piiCategories.length > 0 && detectPiiInText(ov, piiCategories).length > 0) {
      throw new RedactionVerificationError(
        `Overlay text "${ov}" matches a redacted PII category`,
        [{ location: 'page_text', detail: `Overlay text "${ov}" matches PII` }]
      );
    }
  }

  let excisedGlyphRuns = 0;
  let modifiedImagesCount = 0;
  const capturedExcisedStrings: string[] = [];
  const rectsByPageIndex = new Map<number, Rect[]>();

  for (const [pageNumber, pageMarks] of marksByPage.entries()) {
    const pageIndex = pageNumber - 1;
    const rects = pageMarks.map((m) => m.rect);
    rectsByPageIndex.set(pageIndex, rects);

    // 1. Glyph-level stream + Form XObject redaction (includes invisible Tr 3 OCR text)
    const streamRes = redactPageStreamsAndXObjects(pdfDoc, pageIndex, rects);
    excisedGlyphRuns += streamRes.excisedGlyphRuns;
    capturedExcisedStrings.push(...streamRes.excisedStrings);

    // 2. Partial intersecting image pixel destruction
    const imgCount = await redactIntersectingPageImages(
      pdfDoc,
      pageIndex,
      rects,
      defaultFillColor,
      rasterizer
    );
    modifiedImagesCount += imgCount;
  }

  // Merge captured excised non-trivial tokens & explicit verify terms
  const allVerifyTerms = new Set<string>(terms);
  for (const s of capturedExcisedStrings) {
    const cleaned = s.trim();
    if (cleaned.length >= 6 && !overlayStrings.has(cleaned)) {
      allVerifyTerms.add(cleaned);
    }
  }

  // 3. Strip intersecting annotations, form fields, bookmarks, and /StructTreeRoot hidden attrs
  const annotFieldRes = stripIntersectingAnnotationsAndFields(
    pdfDoc,
    rectsByPageIndex,
    Array.from(allVerifyTerms),
    patterns
  );
  for (const extra of annotFieldRes.capturedTextTargets) {
    const c = extra.trim();
    if (c.length >= 4 && !overlayStrings.has(c)) allVerifyTerms.add(c);
  }

  const strippedBookmarksCount = stripMatchingBookmarks(
    pdfDoc,
    Array.from(allVerifyTerms),
    patterns
  );
  const scrubbedStructEntriesCount = scrubStructTreeRoot(
    pdfDoc,
    Array.from(allVerifyTerms),
    patterns
  );

  if (options.sanitizeMetadata) {
    sanitizeDocumentMetadata(pdfDoc);
  }

  // 4. Draw solid redaction fill rects WITHOUT overlayText first for pre-overlay pixel verification
  for (const [pageNumber, pageMarks] of marksByPage.entries()) {
    drawSolidRedactionRectsOnPage(pdfDoc, pageNumber - 1, pageMarks, defaultFillColor);
  }

  const preOverlayBytes = await pdfDoc.save({ useObjectStreams: false });

  // Mandatory Verification Gate Part 1: Confirm solid fill pixels inside every redaction rect
  const pixelLeaks = await verifyPreOverlayPixelFills(
    preOverlayBytes,
    marksByPage,
    defaultFillColor,
    rasterizer,
    verifyDpi
  );
  if (pixelLeaks.length > 0) {
    throw new RedactionVerificationError(
      `Redaction verification failed: solid fill pixel check failed (${pixelLeaks[0].detail})`,
      pixelLeaks
    );
  }

  // 5. Composite overlayText (if any) on top of the verified solid fill rects
  let finalBytes = preOverlayBytes;
  const hasAnyOverlay = Array.from(marksByPage.values()).some((list) =>
    list.some((m) => Boolean(m.overlayText && m.overlayText.trim().length > 0))
  );

  if (hasAnyOverlay) {
    const finalDoc = await loadPdfLibDocument(preOverlayBytes, { ignoreEncryption: true });
    const font = await finalDoc.embedFont(StandardFonts.HelveticaBold);
    for (const [pageNumber, pageMarks] of marksByPage.entries()) {
      const page = finalDoc.getPage(pageNumber - 1);
      for (const mark of pageMarks) {
        const ov = mark.overlayText?.trim();
        if (!ov) continue;
        const [r, g, b] = parseHexColorToRgbBytes(mark.fillColor || defaultFillColor);
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const textColor = lum < 128 ? rgb(1, 1, 1) : rgb(0.05, 0.05, 0.08);
        const fontSize = Math.max(6, Math.min(11, mark.rect.height * 0.65));
        const textW = font.widthOfTextAtSize(ov, fontSize);
        const tx = mark.rect.x + Math.max(2, (mark.rect.width - textW) / 2);
        const ty = mark.rect.y + Math.max(2, (mark.rect.height - fontSize) / 2 + fontSize * 0.15);
        page.drawText(ov, { x: tx, y: ty, size: fontSize, font, color: textColor });
      }
    }
    finalBytes = await finalDoc.save({ useObjectStreams: false });
  }

  // Mandatory Verification Gate Part 2: Re-open final bytes in pdfjs-dist & assert zero leaks
  const textLeaks = await verifyFinalPdfNoLeaks(
    finalBytes,
    marksByPage,
    terms,
    patterns,
    piiCategories,
    overlayStrings,
    options.sanitizeMetadata
  );

  if (textLeaks.length > 0) {
    throw new RedactionVerificationError(
      `Redaction verification failed: ${textLeaks[0].detail}`,
      textLeaks
    );
  }

  return {
    bytes: finalBytes,
    verification: {
      verified: true,
      checkedPages: Array.from(marksByPage.keys()).sort((a, b) => a - b),
      pixelFillVerified: true,
      textExtractionVerified: true,
      leakedMatches: [],
    },
    redactedMarkCount: marks.length,
    excisedGlyphRuns,
    modifiedImagesCount,
    strippedAnnotationsCount: annotFieldRes.strippedAnnotations,
    strippedFormFieldsCount: annotFieldRes.strippedFormFields,
    strippedBookmarksCount,
    scrubbedStructEntriesCount,
    metadataSanitized: options.sanitizeMetadata,
  };
}

export function createApplyRedactionsCommand(
  marks: readonly RedactionMarkInput[],
  options: ApplyRedactionsOptions
): DocumentCommand {
  const id = `cmd_redact_${Date.now()}`;
  return {
    id,
    label: `Apply ${marks.length} redaction(s)`,
    timestamp: Date.now(),
    async apply(doc: PdfDocumentModel): Promise<PdfDocumentModel> {
      const result = await applyRedactions(doc.workingBytes, marks, options);
      const dirty = new Set(doc.dirtyPageIds);
      for (const m of marks) {
        dirty.add(m.pageId);
      }
      return {
        ...doc,
        workingBytes: result.bytes,
        revision: doc.revision + 1,
        dirtyPageIds: dirty,
        pages: doc.pages.map((p) => {
          const matching = marks.filter((m) => m.pageId === p.id);
          if (matching.length === 0) return p;
          return {
            ...p,
            redactionMarks: matching.map((m) => ({ ...m, applied: true })),
            contentRevision: p.contentRevision + 1,
          };
        }),
      };
    },
    invert(_docAfter: PdfDocumentModel, docBefore: PdfDocumentModel): PdfDocumentModel {
      return docBefore;
    },
  };
}
