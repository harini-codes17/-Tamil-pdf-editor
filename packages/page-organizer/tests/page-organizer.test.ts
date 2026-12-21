import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandHistory } from '@chuvadi/commands';
import {
  NodeTestRasterizer,
  createPdfLibDocument,
  encodeRgbaToPng,
  extractPdfjsSummary,
  loadPdfLibDocument,
  openPdfjsDocument,
  qpdfCheck,
} from '@chuvadi/pdf-engine-adapters';
import { openPdfSession } from '@chuvadi/viewer';
import { PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  CannotDeleteLastPageError,
  applyHeaderFooterBates,
  applyWatermark,
  deletePagesCommand,
  duplicatePagesCommand,
  extractPages,
  flattenDocument,
  insertBlankPageCommand,
  insertPagesFromPdfCommand,
  mergePdfs,
  reorderPagesCommand,
  rotatePagesCommand,
  splitPdf,
  splitSpreadDownMiddle,
} from '../src/index';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, '../../test-fixtures/generated');

async function loadFixture(name: string): Promise<Uint8Array> {
  const buf = await readFile(path.join(fixturesDir, name));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function assertValidPdf(bytes: Uint8Array, expectedPages?: number) {
  const check = await qpdfCheck(bytes);
  expect(check.exitCode).toBe(0);
  expect(check.ok).toBe(true);
  const doc = await openPdfjsDocument(bytes);
  try {
    if (expectedPages !== undefined) {
      expect(doc.numPages).toBe(expectedPages);
    }
    expect(doc.numPages).toBeGreaterThan(0);
  } finally {
    await doc.destroy();
  }
}

async function makeMultiPagePdf(labels: string[]): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const label of labels) {
    const p = doc.addPage([595, 842]);
    p.drawText(label, { x: 50, y: 760, size: 14, font });
  }
  return doc.save({ useObjectStreams: false });
}

describe('@chuvadi/page-organizer', () => {
  it('reorders, rotates, duplicates, inserts, extracts, and deletes pages with last-page guard and undo/redo', async () => {
    const baseBytes = await makeMultiPagePdf(['Page Alpha', 'Page Beta', 'Page Gamma']);
    const opened = await openPdfSession(baseBytes, { filename: 'org.pdf' });
    const history = new CommandHistory(opened.document);

    // Reorder [3, 1, 2]
    const pIds = history.getDocument().pages.map((p) => p.id);
    await history.execute(reorderPagesCommand([pIds[2], pIds[0], pIds[1]]));
    await assertValidPdf(history.getDocument().workingBytes, 3);
    const afterReorder = await extractPdfjsSummary(history.getDocument().workingBytes);
    expect(afterReorder.pages[0].text).toContain('Page Gamma');
    expect(afterReorder.pages[1].text).toContain('Page Alpha');

    // Rotate page 1 by 90 deg
    const firstId = history.getDocument().pages[0].id;
    await history.execute(rotatePagesCommand([firstId], 90));
    expect(history.getDocument().pages[0].rotation).toBe(90);
    await assertValidPdf(history.getDocument().workingBytes, 3);

    // Duplicate page 2
    const secondId = history.getDocument().pages[1].id;
    await history.execute(duplicatePagesCommand([secondId]));
    expect(history.getDocument().pages).toHaveLength(4);
    await assertValidPdf(history.getDocument().workingBytes, 4);

    // Insert blank page after index 0
    await history.execute(insertBlankPageCommand(0, { width: 595, height: 842 }));
    expect(history.getDocument().pages).toHaveLength(5);
    await assertValidPdf(history.getDocument().workingBytes, 5);

    // Insert pages from another PDF
    const extraBytes = await makeMultiPagePdf(['Inserted External Page']);
    await history.execute(insertPagesFromPdfCommand(4, extraBytes, [1]));
    expect(history.getDocument().pages).toHaveLength(6);
    await assertValidPdf(history.getDocument().workingBytes, 6);
    const afterInsert = await extractPdfjsSummary(history.getDocument().workingBytes);
    expect(afterInsert.pages[5].text).toContain('Inserted External Page');

    // Extract pages [1, 6]
    const extracted = await extractPages(history.getDocument(), [1, 6]);
    await assertValidPdf(extracted, 2);
    const extractedSummary = await extractPdfjsSummary(extracted);
    expect(extractedSummary.pages[0].text).toContain('Page Gamma');
    expect(extractedSummary.pages[1].text).toContain('Inserted External Page');

    // Delete all pages -> CannotDeleteLastPageError
    const allIds = history.getDocument().pages.map((p) => p.id);
    await expect(history.execute(deletePagesCommand(allIds))).rejects.toBeInstanceOf(
      CannotDeleteLastPageError
    );

    // Delete all except 1 -> succeeds, then trying to delete the remaining page throws
    await history.execute(deletePagesCommand(allIds.slice(1)));
    expect(history.getDocument().pages).toHaveLength(1);
    await assertValidPdf(history.getDocument().workingBytes, 1);

    await expect(
      history.execute(deletePagesCommand([history.getDocument().pages[0].id]))
    ).rejects.toBeInstanceOf(CannotDeleteLastPageError);

    // Undo restores 6 pages
    await history.undo();
    expect(history.getDocument().pages).toHaveLength(6);
  });

  it('merges PDFs with SHA-256 XObject deduplication, colliding AcroForm /T renaming, and /Outlines + /Dests remap', async () => {
    // Build two PDFs sharing identical 32x32 PNG XObject, colliding AcroForm field "full_name", and named dests/outlines
    const pngData = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < pngData.length; i += 4) {
      pngData[i] = 15;
      pngData[i + 1] = 118;
      pngData[i + 2] = 110;
      pngData[i + 3] = 255;
    }
    const pngBytes = encodeRgbaToPng({ width: 32, height: 32, data: pngData });

    const buildPart = async (label: string, destName: string) => {
      const doc = await createPdfLibDocument();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const img = await doc.embedPng(pngBytes);
      const p1 = doc.addPage([595, 842]);
      p1.drawText(label, { x: 48, y: 780, size: 14, font });
      p1.drawImage(img, { x: 48, y: 660, width: 64, height: 64 });

      const form = doc.getForm();
      const tf = form.createTextField('full_name');
      tf.setText(label);
      tf.addToPage(p1, { x: 48, y: 600, width: 180, height: 22 });

      // Named destination + outline
      const destTree = doc.context.register(
        doc.context.obj({
          Names: [PDFString.of(destName), [p1.ref, PDFName.of('XYZ'), 0, 800, null]],
        })
      );
      doc.catalog.set(PDFName.of('Names'), doc.context.obj({ Dests: destTree }));

      const outRef = doc.context.nextRef();
      const itemRef = doc.context.nextRef();
      doc.context.assign(
        itemRef,
        doc.context.obj({
          Title: PDFString.of(`Bookmark ${label}`),
          Parent: outRef,
          Dest: [p1.ref, PDFName.of('XYZ'), 0, 800, null],
        })
      );
      doc.context.assign(
        outRef,
        doc.context.obj({
          Type: 'Outlines',
          First: itemRef,
          Last: itemRef,
          Count: 1,
        })
      );
      doc.catalog.set(PDFName.of('Outlines'), outRef);

      return doc.save({ useObjectStreams: false });
    };

    const partA = await buildPart('Doc A', 'section_start');
    const partB = await buildPart('Doc B', 'section_start');

    const merged = await mergePdfs([partA, partB]);
    expect(merged.pageCount).toBe(2);
    expect(merged.deduplicatedStreamCount).toBeGreaterThanOrEqual(1);
    expect(merged.renamedFieldCount).toBeGreaterThanOrEqual(1);
    expect(merged.mergedBookmarkCount).toBe(2);

    await assertValidPdf(merged.bytes, 2);

    const mergedLib = await loadPdfLibDocument(merged.bytes);
    const fieldNames = mergedLib
      .getForm()
      .getFields()
      .map((f) => f.getName());
    expect(fieldNames).toContain('full_name');
    expect(fieldNames).toContain('m1_full_name');

    const summary = await extractPdfjsSummary(merged.bytes);
    expect(summary.bookmarks).toHaveLength(2);
    expect(summary.bookmarks[0].title).toBe('Bookmark Doc A');
    expect(summary.bookmarks[1].title).toBe('Bookmark Doc B');
  });

  it('splits PDFs by ranges, every_n, max_bytes (with oversizedWarning), bookmarks, and spread down the middle', async () => {
    const fourPage = await makeMultiPagePdf(['S1', 'S2', 'S3', 'S4']);

    const byRanges = await splitPdf(fourPage, { kind: 'ranges', ranges: '1-2, 4' }, 'contract');
    expect(byRanges).toHaveLength(2);
    expect(byRanges[0].pageNumbers).toEqual([1, 2]);
    expect(byRanges[1].pageNumbers).toEqual([4]);
    await assertValidPdf(byRanges[0].bytes, 2);
    await assertValidPdf(byRanges[1].bytes, 1);

    const byEvery = await splitPdf(fourPage, { kind: 'every_n', n: 2 }, 'contract');
    expect(byEvery).toHaveLength(2);
    await assertValidPdf(byEvery[0].bytes, 2);
    await assertValidPdf(byEvery[1].bytes, 2);

    // max_bytes: force single-page overflow with tiny limit (100 bytes) -> emits 4 chunks with oversizedWarning: true
    const byTinyMax = await splitPdf(fourPage, { kind: 'max_bytes', maxBytes: 100 }, 'contract');
    expect(byTinyMax).toHaveLength(4);
    expect(byTinyMax.every((c) => c.oversizedWarning === true)).toBe(true);
    for (const chunk of byTinyMax) {
      await assertValidPdf(chunk.bytes, 1);
    }

    // bookmarks split using large-520p or custom outline
    const largeBytes = await loadFixture('large-520p.pdf');
    // Use first 10 pages via extractPages? Wait - bookmarks on large-520p are at pages 1, 100, 400, 520; let's test a small bookmarked doc for speed
    const bookDoc = await createPdfLibDocument();
    const bFont = await bookDoc.embedFont(StandardFonts.Helvetica);
    const bp1 = bookDoc.addPage([595, 842]);
    bp1.drawText('Part 1', { x: 40, y: 760, size: 12, font: bFont });
    const bp2 = bookDoc.addPage([595, 842]);
    bp2.drawText('Part 1 Cont', { x: 40, y: 760, size: 12, font: bFont });
    const bp3 = bookDoc.addPage([595, 842]);
    bp3.drawText('Part 2', { x: 40, y: 760, size: 12, font: bFont });
    const outRoot = bookDoc.context.nextRef();
    const o1 = bookDoc.context.nextRef();
    const o2 = bookDoc.context.nextRef();
    bookDoc.context.assign(o1, bookDoc.context.obj({ Title: PDFString.of('One'), Parent: outRoot, Next: o2, Dest: [bp1.ref, PDFName.of('XYZ'), 0, 800, null] }));
    bookDoc.context.assign(o2, bookDoc.context.obj({ Title: PDFString.of('Two'), Parent: outRoot, Prev: o1, Dest: [bp3.ref, PDFName.of('XYZ'), 0, 800, null] }));
    bookDoc.context.assign(outRoot, bookDoc.context.obj({ Type: 'Outlines', First: o1, Last: o2, Count: 2 }));
    bookDoc.catalog.set(PDFName.of('Outlines'), outRoot);
    const bookBytes = await bookDoc.save({ useObjectStreams: false });
    void largeBytes;

    const byBookmarks = await splitPdf(bookBytes, { kind: 'bookmarks' }, 'book');
    expect(byBookmarks).toHaveLength(2);
    expect(byBookmarks[0].pageNumbers).toEqual([1, 2]);
    expect(byBookmarks[1].pageNumbers).toEqual([3]);
    await assertValidPdf(byBookmarks[0].bytes, 2);
    await assertValidPdf(byBookmarks[1].bytes, 1);

    // Split spread down the middle (landscape 1190x842 -> two 595x842 pages)
    const spreadDoc = await createPdfLibDocument();
    const sFont = await spreadDoc.embedFont(StandardFonts.Helvetica);
    const sp = spreadDoc.addPage([1190, 842]);
    sp.drawText('Left Half Page', { x: 60, y: 760, size: 14, font: sFont });
    sp.drawText('Right Half Page', { x: 660, y: 760, size: 14, font: sFont });
    const spreadBytes = await spreadDoc.save({ useObjectStreams: false });

    const splitLtr = await splitSpreadDownMiddle(spreadBytes, { axis: 'auto', direction: 'ltr' });
    expect(splitLtr.outputPageCount).toBe(2);
    await assertValidPdf(splitLtr.bytes, 2);
    const ltrSummary = await extractPdfjsSummary(splitLtr.bytes);
    expect(ltrSummary.pages[0].mediaBox.width).toBeCloseTo(595, 1);

    const splitRtl = await splitSpreadDownMiddle(spreadBytes, { axis: 'vertical', direction: 'rtl' });
    expect(splitRtl.outputPageCount).toBe(2);
    await assertValidPdf(splitRtl.bytes, 2);

    const splitHoriz = await splitSpreadDownMiddle(spreadBytes, { axis: 'horizontal', direction: 'ltr' });
    expect(splitHoriz.outputPageCount).toBe(2);
    await assertValidPdf(splitHoriz.bytes, 2);
  });

  it('applies watermarks (text + Tamil + tiled), header/footer/Bates numbering, and flattens annotations/forms/rasterize/overlays', async () => {
    const acroBytes = await loadFixture('acroform-rich.pdf');

    // Watermark (text + Tamil + image)
    const wmText = await applyWatermark(acroBytes, {
      text: 'CONFIDENTIAL',
      opacity: 0.25,
      angleDeg: -30,
      tile: true,
    });
    await assertValidPdf(wmText, 1);

    const wmTamil = await applyWatermark(acroBytes, {
      text: 'சுவடி நகல்',
      opacity: 0.3,
    });
    await assertValidPdf(wmTamil, 1);
    const wmTamilSummary = await extractPdfjsSummary(wmTamil);
    expect(wmTamilSummary.pages[0].text).toContain('சுவடி');

    // Header / Footer / Bates numbering across 2 pages
    const twoPage = await makeMultiPagePdf(['Contract Page 1', 'Contract Page 2']);
    const batesOut = await applyHeaderFooterBates(twoPage, {
      headerLeft: 'Chuvadi Studio',
      headerRight: 'Page {page} of {total}',
      footerLeft: '{filename}',
      footerRight: '{bates}',
      bates: { prefix: 'CHV-', start: 10, digits: 4 },
      filename: 'agreement.pdf',
    });
    await assertValidPdf(batesOut, 2);
    const batesSummary = await extractPdfjsSummary(batesOut);
    expect(batesSummary.pages[0].text).toContain('CHV-0010');
    expect(batesSummary.pages[1].text).toContain('CHV-0011');
    expect(batesSummary.pages[1].text).toContain('Page 2 of 2');

    // Flatten annotations_forms
    const flatForms = await flattenDocument(acroBytes, { mode: 'annotations_forms' });
    await assertValidPdf(flatForms, 1);
    const flatLib = await loadPdfLibDocument(flatForms);
    expect(flatLib.getForm().getFields()).toHaveLength(0);

    // Flatten overlays
    const flatOverlays = await flattenDocument(acroBytes, { mode: 'overlays' });
    await assertValidPdf(flatOverlays, 1);

    // Flatten rasterize using NodeTestRasterizer
    const flatRaster = await flattenDocument(twoPage, {
      mode: 'rasterize',
      dpi: 96,
      rasterizer: new NodeTestRasterizer(),
    });
    await assertValidPdf(flatRaster, 2);
    const rasterSummary = await extractPdfjsSummary(flatRaster);
    expect(rasterSummary.pages[0].hasTextLayer).toBe(false);
  });
});
