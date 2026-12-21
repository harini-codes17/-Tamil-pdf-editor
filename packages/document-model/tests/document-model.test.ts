import { describe, expect, it } from 'vitest';
import {
  createDocumentModel,
  createEmptyPageModel,
  createPdfCoordinateTransform,
  withUpdatedPage,
  type PageRotation,
  type Rect,
} from '../src/index';

describe('@chuvadi/document-model', () => {
  it('preserves immutability and structural sharing when updating a single page', () => {
    const p1 = createEmptyPageModel({ id: 'p1', pageNumber: 1 });
    const p2 = createEmptyPageModel({ id: 'p2', pageNumber: 2 });
    const initialBytes = new Uint8Array([37, 80, 68, 70, 45]);
    const doc = createDocumentModel({
      docId: 'doc-1',
      filename: 'test.pdf',
      workingBytes: initialBytes,
      pages: [p1, p2],
    });

    // Mutating caller input buffer does not mutate stored workingBytes
    initialBytes[0] = 0;
    expect(doc.workingBytes[0]).toBe(37);

    const updated = withUpdatedPage(doc, 'p1', (page) => ({
      ...page,
      rotation: 90,
      contentRevision: page.contentRevision + 1,
    }));

    expect(updated).not.toBe(doc);
    expect(updated.revision).toBe(1);
    expect(doc.revision).toBe(0);
    expect(updated.pages[0]).not.toBe(doc.pages[0]);
    expect(updated.pages[0].rotation).toBe(90);
    expect(doc.pages[0].rotation).toBe(0);
    // Unchanged page preserves exact object identity (structural sharing)
    expect(updated.pages[1]).toBe(doc.pages[1]);
    expect(updated.dirtyPageIds.has('p1')).toBe(true);
    expect(updated.dirtyPageIds.has('p2')).toBe(false);
  });

  it('round-trips points and rects within 1e-4 across all rotations and non-zero CropBox origins', () => {
    const mediaBox: Rect = { x: -50, y: -30, width: 800, height: 1000 };
    const cropBox: Rect = { x: 24.5, y: 36.25, width: 595, height: 842 };
    const rotations: PageRotation[] = [0, 90, 180, 270];
    const scales = [0.5, 1, 1.5, 2.25];
    const sampleRects: Rect[] = [
      { x: 72, y: 120, width: 140.5, height: 32.75 },
      { x: 24.5, y: 36.25, width: 595, height: 842 },
      { x: 400.125, y: 700.5, width: 88.25, height: 44.125 },
    ];

    for (const rot of rotations) {
      for (const scale of scales) {
        const tx3 = createPdfCoordinateTransform(cropBox, rot, scale);
        const tx4 = createPdfCoordinateTransform(mediaBox, cropBox, rot, scale);

        const expectedW = (rot === 90 || rot === 270 ? cropBox.height : cropBox.width) * scale;
        const expectedH = (rot === 90 || rot === 270 ? cropBox.width : cropBox.height) * scale;
        expect(tx3.viewportWidth).toBeCloseTo(expectedW, 6);
        expect(tx3.viewportHeight).toBeCloseTo(expectedH, 6);
        expect(tx4.viewportWidth).toBeCloseTo(expectedW, 6);
        expect(tx4.viewportHeight).toBeCloseTo(expectedH, 6);

        for (const r of sampleRects) {
          const vp = tx4.pdfRectToViewport(r);
          const roundTrip = tx4.viewportRectToPdf(vp);
          expect(Math.abs(roundTrip.x - r.x)).toBeLessThan(1e-4);
          expect(Math.abs(roundTrip.y - r.y)).toBeLessThan(1e-4);
          expect(Math.abs(roundTrip.width - r.width)).toBeLessThan(1e-4);
          expect(Math.abs(roundTrip.height - r.height)).toBeLessThan(1e-4);

          const pt = { x: r.x + r.width * 0.3, y: r.y + r.height * 0.7 };
          const vpPt = tx3.pdfPointToViewport(pt);
          const backPt = tx3.viewportPointToPdf(vpPt);
          expect(Math.abs(backPt.x - pt.x)).toBeLessThan(1e-4);
          expect(Math.abs(backPt.y - pt.y)).toBeLessThan(1e-4);
        }
      }
    }
  });

  it('maps PDF bottom-left and top-left corners correctly for each rotation', () => {
    const cropBox: Rect = { x: 10, y: 20, width: 100, height: 200 };

    // 0 deg: PDF top-left (10, 220) -> viewport (0, 0); PDF bottom-right (110, 20) -> viewport (200, 400) at scale 2
    const tx0 = createPdfCoordinateTransform(cropBox, 0, 2);
    expect(tx0.pdfPointToViewport({ x: 10, y: 220 })).toEqual({ x: 0, y: 0 });
    expect(tx0.pdfPointToViewport({ x: 110, y: 20 })).toEqual({ x: 200, y: 400 });

    // 90 deg CW: PDF bottom-left (10, 20) -> viewport (0, 0); PDF top-left (10, 220) -> viewport (200, 0) at scale 1
    const tx90 = createPdfCoordinateTransform(cropBox, 90, 1);
    expect(tx90.pdfPointToViewport({ x: 10, y: 20 })).toEqual({ x: 0, y: 0 });
    expect(tx90.pdfPointToViewport({ x: 10, y: 220 })).toEqual({ x: 200, y: 0 });

    // 180 deg: PDF bottom-right (110, 20) -> viewport (0, 0); PDF top-left (10, 220) -> viewport (100, 200)
    const tx180 = createPdfCoordinateTransform(cropBox, 180, 1);
    expect(tx180.pdfPointToViewport({ x: 110, y: 20 })).toEqual({ x: 0, y: 0 });
    expect(tx180.pdfPointToViewport({ x: 10, y: 220 })).toEqual({ x: 100, y: 200 });

    // 270 deg CW: PDF top-right (110, 220) -> viewport (0, 0); PDF bottom-right (110, 20) -> viewport (200, 0)
    const tx270 = createPdfCoordinateTransform(cropBox, 270, 1);
    expect(tx270.pdfPointToViewport({ x: 110, y: 220 })).toEqual({ x: 0, y: 0 });
    expect(tx270.pdfPointToViewport({ x: 110, y: 20 })).toEqual({ x: 200, y: 0 });
  });
});
