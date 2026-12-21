import fontkit from '@pdf-lib/fontkit';
import { loadPdfLibDocument } from '@chuvadi/pdf-engine-adapters';
import { inflateSync } from 'fflate';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFFont,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  StandardFonts,
  degrees,
  rgb,
} from 'pdf-lib';
import { extractEmbeddedFontsFromPdf, loadDefaultBundledFonts, resolveFontLadder } from './font-ladder';
import { layoutParagraph } from './layout';
import type {
  ExtractedTextBlock,
  FindAndReplaceOptions,
  FindAndReplaceOutcomeItem,
  FindAndReplaceResult,
  FindMatchItem,
  FindReplaceDecision,
  PdfMatrix,
  Rect,
  RewriteParagraphOptions,
  RewriteParagraphResult,
  TextBoxStyle,
} from './types';

function parsePageNumberFromId(pageId: string, totalPages: number): number {
  const m = /(\d+)$/.exec(pageId);
  if (m) {
    const n = Number.parseInt(m[1], 10);
    if (n >= 1 && n <= totalPages) return n;
  }
  return 1;
}

function parseHexColor(hex?: string): { r: number; g: number; b: number } {
  const clean = (hex ?? '#000000').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return {
      r: Number.parseInt(clean.slice(0, 2), 16) / 255,
      g: Number.parseInt(clean.slice(2, 4), 16) / 255,
      b: Number.parseInt(clean.slice(4, 6), 16) / 255,
    };
  }
  return { r: 0, g: 0, b: 0 };
}

function decodeStreamBytes(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFRawStream) {
    const filter = stream.dict.lookup(PDFName.of('Filter'));
    const filterName = filter instanceof PDFName ? filter.asString() : '';
    if (filterName === '/FlateDecode') {
      try {
        return inflateSync(stream.contents);
      } catch {
        return stream.contents;
      }
    }
    return stream.contents;
  }
  return new Uint8Array(0);
}

function mulMat(m1: PdfMatrix, m2: PdfMatrix): PdfMatrix {
  return {
    a: m1.a * m2.a + m1.b * m2.c,
    b: m1.a * m2.b + m1.b * m2.d,
    c: m1.c * m2.a + m1.d * m2.c,
    d: m1.c * m2.b + m1.d * m2.d,
    e: m1.e * m2.a + m1.f * m2.c + m2.e,
    f: m1.e * m2.b + m1.f * m2.d + m2.f,
  };
}

function isWs(b: number): boolean {
  return b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20;
}

function isDelim(b: number): boolean {
  return (
    b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e ||
    b === 0x5b || b === 0x5d || b === 0x7b || b === 0x7d ||
    b === 0x2f || b === 0x25
  );
}

/**
 * Strips text-showing operators (`Tj`, `TJ`, `'`, `"`) whose baseline point
 * falls inside `targetRect` (expanded by tolerance), while preserving all
 * non-target text, graphics state, clipping, images, and vector paths.
 */
function stripTextOperatorsInRect(rawBytes: Uint8Array, targetRect: Rect, tolerance: number): Uint8Array {
  const dec = new TextDecoder('latin1');
  const enc = new TextEncoder();
  const len = rawBytes.length;

  const rx0 = targetRect.x - tolerance;
  const ry0 = targetRect.y - tolerance;
  const rx1 = targetRect.x + targetRect.width + tolerance;
  const ry1 = targetRect.y + targetRect.height + tolerance;

  const pointInTarget = (x: number, y: number): boolean =>
    x >= rx0 && x <= rx1 && y >= ry0 && y <= ry1;

  let i = 0;
  let ctm: PdfMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const ctmStack: PdfMatrix[] = [];
  let tm: PdfMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let tlm: PdfMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let tl = 0;

  interface Tok {
    raw: string;
    num?: number;
  }
  const operands: Tok[] = [];
  const outChunks: string[] = [];

  const flushOperands = () => {
    if (operands.length > 0) {
      outChunks.push(operands.map((o) => o.raw).join(' ') + ' ');
      operands.length = 0;
    }
  };

  while (i < len) {
    const b = rawBytes[i];
    if (isWs(b)) {
      i += 1;
      continue;
    }
    if (b === 0x25) {
      const start = i;
      while (i < len && rawBytes[i] !== 0x0a && rawBytes[i] !== 0x0d) i += 1;
      outChunks.push(dec.decode(rawBytes.subarray(start, i)) + '\n');
      continue;
    }
    if (b === 0x28) {
      const start = i;
      let depth = 1;
      i += 1;
      while (i < len && depth > 0) {
        if (rawBytes[i] === 0x5c) {
          i += 2;
          continue;
        }
        if (rawBytes[i] === 0x28) depth += 1;
        else if (rawBytes[i] === 0x29) depth -= 1;
        i += 1;
      }
      operands.push({ raw: dec.decode(rawBytes.subarray(start, i)) });
      continue;
    }
    if (b === 0x3c) {
      const start = i;
      if (i + 1 < len && rawBytes[i + 1] === 0x3c) {
        i += 2;
        operands.push({ raw: '<<' });
        continue;
      }
      i += 1;
      while (i < len && rawBytes[i] !== 0x3e) i += 1;
      if (i < len) i += 1;
      operands.push({ raw: dec.decode(rawBytes.subarray(start, i)) });
      continue;
    }
    if (b === 0x3e && i + 1 < len && rawBytes[i + 1] === 0x3e) {
      i += 2;
      operands.push({ raw: '>>' });
      continue;
    }
    if (b === 0x5b) {
      const start = i;
      let depth = 1;
      i += 1;
      while (i < len && depth > 0) {
        if (rawBytes[i] === 0x28) {
          let pd = 1;
          i += 1;
          while (i < len && pd > 0) {
            if (rawBytes[i] === 0x5c) { i += 2; continue; }
            if (rawBytes[i] === 0x28) pd += 1;
            else if (rawBytes[i] === 0x29) pd -= 1;
            i += 1;
          }
          continue;
        }
        if (rawBytes[i] === 0x5b) depth += 1;
        else if (rawBytes[i] === 0x5d) depth -= 1;
        i += 1;
      }
      operands.push({ raw: dec.decode(rawBytes.subarray(start, i)) });
      continue;
    }
    if (b === 0x2f) {
      const start = i;
      i += 1;
      while (i < len && !isWs(rawBytes[i]) && !isDelim(rawBytes[i])) i += 1;
      operands.push({ raw: dec.decode(rawBytes.subarray(start, i)) });
      continue;
    }

    const start = i;
    while (i < len && !isWs(rawBytes[i]) && !isDelim(rawBytes[i])) i += 1;
    const word = dec.decode(rawBytes.subarray(start, i));

    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      operands.push({ raw: word, num: Number.parseFloat(word) });
      continue;
    }

    if (word === 'BI') {
      let j = i;
      while (j < len - 2) {
        if (isWs(rawBytes[j - 1]) && rawBytes[j] === 0x49 && rawBytes[j + 1] === 0x44 && isWs(rawBytes[j + 2])) {
          j += 3;
          while (j < len - 1) {
            if ((j === 0 || isWs(rawBytes[j - 1])) && rawBytes[j] === 0x45 && rawBytes[j + 1] === 0x49 && (j + 2 >= len || isWs(rawBytes[j + 2]))) {
              j += 2;
              break;
            }
            j += 1;
          }
          break;
        }
        j += 1;
      }
      flushOperands();
      outChunks.push('BI' + dec.decode(rawBytes.subarray(i, j)) + '\n');
      i = j;
      continue;
    }

    if (word === 'q') {
      ctmStack.push({ ...ctm });
    } else if (word === 'Q') {
      ctm = ctmStack.pop() ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    } else if (word === 'cm' && operands.length >= 6) {
      const v = operands.slice(-6).map((o) => o.num ?? 0);
      ctm = mulMat({ a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] }, ctm);
    } else if (word === 'BT') {
      tm = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
      tlm = { ...tm };
    } else if (word === 'Tm' && operands.length >= 6) {
      const v = operands.slice(-6).map((o) => o.num ?? 0);
      tm = { a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] };
      tlm = { ...tm };
    } else if ((word === 'Td' || word === 'TD') && operands.length >= 2) {
      const tx = operands[operands.length - 2].num ?? 0;
      const ty = operands[operands.length - 1].num ?? 0;
      if (word === 'TD') tl = -ty;
      tlm = mulMat({ a: 1, b: 0, c: 0, d: 1, e: tx, f: ty }, tlm);
      tm = { ...tlm };
    } else if (word === 'TL' && operands.length >= 1) {
      tl = operands[operands.length - 1].num ?? 0;
    } else if (word === 'T*') {
      tlm = mulMat({ a: 1, b: 0, c: 0, d: 1, e: 0, f: -tl }, tlm);
      tm = { ...tlm };
    } else if (word === 'Tj' || word === 'TJ' || word === "'" || word === '"') {
      if (word === "'" || word === '"') {
        tlm = mulMat({ a: 1, b: 0, c: 0, d: 1, e: 0, f: -tl }, tlm);
        tm = { ...tlm };
      }
      const userPt = mulMat(tm, ctm);
      if (pointInTarget(userPt.e, userPt.f)) {
        // Drop this text-showing operator and its operands
        operands.length = 0;
        continue;
      }
    }

    flushOperands();
    outChunks.push(word + '\n');
  }

  flushOperands();
  return enc.encode(outChunks.join(''));
}

async function resolveAndEmbedFont(
  doc: PDFDocument,
  requestedFontName: string,
  text: string,
  options?: RewriteParagraphOptions
) {
  const embedded = options?.embeddedFonts ?? (await extractEmbeddedFontsFromPdf(await doc.save()));
  const bundled = options?.bundledFonts ?? (await loadDefaultBundledFonts());
  const resolution = resolveFontLadder(requestedFontName, text, embedded, bundled);

  let pdfFont: PDFFont;
  const fontBytes = options?.fontBytes ?? resolution.fontBytes;
  if (fontBytes && fontBytes.byteLength > 0) {
    doc.registerFontkit(fontkit);
    pdfFont = await doc.embedFont(fontBytes, { subset: true });
  } else {
    pdfFont = await doc.embedFont(StandardFonts.Helvetica);
  }

  return { pdfFont, resolution, effectiveFontBytes: fontBytes };
}

export async function rewriteParagraphInPdf(
  pdfBytes: Uint8Array,
  block: ExtractedTextBlock,
  newText: string,
  options?: RewriteParagraphOptions
): Promise<RewriteParagraphResult> {
  const doc = await loadPdfLibDocument(pdfBytes);
  const pages = doc.getPages();
  const pageNum = parsePageNumberFromId(block.pageId, pages.length);
  const page = pages[pageNum - 1];

  const firstRun = block.runs[0];
  const requestedFontName = options?.fontName ?? firstRun?.fontName ?? 'NotoSans-Regular';
  const fontSize = options?.fontSize ?? firstRun?.fontSize ?? 11;
  const lineHeight = options?.lineHeight ?? block.lineHeight ?? 1.25;
  const charSpacing = options?.charSpacing ?? block.charSpacing ?? 0;
  const align = options?.align ?? block.align ?? 'left';
  const rotation = options?.rotation ?? block.rotation ?? 0;
  const colorHex = options?.color ?? firstRun?.color ?? '#000000';
  const { r, g, b } = parseHexColor(colorHex);

  const { pdfFont, resolution, effectiveFontBytes } = await resolveAndEmbedFont(
    doc,
    requestedFontName,
    newText,
    options
  );

  // Remove old text operators in block.bbox
  const contents = page.node.get(PDFName.of('Contents'));
  const streams: Array<{ ref?: PDFRef; stream: PDFStream }> = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const item = contents.get(i);
      const resolved = item instanceof PDFRef ? doc.context.lookup(item) : item;
      if (resolved instanceof PDFStream) {
        streams.push({ ref: item instanceof PDFRef ? item : undefined, stream: resolved });
      }
    }
  } else if (contents instanceof PDFRef) {
    const resolved = doc.context.lookup(contents);
    if (resolved instanceof PDFStream) streams.push({ ref: contents, stream: resolved });
  } else if (contents instanceof PDFStream) {
    streams.push({ stream: contents });
  }

  const tol = Math.max(4, fontSize * 0.75);
  for (let idx = 0; idx < streams.length; idx++) {
    const entry = streams[idx];
    const decoded = decodeStreamBytes(entry.stream);
    const cleaned = stripTextOperatorsInRect(decoded, block.bbox, tol);
    const newStream = doc.context.flateStream(cleaned);
    if (entry.ref) {
      doc.context.assign(entry.ref, newStream);
    } else {
      const newRef = doc.context.register(newStream);
      page.node.set(PDFName.of('Contents'), newRef);
    }
  }

  const layout = await layoutParagraph(
    newText,
    block.bbox,
    {
      fontSize,
      fontBytes: effectiveFontBytes,
      lineHeight,
      charSpacing,
      measureTextWidth: (t) => pdfFont.widthOfTextAtSize(t, fontSize),
    },
    align,
    options?.layoutMode ?? 'greedy'
  );

  for (const line of layout.lines) {
    if (!line.text) continue;
    page.drawText(line.text, {
      x: line.x,
      y: line.y,
      size: fontSize,
      font: pdfFont,
      color: rgb(r, g, b),
      rotate: rotation !== 0 ? degrees(rotation) : undefined,
    });
  }

  const outBytes = await doc.save({ useObjectStreams: false });
  const updatedBlock: ExtractedTextBlock = {
    ...block,
    plainText: newText,
    align,
    lineHeight,
    charSpacing,
    rotation,
    overflowDetected: layout.overflowDetected,
    spilledText: layout.spilledText,
    substitutedFontNotice: resolution.substitutedFontNotice,
  };

  return {
    bytes: outBytes,
    updatedBlock,
    fontResolution: resolution,
    layout,
  };
}

export async function addTextBoxToPdf(
  pdfBytes: Uint8Array,
  pageNumber: number,
  rect: Rect,
  text: string,
  style?: TextBoxStyle
): Promise<RewriteParagraphResult> {
  const doc = await loadPdfLibDocument(pdfBytes);
  const pages = doc.getPages();
  const pageIdx = Math.max(0, Math.min(pages.length - 1, pageNumber - 1));
  const page = pages[pageIdx];

  const fontSize = style?.fontSize ?? 12;
  const lineHeight = style?.lineHeight ?? 1.25;
  const charSpacing = style?.charSpacing ?? 0;
  const align = style?.align ?? 'left';
  const rotation = style?.rotation ?? 0;
  const { r, g, b } = parseHexColor(style?.color);

  const { pdfFont, resolution, effectiveFontBytes } = await resolveAndEmbedFont(
    doc,
    style?.fontName ?? 'NotoSans-Regular',
    text
  );

  const layout = await layoutParagraph(
    text,
    rect,
    {
      fontSize,
      fontBytes: effectiveFontBytes,
      lineHeight,
      charSpacing,
      measureTextWidth: (t) => pdfFont.widthOfTextAtSize(t, fontSize),
    },
    align,
    'greedy'
  );

  for (const line of layout.lines) {
    if (!line.text) continue;
    page.drawText(line.text, {
      x: line.x,
      y: line.y,
      size: fontSize,
      font: pdfFont,
      color: rgb(r, g, b),
      rotate: rotation !== 0 ? degrees(rotation) : undefined,
    });
  }

  const outBytes = await doc.save({ useObjectStreams: false });
  const pageId = `page_${pageIdx + 1}`;
  const updatedBlock: ExtractedTextBlock = {
    id: `${pageId}_textbox_${Date.now()}`,
    pageId,
    bbox: rect,
    rotation,
    columnIndex: 0,
    runs: [
      {
        id: 'run_1',
        text,
        fontName: resolution.fontName,
        fontSize,
        color: style?.color ?? '#000000',
        matrix: { a: fontSize, b: 0, c: 0, d: fontSize, e: rect.x, f: rect.y + rect.height - fontSize },
        bbox: rect,
        charSpacing,
        wordSpacing: 0,
        renderMode: 0,
        streamSource: { kind: 'page', streamIndex: 0 },
        operatorRange: { startIndex: 0, endIndex: 1 },
      },
    ],
    plainText: text,
    align,
    lineHeight,
    charSpacing,
    editable: true,
    overflowDetected: layout.overflowDetected,
    spilledText: layout.spilledText,
    substitutedFontNotice: resolution.substitutedFontNotice,
  };

  return {
    bytes: outBytes,
    updatedBlock,
    fontResolution: resolution,
    layout,
  };
}

export function findMatchesInBlocks(
  blocks: readonly ExtractedTextBlock[],
  query: string,
  options?: FindAndReplaceOptions
): FindMatchItem[] {
  if (!query) return [];
  const caseSensitive = options?.caseSensitive ?? false;
  const pageFilter = options?.pageIds ? new Set(options.pageIds) : null;
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: FindMatchItem[] = [];
  let seq = 0;

  for (const block of blocks) {
    if (pageFilter && !pageFilter.has(block.pageId)) continue;
    const mPage = /(\d+)$/.exec(block.pageId);
    const pageNumber = mPage ? Number.parseInt(mPage[1], 10) : 1;

    if (!block.editable) {
      seq += 1;
      matches.push({
        matchId: `match_${seq}`,
        pageId: block.pageId,
        pageNumber,
        blockId: block.id,
        editable: false,
        startOffset: 0,
        endOffset: 0,
        matchedText: '',
        contextSnippet: '[non-editable block]',
        skipReason: block.nonEditableReason ?? 'non_editable_block',
      });
      continue;
    }

    const haystack = caseSensitive ? block.plainText : block.plainText.toLowerCase();
    let idx = 0;
    while ((idx = haystack.indexOf(needle, idx)) !== -1) {
      seq += 1;
      const start = Math.max(0, idx - 16);
      const end = Math.min(block.plainText.length, idx + query.length + 16);
      matches.push({
        matchId: `match_${seq}`,
        pageId: block.pageId,
        pageNumber,
        blockId: block.id,
        editable: true,
        startOffset: idx,
        endOffset: idx + query.length,
        matchedText: block.plainText.slice(idx, idx + query.length),
        contextSnippet: block.plainText.slice(start, end),
      });
      idx += query.length;
    }
  }

  return matches;
}

export async function applyFindAndReplaceInPdf(
  pdfBytes: Uint8Array,
  blocks: readonly ExtractedTextBlock[],
  query: string,
  replacement: string,
  decisions: Readonly<Record<string, FindReplaceDecision>>,
  options?: FindAndReplaceOptions
): Promise<{ bytes: Uint8Array; result: Omit<FindAndReplaceResult, 'document'> }> {
  const matches = findMatchesInBlocks(blocks, query, options);
  const items: FindAndReplaceOutcomeItem[] = [];
  let currentBytes = pdfBytes;
  let replacedCount = 0;
  let skippedCount = 0;

  const blockMap = new Map(blocks.map((b) => [b.id, b]));
  const acceptedByBlock = new Map<string, FindMatchItem[]>();

  for (const m of matches) {
    const dec = decisions[m.matchId];
    const decisionStr = typeof dec === 'string' ? dec : dec?.decision ?? 'accept';
    if (!m.editable) {
      skippedCount += 1;
      items.push({ match: m, status: 'skipped', skipReason: m.skipReason ?? 'non_editable_block' });
      continue;
    }
    if (decisionStr === 'skip') {
      skippedCount += 1;
      items.push({
        match: m,
        status: 'skipped',
        skipReason: (typeof dec === 'object' ? dec.reason : undefined) ?? 'user_skipped',
      });
      continue;
    }
    const list = acceptedByBlock.get(m.blockId) ?? [];
    list.push(m);
    acceptedByBlock.set(m.blockId, list);
    replacedCount += 1;
    items.push({ match: m, status: 'replaced' });
  }

  for (const [blockId, blockMatches] of acceptedByBlock.entries()) {
    const block = blockMap.get(blockId);
    if (!block) continue;
    // Apply replacements from end to start so offsets stay valid
    const sorted = [...blockMatches].sort((a, b) => b.startOffset - a.startOffset);
    let updatedText = block.plainText;
    for (const m of sorted) {
      updatedText =
        updatedText.slice(0, m.startOffset) + replacement + updatedText.slice(m.endOffset);
    }
    const res = await rewriteParagraphInPdf(currentBytes, block, updatedText, {
      embeddedFonts: options?.embeddedFonts,
      bundledFonts: options?.bundledFonts,
      fontBytes: options?.fontBytes,
    });
    currentBytes = res.bytes;
  }

  return {
    bytes: currentBytes,
    result: {
      totalMatches: matches.length,
      replacedCount,
      skippedCount,
      items,
    },
  };
}
