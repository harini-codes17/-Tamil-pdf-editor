import type { PageRotation, Rect } from './types';

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface PdfCoordinateTransform {
  readonly mediaBox: Rect;
  readonly cropBox: Rect;
  readonly rotation: PageRotation;
  readonly scale: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  pdfPointToViewport(pt: Point2D): Point2D;
  viewportPointToPdf(pt: Point2D): Point2D;
  pdfRectToViewport(rect: Rect): Rect;
  viewportRectToPdf(rect: Rect): Rect;
}

export function normalizeRotation(deg: number): PageRotation {
  const mod = ((Math.round(deg) % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) {
    return mod;
  }
  return 0;
}

export function intersectBoxes(a: Rect, b: Rect): Rect {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) {
    return { x: b.x, y: b.y, width: Math.max(0, b.width), height: Math.max(0, b.height) };
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function createPdfCoordinateTransform(
  cropBox: Rect,
  rotation: PageRotation,
  scale?: number
): PdfCoordinateTransform;
export function createPdfCoordinateTransform(
  mediaBox: Rect,
  cropBox: Rect,
  rotation: PageRotation,
  scale?: number
): PdfCoordinateTransform;
export function createPdfCoordinateTransform(
  boxOrMedia: Rect,
  cropOrRotation: Rect | PageRotation,
  rotationOrScale?: PageRotation | number,
  maybeScale?: number
): PdfCoordinateTransform {
  let mediaBox: Rect;
  let cropBox: Rect;
  let rotation: PageRotation;
  let scale: number;

  if (typeof cropOrRotation === 'number') {
    mediaBox = boxOrMedia;
    cropBox = boxOrMedia;
    rotation = normalizeRotation(cropOrRotation);
    scale = typeof rotationOrScale === 'number' ? rotationOrScale : 1;
  } else {
    mediaBox = boxOrMedia;
    cropBox = intersectBoxes(mediaBox, cropOrRotation);
    rotation = normalizeRotation(typeof rotationOrScale === 'number' ? rotationOrScale : 0);
    scale = typeof maybeScale === 'number' ? maybeScale : 1;
  }

  if (!Number.isFinite(scale) || scale <= 0) {
    throw new RangeError(`Invalid scale: ${scale}`);
  }

  const { x: x0, y: y0, width: w, height: h } = cropBox;
  const swapped = rotation === 90 || rotation === 270;
  const viewportWidth = (swapped ? h : w) * scale;
  const viewportHeight = (swapped ? w : h) * scale;

  const pdfPointToViewport = (pt: Point2D): Point2D => {
    switch (rotation) {
      case 0:
        return {
          x: (pt.x - x0) * scale,
          y: (y0 + h - pt.y) * scale,
        };
      case 90:
        return {
          x: (pt.y - y0) * scale,
          y: (pt.x - x0) * scale,
        };
      case 180:
        return {
          x: (x0 + w - pt.x) * scale,
          y: (pt.y - y0) * scale,
        };
      case 270:
        return {
          x: (y0 + h - pt.y) * scale,
          y: (x0 + w - pt.x) * scale,
        };
    }
  };

  const viewportPointToPdf = (pt: Point2D): Point2D => {
    switch (rotation) {
      case 0:
        return {
          x: x0 + pt.x / scale,
          y: y0 + h - pt.y / scale,
        };
      case 90:
        return {
          x: x0 + pt.y / scale,
          y: y0 + pt.x / scale,
        };
      case 180:
        return {
          x: x0 + w - pt.x / scale,
          y: y0 + pt.y / scale,
        };
      case 270:
        return {
          x: x0 + w - pt.y / scale,
          y: y0 + h - pt.x / scale,
        };
    }
  };

  const normalizeRectFromCorners = (p1: Point2D, p2: Point2D): Rect => {
    const minX = Math.min(p1.x, p2.x);
    const minY = Math.min(p1.y, p2.y);
    const maxX = Math.max(p1.x, p2.x);
    const maxY = Math.max(p1.y, p2.y);
    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  };

  const pdfRectToViewport = (rect: Rect): Rect => {
    const p1 = pdfPointToViewport({ x: rect.x, y: rect.y });
    const p2 = pdfPointToViewport({ x: rect.x + rect.width, y: rect.y + rect.height });
    return normalizeRectFromCorners(p1, p2);
  };

  const viewportRectToPdf = (rect: Rect): Rect => {
    const p1 = viewportPointToPdf({ x: rect.x, y: rect.y });
    const p2 = viewportPointToPdf({ x: rect.x + rect.width, y: rect.y + rect.height });
    return normalizeRectFromCorners(p1, p2);
  };

  return {
    mediaBox,
    cropBox,
    rotation,
    scale,
    viewportWidth,
    viewportHeight,
    pdfPointToViewport,
    viewportPointToPdf,
    pdfRectToViewport,
    viewportRectToPdf,
  };
}
