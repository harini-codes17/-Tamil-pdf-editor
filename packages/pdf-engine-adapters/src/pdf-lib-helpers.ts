import * as fontkit from 'fontkit';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRef,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import { getFontMetricsSummary, shapeTextWithHarfBuzz } from './fonts';

type PdfLibFontkit = Parameters<PDFDocument['registerFontkit']>[0];

export interface LoadPdfLibOptions {
  readonly ignoreEncryption?: boolean;
  readonly updateMetadata?: boolean;
}

export async function loadPdfLibDocument(
  bytes: Uint8Array,
  options: LoadPdfLibOptions = {}
): Promise<PDFDocument> {
  const doc = await PDFDocument.load(bytes, {
    ignoreEncryption: options.ignoreEncryption ?? false,
    updateMetadata: options.updateMetadata ?? false,
  });
  doc.registerFontkit(fontkit as unknown as PdfLibFontkit);
  return doc;
}

export async function createPdfLibDocument(): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit as unknown as PdfLibFontkit);
  return doc;
}

export interface IncrementalObjectSpec {
  readonly objectNumber: number;
  readonly generation?: number;
  /** Raw PDF object body (between `N G obj` and `endobj`). */
  readonly body: string | Uint8Array;
}

export interface NewIncrementalObjectSpec {
  readonly objectNumber?: number;
  readonly generation?: number;
  readonly body: string | Uint8Array;
}

export interface IncrementalRevisionInput {
  readonly updatedObjects?: readonly IncrementalObjectSpec[];
  readonly newObjects?: readonly NewIncrementalObjectSpec[];
  readonly trailerOverrides?: Readonly<Record<string, string>>;
}

export interface IncrementalRevisionResult {
  readonly bytes: Uint8Array;
  readonly allocatedObjectNumbers: readonly number[];
  readonly xrefOffset: number;
  readonly prevStartXref: number;
}

const latin1Decoder = new TextDecoder('latin1');
const asciiEncoder = new TextEncoder();

function findLastStartXref(bytes: Uint8Array): number {
  const tailStart = Math.max(0, bytes.byteLength - 2048);
  const tail = latin1Decoder.decode(bytes.subarray(tailStart));
  const matches = Array.from(tail.matchAll(/startxref\s+(\d+)/g));
  if (matches.length === 0) {
    throw new Error('Cannot append incremental revision: missing startxref in PDF');
  }
  const last = matches[matches.length - 1];
  return Number.parseInt(last[1], 10);
}

function isXrefStreamAtOffset(bytes: Uint8Array, offset: number): boolean {
  if (offset < 0 || offset >= bytes.byteLength) return false;
  const slice = latin1Decoder.decode(
    bytes.subarray(offset, Math.min(bytes.byteLength, offset + 64))
  ).trimStart();
  return !slice.startsWith('xref');
}

function formatXrefEntry(offset: number, generation: number, inUse: boolean): string {
  const offStr = String(offset).padStart(10, '0');
  const genStr = String(generation).padStart(5, '0');
  return `${offStr} ${genStr} ${inUse ? 'n' : 'f'} \n`;
}

function groupConsecutiveObjectNumbers(
  entries: ReadonlyArray<{ objectNumber: number; generation: number; offset: number }>
): Array<Array<{ objectNumber: number; generation: number; offset: number }>> {
  const sorted = [...entries].sort((a, b) => a.objectNumber - b.objectNumber);
  const groups: Array<Array<{ objectNumber: number; generation: number; offset: number }>> = [];
  for (const item of sorted) {
    const lastGroup = groups[groups.length - 1];
    if (lastGroup && lastGroup[lastGroup.length - 1].objectNumber + 1 === item.objectNumber) {
      lastGroup.push(item);
    } else {
      groups.push([item]);
    }
  }
  return groups;
}

function encodeUint32BE(value: number): [number, number, number, number] {
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ];
}

function encodeUint16BE(value: number): [number, number] {
  return [(value >>> 8) & 0xff, value & 0xff];
}

/**
 * Appends a valid ISO 32000 incremental update (`obj ... endobj`, `/Prev` xref, `%%EOF`)
 * while preserving every byte of `originalBytes` verbatim.
 */
export async function appendIncrementalRevision(
  originalBytes: Uint8Array,
  spec: IncrementalRevisionInput
): Promise<IncrementalRevisionResult> {
  const prevStartXref = findLastStartXref(originalBytes);
  const doc = await PDFDocument.load(originalBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  const rootRef = doc.context.trailerInfo.Root;
  if (!(rootRef instanceof PDFRef)) {
    throw new Error('Cannot append incremental revision: missing /Root in trailer');
  }
  const infoRef = doc.context.trailerInfo.Info;
  const encryptRef = doc.context.trailerInfo.Encrypt;

  let nextObjNum = doc.context.largestObjectNumber + 1;
  const objectsToWrite: Array<{
    objectNumber: number;
    generation: number;
    bodyBytes: Uint8Array;
  }> = [];

  for (const u of spec.updatedObjects ?? []) {
    const bodyBytes = typeof u.body === 'string' ? asciiEncoder.encode(u.body) : u.body;
    objectsToWrite.push({
      objectNumber: u.objectNumber,
      generation: u.generation ?? 0,
      bodyBytes,
    });
    if (u.objectNumber >= nextObjNum) {
      nextObjNum = u.objectNumber + 1;
    }
  }

  const allocatedObjectNumbers: number[] = [];
  for (const n of spec.newObjects ?? []) {
    const objNum = n.objectNumber ?? nextObjNum++;
    if (objNum >= nextObjNum) {
      nextObjNum = objNum + 1;
    }
    allocatedObjectNumbers.push(objNum);
    const bodyBytes = typeof n.body === 'string' ? asciiEncoder.encode(n.body) : n.body;
    objectsToWrite.push({
      objectNumber: objNum,
      generation: n.generation ?? 0,
      bodyBytes,
    });
  }

  const chunks: Uint8Array[] = [originalBytes];
  let cursor = originalBytes.byteLength;

  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    cursor += b.byteLength;
  };
  const pushAscii = (s: string) => {
    pushBytes(asciiEncoder.encode(s));
  };

  // Ensure incremental update starts on a clean newline
  if (
    originalBytes.byteLength > 0 &&
    originalBytes[originalBytes.byteLength - 1] !== 0x0a &&
    originalBytes[originalBytes.byteLength - 1] !== 0x0d
  ) {
    pushAscii('\n');
  }

  const writtenOffsets: Array<{ objectNumber: number; generation: number; offset: number }> = [];
  for (const obj of objectsToWrite) {
    const offset = cursor;
    writtenOffsets.push({
      objectNumber: obj.objectNumber,
      generation: obj.generation,
      offset,
    });
    pushAscii(`${obj.objectNumber} ${obj.generation} obj\n`);
    pushBytes(obj.bodyBytes);
    if (obj.bodyBytes.byteLength === 0 || obj.bodyBytes[obj.bodyBytes.byteLength - 1] !== 0x0a) {
      pushAscii('\n');
    }
    pushAscii('endobj\n');
  }

  const useXrefStream = isXrefStreamAtOffset(originalBytes, prevStartXref);
  const xrefOffset = cursor;

  const trailerDictEntries: Record<string, string> = {
    '/Root': `${rootRef.objectNumber} ${rootRef.generationNumber} R`,
    '/Prev': String(prevStartXref),
  };
  if (infoRef instanceof PDFRef) {
    trailerDictEntries['/Info'] = `${infoRef.objectNumber} ${infoRef.generationNumber} R`;
  }
  if (encryptRef instanceof PDFRef) {
    trailerDictEntries['/Encrypt'] = `${encryptRef.objectNumber} ${encryptRef.generationNumber} R`;
  }
  const idEntry = doc.context.lookup(PDFName.of('ID'));
  if (idEntry) {
    // Keep existing ID if not overridden
  }
  for (const [k, v] of Object.entries(spec.trailerOverrides ?? {})) {
    const key = k.startsWith('/') ? k : `/${k}`;
    trailerDictEntries[key] = v;
  }

  if (!useXrefStream) {
    trailerDictEntries['/Size'] = String(nextObjNum);
    const groups = groupConsecutiveObjectNumbers(writtenOffsets);
    pushAscii('xref\n');
    for (const group of groups) {
      pushAscii(`${group[0].objectNumber} ${group.length}\n`);
      for (const entry of group) {
        pushAscii(formatXrefEntry(entry.offset, entry.generation, true));
      }
    }
    const trailerLines = Object.entries(trailerDictEntries)
      .map(([k, v]) => `  ${k} ${v}`)
      .join('\n');
    pushAscii(`trailer\n<<\n${trailerLines}\n>>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  } else {
    // Emit PDF 1.5+ /Type /XRef stream for XRef-stream PDFs
    const xrefStreamObjNum = nextObjNum++;
    writtenOffsets.push({
      objectNumber: xrefStreamObjNum,
      generation: 0,
      offset: xrefOffset,
    });
    const groups = groupConsecutiveObjectNumbers(writtenOffsets);
    const indexParts: number[] = [];
    const streamRows: number[] = [];
    for (const group of groups) {
      indexParts.push(group[0].objectNumber, group.length);
      for (const entry of group) {
        streamRows.push(1, ...encodeUint32BE(entry.offset), ...encodeUint16BE(entry.generation));
      }
    }
    const streamBytes = new Uint8Array(streamRows);
    trailerDictEntries['/Type'] = '/XRef';
    trailerDictEntries['/Size'] = String(nextObjNum);
    trailerDictEntries['/W'] = '[1 4 2]';
    trailerDictEntries['/Index'] = `[${indexParts.join(' ')}]`;
    trailerDictEntries['/Length'] = String(streamBytes.byteLength);

    const dictBody = Object.entries(trailerDictEntries)
      .map(([k, v]) => `  ${k} ${v}`)
      .join('\n');
    pushAscii(`${xrefStreamObjNum} 0 obj\n<<\n${dictBody}\n>>\nstream\n`);
    pushBytes(streamBytes);
    pushAscii(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`);
  }

  const totalLength = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(totalLength);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }

  return {
    bytes: out,
    allocatedObjectNumbers,
    xrefOffset,
    prevStartXref,
  };
}

function encodeUtf16BeHex(text: string): string {
  let hex = '';
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).padStart(4, '0');
  }
  return hex;
}

function buildToUnicodeCmapStream(entries: ReadonlyMap<number, string>): string {
  const sorted = Array.from(entries.entries()).sort((a, b) => a[0] - b[0]);
  const chunks: string[] = [];
  for (let i = 0; i < sorted.length; i += 100) {
    const slice = sorted.slice(i, i + 100);
    const lines = slice
      .map(([gid, unicode]) => `<${gid.toString(16).padStart(4, '0')}> <${encodeUtf16BeHex(unicode)}>`)
      .join('\n');
    chunks.push(`${slice.length} beginbfchar\n${lines}\nendbfchar`);
  }

  return [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo <<',
    '  /Registry (Adobe)',
    '  /Ordering (UCS)',
    '  /Supplement 0',
    '>> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000><ffff>',
    'endcodespacerange',
    ...chunks,
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  ].join('\n');
}

export interface DrawShapedTextOptions {
  readonly text: string;
  readonly fontBytes: Uint8Array;
  readonly pdfFont: PDFFont;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly colorRgb?: readonly [number, number, number];
  readonly direction?: 'auto' | 'ltr' | 'rtl';
}

const fontToUnicodeRegistry = new WeakMap<PDFFont, Map<number, string>>();

/**
 * Shapes text via HarfBuzz WASM, writes glyph IDs with `/ActualText` BDC/EMC
 * into the page content stream, and populates `/ToUnicode` + `/W` for every GSUB ligature.
 */
export async function drawShapedUnicodeText(
  doc: PDFDocument,
  page: PDFPage,
  options: DrawShapedTextOptions
): Promise<{ readonly totalWidthPt: number }> {
  const { text, fontBytes, pdfFont, x, y, size, colorRgb = [0, 0, 0], direction = 'auto' } = options;

  // Ensure pdf-lib embeds the font dictionary into context before patching /ToUnicode & /W
  await pdfFont.embed();
  const shaped = await shapeTextWithHarfBuzz(text, fontBytes, direction);
  const fkFont = fontkit.create(fontBytes as unknown as Buffer) as fontkit.Font;
  const upem = shaped.unitsPerEm || fkFont.unitsPerEm || 1000;
  const scale = 1000 / upem;

  // Build or update gid -> Unicode map on this PDFFont
  let gidMap = fontToUnicodeRegistry.get(pdfFont);
  if (!gidMap) {
    gidMap = new Map<number, string>();
    for (const cp of fkFont.characterSet) {
      const g = fkFont.glyphForCodePoint(cp);
      if (g && g.id > 0 && !gidMap.has(g.id)) {
        gidMap.set(g.id, String.fromCodePoint(cp));
      }
    }
    fontToUnicodeRegistry.set(pdfFont, gidMap);
  }

  // Compute cluster -> text slice from HarfBuzz cluster offsets (UTF-16 code unit indices)
  const uniqueClusters = Array.from(new Set(shaped.glyphs.map((g) => g.cluster))).sort((a, b) => a - b);
  const clusterRangeMap = new Map<number, string>();
  for (let i = 0; i < uniqueClusters.length; i++) {
    const start = uniqueClusters[i];
    const end = i + 1 < uniqueClusters.length ? uniqueClusters[i + 1] : text.length;
    clusterRangeMap.set(start, text.slice(start, end));
  }

  // Group glyphs by cluster so multi-glyph clusters (e.g., pre-base vowel sign) map cleanly
  const glyphsByCluster = new Map<number, number[]>();
  for (const g of shaped.glyphs) {
    const list = glyphsByCluster.get(g.cluster) ?? [];
    list.push(g.glyphId);
    glyphsByCluster.set(g.cluster, list);
  }

  for (const [cluster, gids] of glyphsByCluster.entries()) {
    const clusterText = clusterRangeMap.get(cluster) ?? '';
    if (!clusterText) continue;
    if (gids.length === 1) {
      // Single GSUB ligature or base glyph -> full cluster text
      if (!gidMap.has(gids[0]) || clusterText.length > (gidMap.get(gids[0])?.length ?? 0)) {
        gidMap.set(gids[0], clusterText);
      }
    } else {
      // Multi-glyph cluster (e.g., visual-order vowel sign + consonant)
      const chars = Array.from(clusterText);
      for (let idx = 0; idx < gids.length; idx++) {
        if (!gidMap.has(gids[idx])) {
          gidMap.set(gids[idx], chars[idx] ?? '');
        }
      }
    }
  }

  // Patch the Type0 font dictionary's /ToUnicode and CIDFont's /W
  const fontDict = doc.context.lookupMaybe(pdfFont.ref, PDFDict);
  if (fontDict) {
    const cmapText = buildToUnicodeCmapStream(gidMap);
    const cmapStream = doc.context.flateStream(cmapText);
    const cmapRef = doc.context.register(cmapStream);
    fontDict.set(PDFName.of('ToUnicode'), cmapRef);

    const descendants = fontDict.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray);
    const cidRef = descendants?.get(0);
    const cidDict = cidRef instanceof PDFRef ? doc.context.lookupMaybe(cidRef, PDFDict) : undefined;
    if (cidDict) {
      const metrics = getFontMetricsSummary(fontBytes);
      const wArray: (number | number[])[] = [];
      const maxGid = Math.min(metrics.numGlyphs, 2048);
      const widths: number[] = [];
      for (let gid = 0; gid < maxGid; gid++) {
        const g = fkFont.getGlyph(gid);
        widths.push(Math.round((g?.advanceWidth ?? 0) * scale));
      }
      wArray.push(0, widths);
      cidDict.set(PDFName.of('W'), doc.context.obj(wArray));
    }
  }

  // Ensure page /Resources /Font includes pdfFont under its name
  let resources = page.node.Resources();
  if (!resources) {
    resources = doc.context.obj({});
    page.node.set(PDFName.of('Resources'), resources);
  }
  const fontRes = resources.lookupMaybe(PDFName.of('Font'), PDFDict) ?? doc.context.obj({});
  fontRes.set(PDFName.of(pdfFont.name), pdfFont.ref);
  resources.set(PDFName.of('Font'), fontRes);

  // Build content stream with /Span << /ActualText ... >> BDC ... EMC
  const glyphHex = shaped.glyphs
    .map((g) => g.glyphId.toString(16).padStart(4, '0'))
    .join('');
  const actualTextHex = `FEFF${encodeUtf16BeHex(text)}`.toUpperCase();
  const [r, g, b] = colorRgb;
  const content = [
    'q',
    `/Span << /ActualText <${actualTextHex}> >> BDC`,
    'BT',
    `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`,
    `/${pdfFont.name} ${size.toFixed(2)} Tf`,
    `1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm`,
    `<${glyphHex}> Tj`,
    'ET',
    'EMC',
    'Q',
    '',
  ].join('\n');

  const streamRef = doc.context.register(doc.context.stream(new TextEncoder().encode(content)));
  const existingContents = page.node.get(PDFName.of('Contents'));
  if (existingContents instanceof PDFArray) {
    existingContents.push(streamRef);
  } else if (existingContents instanceof PDFRef) {
    page.node.set(PDFName.of('Contents'), doc.context.obj([existingContents, streamRef]));
  } else {
    page.node.set(PDFName.of('Contents'), streamRef);
  }

  return {
    totalWidthPt: (shaped.totalAdvanceX / upem) * size,
  };
}
