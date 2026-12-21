import type { PdfMatrix, Rect } from '@chuvadi/document-model';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
} from 'pdf-lib';

// Standard Helvetica-like fallback widths (per 1000 em) for ASCII 32..126 when /Widths is absent
const STANDARD_CHAR_WIDTHS: Record<number, number> = {
  32: 278, 33: 278, 34: 355, 35: 556, 36: 556, 37: 889, 38: 667, 39: 191,
  40: 333, 41: 333, 42: 389, 43: 584, 44: 278, 45: 333, 46: 278, 47: 278,
  48: 556, 49: 556, 50: 556, 51: 556, 52: 556, 53: 556, 54: 556, 55: 556,
  56: 556, 57: 556, 58: 278, 59: 278, 60: 584, 61: 584, 62: 584, 63: 556,
  64: 1015, 65: 667, 66: 667, 67: 722, 68: 722, 69: 667, 70: 611, 71: 778,
  72: 722, 73: 278, 74: 500, 75: 667, 76: 556, 77: 833, 78: 722, 79: 778,
  80: 667, 81: 778, 82: 722, 83: 667, 84: 611, 85: 722, 86: 667, 87: 944,
  88: 667, 89: 667, 90: 611, 91: 278, 92: 278, 93: 278, 94: 469, 95: 556,
  96: 333, 97: 556, 98: 556, 99: 500, 100: 556, 101: 556, 102: 278, 103: 556,
  104: 556, 105: 222, 106: 222, 107: 500, 108: 222, 109: 833, 110: 556, 111: 556,
  112: 556, 113: 556, 114: 333, 115: 500, 116: 278, 117: 556, 118: 500, 119: 722,
  120: 500, 121: 500, 122: 500, 123: 334, 124: 260, 125: 334, 126: 584,
};

export interface FontWidthInfo {
  readonly isType0: boolean;
  readonly defaultWidth: number;
  readonly widths: ReadonlyMap<number, number>;
  readonly toUnicode: ReadonlyMap<number, string>;
}

export function multiplyMatrices(m1: PdfMatrix, m2: PdfMatrix): PdfMatrix {
  return {
    a: m1.a * m2.a + m1.b * m2.c,
    b: m1.a * m2.b + m1.b * m2.d,
    c: m1.c * m2.a + m1.d * m2.c,
    d: m1.c * m2.b + m1.d * m2.d,
    e: m1.e * m2.a + m1.f * m2.c + m2.e,
    f: m1.e * m2.b + m1.f * m2.d + m2.f,
  };
}

export function invertMatrix(m: PdfMatrix): PdfMatrix {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) {
    return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  }
  const invDet = 1 / det;
  return {
    a: m.d * invDet,
    b: -m.b * invDet,
    c: -m.c * invDet,
    d: m.a * invDet,
    e: (m.c * m.f - m.d * m.e) * invDet,
    f: (m.b * m.e - m.a * m.f) * invDet,
  };
}

export function transformPoint(m: PdfMatrix, x: number, y: number): { x: number; y: number } {
  return {
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  };
}

export function transformRect(m: PdfMatrix, rect: Rect): Rect {
  const p1 = transformPoint(m, rect.x, rect.y);
  const p2 = transformPoint(m, rect.x + rect.width, rect.y);
  const p3 = transformPoint(m, rect.x, rect.y + rect.height);
  const p4 = transformPoint(m, rect.x + rect.width, rect.y + rect.height);
  const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
  const maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
  const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
  const maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function rectsIntersect(a: Rect, b: Rect, tolerance = 0.01): boolean {
  const ax1 = a.x + a.width;
  const ay1 = a.y + a.height;
  const bx1 = b.x + b.width;
  const by1 = b.y + b.height;
  return (
    a.x < bx1 + tolerance &&
    ax1 > b.x - tolerance &&
    a.y < by1 + tolerance &&
    ay1 > b.y - tolerance
  );
}

export function decodeStreamBytes(streamObj: PDFStream): Uint8Array {
  if (streamObj instanceof PDFRawStream) {
    return decodePDFRawStream(streamObj).decode();
  }
  const maybeGetContents = (streamObj as unknown as { getContents?: () => Uint8Array }).getContents;
  if (typeof maybeGetContents === 'function') {
    return maybeGetContents.call(streamObj);
  }
  return new Uint8Array(0);
}

function parseToUnicodeCmap(cmapText: string): Map<number, string> {
  const map = new Map<number, string>();
  const decodeHexUtf16 = (hex: string): string => {
    const clean = hex.replace(/\s+/g, '');
    let out = '';
    for (let i = 0; i + 3 < clean.length; i += 4) {
      out += String.fromCharCode(Number.parseInt(clean.slice(i, i + 4), 16));
    }
    if (out.length === 0 && clean.length >= 2) {
      out = String.fromCharCode(Number.parseInt(clean, 16));
    }
    return out;
  };

  const bfcharRegex = /beginbfchar([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfcharRegex.exec(cmapText)) !== null) {
    const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRe.exec(m[1])) !== null) {
      const code = Number.parseInt(pm[1], 16);
      map.set(code, decodeHexUtf16(pm[2]));
    }
  }

  const bfrangeRegex = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = bfrangeRegex.exec(cmapText)) !== null) {
    const lines = m[1].split(/\r?\n/);
    for (const line of lines) {
      const simple = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/.exec(line);
      if (simple) {
        const start = Number.parseInt(simple[1], 16);
        const end = Number.parseInt(simple[2], 16);
        let target = Number.parseInt(simple[3], 16);
        for (let c = start; c <= end && c - start < 512; c++) {
          map.set(c, String.fromCodePoint(target));
          target += 1;
        }
      }
    }
  }

  return map;
}

function buildFontWidthInfo(doc: PDFDocument, fontDict: PDFDict | undefined): FontWidthInfo {
  const widths = new Map<number, number>();
  let toUnicode = new Map<number, string>();
  let isType0 = false;
  let defaultWidth = 550;

  if (!fontDict) {
    return { isType0, defaultWidth, widths, toUnicode };
  }

  const subtype = fontDict.lookupMaybe(PDFName.of('Subtype'), PDFName);
  isType0 = subtype?.asString() === '/Type0';

  const toUnicodeStream = fontDict.lookupMaybe(PDFName.of('ToUnicode'), PDFStream);
  if (toUnicodeStream) {
    const bytes = decodeStreamBytes(toUnicodeStream);
    toUnicode = parseToUnicodeCmap(new TextDecoder('latin1').decode(bytes));
  }

  if (isType0) {
    defaultWidth = 1000;
    const descendants = fontDict.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray);
    const cidDict = descendants?.lookupMaybe(0, PDFDict);
    if (cidDict) {
      const dwObj = cidDict.lookupMaybe(PDFName.of('DW'), PDFNumber);
      if (dwObj) defaultWidth = dwObj.asNumber();

      const wArr = cidDict.lookupMaybe(PDFName.of('W'), PDFArray);
      if (wArr) {
        let i = 0;
        while (i < wArr.size()) {
          const cFirstObj = wArr.lookupMaybe(i, PDFNumber);
          if (!cFirstObj) {
            i += 1;
            continue;
          }
          const cFirst = cFirstObj.asNumber();
          const second = wArr.lookup(i + 1);
          if (second instanceof PDFArray) {
            for (let j = 0; j < second.size(); j++) {
              const wObj = second.lookupMaybe(j, PDFNumber);
              if (wObj) widths.set(cFirst + j, wObj.asNumber());
            }
            i += 2;
          } else if (second instanceof PDFNumber) {
            const cLast = second.asNumber();
            const wObj = wArr.lookupMaybe(i + 2, PDFNumber);
            const wVal = wObj ? wObj.asNumber() : defaultWidth;
            for (let c = cFirst; c <= cLast && c - cFirst < 4096; c++) {
              widths.set(c, wVal);
            }
            i += 3;
          } else {
            i += 1;
          }
        }
      }
    }
  } else {
    const firstChar = fontDict.lookupMaybe(PDFName.of('FirstChar'), PDFNumber)?.asNumber() ?? 0;
    const widthsArr = fontDict.lookupMaybe(PDFName.of('Widths'), PDFArray);
    if (widthsArr) {
      for (let i = 0; i < widthsArr.size(); i++) {
        const w = widthsArr.lookupMaybe(i, PDFNumber);
        if (w) widths.set(firstChar + i, w.asNumber());
      }
    }
    const baseFont = fontDict.lookupMaybe(PDFName.of('BaseFont'), PDFName)?.asString() ?? '';
    if (baseFont.includes('Courier')) {
      defaultWidth = 600;
    }
  }

  return { isType0, defaultWidth, widths, toUnicode };
}

function getFontMapFromResources(
  doc: PDFDocument,
  resources: PDFDict | undefined
): Map<string, FontWidthInfo> {
  const result = new Map<string, FontWidthInfo>();
  if (!resources) return result;
  const fontDict = resources.lookupMaybe(PDFName.of('Font'), PDFDict);
  if (!fontDict) return result;
  for (const [key, val] of fontDict.entries()) {
    const name = key.asString().replace(/^\//, '');
    const resolved = val instanceof PDFRef ? doc.context.lookupMaybe(val, PDFDict) : val instanceof PDFDict ? val : undefined;
    result.set(name, buildFontWidthInfo(doc, resolved));
  }
  return result;
}

// --- PDF Content Stream Tokenizer (preserving exact byte offsets) ---

type TokenKind = 'number' | 'name' | 'literal_str' | 'hex_str' | 'array_start' | 'array_end' | 'dict_start' | 'dict_end' | 'operator' | 'inline_image';

interface StreamToken {
  readonly kind: TokenKind;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly rawBytes?: Uint8Array;
  readonly numValue?: number;
}

function isWhitespace(b: number): boolean {
  return b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20;
}

function isDelimiter(b: number): boolean {
  return (
    b === 0x28 || // (
    b === 0x29 || // )
    b === 0x3c || // <
    b === 0x3e || // >
    b === 0x5b || // [
    b === 0x5d || // ]
    b === 0x7b || // {
    b === 0x7d || // }
    b === 0x2f || // /
    b === 0x25    // %
  );
}

function parseLiteralStringBytes(raw: Uint8Array, start: number, end: number): Uint8Array {
  const out: number[] = [];
  // raw[start] is '(', raw[end-1] is ')'
  let i = start + 1;
  const limit = end - 1;
  while (i < limit) {
    const b = raw[i];
    if (b === 0x5c) {
      i += 1;
      if (i >= limit) break;
      const esc = raw[i];
      if (esc === 0x6e) { out.push(0x0a); i += 1; }
      else if (esc === 0x72) { out.push(0x0d); i += 1; }
      else if (esc === 0x74) { out.push(0x09); i += 1; }
      else if (esc === 0x62) { out.push(0x08); i += 1; }
      else if (esc === 0x66) { out.push(0x0c); i += 1; }
      else if (esc === 0x28 || esc === 0x29 || esc === 0x5c) { out.push(esc); i += 1; }
      else if (esc === 0x0d) {
        if (i + 1 < limit && raw[i + 1] === 0x0a) i += 2;
        else i += 1;
      } else if (esc === 0x0a) {
        i += 1;
      } else if (esc >= 0x30 && esc <= 0x37) {
        let oct = esc - 0x30;
        let digits = 1;
        while (digits < 3 && i + digits < limit && raw[i + digits] >= 0x30 && raw[i + digits] <= 0x37) {
          oct = oct * 8 + (raw[i + digits] - 0x30);
          digits += 1;
        }
        out.push(oct & 0xff);
        i += digits;
      } else {
        out.push(esc);
        i += 1;
      }
    } else {
      out.push(b);
      i += 1;
    }
  }
  return new Uint8Array(out);
}

function parseHexStringBytes(raw: Uint8Array, start: number, end: number): Uint8Array {
  let hex = '';
  for (let i = start + 1; i < end - 1; i++) {
    const b = raw[i];
    if (!isWhitespace(b)) {
      hex += String.fromCharCode(b);
    }
  }
  if (hex.length % 2 === 1) hex += '0';
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function escapePdfLiteralBytes(bytes: Uint8Array): string {
  let out = '(';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x28) out += '\\(';
    else if (b === 0x29) out += '\\)';
    else if (b === 0x5c) out += '\\\\';
    else if (b === 0x0a) out += '\\n';
    else if (b === 0x0d) out += '\\r';
    else if (b === 0x09) out += '\\t';
    else out += String.fromCharCode(b);
  }
  out += ')';
  return out;
}

function encodePdfHexBytes(bytes: Uint8Array): string {
  let out = '<';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  out += '>';
  return out;
}

function tokenizeContentStream(bytes: Uint8Array): StreamToken[] {
  const tokens: StreamToken[] = [];
  const len = bytes.length;
  const dec = new TextDecoder('latin1');
  let i = 0;

  while (i < len) {
    const b = bytes[i];
    if (isWhitespace(b)) {
      i += 1;
      continue;
    }
    if (b === 0x25) {
      // % comment
      while (i < len && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i += 1;
      continue;
    }
    if (b === 0x28) {
      // Literal string (...)
      const start = i;
      let depth = 1;
      i += 1;
      while (i < len && depth > 0) {
        if (bytes[i] === 0x5c) {
          i += 2;
          continue;
        }
        if (bytes[i] === 0x28) depth += 1;
        else if (bytes[i] === 0x29) depth -= 1;
        i += 1;
      }
      tokens.push({
        kind: 'literal_str',
        start,
        end: i,
        text: dec.decode(bytes.subarray(start, i)),
        rawBytes: parseLiteralStringBytes(bytes, start, i),
      });
      continue;
    }
    if (b === 0x3c) {
      if (i + 1 < len && bytes[i + 1] === 0x3c) {
        tokens.push({ kind: 'dict_start', start: i, end: i + 2, text: '<<' });
        i += 2;
        continue;
      }
      const start = i;
      i += 1;
      while (i < len && bytes[i] !== 0x3e) i += 1;
      if (i < len) i += 1;
      tokens.push({
        kind: 'hex_str',
        start,
        end: i,
        text: dec.decode(bytes.subarray(start, i)),
        rawBytes: parseHexStringBytes(bytes, start, i),
      });
      continue;
    }
    if (b === 0x3e && i + 1 < len && bytes[i + 1] === 0x3e) {
      tokens.push({ kind: 'dict_end', start: i, end: i + 2, text: '>>' });
      i += 2;
      continue;
    }
    if (b === 0x5b) {
      tokens.push({ kind: 'array_start', start: i, end: i + 1, text: '[' });
      i += 1;
      continue;
    }
    if (b === 0x5d) {
      tokens.push({ kind: 'array_end', start: i, end: i + 1, text: ']' });
      i += 1;
      continue;
    }
    if (b === 0x2f) {
      const start = i;
      i += 1;
      while (i < len && !isWhitespace(bytes[i]) && !isDelimiter(bytes[i])) i += 1;
      tokens.push({ kind: 'name', start, end: i, text: dec.decode(bytes.subarray(start, i)) });
      continue;
    }

    // Number or operator
    const start = i;
    while (i < len && !isWhitespace(bytes[i]) && !isDelimiter(bytes[i])) i += 1;
    const text = dec.decode(bytes.subarray(start, i));

    // Handle inline image BI ... ID <binary> EI
    if (text === 'BI') {
      // Find 'ID' token followed by single whitespace
      let j = i;
      while (j < len - 2) {
        if (
          isWhitespace(bytes[j - 1]) &&
          bytes[j] === 0x49 &&
          bytes[j + 1] === 0x44 &&
          isWhitespace(bytes[j + 2])
        ) {
          j += 3;
          // Scan for whitespace + EI + (whitespace or EOF)
          while (j < len - 1) {
            if (
              (j === 0 || isWhitespace(bytes[j - 1])) &&
              bytes[j] === 0x45 &&
              bytes[j + 1] === 0x49 &&
              (j + 2 >= len || isWhitespace(bytes[j + 2]))
            ) {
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
      tokens.push({ kind: 'inline_image', start, end: i, text: 'BI..EI' });
      continue;
    }

    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
      tokens.push({
        kind: 'number',
        start,
        end: i,
        text,
        numValue: Number.parseFloat(text),
      });
    } else {
      tokens.push({ kind: 'operator', start, end: i, text });
    }
  }

  return tokens;
}

interface GlyphPiece {
  readonly codeBytes: Uint8Array;
  readonly isHex: boolean;
  readonly textStr: string;
  readonly bbox: Rect;
  readonly unscaledAdvance: number; // text space displacement before T_m
  readonly excise: boolean;
}

interface StringOrKerningSegment {
  readonly kind: 'str' | 'kern';
  readonly isHex?: boolean;
  readonly glyphs?: readonly GlyphPiece[];
  readonly kernValue?: number;
}

interface TextState {
  ctm: PdfMatrix;
  tm: PdfMatrix;
  tlm: PdfMatrix;
  fontName: string;
  fontSize: number;
  charSpacing: number;
  wordSpacing: number;
  horizScale: number;
  leading: number;
  rise: number;
  renderMode: number;
}

function createInitialTextState(initialCtm: PdfMatrix): TextState {
  const id: PdfMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  return {
    ctm: initialCtm,
    tm: id,
    tlm: id,
    fontName: '',
    fontSize: 12,
    charSpacing: 0,
    wordSpacing: 0,
    horizScale: 100,
    leading: 0,
    rise: 0,
    renderMode: 0,
  };
}

function cloneState(s: TextState): TextState {
  return {
    ctm: { ...s.ctm },
    tm: { ...s.tm },
    tlm: { ...s.tlm },
    fontName: s.fontName,
    fontSize: s.fontSize,
    charSpacing: s.charSpacing,
    wordSpacing: s.wordSpacing,
    horizScale: s.horizScale,
    leading: s.leading,
    rise: s.rise,
    renderMode: s.renderMode,
  };
}

function measureAndAnalyzeStringToken(
  token: StreamToken,
  state: TextState,
  fontInfo: FontWidthInfo | undefined,
  redactionRects: readonly Rect[],
  excisedTexts: string[]
): GlyphPiece[] {
  const raw = token.rawBytes ?? new Uint8Array(0);
  const isHex = token.kind === 'hex_str';
  const isType0 = fontInfo?.isType0 ?? (isHex && raw.length >= 2 && raw.length % 2 === 0 && (fontInfo?.toUnicode.size ?? 0) > 0);
  const step = isType0 ? 2 : 1;
  const pieces: GlyphPiece[] = [];
  const scaleH = state.horizScale / 100;
  const fs = Math.abs(state.fontSize) || 1;

  for (let i = 0; i < raw.length; i += step) {
    const codeBytes = raw.subarray(i, Math.min(raw.length, i + step));
    const code = step === 2 && codeBytes.length === 2
      ? (codeBytes[0] << 8) | codeBytes[1]
      : codeBytes[0];

    let w0 = fontInfo?.widths.get(code);
    if (w0 === undefined) {
      w0 = !isType0 ? STANDARD_CHAR_WIDTHS[code] : undefined;
    }
    if (w0 === undefined) {
      w0 = fontInfo?.defaultWidth ?? 550;
    }

    const isSpace = !isType0 && code === 0x20;
    const glyphW = (w0 / 1000) * fs * scaleH;
    const adv = ((w0 / 1000) * fs + state.charSpacing + (isSpace ? state.wordSpacing : 0)) * scaleH;

    const trm = multiplyMatrices(state.tm, state.ctm);
    const localRect: Rect = {
      x: 0,
      y: state.rise - 0.2 * fs,
      width: Math.max(glyphW, 0.5),
      height: Math.max(fs * 1.05, 1),
    };
    const bbox = transformRect(trm, localRect);
    const excise = redactionRects.some((r) => rectsIntersect(bbox, r));

    const textStr =
      fontInfo?.toUnicode.get(code) ??
      (code >= 32 && code <= 126 ? String.fromCharCode(code) : '');

    if (excise && textStr) {
      excisedTexts.push(textStr);
    }

    pieces.push({
      codeBytes,
      isHex,
      textStr,
      bbox,
      unscaledAdvance: adv,
      excise,
    });

    state.tm = multiplyMatrices({ a: 1, b: 0, c: 0, d: 1, e: adv, f: 0 }, state.tm);
  }

  return pieces;
}

function buildReplacementTjFromSegments(
  segments: readonly StringOrKerningSegment[],
  fontSize: number,
  horizScale: number
): string | null {
  // Flatten into TJ array entries (strings & numeric adjustments), dropping excised glyphs
  const fs = Math.abs(fontSize) || 1;
  const scaleH = (horizScale || 100) / 100;
  const tjItems: Array<{ kind: 'bytes'; bytes: number[]; isHex: boolean } | { kind: 'kern'; value: number }> = [];
  let pendingExcisedAdvance = 0;
  let keptCount = 0;
  let excisedCount = 0;

  const flushKern = (val: number) => {
    if (Math.abs(val) < 0.01) return;
    const last = tjItems[tjItems.length - 1];
    if (last && last.kind === 'kern') {
      last.value += val;
    } else {
      tjItems.push({ kind: 'kern', value: val });
    }
  };

  for (const seg of segments) {
    if (seg.kind === 'kern') {
      const k = seg.kernValue ?? 0;
      const dx = -(k / 1000) * fs * scaleH;
      pendingExcisedAdvance += dx;
      continue;
    }
    const glyphs = seg.glyphs ?? [];
    for (const g of glyphs) {
      if (g.excise) {
        excisedCount += 1;
        pendingExcisedAdvance += g.unscaledAdvance;
      } else {
        keptCount += 1;
        if (Math.abs(pendingExcisedAdvance) > 0.001) {
          const kernNum = -(pendingExcisedAdvance / (fs * scaleH)) * 1000;
          flushKern(kernNum);
          pendingExcisedAdvance = 0;
        }
        const last = tjItems[tjItems.length - 1];
        if (last && last.kind === 'bytes' && last.isHex === Boolean(seg.isHex)) {
          for (let i = 0; i < g.codeBytes.length; i++) {
            last.bytes.push(g.codeBytes[i]);
          }
        } else {
          const bytes: number[] = [];
          for (let i = 0; i < g.codeBytes.length; i++) {
            bytes.push(g.codeBytes[i]);
          }
          tjItems.push({ kind: 'bytes', bytes, isHex: Boolean(seg.isHex) });
        }
      }
    }
  }

  if (excisedCount === 0) return null; // nothing modified in this operator
  if (keptCount === 0) return ''; // entire text-showing op excised

  // Remove leading/trailing kerning numbers if unnecessary? Keep leading kern so suffix starts at exact X!
  if (tjItems.length === 1 && tjItems[0].kind === 'bytes') {
    const item = tjItems[0];
    const encoded = item.isHex
      ? encodePdfHexBytes(new Uint8Array(item.bytes))
      : escapePdfLiteralBytes(new Uint8Array(item.bytes));
    return `${encoded} Tj`;
  }

  const parts = tjItems.map((it) => {
    if (it.kind === 'kern') {
      return Number.isInteger(Math.round(it.value)) && Math.abs(it.value - Math.round(it.value)) < 0.05
        ? String(Math.round(it.value))
        : it.value.toFixed(2);
    }
    return it.isHex
      ? encodePdfHexBytes(new Uint8Array(it.bytes))
      : escapePdfLiteralBytes(new Uint8Array(it.bytes));
  });
  return `[${parts.join(' ')}] TJ`;
}

interface StreamPatch {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

export interface StreamRedactionSummary {
  readonly excisedGlyphRuns: number;
  readonly excisedStrings: readonly string[];
}

function applyBytePatches(original: Uint8Array, patches: readonly StreamPatch[]): Uint8Array {
  if (patches.length === 0) return original;
  const sorted = [...patches].sort((a, b) => a.start - b.start);
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let cursor = 0;
  for (const p of sorted) {
    if (p.start < cursor) continue;
    if (p.start > cursor) {
      chunks.push(original.subarray(cursor, p.start));
    }
    if (p.replacement.length > 0) {
      chunks.push(enc.encode(p.replacement));
    }
    cursor = p.end;
  }
  if (cursor < original.byteLength) {
    chunks.push(original.subarray(cursor));
  }
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

function getStreamBytesFromDictOrRef(doc: PDFDocument, refOrStream: unknown): {
  stream: PDFStream;
  bytes: Uint8Array;
} | null {
  const resolved = refOrStream instanceof PDFRef ? doc.context.lookup(refOrStream) : refOrStream;
  if (resolved instanceof PDFStream) {
    return { stream: resolved, bytes: decodeStreamBytes(resolved) };
  }
  return null;
}

function parseFormMatrix(formDict: PDFDict): PdfMatrix {
  const arr = formDict.lookupMaybe(PDFName.of('Matrix'), PDFArray);
  if (!arr || arr.size() < 6) return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  return {
    a: arr.lookupMaybe(0, PDFNumber)?.asNumber() ?? 1,
    b: arr.lookupMaybe(1, PDFNumber)?.asNumber() ?? 0,
    c: arr.lookupMaybe(2, PDFNumber)?.asNumber() ?? 0,
    d: arr.lookupMaybe(3, PDFNumber)?.asNumber() ?? 1,
    e: arr.lookupMaybe(4, PDFNumber)?.asNumber() ?? 0,
    f: arr.lookupMaybe(5, PDFNumber)?.asNumber() ?? 0,
  };
}

function redactContentBytesRecursive(
  doc: PDFDocument,
  streamBytes: Uint8Array,
  resources: PDFDict | undefined,
  redactionRects: readonly Rect[],
  initialCtm: PdfMatrix,
  visitedXObjects: Set<PDFRef>
): {
  readonly modified: boolean;
  readonly newBytes: Uint8Array;
  readonly excisedGlyphRuns: number;
  readonly excisedStrings: string[];
} {
  const tokens = tokenizeContentStream(streamBytes);
  const localArrayTokenMap = new Map<number, StreamToken[]>();
  const fontMap = getFontMapFromResources(doc, resources);
  const xobjDict = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);

  const stack: TextState[] = [];
  let state = createInitialTextState(initialCtm);
  const operands: StreamToken[] = [];
  const patches: StreamPatch[] = [];
  const excisedStrings: string[] = [];
  let excisedGlyphRuns = 0;

  let inArray = false;
  let arrayTokens: StreamToken[] = [];
  let arrayStartOffset = 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.kind === 'inline_image') {
      operands.length = 0;
      continue;
    }
    if (tok.kind === 'array_start') {
      inArray = true;
      arrayTokens = [];
      arrayStartOffset = tok.start;
      continue;
    }
    if (tok.kind === 'array_end') {
      inArray = false;
      operands.push({
        kind: 'array_end',
        start: arrayStartOffset,
        end: tok.end,
        text: '[]',
        // Store array items via auxiliary property? We can just re-slice tokens or store in map
      });
      // Attach arrayTokens to local map by start offset
      localArrayTokenMap.set(arrayStartOffset, arrayTokens);
      continue;
    }
    if (inArray) {
      arrayTokens.push(tok);
      continue;
    }
    if (tok.kind !== 'operator') {
      operands.push(tok);
      continue;
    }

    const op = tok.text;
    switch (op) {
      case 'q': {
        stack.push(cloneState(state));
        break;
      }
      case 'Q': {
        state = stack.pop() ?? createInitialTextState(initialCtm);
        break;
      }
      case 'cm': {
        if (operands.length >= 6) {
          const vals = operands.slice(-6).map((t) => t.numValue ?? 0);
          const m: PdfMatrix = { a: vals[0], b: vals[1], c: vals[2], d: vals[3], e: vals[4], f: vals[5] };
          state.ctm = multiplyMatrices(m, state.ctm);
        }
        break;
      }
      case 'BT': {
        const id: PdfMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
        state.tm = id;
        state.tlm = id;
        break;
      }
      case 'ET': {
        break;
      }
      case 'Tf': {
        if (operands.length >= 2) {
          const nameTok = operands[operands.length - 2];
          const sizeTok = operands[operands.length - 1];
          state.fontName = nameTok.text.replace(/^\//, '');
          state.fontSize = sizeTok.numValue ?? 12;
        }
        break;
      }
      case 'Tc': {
        if (operands.length >= 1) state.charSpacing = operands[operands.length - 1].numValue ?? 0;
        break;
      }
      case 'Tw': {
        if (operands.length >= 1) state.wordSpacing = operands[operands.length - 1].numValue ?? 0;
        break;
      }
      case 'Tz': {
        if (operands.length >= 1) state.horizScale = operands[operands.length - 1].numValue ?? 100;
        break;
      }
      case 'TL': {
        if (operands.length >= 1) state.leading = operands[operands.length - 1].numValue ?? 0;
        break;
      }
      case 'Ts': {
        if (operands.length >= 1) state.rise = operands[operands.length - 1].numValue ?? 0;
        break;
      }
      case 'Tr': {
        if (operands.length >= 1) state.renderMode = operands[operands.length - 1].numValue ?? 0;
        break;
      }
      case 'Tm': {
        if (operands.length >= 6) {
          const vals = operands.slice(-6).map((t) => t.numValue ?? 0);
          const m: PdfMatrix = { a: vals[0], b: vals[1], c: vals[2], d: vals[3], e: vals[4], f: vals[5] };
          state.tm = m;
          state.tlm = m;
        }
        break;
      }
      case 'Td': {
        if (operands.length >= 2) {
          const tx = operands[operands.length - 2].numValue ?? 0;
          const ty = operands[operands.length - 1].numValue ?? 0;
          state.tlm = multiplyMatrices({ a: 1, b: 0, c: 0, d: 1, e: tx, f: ty }, state.tlm);
          state.tm = { ...state.tlm };
        }
        break;
      }
      case 'TD': {
        if (operands.length >= 2) {
          const tx = operands[operands.length - 2].numValue ?? 0;
          const ty = operands[operands.length - 1].numValue ?? 0;
          state.leading = -ty;
          state.tlm = multiplyMatrices({ a: 1, b: 0, c: 0, d: 1, e: tx, f: ty }, state.tlm);
          state.tm = { ...state.tlm };
        }
        break;
      }
      case 'T*': {
        state.tlm = multiplyMatrices({ a: 1, b: 0, c: 0, d: 1, e: 0, f: -state.leading }, state.tlm);
        state.tm = { ...state.tlm };
        break;
      }
      case 'Tj': {
        const strTok = operands[operands.length - 1];
        if (strTok && (strTok.kind === 'literal_str' || strTok.kind === 'hex_str')) {
          const fontInfo = fontMap.get(state.fontName);
          const runTexts: string[] = [];
          const glyphs = measureAndAnalyzeStringToken(strTok, state, fontInfo, redactionRects, runTexts);
          const repl = buildReplacementTjFromSegments(
            [{ kind: 'str', isHex: strTok.kind === 'hex_str', glyphs }],
            state.fontSize,
            state.horizScale
          );
          if (repl !== null) {
            excisedGlyphRuns += 1;
            if (runTexts.length > 0) excisedStrings.push(runTexts.join(''));
            patches.push({ start: strTok.start, end: tok.end, replacement: repl });
          }
        }
        break;
      }
      case 'TJ': {
        const arrTok = operands[operands.length - 1];
        const items = arrTok ? localArrayTokenMap.get(arrTok.start) : undefined;
        if (arrTok && items) {
          const fontInfo = fontMap.get(state.fontName);
          const fs = Math.abs(state.fontSize) || 1;
          const scaleH = (state.horizScale || 100) / 100;
          const segments: StringOrKerningSegment[] = [];
          const runTexts: string[] = [];

          for (const it of items) {
            if (it.kind === 'number') {
              const k = it.numValue ?? 0;
              const dx = -(k / 1000) * fs * scaleH;
              state.tm = multiplyMatrices({ a: 1, b: 0, c: 0, d: 1, e: dx, f: 0 }, state.tm);
              segments.push({ kind: 'kern', kernValue: k });
            } else if (it.kind === 'literal_str' || it.kind === 'hex_str') {
              const glyphs = measureAndAnalyzeStringToken(it, state, fontInfo, redactionRects, runTexts);
              segments.push({ kind: 'str', isHex: it.kind === 'hex_str', glyphs });
            }
          }

          const repl = buildReplacementTjFromSegments(segments, state.fontSize, state.horizScale);
          if (repl !== null) {
            excisedGlyphRuns += 1;
            if (runTexts.length > 0) excisedStrings.push(runTexts.join(''));
            patches.push({ start: arrTok.start, end: tok.end, replacement: repl });
          }
        }
        break;
      }
      case "'": {
        const strTok = operands[operands.length - 1];
        state.tlm = multiplyMatrices({ a: 1, b: 0, c: 0, d: 1, e: 0, f: -state.leading }, state.tlm);
        state.tm = { ...state.tlm };
        if (strTok && (strTok.kind === 'literal_str' || strTok.kind === 'hex_str')) {
          const fontInfo = fontMap.get(state.fontName);
          const runTexts: string[] = [];
          const glyphs = measureAndAnalyzeStringToken(strTok, state, fontInfo, redactionRects, runTexts);
          const repl = buildReplacementTjFromSegments(
            [{ kind: 'str', isHex: strTok.kind === 'hex_str', glyphs }],
            state.fontSize,
            state.horizScale
          );
          if (repl !== null) {
            excisedGlyphRuns += 1;
            if (runTexts.length > 0) excisedStrings.push(runTexts.join(''));
            const fullRepl = repl.length > 0 ? `T* ${repl}` : 'T*';
            patches.push({ start: strTok.start, end: tok.end, replacement: fullRepl });
          }
        }
        break;
      }
      case '"': {
        if (operands.length >= 3) {
          const awTok = operands[operands.length - 3];
          const acTok = operands[operands.length - 2];
          const strTok = operands[operands.length - 1];
          state.wordSpacing = awTok.numValue ?? 0;
          state.charSpacing = acTok.numValue ?? 0;
          state.tlm = multiplyMatrices({ a: 1, b: 0, c: 0, d: 1, e: 0, f: -state.leading }, state.tlm);
          state.tm = { ...state.tlm };
          if (strTok.kind === 'literal_str' || strTok.kind === 'hex_str') {
            const fontInfo = fontMap.get(state.fontName);
            const runTexts: string[] = [];
            const glyphs = measureAndAnalyzeStringToken(strTok, state, fontInfo, redactionRects, runTexts);
            const repl = buildReplacementTjFromSegments(
              [{ kind: 'str', isHex: strTok.kind === 'hex_str', glyphs }],
              state.fontSize,
              state.horizScale
            );
            if (repl !== null) {
              excisedGlyphRuns += 1;
              if (runTexts.length > 0) excisedStrings.push(runTexts.join(''));
              const prefix = `${awTok.text} Tw ${acTok.text} Tc T*`;
              const fullRepl = repl.length > 0 ? `${prefix} ${repl}` : prefix;
              patches.push({ start: awTok.start, end: tok.end, replacement: fullRepl });
            }
          }
        }
        break;
      }
      case 'Do': {
        const nameTok = operands[operands.length - 1];
        if (nameTok && xobjDict) {
          const xName = nameTok.text.replace(/^\//, '');
          const refOrStream = xobjDict.get(PDFName.of(xName));
          const resolved = refOrStream instanceof PDFRef ? doc.context.lookup(refOrStream) : refOrStream;
          if (resolved instanceof PDFStream) {
            const subtype = resolved.dict.lookupMaybe(PDFName.of('Subtype'), PDFName);
            if (subtype?.asString() === '/Form') {
              const refKey = refOrStream instanceof PDFRef ? refOrStream : undefined;
              if (!refKey || !visitedXObjects.has(refKey)) {
                if (refKey) visitedXObjects.add(refKey);
                const formMatrix = parseFormMatrix(resolved.dict);
                const formCtm = multiplyMatrices(formMatrix, state.ctm);
                const formRes = resolved.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? resources;
                const formBytes = decodeStreamBytes(resolved);
                const subRes = redactContentBytesRecursive(
                  doc,
                  formBytes,
                  formRes,
                  redactionRects,
                  formCtm,
                  visitedXObjects
                );
                if (subRes.modified) {
                  excisedGlyphRuns += subRes.excisedGlyphRuns;
                  excisedStrings.push(...subRes.excisedStrings);
                  const newFormStream = doc.context.flateStream(subRes.newBytes, {
                    Type: 'XObject',
                    Subtype: 'Form',
                    BBox: resolved.dict.get(PDFName.of('BBox')),
                    Matrix: resolved.dict.get(PDFName.of('Matrix')),
                    Resources: resolved.dict.get(PDFName.of('Resources')),
                  });
                  // Copy over any extra dictionary entries cleanly
                  for (const [k, v] of resolved.dict.entries()) {
                    const ks = k.asString();
                    if (ks !== '/Length' && ks !== '/Filter' && ks !== '/DecodeParms') {
                      newFormStream.dict.set(k, v);
                    }
                  }
                  const newFormRef = doc.context.register(newFormStream);
                  xobjDict.set(PDFName.of(xName), newFormRef);
                }
                if (refKey) visitedXObjects.delete(refKey);
              }
            }
          }
        }
        break;
      }
      default:
        break;
    }

    operands.length = 0;
  }

  if (patches.length === 0) {
    return {
      modified: false,
      newBytes: streamBytes,
      excisedGlyphRuns,
      excisedStrings,
    };
  }

  return {
    modified: true,
    newBytes: applyBytePatches(streamBytes, patches),
    excisedGlyphRuns,
    excisedStrings,
  };
}

export function redactPageStreamsAndXObjects(
  doc: PDFDocument,
  pageIndex: number,
  redactionRects: readonly Rect[]
): StreamRedactionSummary {
  const page = doc.getPage(pageIndex);
  const resources = page.node.Resources();
  const contents = page.node.get(PDFName.of('Contents'));
  const identity: PdfMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

  let totalExcisedRuns = 0;
  const excisedStrings: string[] = [];
  const visitedXObjects = new Set<PDFRef>();

  const processStreamRefOrObj = (item: unknown): PDFRef | null => {
    const info = getStreamBytesFromDictOrRef(doc, item);
    if (!info) return null;
    const res = redactContentBytesRecursive(
      doc,
      info.bytes,
      resources,
      redactionRects,
      identity,
      visitedXObjects
    );
    totalExcisedRuns += res.excisedGlyphRuns;
    excisedStrings.push(...res.excisedStrings);
    if (!res.modified) return null;
    const compressed = doc.context.flateStream(res.newBytes);
    return doc.context.register(compressed);
  };

  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const replacementRef = processStreamRefOrObj(contents.get(i));
      if (replacementRef) {
        contents.set(i, replacementRef);
      }
    }
  } else if (contents) {
    const replacementRef = processStreamRefOrObj(contents);
    if (replacementRef) {
      page.node.set(PDFName.of('Contents'), replacementRef);
    }
  }

  return {
    excisedGlyphRuns: totalExcisedRuns,
    excisedStrings,
  };
}
