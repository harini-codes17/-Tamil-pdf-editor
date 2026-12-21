import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CommandHistory } from '@chuvadi/commands';
import { createDocumentModel, createEmptyPageModel } from '@chuvadi/document-model';
import {
  createPdfLibDocument,
  openPdfjsDocument,
  qpdfCheck,
} from '@chuvadi/pdf-engine-adapters';
import { getDefaultFixturesDir } from '@chuvadi/test-fixtures';
import { PDFDict, PDFName, PDFRef, StandardFonts } from 'pdf-lib';
import {
  createAnnotationCommand,
  deleteAnnotationCommand,
  eraseInkSegmentCommand,
  generateAnnotationAppearanceStream,
  resolveAnnotationCommand,
  smoothInkStroke,
  updateAnnotationCommand,
  writeAnnotationsToPdf,
} from '../src/index';

async function buildTwoPageSamplePdf(): Promise<Uint8Array> {
  const doc = await createPdfLibDocument();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([595, 842]);
  p1.drawText('Annotation Test Page 1', { x: 48, y: 780, size: 14, font });
  const p2 = doc.addPage([595, 842]);
  p2.drawText('Annotation Test Page 2', { x: 48, y: 780, size: 14, font });
  return doc.save({ useObjectStreams: false });
}

describe('@chuvadi/annotations', () => {
  it('smooths ink strokes using catmull-rom and chaikin with RDP tolerance', () => {
    const raw = [
      { x: 10, y: 10 },
      { x: 10, y: 10 },
      { x: 20, y: 10.1 },
      { x: 30, y: 10.2 },
      { x: 50, y: 40 },
      { x: 80, y: 20 },
      { x: 110, y: 55 },
    ];

    const catmull = smoothInkStroke(raw, 'catmull-rom', 1.0);
    expect(catmull.length).toBeGreaterThan(5);
    expect(catmull[0]).toEqual({ x: 10, y: 10 });
    expect(catmull[catmull.length - 1]).toEqual({ x: 110, y: 55 });

    const chaikin = smoothInkStroke(raw, 'chaikin', 1.0);
    expect(chaikin.length).toBeGreaterThan(5);
    expect(chaikin[0]).toEqual({ x: 10, y: 10 });
    expect(chaikin[chaikin.length - 1]).toEqual({ x: 110, y: 55 });

    expect(smoothInkStroke([], 'chaikin', 0.5)).toEqual([]);
    expect(smoothInkStroke([{ x: 5, y: 6 }], 'catmull-rom', 0.5)).toEqual([{ x: 5, y: 6 }]);
  });

  it('supports create, update, resolve, eraseInkSegment, delete, and undo/redo via CommandHistory', async () => {
    const baseBytes = await buildTwoPageSamplePdf();
    const doc = createDocumentModel({
      docId: 'doc_annot_1',
      filename: 'annot.pdf',
      workingBytes: baseBytes,
      pages: [
        createEmptyPageModel({ id: 'page_1', pageNumber: 1 }),
        createEmptyPageModel({ id: 'page_2', pageNumber: 2 }),
      ],
    });
    const history = new CommandHistory(doc);

    // Create Ink annotation with a horizontal stroke from x=50..250 at y=400
    const afterInk = await history.execute(
      createAnnotationCommand({
        id: 'ink_1',
        pageId: 'page_1',
        subtype: 'Ink',
        rect: { x: 48, y: 398, width: 204, height: 8 },
        inkPaths: [
          [
            { x: 50, y: 400 },
            { x: 100, y: 400 },
            { x: 150, y: 400 },
            { x: 200, y: 400 },
            { x: 250, y: 400 },
          ],
        ],
        color: '#0F766E',
      })
    );
    expect(afterInk.pages[0].annotations).toHaveLength(1);

    // Erase middle segment around x=150, y=400 with radius 20 -> splits into 2 subpaths
    const afterErase = await history.execute(
      eraseInkSegmentCommand('page_1', 'ink_1', { x: 150, y: 400 }, 20)
    );
    const splitInk = afterErase.pages[0].annotations[0];
    expect(splitInk.inkPaths).toHaveLength(2);
    expect(splitInk.inkPaths![0][splitInk.inkPaths![0].length - 1].x).toBeCloseTo(130, 1);
    expect(splitInk.inkPaths![1][0].x).toBeCloseTo(170, 1);

    // Undo erase -> restores single path
    const afterUndo = await history.undo();
    expect(afterUndo.pages[0].annotations[0].inkPaths).toHaveLength(1);
    await history.redo();
    expect(history.getDocument().pages[0].annotations[0].inkPaths).toHaveLength(2);

    // Sticky note + resolve toggle + update + delete
    await history.execute(
      createAnnotationCommand({
        id: 'note_1',
        pageId: 'page_1',
        subtype: 'Text',
        rect: { x: 400, y: 700, width: 24, height: 24 },
        contents: 'Review Tamil heading',
        author: 'Reviewer',
      })
    );
    await history.execute(resolveAnnotationCommand('page_1', 'note_1', true));
    expect(history.getDocument().pages[0].annotations.find((a) => a.id === 'note_1')?.resolved).toBe(
      true
    );

    await history.execute(
      updateAnnotationCommand('page_1', 'note_1', { contents: 'Approved heading' })
    );
    expect(
      history.getDocument().pages[0].annotations.find((a) => a.id === 'note_1')?.contents
    ).toBe('Approved heading');

    await history.execute(deleteAnnotationCommand('page_1', 'note_1'));
    expect(history.getDocument().pages[0].annotations.find((a) => a.id === 'note_1')).toBeUndefined();
  });

  it('writes all 12 annotation subtypes with ISO 32000 /AP /N streams, passes qpdf --check === 0 and pdfjs-dist verification', async () => {
    const baseBytes = await buildTwoPageSamplePdf();
    const doc = createDocumentModel({
      docId: 'doc_annot_all',
      filename: 'all-annots.pdf',
      workingBytes: baseBytes,
      pages: [
        createEmptyPageModel({ id: 'page_1', pageNumber: 1 }),
        createEmptyPageModel({ id: 'page_2', pageNumber: 2 }),
      ],
    });
    const history = new CommandHistory(doc);

    const specs = [
      { id: 'a_hl', pageId: 'page_1', subtype: 'Highlight' as const, rect: { x: 48, y: 720, width: 160, height: 14 }, color: '#FACC15' },
      { id: 'a_ul', pageId: 'page_1', subtype: 'Underline' as const, rect: { x: 48, y: 695, width: 160, height: 14 }, color: '#0F766E' },
      { id: 'a_sq', pageId: 'page_1', subtype: 'Squiggly' as const, rect: { x: 48, y: 670, width: 160, height: 14 }, color: '#DC2626' },
      { id: 'a_so', pageId: 'page_1', subtype: 'StrikeOut' as const, rect: { x: 48, y: 645, width: 160, height: 14 }, color: '#991B1B' },
      {
        id: 'a_ink',
        pageId: 'page_1',
        subtype: 'Ink' as const,
        rect: { x: 48, y: 580, width: 120, height: 40 },
        inkPaths: [smoothInkStroke([{ x: 50, y: 585 }, { x: 90, y: 615 }, { x: 160, y: 590 }], 'catmull-rom', 0.5)],
      },
      { id: 'a_line', pageId: 'page_1', subtype: 'Line' as const, rect: { x: 48, y: 540, width: 120, height: 20 }, arrowEnd: 'none' as const },
      { id: 'a_arrow', pageId: 'page_1', subtype: 'Arrow' as const, rect: { x: 200, y: 540, width: 120, height: 20 }, arrowEnd: 'closed' as const },
      { id: 'a_rect', pageId: 'page_1', subtype: 'Square' as const, rect: { x: 48, y: 470, width: 100, height: 50 }, fillColor: '#CCFBF1', opacity: 0.8 },
      { id: 'a_circle', pageId: 'page_1', subtype: 'Circle' as const, rect: { x: 180, y: 470, width: 80, height: 50 }, fillColor: '#FEF3C7', opacity: 0.9 },
      { id: 'a_note', pageId: 'page_1', subtype: 'Text' as const, rect: { x: 480, y: 740, width: 24, height: 24 }, contents: 'சுவடி குறிப்பு', resolved: true, author: 'Arun' },
      { id: 'a_stamp', pageId: 'page_1', subtype: 'Stamp' as const, rect: { x: 320, y: 680, width: 140, height: 36 }, stampText: 'APPROVED', color: '#0F766E' },
      { id: 'a_freetext', pageId: 'page_1', subtype: 'FreeText' as const, rect: { x: 48, y: 400, width: 220, height: 32 }, contents: 'தமிழ் குறிப்பு Note', color: '#0F766E', fillColor: '#F8FAFC' },
      { id: 'a_link_uri', pageId: 'page_1', subtype: 'Link' as const, rect: { x: 48, y: 350, width: 140, height: 18 }, linkTarget: { kind: 'uri' as const, uri: 'https://chuvadi.local/docs' } },
      { id: 'a_link_goto', pageId: 'page_1', subtype: 'Link' as const, rect: { x: 220, y: 350, width: 140, height: 18 }, linkTarget: { kind: 'goto' as const, pageId: 'page_2', top: 780 } },
    ];

    for (const s of specs) {
      await history.execute(createAnnotationCommand(s));
      const created = history.getDocument().pages[0].annotations.at(-1)!;
      const ap = generateAnnotationAppearanceStream(created);
      expect(ap.streamOperators.length).toBeGreaterThan(5);
    }

    const { bytes, writtenCount } = await writeAnnotationsToPdf(
      history.getDocument().workingBytes,
      history.getDocument().pages
    );
    expect(writtenCount).toBe(specs.length);

    // 1. Validate with qpdf --check === 0
    const qpdfRes = await qpdfCheck(bytes);
    expect(qpdfRes.exitCode, qpdfRes.stderr).toBe(0);
    expect(qpdfRes.ok).toBe(true);

    // 2. Verify with pdfjs-dist
    const pdfjsDoc = await openPdfjsDocument(bytes);
    try {
      const page1 = await pdfjsDoc.getPage(1);
      const annots = await page1.getAnnotations();
      expect(annots.length).toBe(specs.length);

      for (const a of annots) {
        expect(a.hasAppearance).toBe(true);
      }
      const noteAnnot = annots.find((a) => a.subtype === 'Text');
      expect(noteAnnot?.contentsObj?.str).toBe('சுவடி குறிப்பு');

      const uriLink = annots.find((a) => a.subtype === 'Link' && a.url);
      expect(uriLink?.url).toBe('https://chuvadi.local/docs');

      const gotoLink = annots.find((a) => a.subtype === 'Link' && !a.url);
      expect(gotoLink?.dest).toBeTruthy();

      page1.cleanup();
    } finally {
      await pdfjsDoc.destroy();
    }

    // 3. Verify /AP /N Form XObject dictionaries directly with pdf-lib
    const { loadPdfLibDocument } = await import('@chuvadi/pdf-engine-adapters');
    const reloaded = await loadPdfLibDocument(bytes);
    const p1Annots = reloaded.getPages()[0].node.lookupMaybe(PDFName.of('Annots'), (await import('pdf-lib')).PDFArray);
    expect(p1Annots?.size()).toBe(specs.length);
    for (let i = 0; i < (p1Annots?.size() ?? 0); i++) {
      const dict = reloaded.context.lookupMaybe(p1Annots!.get(i) as PDFRef, PDFDict)!;
      const apDict = dict.lookupMaybe(PDFName.of('AP'), PDFDict);
      expect(apDict?.get(PDFName.of('N'))).toBeInstanceOf(PDFRef);
    }
  });

  it('preserves existing AcroForm Widget annotations when writing annotations onto acroform-rich.pdf', async () => {
    const acroPath = path.join(getDefaultFixturesDir(), 'acroform-rich.pdf');
    const acroBytes = new Uint8Array(await readFile(acroPath));
    const page1 = createEmptyPageModel({ id: 'page_1', pageNumber: 1 });
    const doc = createDocumentModel({
      docId: 'acro_annot',
      filename: 'acroform-rich.pdf',
      workingBytes: acroBytes,
      pages: [page1],
    });
    const history = new CommandHistory(doc);
    const afterCmd = await history.execute(
      createAnnotationCommand(
        {
          pageId: 'page_1',
          subtype: 'Highlight',
          rect: { x: 48, y: 785, width: 160, height: 18 },
        },
        { syncPdf: true }
      )
    );

    const check = await qpdfCheck(afterCmd.workingBytes);
    expect(check.exitCode, check.stderr).toBe(0);

    const pdfjsDoc = await openPdfjsDocument(afterCmd.workingBytes);
    try {
      const p1 = await pdfjsDoc.getPage(1);
      const annots = await p1.getAnnotations();
      const widgets = annots.filter((a) => a.subtype === 'Widget');
      const highlights = annots.filter((a) => a.subtype === 'Highlight');
      expect(widgets.length).toBeGreaterThanOrEqual(6);
      expect(highlights.length).toBe(1);
      expect(highlights[0].hasAppearance).toBe(true);
      p1.cleanup();
    } finally {
      await pdfjsDoc.destroy();
    }
  });
});
