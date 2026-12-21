import type { ImagePlacementModel, PdfMatrix, Rect } from '@chuvadi/document-model';

export interface ImageAdjustmentOptions {
  /** Brightness delta in [-1, 1], default 0. */
  readonly brightness?: number;
  /** Contrast multiplier in [0.1, 3], default 1. */
  readonly contrast?: number;
  /** Convert RGB pixels to grayscale luminance. */
  readonly grayscale?: boolean;
}

export interface NormalizedCropRect {
  /** Normalized [0..1] x origin from left. */
  readonly x: number;
  /** Normalized [0..1] y origin from top. */
  readonly y: number;
  /** Normalized [0..1] width. */
  readonly width: number;
  /** Normalized [0..1] height. */
  readonly height: number;
}

export interface ImageEditResult {
  readonly bytes: Uint8Array;
  readonly modifiedCount: number;
  readonly reencoded: boolean;
}

export type { ImagePlacementModel, PdfMatrix, Rect };
