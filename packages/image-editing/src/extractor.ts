import { loadPdfLibDocument } from '@chuvadi/pdf-engine-adapters';
import { inflateSync } from 'fflate';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from 'pdf-lib';
import type { ImagePlacementModel, PdfMatrix, Rect } from './types';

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

function transformUnitRect(m: PdfMatrix): Rect {
  const pts = [
    { x: m.e, y: m.f },
    { x: m.a + m.e, y: m.b + m.f },
    { x: m.c + m.e, y: m.d + m.f },
    { x: m.a + m.c + m.e, y: m.b + m.d + m.f },
  ];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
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

interface RawPlacement {
  readonly resourceName: string;
  readonly isInline: boolean;
  readonly ctm: PdfMatrix;
  readonly inlineWidth?: number;
  readonly inlineHeight?: number;
}

function scanStreamForImages(bytes: Uint8Array): RawPlacement[] {
  const dec = new TextDecoder('latin1');
  const len = bytes.length;
  let i = 0;
  let ctm: PdfMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: PdfMatrix[] = [];
  const operands: Array<{ kind: 'num' | 'name' | 'other'; text: string; num?: number }> = [];
  const out: RawPlacement[] = [];

  while (i < len) {
    const b = bytes[i];
    if (isWs(b)) { i += 1; continue; }
    if (b === 0x25) {
      while (i < len && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i += 1;
      continue;
    }
    if (b === 0x28) {
      let depth = 1;
      i += 1;
      while (i < len && depth > 0) {
        if (bytes[i] === 0x5c) { i += 2; continue; }
        if (bytes[i] === 0x28) depth += 1;
        else if (bytes[i] === 0x29) depth -= 1;
        i += 1;
      }
      operands.push({ kind: 'other', text: '()' });
      continue;
    }
    if (b === 0x3c) {
      if (i + 1 < len && bytes[i + 1] === 0x3c) { i += 2; operands.push({ kind: 'other', text: '<<' }); continue; }
      i += 1;
      while (i < len && bytes[i] !== 0x3e) i += 1;
      if (i < len) i += 1;
      operands.push({ kind: 'other', text: '<>' });
      continue;
    }
    if (b === 0x3e && i + 1 < len && bytes[i + 1] === 0x3e) { i += 2; operands.push({ kind: 'other', text: '>>' }); continue; }
    if (b === 0x5b || b === 0x5d) { operands.push({ kind: 'other', text: String.fromCharCode(b) }); i += 1; continue; }
    if (b === 0x2f) {
      const start = i;
      i += 1;
      while (i < len && !isWs(bytes[i]) && !isDelim(bytes[i])) i += 1;
      operands.push({ kind: 'name', text: dec.decode(bytes.subarray(start, i)) });
      continue;
    }
    const start = i;
    while (i < len && !isWs(bytes[i]) && !isDelim(bytes[i])) i += 1;
    const word = dec.decode(bytes.subarray(start, i));

    if (word === 'BI') {
      const dictStart = i;
      let j = i;
      while (j < len - 2) {
        if (isWs(bytes[j - 1]) && bytes[j] === 0x49 && bytes[j + 1] === 0x44 && isWs(bytes[j + 2])) {
          const headerText = dec.decode(bytes.subarray(dictStart, j));
          const wMatch = /\/(?:W|Width)\s+(\d+)/.exec(headerText);
          const hMatch = /\/(?:H|Height)\s+(\d+)/.exec(headerText);
          out.push({
            resourceName: `inline_${out.length + 1}`,
            isInline: true,
            ctm: { ...ctm },
            inlineWidth: wMatch ? Number.parseInt(wMatch[1], 10) : 1,
            inlineHeight: hMatch ? Number.parseInt(hMatch[1], 10) : 1,
          });
          j += 3;
          while (j < len - 1) {
            if ((j === 0 || isWs(bytes[j - 1])) && bytes[j] === 0x45 && bytes[j + 1] === 0x49 && (j + 2 >= len || isWs(bytes[j + 2]))) {
              j += 2;
              break;
            }
            j += 1;
          }
          break;
        }
        j += 1;
      }
      i = j;
      operands.length = 0;
      continue;
    }

    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      operands.push({ kind: 'num', text: word, num: Number.parseFloat(word) });
      continue;
    }

    if (word === 'q') {
      stack.push({ ...ctm });
    } else if (word === 'Q') {
      ctm = stack.pop() ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    } else if (word === 'cm' && operands.length >= 6) {
      const v = operands.slice(-6).map((o) => o.num ?? 0);
      ctm = mulMat({ a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] }, ctm);
    } else if (word === 'Do' && operands.length >= 1) {
      const last = operands[operands.length - 1];
      if (last.kind === 'name') {
        out.push({
          resourceName: last.text.replace(/^\//, ''),
          isInline: false,
          ctm: { ...ctm },
        });
      }
    }
    operands.length = 0;
  }

  return out;
}

function resolveColorSpace(dict: PDFDict): ImagePlacementModel['colorSpace'] {
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (cs instanceof PDFName) {
    const n = cs.asString().replace(/^\//, '');
    if (n === 'DeviceRGB' || n === 'DeviceCMYK' || n === 'DeviceGray') return n;
  }
  if (cs instanceof PDFArray && cs.size() > 0) {
    const first = cs.lookup(0);
    if (first instanceof PDFName) {
      const n = first.asString().replace(/^\//, '');
      if (n === 'ICCBased' || n === 'Indexed') return n;
    }
  }
  return 'Unknown';
}

export async function extractImagePlacementsFromPdf(
  pdfBytes: Uint8Array,
  pageNumber?: number
): Promise<ImagePlacementModel[]> {
  const doc: PDFDocument = await loadPdfLibDocument(pdfBytes);
  const pages = doc.getPages();
  const start = pageNumber ? Math.max(1, pageNumber) : 1;
  const end = pageNumber ? Math.min(pages.length, pageNumber) : pages.length;
  const placements: ImagePlacementModel[] = [];

  for (let p = start; p <= end; p++) {
    const page = pages[p - 1];
    const pageId = `page_${p}`;
    const resources = page.node.Resources();
    const xobjDict = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);

    const contents = page.node.get(PDFName.of('Contents'));
    const streams: PDFStream[] = [];
    if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        const s = contents.lookup(i);
        if (s instanceof PDFStream) streams.push(s);
      }
    } else if (contents instanceof PDFRef) {
      const s = doc.context.lookup(contents);
      if (s instanceof PDFStream) streams.push(s);
    } else if (contents instanceof PDFStream) {
      streams.push(contents);
    }

    let zIndex = 0;
    for (const s of streams) {
      const raw = decodeStreamBytes(s);
      const found = scanStreamForImages(raw);
      for (const f of found) {
        if (f.isInline) {
          zIndex += 1;
          placements.push({
            id: `${pageId}_img_${zIndex}`,
            pageId,
            resourceName: f.resourceName,
            isInline: true,
            zIndex,
            ctm: f.ctm,
            bbox: transformUnitRect(f.ctm),
            rotationDeg: Math.round((Math.atan2(f.ctm.b, f.ctm.a) * 180) / Math.PI),
            flipH: f.ctm.a < 0,
            flipV: f.ctm.d < 0,
            pixelWidth: f.inlineWidth ?? 1,
            pixelHeight: f.inlineHeight ?? 1,
            colorSpace: 'DeviceRGB',
            hasSoftMask: false,
          });
          continue;
        }

        if (!xobjDict) continue;
        const refOrStream = xobjDict.get(PDFName.of(f.resourceName));
        const resolved = refOrStream instanceof PDFRef ? doc.context.lookup(refOrStream) : refOrStream;
        if (!(resolved instanceof PDFStream)) continue;
        const subtype = resolved.dict.lookupMaybe(PDFName.of('Subtype'), PDFName);
        if (subtype?.asString() !== '/Image') continue;

        zIndex += 1;
        const pw = resolved.dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber() ?? 1;
        const ph = resolved.dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber() ?? 1;
        const det = f.ctm.a * f.ctm.d - f.ctm.b * f.ctm.c;
        placements.push({
          id: `${pageId}_img_${zIndex}`,
          pageId,
          resourceName: f.resourceName,
          isInline: false,
          zIndex,
          ctm: f.ctm,
          bbox: transformUnitRect(f.ctm),
          rotationDeg: Math.round((Math.atan2(f.ctm.b, f.ctm.a) * 180) / Math.PI),
          flipH: f.ctm.a < 0,
          flipV: det < 0 || f.ctm.d < 0,
          pixelWidth: pw,
          pixelHeight: ph,
          colorSpace: resolveColorSpace(resolved.dict),
          hasSoftMask: resolved.dict.has(PDFName.of('SMask')),
        });
      }
    }
  }

  return placements;
}
