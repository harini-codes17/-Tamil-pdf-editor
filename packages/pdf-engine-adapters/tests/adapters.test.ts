import { describe, expect, it } from 'vitest';
import {
  appendIncrementalRevision,
  checkGlyphCoverage,
  createFontSubset,
  createPdfLibDocument,
  extractPdfjsSummary,
  loadBundledFontBytes,
  NodeTestRasterizer,
  openWithQpdfRepairFallback,
  qpdfCheck,
  qpdfDecrypt,
  qpdfEncrypt,
  qpdfRepair,
  shapeTextWithHarfBuzz,
} from '../src/index';

async function makeSimplePdfBytes(text = 'Chuvadi Adapter Test'): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  const page = doc.addPage([595, 842]);
  page.drawText(text, { x: 50, y: 760, size: 16 });
  return doc.save({ useObjectStreams: false });
}

describe('@chuvadi/pdf-engine-adapters', () => {
  it('validates valid PDFs with qpdfCheck exit code 0 and repairs damaged xref tables', async () => {
    const valid = await makeSimplePdfBytes('Xref Check');
    const validRes = await qpdfCheck(valid);
    expect(validRes.exitCode).toBe(0);
    expect(validRes.ok).toBe(true);
    expect(validRes.hasWarnings).toBe(false);

    // Corrupt startxref offset in ASCII trailer without touching binary streams
    const marker = new TextEncoder().encode('startxref');
    let markerPos = -1;
    for (let i = valid.byteLength - marker.length; i >= 0; i--) {
      let match = true;
      for (let j = 0; j < marker.length; j++) {
        if (valid[i + j] !== marker[j]) {
          match = false;
          break;
        }
      }
      if (match) {
        markerPos = i;
        break;
      }
    }
    expect(markerPos).toBeGreaterThan(0);
    const corrupted = new Uint8Array(markerPos + 32);
    corrupted.set(valid.subarray(0, markerPos), 0);
    corrupted.set(new TextEncoder().encode('startxref\n999999\n%%EOF\n'), markerPos);

    const brokenCheck = await qpdfCheck(corrupted);
    expect(brokenCheck.ok).toBe(false);
    expect(brokenCheck.exitCode).not.toBe(0);

    const repaired = await qpdfRepair(corrupted);
    expect(repaired.repaired).toBe(true);

    const afterCheck = await qpdfCheck(repaired.bytes);
    expect(afterCheck.exitCode).toBe(0);
    expect(afterCheck.ok).toBe(true);

    const fallback = await openWithQpdfRepairFallback(corrupted);
    expect(fallback.repairedOnOpen).toBe(true);
    const fallbackCheck = await qpdfCheck(fallback.bytes);
    expect(fallbackCheck.exitCode).toBe(0);
  });

  it('encrypts and decrypts PDFs with AES-256 via QPDF WASM', async () => {
    const plain = await makeSimplePdfBytes('Secret Content');
    const encrypted = await qpdfEncrypt(plain, {
      userPassword: 'user123',
      ownerPassword: 'owner456',
      keyBits: 256,
      permissions: { print: 'low', modify: 'none', extract: false },
    });

    const checkWithPw = await qpdfCheck(encrypted, 'user123');
    expect(checkWithPw.exitCode).toBe(0);

    const decrypted = await qpdfDecrypt(encrypted, 'owner456');
    const summary = await extractPdfjsSummary(decrypted);
    expect(summary.pageCount).toBe(1);
    expect(summary.pages[0].text).toContain('Secret Content');
  });

  it('appends incremental revisions preserving original bytes verbatim and passing qpdfCheck', async () => {
    const base = await makeSimplePdfBytes('Incremental Base');
    const rev = await appendIncrementalRevision(base, {
      newObjects: [
        {
          body: '<< /Producer (Chuvadi Incremental) /Title (Signed Revision) >>',
        },
      ],
    });

    expect(rev.bytes.byteLength).toBeGreaterThan(base.byteLength);
    // Original prefix must be 100% byte-identical
    for (let i = 0; i < base.byteLength; i++) {
      if (rev.bytes[i] !== base[i]) {
        throw new Error(`Original byte altered at index ${i}`);
      }
    }

    const tailText = new TextDecoder('latin1').decode(rev.bytes.subarray(base.byteLength));
    expect(tailText).toContain('/Prev');
    expect(tailText).toContain('%%EOF');

    const check = await qpdfCheck(rev.bytes);
    expect(check.exitCode).toBe(0);
  });

  it('shapes Tamil Unicode text with HarfBuzz, checks glyph coverage, and subsets TTF', async () => {
    const tamilFont = await loadBundledFontBytes('NotoSansTamil-Regular.ttf');
    const latinFont = await loadBundledFontBytes('LiberationSans-Regular.ttf');

    const tamilText = 'வணக்கம் தமிழ் ஸ்ரீ க்ஷ';
    const shaped = await shapeTextWithHarfBuzz(tamilText, tamilFont, 'auto');
    expect(shaped.direction).toBe('ltr');
    expect(shaped.script).toBe('Taml');
    expect(shaped.glyphs.length).toBeGreaterThan(0);
    expect(shaped.totalAdvanceX).toBeGreaterThan(0);
    // Tamil GSUB conjuncts/vowel reordering produce non-trivial glyphIds
    expect(shaped.glyphs.every((g) => g.glyphId > 0)).toBe(true);

    // RTL direction detection
    const rtlShaped = await shapeTextWithHarfBuzz('مرحبا', await loadBundledFontBytes('NotoSans-Regular.ttf'), 'auto');
    expect(rtlShaped.direction).toBe('rtl');

    // Coverage checks
    expect(checkGlyphCoverage(tamilFont, 'வணக்கம்').supported).toBe(true);
    const latinCov = checkGlyphCoverage(latinFont, 'வணக்கம்');
    expect(latinCov.supported).toBe(false);
    expect(latinCov.missingChars.length).toBeGreaterThan(0);

    // Font subsetting shrinks TTF while preserving Tamil glyphs
    const subset = await createFontSubset(tamilFont, 'வணக்கம்');
    expect(subset.byteLength).toBeGreaterThan(200);
    expect(subset.byteLength).toBeLessThan(tamilFont.byteLength);
  });

  it('rasterizes PDF pages and round-trips PNG, MozJPEG, and pixel adjustments in Node', async () => {
    const rasterizer = new NodeTestRasterizer();
    const pdfBytes = await makeSimplePdfBytes('Raster Test');
    const pageImg = await rasterizer.renderPageToRgba(pdfBytes, 1, 72);

    expect(pageImg.width).toBe(595);
    expect(pageImg.height).toBe(842);
    // Verify non-blank pixels exist where text was rendered
    let darkPixels = 0;
    for (let i = 0; i < pageImg.data.length; i += 4) {
      if (pageImg.data[i] < 100) darkPixels += 1;
    }
    expect(darkPixels).toBeGreaterThan(0);

    // PNG round-trip
    const png = await rasterizer.encodePng(pageImg);
    const decodedPng = await rasterizer.decodePng(png);
    expect(decodedPng.width).toBe(pageImg.width);
    expect(decodedPng.height).toBe(pageImg.height);
    expect(decodedPng.data[0]).toBe(pageImg.data[0]);

    // MozJPEG round-trip on small cropped patch
    const cropped = rasterizer.cropAndAdjustRgba(
      pageImg,
      { x: 40, y: 60, width: 120, height: 40 },
      { contrast: 0.1 },
      'bw'
    );
    expect(cropped.width).toBe(120);
    expect(cropped.height).toBe(40);
    // Verify grayscale invariant (R === G === B)
    expect(cropped.data[0]).toBe(cropped.data[1]);
    expect(cropped.data[1]).toBe(cropped.data[2]);

    const jpg = await rasterizer.encodeJpeg(cropped, 85);
    expect(jpg[0]).toBe(0xff);
    expect(jpg[1]).toBe(0xd8);
    const decodedJpg = await rasterizer.decodeJpeg(jpg);
    expect(decodedJpg.width).toBe(120);
    expect(decodedJpg.height).toBe(40);
  });
});
