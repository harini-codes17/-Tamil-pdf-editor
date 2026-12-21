import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openPdfjsDocument, qpdfCheck } from '@chuvadi/pdf-engine-adapters';
import { getDefaultFixturesDir } from '@chuvadi/test-fixtures';
import {
  addTextBoxToPdf,
  applyFindAndReplaceInPdf,
  extractTextBlocksFromContent,
  extractTextBlocksFromPdf,
  findMatchesInBlocks,
  layoutParagraph,
  loadDefaultBundledFonts,
  resolveFontLadder,
  rewriteParagraphInPdf,
  shapeTextWithHarfBuzz,
} from '../src/index';

describe('@chuvadi/text-editing-wysiwyg', () => {
  it('clusters runs into lines, paragraphs, and columns and flags vector/raster-only pages for OCR', () => {
    const blocks = extractTextBlocksFromContent(
      {
        items: [
          { str: 'Left Col Line 1', transform: [12, 0, 0, 12, 48, 720], width: 90, height: 12, fontName: 'F1' },
          { str: 'Left Col Line 2', transform: [12, 0, 0, 12, 48, 704], width: 90, height: 12, fontName: 'F1' },
          { str: 'Right Col Line 1', transform: [12, 0, 0, 12, 320, 720], width: 95, height: 12, fontName: 'F1' },
          { str: 'Right Col Line 2', transform: [12, 0, 0, 12, 320, 704], width: 95, height: 12, fontName: 'F1' },
        ],
      },
      undefined,
      { pageId: 'page_1', mediaBox: { x: 0, y: 0, width: 595, height: 842 }, cropBox: { x: 0, y: 0, width: 595, height: 842 }, rotation: 0 }
    );

    expect(blocks.length).toBe(2);
    expect(blocks[0].columnIndex).toBe(0);
    expect(blocks[0].plainText).toContain('Left Col Line 1');
    expect(blocks[1].columnIndex).toBe(1);
    expect(blocks[1].plainText).toContain('Right Col Line 1');

    const scannedBlocks = extractTextBlocksFromContent(
      { items: [] },
      { fnArray: [85], argsArray: [['Im1']] },
      { pageId: 'page_1', mediaBox: { x: 0, y: 0, width: 595, height: 842 }, cropBox: { x: 0, y: 0, width: 595, height: 842 }, rotation: 0 }
    );
    expect(scannedBlocks).toHaveLength(1);
    expect(scannedBlocks[0].editable).toBe(false);
    expect(scannedBlocks[0].offerOcr).toBe(true);
    expect(scannedBlocks[0].nonEditableReason).toBe('raster_image');
  });

  it('shapes Tamil script with HarfBuzz and resolves the 3-tier font ladder', async () => {
    const bundled = await loadDefaultBundledFonts();
    expect(bundled.length).toBeGreaterThanOrEqual(2);

    const tamilFont = bundled.find((b) => b.script === 'tamil')!;
    const shaped = await shapeTextWithHarfBuzz('தமிழ் ஆவணம்', tamilFont.bytes, 'auto');
    expect(shaped.glyphs.length).toBeGreaterThan(0);
    expect(shaped.totalAdvanceX).toBeGreaterThan(0);

    const res = resolveFontLadder(
      'Helvetica',
      'தமிழ் ஆவணம்',
      [{ name: 'Helvetica', coveredCodePoints: new Set([65, 66, 67]) }],
      bundled
    );
    expect(res.tier).toBe(3);
    expect(res.substitutedFontNotice).toBeDefined();
    expect(res.missingGlyphsBeforeFallback.length).toBeGreaterThan(0);
  });

  it('reflows paragraphs inside a box and detects overflow', async () => {
    const bundled = await loadDefaultBundledFonts();
    const latin = bundled.find((b) => b.script === 'latin')!;
    const layout = await layoutParagraph(
      'One two three four five six seven eight nine ten eleven twelve',
      { x: 50, y: 700, width: 140, height: 40 },
      { fontSize: 12, fontBytes: latin.bytes, lineHeight: 1.2 },
      'left',
      'greedy'
    );
    expect(layout.lines.length).toBeGreaterThan(2);
    expect(layout.overflowDetected).toBe(true);
    expect(layout.spilledText).toBeTruthy();
  });

  it('rewrites a paragraph in-place with Tamil & English Unicode ToUnicode map and passes qpdfCheck', async () => {
    const pdfPath = path.join(getDefaultFixturesDir(), 'tamil-unicode.pdf');
    const pdfBytes = new Uint8Array(await readFile(pdfPath));
    const blocks = await extractTextBlocksFromPdf(pdfBytes, 1);
    expect(blocks.length).toBeGreaterThan(0);

    const target = blocks[0];
    const replacement = 'Edited தமிழ் உரை 2026';
    const rewritten = await rewriteParagraphInPdf(pdfBytes, target, replacement);

    const check1 = await qpdfCheck(rewritten.bytes);
    expect(check1.exitCode, check1.stderr).toBe(0);

    const added = await addTextBoxToPdf(
      rewritten.bytes,
      1,
      { x: 50, y: 300, width: 260, height: 80 },
      'New Box: வணக்கம்'
    );
    const check2 = await qpdfCheck(added.bytes);
    expect(check2.exitCode, check2.stderr).toBe(0);

    const pdfjs = await openPdfjsDocument(added.bytes);
    try {
      const p1 = await pdfjs.getPage(1);
      const tc = await p1.getTextContent();
      const fullText = tc.items.map((it) => ('str' in it ? it.str : '')).join(' ');
      expect(fullText).toContain('Edited');
      expect(fullText).toContain('தமிழ்');
      expect(fullText).toContain('வணக்கம்');
      p1.cleanup();
    } finally {
      await pdfjs.destroy();
    }
  });

  it('finds and replaces across blocks while respecting skip decisions', async () => {
    const pdfPath = path.join(getDefaultFixturesDir(), 'compare-a.pdf');
    const pdfBytes = new Uint8Array(await readFile(pdfPath));
    const blocks = await extractTextBlocksFromPdf(pdfBytes);
    const firstWord = blocks[0].plainText.split(/\s+/)[0] || 'a';
    const matches = findMatchesInBlocks(blocks, firstWord);
    expect(matches.length).toBeGreaterThanOrEqual(1);

    const decisions: Record<string, 'accept' | 'skip'> = {};
    matches.forEach((m, idx) => {
      decisions[m.matchId] = idx === 0 ? 'accept' : 'skip';
    });

    const out = await applyFindAndReplaceInPdf(pdfBytes, blocks, firstWord, 'UpdatedToken', decisions);
    expect(out.result.replacedCount).toBe(1);
    expect(out.result.skippedCount).toBe(matches.length - 1);
    const check = await qpdfCheck(out.bytes);
    expect(check.exitCode, check.stderr).toBe(0);
  });
});
