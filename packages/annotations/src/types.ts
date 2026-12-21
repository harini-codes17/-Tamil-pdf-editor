import type { AnnotationModel, AnnotationSubtype, Rect } from '@chuvadi/document-model';

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export type InkSmoothingAlgorithm = 'catmull-rom' | 'chaikin';

export type CreateAnnotationSubtype = AnnotationSubtype | 'Arrow';

export interface CreateAnnotationInput {
  readonly id?: string;
  readonly pageId: string;
  readonly subtype: CreateAnnotationSubtype;
  readonly rect: Rect;
  readonly quadPoints?: readonly number[];
  readonly inkPaths?: ReadonlyArray<ReadonlyArray<Point2D>>;
  readonly color?: string;
  readonly fillColor?: string;
  readonly opacity?: number;
  readonly strokeWidth?: number;
  readonly contents?: string;
  readonly author?: string;
  readonly resolved?: boolean;
  readonly modifiedAt?: string;
  readonly stampText?: string;
  readonly arrowEnd?: 'none' | 'open' | 'closed';
  readonly linkTarget?: AnnotationModel['linkTarget'];
}

export type UpdateAnnotationPatch = Partial<
  Omit<AnnotationModel, 'id' | 'pageId' | 'subtype'>
>;

export interface AnnotationCommandOptions {
  /**
   * When true, immediately serializes annotations + /AP streams into `doc.workingBytes`.
   * Defaults to false so main-thread UI commands stay < 1 ms; worker/save runs `writeAnnotationsToPdf`.
   */
  readonly syncPdf?: boolean;
}

export interface AnnotationPageContext {
  readonly pageWidth?: number;
  readonly pageHeight?: number;
  readonly fontResourceName?: string;
  readonly extGStateName?: string;
}

export interface AnnotationAppearanceResult {
  readonly streamOperators: string;
  readonly bbox: readonly [number, number, number, number];
  readonly usesOpacity: boolean;
  readonly usesFont: boolean;
  readonly fontText: string;
}

export interface WriteAnnotationsResult {
  readonly bytes: Uint8Array;
  readonly writtenCount: number;
}
