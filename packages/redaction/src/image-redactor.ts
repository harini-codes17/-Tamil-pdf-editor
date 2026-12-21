import type { PdfMatrix, Rect } from '@chuvadi/document-model';
import type { RasterizerAdapter, RgbaImage } from '@chuvadi/pdf-engine-adapters';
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
import {
  decodeStreamBytes,
  multiplyMatrices,
  rectsIntersect,
  transformPoint,
  transformRect,
} from './stream-redactor';

export function parseHexColorToRgbBytes(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      Number.parseInt(clean[0] + clean[0], 16),
      Number.parseInt(clean[1] + clean[1], 16),
      Number.parseInt(clean[2] + clean[2], 16),
    ];
  }
  return [0, 0, 0];
}

interface ImagePlacement {
  readonly xobjName: string;
  readonly refOrStream: PDFRef | PDFStream;
  readonly ctm: PdfMatrix;
  readonly bbox: Rect;
}

function isWhitespaceByte(b: number): boolean {
  return b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20;
}

function isDelimiterByte(b: number): boolean {
  return (
    b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e ||
    b === 0x5b || b === 0x5d || b === 0x7b || b === 0x7d ||
    b === 0x2f || b === 0x25
  );
}

function findImagePlacementsInStream(bytes: Uint8Array): Array<{ xobjName: string; ctm: PdfMatrix }> {
  const dec = new TextDecoder('latin1');
  const len = bytes.length;
  let i = 0;
  let ctm: PdfMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: PdfMatrix[] = [];
  const operands: Array<{ kind: 'num' | 'name' | 'other'; text: string; num?: number }> = [];
  const placements: Array<{ xobjName: string; ctm: PdfMatrix }> = [];

  while (i < len) {
    const b = bytes[i];
    if (isWhitespaceByte(b)) { i += 1; continue; }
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
      if (i + 1 < len && bytes[i + 1] === 0x3c) {
        operands.push({ kind: 'other', text: '<<' });
        i += 2;
        continue;
      }
      i += 1;
      while (i < len && bytes[i] !== 0x3e) i += 1;
      if (i < len) i += 1;
      operands.push({ kind: 'other', text: '<>' });
      continue;
    }
    if (b === 0x3e && i + 1 < len && bytes[i + 1] === 0x3e) {
      operands.push({ kind: 'other', text: '>>' });
      i += 2;
      continue;
    }
    if (b === 0x5b || b === 0x5d) {
      operands.push({ kind: 'other', text: String.fromCharCode(b) });
      i += 1;
      continue;
    }
    if (b === 0x2f) {
      const start = i;
      i += 1;
      while (i < len && !isWhitespaceByte(bytes[i]) && !isDelimiterByte(bytes[i])) i += 1;
      operands.push({ kind: 'name', text: dec.decode(bytes.subarray(start, i)) });
      continue;
    }

    const start = i;
    while (i < len && !isWhitespaceByte(bytes[i]) && !isDelimiterByte(bytes[i])) i += 1;
    const text = dec.decode(bytes.subarray(start, i));

    if (text === 'BI') {
      let j = i;
      while (j < len - 2) {
        if (isWhitespaceByte(bytes[j - 1]) && bytes[j] === 0x49 && bytes[j + 1] === 0x44 && isWhitespaceByte(bytes[j + 2])) {
          j += 3;
          while (j < len - 1) {
            if ((j === 0 || isWhitespaceByte(bytes[j - 1])) && bytes[j] === 0x45 && bytes[j + 1] === 0x49 && (j + 2 >= len || isWhitespaceByte(bytes[j + 2]))) {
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

    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
      operands.push({ kind: 'num', text, num: Number.parseFloat(text) });
      continue;
    }

    if (text === 'q') {
      stack.push({ ...ctm });
    } else if (text === 'Q') {
      ctm = stack.pop() ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    } else if (text === 'cm' && operands.length >= 6) {
      const vals = operands.slice(-6).map((o) => o.num ?? 0);
      ctm = multiplyMatrices(
        { a: vals[0], b: vals[1], c: vals[2], d: vals[3], e: vals[4], f: vals[5] },
        ctm
      );
    } else if (text === 'Do' && operands.length >= 1) {
      const last = operands[operands.length - 1];
      if (last.kind === 'name') {
        placements.push({ xobjName: last.text.replace(/^\//, ''), ctm: { ...ctm } });
      }
    }
    operands.length = 0;
  }

  return placements;
}

function resolveColorSpaceName(doc: PDFDocument, dict: PDFDict): string {
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (cs instanceof PDFName) return cs.asString().replace(/^\//, '');
  if (cs instanceof PDFArray && cs.size() > 0) {
    const first = cs.lookup(0);
    if (first instanceof PDFName) {
      const kind = first.asString().replace(/^\//, '');
      if (kind === 'ICCBased' && cs.size() > 1) {
        const iccStream = cs.lookupMaybe(1, PDFStream);
        const n = iccStream?.dict.lookupMaybe(PDFName.of('N'), PDFNumber)?.asNumber();
        if (n === 1) return 'DeviceGray';
        if (n === 4) return 'DeviceCMYK';
      }
      return kind;
    }
  }
  void doc;
  return 'DeviceRGB';
}

function getFilterNames(dict: PDFDict): string[] {
  const f = dict.lookup(PDFName.of('Filter'));
  if (f instanceof PDFName) return [f.asString().replace(/^\//, '')];
  if (f instanceof PDFArray) {
    const out: string[] = [];
    for (let i = 0; i < f.size(); i++) {
      const item = f.lookup(i);
      if (item instanceof PDFName) out.push(item.asString().replace(/^\//, ''));
    }
    return out;
  }
  return [];
}

async function decodeImageXObjectToRgba(
  doc: PDFDocument,
  stream: PDFStream,
  rasterizer: RasterizerAdapter
): Promise<{ rgba: RgbaImage; wasJpeg: boolean }> {
  const width = stream.dict.lookupMaybe(PDFName.of('Width'), PDFNumber)?.asNumber() ?? 1;
  const height = stream.dict.lookupMaybe(PDFName.of('Height'), PDFNumber)?.asNumber() ?? 1;
  const filters = getFilterNames(stream.dict);

  if (filters.includes('DCTDecode') && stream instanceof PDFRawStream) {
    const rgba = await rasterizer.decodeJpeg(stream.contents);
    return { rgba, wasJpeg: true };
  }

  const rawSamples = decodeStreamBytes(stream);
  const cs = resolveColorSpaceName(doc, stream.dict);
  const rgbaData = new Uint8ClampedArray(width * height * 4);
  const pixelCount = width * height;

  if (cs === 'DeviceGray') {
    for (let i = 0; i < pixelCount; i++) {
      const g = rawSamples[i] ?? 0;
      const o = i * 4;
      rgbaData[o] = g;
      rgbaData[o + 1] = g;
      rgbaData[o + 2] = g;
      rgbaData[o + 3] = 255;
    }
  } else if (cs === 'DeviceCMYK') {
    for (let i = 0; i < pixelCount; i++) {
      const s = i * 4;
      const c = (rawSamples[s] ?? 0) / 255;
      const m = (rawSamples[s + 1] ?? 0) / 255;
      const y = (rawSamples[s + 2] ?? 0) / 255;
      const k = (rawSamples[s + 3] ?? 0) / 255;
      const o = i * 4;
      rgbaData[o] = Math.round(255 * (1 - c) * (1 - k));
      rgbaData[o + 1] = Math.round(255 * (1 - m) * (1 - k));
      rgbaData[o + 2] = Math.round(255 * (1 - y) * (1 - k));
      rgbaData[o + 3] = 255;
    }
  } else {
    // DeviceRGB default
    for (let i = 0; i < pixelCount; i++) {
      const s = i * 3;
      const o = i * 4;
      rgbaData[o] = rawSamples[s] ?? 0;
      rgbaData[o + 1] = rawSamples[s + 1] ?? 0;
      rgbaData[o + 2] = rawSamples[s + 2] ?? 0;
      rgbaData[o + 3] = 255;
    }
  }

  return { rgba: { width, height, data: rgbaData }, wasJpeg: false };
}

function pointInAnyRect(x: number, y: number, rects: readonly Rect[]): boolean {
  for (const r of rects) {
    if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) {
      return true;
    }
  }
  return false;
}

export async function redactIntersectingPageImages(
  doc: PDFDocument,
  pageIndex: number,
  redactionRects: readonly Rect[],
  fillColorHex: string,
  rasterizer: RasterizerAdapter
): Promise<number> {
  if (redactionRects.length === 0) return 0;

  const page = doc.getPage(pageIndex);
  const resources = page.node.Resources();
  if (!resources) return 0;
  const xobjDict = resources.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xobjDict) return 0;

  const contents = page.node.get(PDFName.of('Contents'));
  const streamList: PDFStream[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const s = contents.lookup(i);
      if (s instanceof PDFStream) streamList.push(s);
    }
  } else if (contents instanceof PDFRef) {
    const s = doc.context.lookup(contents);
    if (s instanceof PDFStream) streamList.push(s);
  } else if (contents instanceof PDFStream) {
    streamList.push(contents);
  }

  const placements: ImagePlacement[] = [];
  for (const s of streamList) {
    const raw = decodeStreamBytes(s);
    const found = findImagePlacementsInStream(raw);
    for (const f of found) {
      const refOrStream = xobjDict.get(PDFName.of(f.xobjName));
      const resolved = refOrStream instanceof PDFRef ? doc.context.lookup(refOrStream) : refOrStream;
      if (resolved instanceof PDFStream) {
        const subtype = resolved.dict.lookupMaybe(PDFName.of('Subtype'), PDFName);
        if (subtype?.asString() === '/Image') {
          const bbox = transformRect(f.ctm, { x: 0, y: 0, width: 1, height: 1 });
          if (redactionRects.some((r) => rectsIntersect(bbox, r))) {
            placements.push({
              xobjName: f.xobjName,
              refOrStream: refOrStream as PDFRef | PDFStream,
              ctm: f.ctm,
              bbox,
            });
          }
        }
      }
    }
  }

  if (placements.length === 0) return 0;

  const [fillR, fillG, fillB] = parseHexColorToRgbBytes(fillColorHex);
  const placementsByName = new Map<string, ImagePlacement[]>();
  for (const p of placements) {
    const list = placementsByName.get(p.xobjName) ?? [];
    list.push(p);
    placementsByName.set(p.xobjName, list);
  }

  let modifiedCount = 0;

  for (const [xobjName, group] of placementsByName.entries()) {
    const first = group[0];
    const resolved =
      first.refOrStream instanceof PDFRef
        ? doc.context.lookup(first.refOrStream)
        : first.refOrStream;
    if (!(resolved instanceof PDFStream)) continue;

    const { rgba, wasJpeg } = await decodeImageXObjectToRgba(doc, resolved, rasterizer);
    const { width, height, data } = rgba;

    let smaskBytes: Uint8Array | null = null;
    const smaskRef = resolved.dict.get(PDFName.of('SMask'));
    const smaskStream = smaskRef instanceof PDFRef ? doc.context.lookupMaybe(smaskRef, PDFStream) : undefined;
    if (smaskStream) {
      smaskBytes = new Uint8Array(decodeStreamBytes(smaskStream));
    }

    let anyPixelDestroyed = false;
    for (let py = 0; py < height; py++) {
      const v = 1 - (py + 0.5) / height;
      for (let px = 0; px < width; px++) {
        const u = (px + 0.5) / width;
        let hit = false;
        for (const p of group) {
          const pt = transformPoint(p.ctm, u, v);
          if (pointInAnyRect(pt.x, pt.y, redactionRects)) {
            hit = true;
            break;
          }
        }
        if (hit) {
          const o = (py * width + px) * 4;
          data[o] = fillR;
          data[o + 1] = fillG;
          data[o + 2] = fillB;
          data[o + 3] = 255;
          if (smaskBytes && py * width + px < smaskBytes.length) {
            smaskBytes[py * width + px] = 255;
          }
          anyPixelDestroyed = true;
        }
      }
    }

    if (!anyPixelDestroyed) continue;
    modifiedCount += 1;

    let newSmaskRef: PDFRef | undefined;
    if (smaskBytes) {
      const newSmask = doc.context.flateStream(smaskBytes, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: width,
        Height: height,
        ColorSpace: 'DeviceGray',
        BitsPerComponent: 8,
      });
      newSmaskRef = doc.context.register(newSmask);
    }

    let newImgStream: PDFRawStream;
    if (wasJpeg) {
      const jpegBytes = await rasterizer.encodeJpeg(rgba, 92);
      const dict = doc.context.obj({
        Type: 'XObject',
        Subtype: 'Image',
        Width: width,
        Height: height,
        ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8,
        Filter: 'DCTDecode',
        Length: jpegBytes.byteLength,
      });
      if (newSmaskRef) dict.set(PDFName.of('SMask'), newSmaskRef);
      newImgStream = PDFRawStream.of(dict, jpegBytes);
    } else {
      const rgbBytes = new Uint8Array(width * height * 3);
      for (let i = 0; i < width * height; i++) {
        rgbBytes[i * 3] = data[i * 4];
        rgbBytes[i * 3 + 1] = data[i * 4 + 1];
        rgbBytes[i * 3 + 2] = data[i * 4 + 2];
      }
      newImgStream = doc.context.flateStream(rgbBytes, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: width,
        Height: height,
        ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8,
      }) as unknown as PDFRawStream;
      if (newSmaskRef) newImgStream.dict.set(PDFName.of('SMask'), newSmaskRef);
    }

    const newImgRef = doc.context.register(newImgStream);
    xobjDict.set(PDFName.of(xobjName), newImgRef);
  }

  return modifiedCount;
}
