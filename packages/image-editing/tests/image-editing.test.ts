import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NodeTestRasterizer, qpdfCheck } from '@chuvadi/pdf-engine-adapters';
import { getDefaultFixturesDir } from '@chuvadi/test-fixtures';
import {
  addImageToPdf,
  adjustImageInPdf,
  cropImageInPdf,
  deleteImageInPdf,
  extractImagePlacementsFromPdf,
  moveResizeImageInPdf,
  replaceImageInPdf,
} from '../src/index';

// Minimal 1x1 red PNG
const MINI_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

describe('@chuvadi/image-editing', () => {
  it('extracts XObject and inline images with colorSpace, SMask, and rotated CTM', async () => {
    const pdfPath = path.join(getDefaultFixturesDir(), 'images-mixed.pdf');
    const pdfBytes = new Uint8Array(await readFile(pdfPath));
    const placements = await extractImagePlacementsFromPdf(pdfBytes, 1);

    expect(placements.length).toBeGreaterThanOrEqual(3);
    expect(placements.some((p) => p.hasSoftMask)).toBe(true);
    expect(placements.some((p) => p.colorSpace === 'DeviceGray')).toBe(true);
    expect(placements.some((p) => p.isInline)).toBe(true);
    expect(placements.some((p) => p.rotationDeg !== 0)).toBe(true);
  });

  it('moves/resizes with aspect ratio without re-encoding, crops/adjusts with re-encoding, replaces, adds, and deletes', async () => {
    const pdfPath = path.join(getDefaultFixturesDir(), 'images-mixed.pdf');
    const pdfBytes = new Uint8Array(await readFile(pdfPath));
    const placements = await extractImagePlacementsFromPdf(pdfBytes, 1);
    const firstXObj = placements.find((p) => !p.isInline)!;

    // Move & resize without pixel re-encode
    const moved = await moveResizeImageInPdf(
      pdfBytes,
      1,
      firstXObj.resourceName,
      { x: 100, y: 500, width: 120, height: 60 },
      true
    );
    expect(moved.modifiedCount).toBeGreaterThanOrEqual(1);
    expect(moved.reencoded).toBe(false);
    expect((await qpdfCheck(moved.bytes)).exitCode).toBe(0);

    // Crop with pixel re-encode
    const rasterizer = new NodeTestRasterizer();
    const cropped = await cropImageInPdf(
      moved.bytes,
      1,
      firstXObj.resourceName,
      { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
      rasterizer
    );
    expect(cropped.reencoded).toBe(true);
    expect(cropped.modifiedCount).toBe(1);
    const afterCrop = await extractImagePlacementsFromPdf(cropped.bytes, 1);
    const croppedImg = afterCrop.find((p) => p.resourceName === firstXObj.resourceName)!;
    expect(croppedImg.pixelWidth).toBeLessThan(firstXObj.pixelWidth);

    // Adjust brightness/contrast/grayscale
    const adjusted = await adjustImageInPdf(
      cropped.bytes,
      1,
      firstXObj.resourceName,
      { brightness: 0.1, contrast: 1.2, grayscale: true },
      rasterizer
    );
    expect(adjusted.reencoded).toBe(true);
    expect((await qpdfCheck(adjusted.bytes)).exitCode).toBe(0);

    // Replace & Add & Delete
    const replaced = await replaceImageInPdf(
      adjusted.bytes,
      1,
      firstXObj.resourceName,
      new Uint8Array(MINI_PNG),
      'image/png'
    );
    expect(replaced.modifiedCount).toBe(1);

    const added = await addImageToPdf(
      replaced.bytes,
      1,
      new Uint8Array(MINI_PNG),
      'image/png',
      { x: 200, y: 200, width: 40, height: 40 }
    );
    expect(added.modifiedCount).toBe(1);

    const deleted = await deleteImageInPdf(added.bytes, 1, firstXObj.resourceName);
    expect(deleted.modifiedCount).toBeGreaterThanOrEqual(1);
    expect((await qpdfCheck(deleted.bytes)).exitCode).toBe(0);
  });
});
