export type PageRotation = 0 | 90 | 180 | 270;
export type CanvasBackground = 'plain' | 'grid' | 'dots';
export type ZoomMode = 'custom' | 'fit-width' | 'fit-page' | 'actual-size';
export type ViewMode = 'continuous' | 'single';

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PdfMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

export interface LinkModel {
  readonly id: string;
  readonly pageId: string;
  readonly rect: Rect;
  readonly kind: 'goto' | 'uri';
  readonly uri?: string;
  readonly targetPageId?: string | null;
  readonly targetDestName?: string;
  readonly top?: number;
}

export interface TextRunModel {
  readonly id: string;
  readonly text: string;
  readonly fontName: string;
  readonly fontSize: number;
  readonly matrix: PdfMatrix;
  readonly bbox: Rect;
  readonly color: string;
  readonly charSpacing: number;
  readonly wordSpacing: number;
  readonly renderMode: number;
  readonly clipBox?: Rect;
  readonly streamSource: {
    readonly kind: 'page' | 'xobject';
    readonly streamIndex: number;
    readonly xobjectName?: string;
  };
  readonly operatorRange: {
    readonly startIndex: number;
    readonly endIndex: number;
  };
}

export interface TextBlockModel {
  readonly id: string;
  readonly pageId: string;
  readonly bbox: Rect;
  readonly rotation: number;
  readonly columnIndex: number;
  readonly runs: readonly TextRunModel[];
  readonly plainText: string;
  readonly align: 'left' | 'center' | 'right' | 'justify';
  readonly lineHeight: number;
  readonly charSpacing: number;
  readonly editable: boolean;
  readonly nonEditableReason?: 'vector_outline' | 'raster_image' | 'unsupported_glyphs';
  readonly overflowDetected?: boolean;
  readonly spilledText?: string;
  readonly substitutedFontNotice?: {
    readonly originalFont: string;
    readonly substituteFont: string;
  };
}

export type ImageFilterPreset =
  | 'original'
  | 'enhance'
  | 'document'
  | 'photo'
  | 'bw'
  | 'sepia'
  | 'vivid';

export interface ImagePlacementModel {
  readonly id: string;
  readonly pageId: string;
  readonly resourceName: string;
  readonly isInline: boolean;
  readonly zIndex: number;
  readonly ctm: PdfMatrix;
  readonly bbox: Rect;
  readonly rotationDeg: number;
  readonly flipH: boolean;
  readonly flipV: boolean;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly colorSpace:
    | 'DeviceRGB'
    | 'DeviceCMYK'
    | 'DeviceGray'
    | 'ICCBased'
    | 'Indexed'
    | 'Unknown';
  readonly hasSoftMask: boolean;
  readonly operatorRange: {
    readonly startIndex: number;
    readonly endIndex: number;
  };
  readonly cropRect?: Rect;
  readonly filterPreset?: ImageFilterPreset;
  readonly adjustments?: {
    readonly brightness: number;
    readonly contrast: number;
    readonly exposure: number;
    readonly saturation: number;
    readonly grayscale: boolean;
  };
}

export type AnnotationSubtype =
  | 'Highlight'
  | 'Underline'
  | 'Squiggly'
  | 'StrikeOut'
  | 'Ink'
  | 'Line'
  | 'Square'
  | 'Circle'
  | 'Text'
  | 'Stamp'
  | 'FreeText'
  | 'Link';

export interface AnnotationModel {
  readonly id: string;
  readonly pageId: string;
  readonly subtype: AnnotationSubtype;
  readonly rect: Rect;
  readonly quadPoints?: readonly number[];
  readonly inkPaths?: ReadonlyArray<ReadonlyArray<{ readonly x: number; readonly y: number }>>;
  readonly color: string;
  readonly fillColor?: string;
  readonly opacity: number;
  readonly strokeWidth: number;
  readonly contents?: string;
  readonly author?: string;
  readonly resolved: boolean;
  readonly modifiedAt: string;
  readonly stampText?: string;
  readonly arrowEnd?: 'none' | 'open' | 'closed';
  readonly linkTarget?:
    | { readonly kind: 'uri'; readonly uri: string }
    | { readonly kind: 'goto'; readonly pageId: string; readonly top?: number };
}

export type FormFieldType =
  | 'Tx'
  | 'BtnCheck'
  | 'BtnRadio'
  | 'BtnPush'
  | 'ChCombo'
  | 'ChList'
  | 'Sig';

export interface FormFieldModel {
  readonly id: string;
  readonly pageId: string;
  readonly name: string;
  readonly label?: string;
  readonly fieldType: FormFieldType;
  readonly rect: Rect;
  readonly value: string | boolean | readonly string[];
  readonly defaultValue?: string | boolean | readonly string[];
  readonly exportValue?: string;
  readonly options?: readonly string[];
  readonly radioGroupValue?: string;
  readonly required: boolean;
  readonly readOnly: boolean;
  readonly tabIndex: number;
  readonly fontSize: number;
  readonly fontName: string;
  readonly color: string;
  readonly maxLen?: number;
}

export interface RedactionMarkModel {
  readonly id: string;
  readonly pageId: string;
  readonly rect: Rect;
  readonly fillColor: string;
  readonly overlayText?: string;
  readonly reason?: string;
  readonly applied: boolean;
}

export interface PageModel {
  readonly id: string;
  readonly pageNumber: number;
  readonly mediaBox: Rect;
  readonly cropBox: Rect;
  readonly rotation: PageRotation;
  readonly hasTextLayer: boolean;
  readonly isScannedCandidate: boolean;
  readonly textBlocks: readonly TextBlockModel[];
  readonly images: readonly ImagePlacementModel[];
  readonly annotations: readonly AnnotationModel[];
  readonly formFields: readonly FormFieldModel[];
  readonly links: readonly LinkModel[];
  readonly redactionMarks: readonly RedactionMarkModel[];
  readonly contentRevision: number;
}

export interface BookmarkNode {
  readonly id: string;
  readonly title: string;
  readonly targetPageId: string | null;
  readonly targetDestName?: string;
  readonly top?: number;
  readonly children: readonly BookmarkNode[];
}

export interface DocumentMetadata {
  readonly title: string;
  readonly author: string;
  readonly subject: string;
  readonly keywords: string;
  readonly creator: string;
  readonly producer: string;
}

export interface DocumentPermissions {
  readonly print: boolean;
  readonly modify: boolean;
  readonly copy: boolean;
  readonly annotate: boolean;
  readonly fillForms: boolean;
}

export interface PdfDocumentModel {
  readonly docId: string;
  readonly filename: string;
  readonly originalByteLength: number;
  readonly workingBytes: Uint8Array;
  readonly revision: number;
  readonly isEncrypted: boolean;
  readonly permissions: DocumentPermissions;
  readonly pages: readonly PageModel[];
  readonly bookmarks: readonly BookmarkNode[];
  readonly namedDestinations: Readonly<Record<string, { readonly pageId: string; readonly top?: number }>>;
  readonly metadata: DocumentMetadata;
  readonly dirtyPageIds: ReadonlySet<string>;
}

export interface WorkspaceTabModel {
  readonly tabId: string;
  readonly docId: string;
  readonly filename: string;
  readonly activePageIndex: number;
  readonly viewMode: ViewMode;
  readonly zoomMode: ZoomMode;
  readonly zoomScale: number;
  readonly canvasBackground: CanvasBackground;
  readonly scrollTop: number;
  readonly scrollLeft: number;
  readonly dirty: boolean;
  readonly repairedOnOpen?: boolean;
  readonly activeToolId?: string;
}
