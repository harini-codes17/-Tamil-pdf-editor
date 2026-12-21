import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createPdfLibDocument,
  encodeRgbaToPng,
  extractPdfjsSummary,
  loadPdfLibDocument,
  NodeTestRasterizer,
  openPdfjsDocument,
  qpdfCheck,
  type RasterizerAdapter,
} from '@chuvadi/pdf-engine-adapters';
import { PDFDict, PDFName, PDFStream, StandardFonts, decodePDFRawStream, PDFRawStream } from 'pdf-lib';
import {
  ALL_PII_CATEGORIES,
  applyRedactions,
  detectPiiInText,
  findRedactionTargets,
  passesIbanCheck,
  passesLuhnCheck,
  RedactionVerificationError,
} from '../src/index';

function fixturePath(name: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../test-fixtures/generated', name);
}

describe('@chuvadi/redaction', () => {
  it('detects all 8 PII categories with Luhn and IBAN checksums and flags ocrMissingWarning on scanned PDFs', async () => {
    const sample = [
      'CC valid: 4111-1111-1111-1111 | CC invalid: 4111-1111-1111-1112',
      'DOB: 1992-08-15 | Email: alice@chuvadi.test',
      'IBAN: DE89 3704 0044 0532 0130 00 | Bad IBAN: DE00 3704 0044 0532 0130 00',
      'IP: 192.168.10.42 | Phone: (415) 555-0199 | SSN: 123-45-6789 | ZIP: 94107-1234',
    ].join('\n');

    expect(passesLuhnCheck('4111-1111-1111-1111')).toBe(true);
    expect(passesLuhnCheck('4111-1111-1111-1112')).toBe(false);
    expect(passesIbanCheck('DE89 3704 0044 0532 0130 00')).toBe(true);
    expect(passesIbanCheck('DE00 3704 0044 0532 0130 00')).toBe(false);

    const hits = detectPiiInText(sample, ALL_PII_CATEGORIES);
    const categories = new Set(hits.map((h) => h.category));
    expect(categories).toEqual(new Set(ALL_PII_CATEGORIES));
    expect(hits.some((h) => h.text.includes('4111-1111-1111-1111'))).toBe(true);
    expect(hits.some((h) => h.text.includes('4111-1111-1111-1112'))).toBe(false);
    expect(hits.some((h) => h.text.includes('DE89'))).toBe(true);
    expect(hits.some((h) => h.text.includes('DE00'))).toBe(false);

    const scannedBytes = new Uint8Array(await readFile(fixturePath('scanned-skewed.pdf')));
    const scanRes = await findRedactionTargets(scannedBytes, {
      piiCategories: ALL_PII_CATEGORIES,
    });
    expect(scanRes.ocrMissingWarning).toBe(true);
    expect(scanRes.scannedPageNumbers).toEqual([1]);
  });

  it('irreversibly redacts pii-redaction.pdf (Tj, apostrophe/quote, Form XObject, image, annot, form, StructTreeRoot, bookmark, metadata) and passes qpdfCheck', async () => {
    const piiBytes = new Uint8Array(await readFile(fixturePath('pii-redaction.pdf')));

    const searchRes = await findRedactionTargets(piiBytes, {
      piiCategories: ['ssn', 'email', 'phone', 'credit_card'],
      literalTerms: ['XObject Secret: 987-65-4321'],
      fillColor: '#000000',
    });

    expect(searchRes.ocrMissingWarning).toBe(false);
    expect(searchRes.targets.length).toBeGreaterThanOrEqual(6);

    // Include an area mark over the intersecting image & form field too
    const marks = [
      ...searchRes.targets.map((t) => t.mark),
      {
        id: 'area_img_part',
        pageId: 'page_1',
        rect: { x: 48, y: 660, width: 100, height: 32 },
        fillColor: '#000000',
        applied: false,
      },
      {
        id: 'area_form_field',
        pageId: 'page_1',
        rect: { x: 48, y: 558, width: 185, height: 26 },
        fillColor: '#000000',
        applied: false,
      },
    ];

    const result = await applyRedactions(piiBytes, marks, {
      sanitizeMetadata: true,
      overlayText: 'REDACTED',
      fillColor: '#000000',
      verifyTerms: [
        '123-45-6789',
        '987-65-4321',
        'alice@chuvadi.test',
        '(415) 555-0199',
        '4111-1111-1111-1111',
      ],
      verifyPiiCategories: ['ssn', 'email', 'phone', 'credit_card'],
    });

    expect(result.verification.verified).toBe(true);
    expect(result.verification.pixelFillVerified).toBe(true);
    expect(result.verification.textExtractionVerified).toBe(true);
    expect(result.excisedGlyphRuns).toBeGreaterThan(0);
    expect(result.modifiedImagesCount).toBeGreaterThanOrEqual(1);
    expect(result.strippedAnnotationsCount).toBeGreaterThanOrEqual(1);
    expect(result.strippedFormFieldsCount).toBeGreaterThanOrEqual(1);
    expect(result.strippedBookmarksCount).toBeGreaterThanOrEqual(1);
    expect(result.scrubbedStructEntriesCount).toBeGreaterThanOrEqual(2);
    expect(result.metadataSanitized).toBe(true);

    // Confirm qpdf --check exit === 0
    const check = await qpdfCheck(result.bytes);
    expect(check.exitCode, check.stderr).toBe(0);
    expect(check.ok).toBe(true);

    // Confirm pdfjs-dist extraction has zero leaked strings and keeps non-redacted prefix text
    const summary = await extractPdfjsSummary(result.bytes);
    const pageText = summary.pages[0].text;
    expect(pageText).toContain('Employee: Alice Smith');
    expect(pageText).toContain('REDACTED');
    expect(pageText).not.toContain('123-45-6789');
    expect(pageText).not.toContain('987-65-4321');
    expect(pageText).not.toContain('alice@chuvadi.test');
    expect(pageText).not.toContain('4111-1111-1111-1111');
    expect(summary.bookmarks).toHaveLength(0);
    expect(summary.metadata.title).toBe('');

    // Confirm partial image pixel destruction preserved the right half while blacking out the left half
    const redactedDoc = await loadPdfLibDocument(result.bytes);
    const resDict = redactedDoc.getPage(0).node.Resources()!;
    const xobjDict = resDict.lookupMaybe(PDFName.of('XObject'), PDFDict)!;
    let foundImageStream: PDFStream | null = null;
    for (const [k, v] of xobjDict.entries()) {
      const obj = redactedDoc.context.lookup(v);
      if (obj instanceof PDFStream && obj.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString() === '/Image') {
        void k;
        foundImageStream = obj;
        break;
      }
    }
    expect(foundImageStream).not.toBeNull();
    const imgSamples =
      foundImageStream instanceof PDFRawStream ? decodePDFRawStream(foundImageStream).decode() : new Uint8Array();
    const w = 64;
    // Left edge pixel (x=2, y=16) was inside rect [48..148] -> destroyed to black [0,0,0]
    const leftIdx = (16 * w + 2) * 3;
    expect(imgSamples[leftIdx]).toBe(0);
    expect(imgSamples[leftIdx + 1]).toBe(0);
    expect(imgSamples[leftIdx + 2]).toBe(0);
    // Right edge pixel (x=60, y=16) was outside rect [48..148] -> original [220,235,245] preserved!
    const rightIdx = (16 * w + 60) * 3;
    expect(imgSamples[rightIdx]).toBe(220);
    expect(imgSamples[rightIdx + 1]).toBe(235);
    expect(imgSamples[rightIdx + 2]).toBe(245);
  }, 30_000);

  it('supports inline overlayText and throws RedactionVerificationError if overlay leaks PII or fill pixels fail', async () => {
    const doc = await createPdfLibDocument();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    page.drawText('Secret Token: 999-11-2222', { x: 60, y: 700, size: 12, font });
    const bytes = await doc.save({ useObjectStreams: false });

    const targets = await findRedactionTargets(bytes, {
      literalTerms: ['999-11-2222'],
    });
    expect(targets.targets).toHaveLength(1);

    // 1. Overlay text matching redacted target must throw RedactionVerificationError
    await expect(
      applyRedactions(bytes, [targets.targets[0].mark], {
        sanitizeMetadata: false,
        overlayText: '999-11-2222',
        verifyTerms: ['999-11-2222'],
      })
    ).rejects.toThrow(RedactionVerificationError);

    // 2. Custom rasterizer returning white pixels (simulating missing fill) must throw RedactionVerificationError
    const baseRasterizer = new NodeTestRasterizer();
    const brokenRasterizer: RasterizerAdapter = {
      renderPageToRgba: async () => ({
        width: 595,
        height: 842,
        data: new Uint8ClampedArray(595 * 842 * 4).fill(255),
      }),
      encodePng: (img) => baseRasterizer.encodePng(img),
      decodePng: (b) => baseRasterizer.decodePng(b),
      encodeJpeg: (img, q) => baseRasterizer.encodeJpeg(img, q),
      decodeJpeg: (b) => baseRasterizer.decodeJpeg(b),
      cropAndAdjustRgba: (img, r, a, f) => baseRasterizer.cropAndAdjustRgba(img, r, a, f),
    };

    await expect(
      applyRedactions(bytes, [targets.targets[0].mark], {
        sanitizeMetadata: false,
        rasterizer: brokenRasterizer,
        verifyTerms: ['999-11-2222'],
      })
    ).rejects.toThrow(RedactionVerificationError);

    // 3. Valid overlayText succeeds and pdfjs sees overlayText without leaked token
    const ok = await applyRedactions(bytes, [targets.targets[0].mark], {
      sanitizeMetadata: true,
      overlayText: 'Private',
      verifyTerms: ['999-11-2222'],
    });
    const pdfjs = await openPdfjsDocument(ok.bytes);
    const tc = await (await pdfjs.getPage(1)).getTextContent();
    const joined = tc.items.map((it) => ('str' in it ? it.str : '')).join(' ');
    await pdfjs.destroy();
    expect(joined).toContain('Private');
    expect(joined).not.toContain('999-11-2222');

    // Also verify PNG encoding helper from adapters works cleanly
    const pngCheck = encodeRgbaToPng({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(128) });
    expect(pngCheck.byteLength).toBeGreaterThan(8);
  });
});
