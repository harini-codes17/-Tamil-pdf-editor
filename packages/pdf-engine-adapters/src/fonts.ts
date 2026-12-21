/// <reference path="./opentype.d.ts" />
import * as fontkit from 'fontkit';
import opentypePkg, { type Glyph as OpenTypeGlyph } from 'opentype.js';
import type * as HbNamespace from 'harfbuzzjs';

const opentype = ((opentypePkg as unknown as { default?: typeof opentypePkg }).default ??
  opentypePkg) as typeof opentypePkg;

export type HarfBuzzModule = typeof HbNamespace;

export const BUNDLED_FONT_FILES = [
  'NotoSans-Regular.ttf',
  'NotoSans-Bold.ttf',
  'NotoSansTamil-Regular.ttf',
  'NotoSansTamil-Bold.ttf',
  'LiberationSans-Regular.ttf',
  'LiberationSans-Bold.ttf',
  'LiberationSans-Italic.ttf',
  'LiberationSans-BoldItalic.ttf',
] as const;

export type BundledFontFile = (typeof BUNDLED_FONT_FILES)[number];

const bundledFontCache = new Map<string, Uint8Array>();
let cachedHarfBuzz: HarfBuzzModule | null = null;

function isNodeRuntime(): boolean {
  return (
    typeof process !== 'undefined' &&
    Boolean(process.versions?.node) &&
    typeof window === 'undefined'
  );
}

export async function loadHarfBuzz(): Promise<HarfBuzzModule> {
  if (!cachedHarfBuzz) {
    cachedHarfBuzz = await import('harfbuzzjs');
  }
  return cachedHarfBuzz;
}

export async function loadBundledFontBytes(
  fontFile: BundledFontFile | string,
  browserBaseUrl = '/fonts'
): Promise<Uint8Array> {
  const cacheKey = `${browserBaseUrl}::${fontFile}`;
  const cached = bundledFontCache.get(cacheKey);
  if (cached) return cached;

  let bytes: Uint8Array;
  if (isNodeRuntime()) {
    const [{ readFile }, path, { fileURLToPath }] = await Promise.all([
      import('node:fs/promises'),
      import('node:path'),
      import('node:url'),
    ]);
    const here = path.dirname(fileURLToPath(import.meta.url));
    const fontPath = path.resolve(here, '../assets/fonts', fontFile);
    const buf = await readFile(fontPath);
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    const url = `${browserBaseUrl.replace(/\/$/, '')}/${fontFile}`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to load bundled font "${fontFile}" from ${url}: ${res.status}`);
    }
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  bundledFontCache.set(cacheKey, bytes);
  return bytes;
}

export interface ShapedGlyph {
  readonly glyphId: number;
  readonly cluster: number;
  readonly xAdvance: number;
  readonly yAdvance: number;
  readonly xOffset: number;
  readonly yOffset: number;
}

export interface ShapedTextResult {
  readonly text: string;
  readonly direction: 'ltr' | 'rtl';
  readonly script: string;
  readonly unitsPerEm: number;
  readonly totalAdvanceX: number;
  readonly glyphs: readonly ShapedGlyph[];
}

const RTL_CHAR_REGEX = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const TAMIL_CHAR_REGEX = /[\u0B80-\u0BFF]/;

export function inferTextDirection(
  text: string,
  requested: 'auto' | 'ltr' | 'rtl' = 'auto'
): 'ltr' | 'rtl' {
  if (requested === 'ltr' || requested === 'rtl') return requested;
  return RTL_CHAR_REGEX.test(text) ? 'rtl' : 'ltr';
}

export async function shapeTextWithHarfBuzz(
  text: string,
  fontBytes: Uint8Array,
  direction: 'auto' | 'ltr' | 'rtl' = 'auto'
): Promise<ShapedTextResult> {
  const hb = await loadHarfBuzz();
  const resolvedDir = inferTextDirection(text, direction);
  const hasTamil = TAMIL_CHAR_REGEX.test(text);
  const script = hasTamil ? 'Taml' : resolvedDir === 'rtl' ? 'Arab' : 'Latn';

  const blob = new hb.Blob(fontBytes);
  const face = new hb.Face(blob, 0);
  const font = new hb.Font(face);
  const buffer = new hb.Buffer();

  buffer.addText(text);
  buffer.guessSegmentProperties();
  buffer.setDirection(resolvedDir === 'rtl' ? hb.Direction.RTL : hb.Direction.LTR);
  if (hasTamil) {
    buffer.setScript('Taml');
    buffer.setLanguage('ta');
  }
  hb.shape(font, buffer);

  const infos = buffer.getGlyphInfos();
  const positions = buffer.getGlyphPositions();
  const glyphs: ShapedGlyph[] = [];
  let totalAdvanceX = 0;

  for (let i = 0; i < infos.length; i++) {
    const info = infos[i];
    const pos = positions[i];
    totalAdvanceX += pos.xAdvance;
    glyphs.push({
      glyphId: info.codepoint,
      cluster: info.cluster,
      xAdvance: pos.xAdvance,
      yAdvance: pos.yAdvance,
      xOffset: pos.xOffset,
      yOffset: pos.yOffset,
    });
  }

  return {
    text,
    direction: resolvedDir,
    script,
    unitsPerEm: face.upem || 1000,
    totalAdvanceX,
    glyphs,
  };
}

export interface GlyphCoverageResult {
  readonly supported: boolean;
  readonly missingChars: readonly string[];
  readonly totalChecked: number;
  readonly coveredCount: number;
  readonly coverageRatio: number;
}

export function checkGlyphCoverage(
  fontBytes: Uint8Array,
  text: string
): GlyphCoverageResult {
  const copy = new Uint8Array(fontBytes.byteLength);
  copy.set(fontBytes);
  const otFont = opentype.parse(copy.buffer);
  const missingChars: string[] = [];
  const seenMissing = new Set<string>();
  let totalChecked = 0;
  let coveredCount = 0;

  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    totalChecked += 1;
    const gid = otFont.charToGlyphIndex(ch);
    if (gid > 0) {
      coveredCount += 1;
    } else if (!seenMissing.has(ch)) {
      seenMissing.add(ch);
      missingChars.push(ch);
    }
  }

  return {
    supported: missingChars.length === 0,
    missingChars,
    totalChecked,
    coveredCount,
    coverageRatio: totalChecked === 0 ? 1 : coveredCount / totalChecked,
  };
}

export async function createFontSubset(
  fontBytes: Uint8Array,
  text: string
): Promise<Uint8Array> {
  const fkFont = fontkit.create(fontBytes as unknown as Buffer);
  if ('fonts' in fkFont && Array.isArray((fkFont as { fonts?: unknown[] }).fonts)) {
    throw new Error('TTC font collections must select a face before subsetting');
  }
  const singleFont = fkFont as fontkit.Font;
  const subset = singleFont.createSubset();

  // Include glyphs from HarfBuzz shaping so GSUB ligatures/conjuncts are preserved
  const shaped = await shapeTextWithHarfBuzz(text, fontBytes);
  const includedGids = new Set<number>([0]);
  for (const g of shaped.glyphs) {
    if (!includedGids.has(g.glyphId)) {
      includedGids.add(g.glyphId);
      subset.includeGlyph(g.glyphId);
    }
  }

  // Also ensure direct codepoint glyphs for single chars & space
  for (const ch of `${text} `) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    const glyph = singleFont.glyphForCodePoint(cp);
    if (glyph && !includedGids.has(glyph.id)) {
      includedGids.add(glyph.id);
      subset.includeGlyph(glyph.id);
    }
  }

  const encoded = subset.encode();
  return encoded instanceof Uint8Array ? encoded : new Uint8Array(encoded);
}

/**
 * Creates a standalone SFNT TrueType subset containing a valid `cmap` table
 * for the requested characters (compatible with pdf-lib, fontkit, and opentype.js).
 */
export function createStandaloneSubsetTtf(
  fontBytes: Uint8Array,
  text: string,
  familyName?: string
): Uint8Array {
  const copy = new Uint8Array(fontBytes.byteLength);
  copy.set(fontBytes);
  const src = opentype.parse(copy.buffer);
  const notdef = src.glyphs.get(0);
  notdef.name = notdef.name || '.notdef';

  const glyphs: OpenTypeGlyph[] = [notdef];
  const seenIndices = new Set<number>([0]);

  for (const ch of ` ${text}`) {
    const idx = src.charToGlyphIndex(ch);
    if (idx > 0 && !seenIndices.has(idx)) {
      seenIndices.add(idx);
      const glyph = src.glyphs.get(idx);
      if (glyph) {
        glyphs.push(glyph);
      }
    }
  }

  const subFont = new opentype.Font({
    familyName: familyName ?? `${src.names.fontFamily?.en ?? 'Chuvadi'}Subset`,
    styleName: src.names.fontSubfamily?.en ?? 'Regular',
    unitsPerEm: src.unitsPerEm,
    ascender: src.ascender,
    descender: src.descender,
    glyphs,
  });

  return new Uint8Array(subFont.toArrayBuffer());
}

export function getFontMetricsSummary(fontBytes: Uint8Array): {
  readonly familyName: string;
  readonly unitsPerEm: number;
  readonly ascent: number;
  readonly descent: number;
  readonly lineGap: number;
  readonly numGlyphs: number;
} {
  const copy = new Uint8Array(fontBytes.byteLength);
  copy.set(fontBytes);
  const otFont = opentype.parse(copy.buffer);
  return {
    familyName: otFont.names.fontFamily?.en ?? 'Unknown',
    unitsPerEm: otFont.unitsPerEm,
    ascent: otFont.ascender,
    descent: otFont.descender,
    lineGap: otFont.tables.hhea?.lineGap ?? 0,
    numGlyphs: otFont.numGlyphs,
  };
}
