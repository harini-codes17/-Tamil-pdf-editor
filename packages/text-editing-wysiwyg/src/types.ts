import type {
  PageRotation,
  PdfMatrix,
  Rect,
  TextBlockModel,
  TextRunModel,
} from '@chuvadi/document-model';
import type { ShapedTextResult } from '@chuvadi/pdf-engine-adapters';

export interface ExtractedTextBlock extends TextBlockModel {
  readonly offerOcr?: boolean;
}

export interface PageGeometryInput {
  readonly pageId: string;
  readonly mediaBox: Rect;
  readonly cropBox: Rect;
  readonly rotation: PageRotation;
}

export interface OperatorListLike {
  readonly fnArray: readonly number[];
  readonly argsArray: readonly unknown[];
}

export interface TextContentItemLike {
  readonly str?: string;
  readonly dir?: string;
  readonly width?: number;
  readonly height?: number;
  readonly transform?: readonly number[];
  readonly fontName?: string;
  readonly hasEOL?: boolean;
}

export interface TextContentLike {
  readonly items: readonly TextContentItemLike[];
  readonly styles?: Readonly<Record<string, { readonly fontFamily?: string; readonly ascent?: number; readonly descent?: number }>>;
}

export interface EmbeddedFontCandidate {
  readonly name: string;
  readonly bytes?: Uint8Array;
  readonly coveredCodePoints?: ReadonlySet<number>;
  readonly isBold?: boolean;
  readonly isItalic?: boolean;
}

export interface BundledFontCandidate {
  readonly name: string;
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly metricsCompatibleWith?: readonly string[];
  readonly script?: 'tamil' | 'latin' | 'multi';
  readonly isBold?: boolean;
  readonly isItalic?: boolean;
}

export interface FontLadderResolution {
  readonly tier: 1 | 2 | 3;
  readonly fontName: string;
  readonly fontBytes: Uint8Array | undefined;
  readonly fileName?: string;
  readonly substitutedFontNotice?: {
    readonly originalFont: string;
    readonly substituteFont: string;
  };
  readonly missingGlyphsBeforeFallback: readonly string[];
}

export interface BidiShapedRun {
  readonly text: string;
  readonly direction: 'ltr' | 'rtl';
  readonly script: string;
  readonly shaped: ShapedTextResult;
}

export interface BiDiShapedTextResult {
  readonly text: string;
  readonly baseDirection: 'ltr' | 'rtl';
  readonly unitsPerEm: number;
  readonly totalAdvanceX: number;
  readonly runs: readonly BidiShapedRun[];
}

export interface ParagraphFontMetrics {
  readonly fontSize: number;
  readonly fontBytes?: Uint8Array;
  readonly lineHeight?: number;
  readonly charSpacing?: number;
  readonly unitsPerEm?: number;
  readonly measureTextWidth?: (text: string) => Promise<number> | number;
}

export interface LayoutLine {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly wordSpacing: number;
  readonly direction: 'ltr' | 'rtl';
  readonly startOffset: number;
  readonly endOffset: number;
}

export interface LayoutParagraphResult {
  readonly lines: readonly LayoutLine[];
  readonly lineHeightPt: number;
  readonly totalHeightPt: number;
  readonly overflowDetected: boolean;
  readonly spilledText?: string;
}

export interface TextBoxStyle {
  readonly fontName?: string;
  readonly fontSize?: number;
  readonly color?: string;
  readonly align?: 'left' | 'center' | 'right' | 'justify';
  readonly charSpacing?: number;
  readonly lineHeight?: number;
  readonly rotation?: number;
}

export interface RewriteParagraphOptions {
  readonly fontName?: string;
  readonly fontSize?: number;
  readonly fontBytes?: Uint8Array;
  readonly color?: string;
  readonly align?: 'left' | 'center' | 'right' | 'justify';
  readonly lineHeight?: number;
  readonly charSpacing?: number;
  readonly wordSpacing?: number;
  readonly renderMode?: number;
  readonly direction?: 'auto' | 'ltr' | 'rtl';
  readonly layoutMode?: 'greedy' | 'knuth-plass';
  readonly clipBox?: Rect;
  readonly rotation?: number;
  readonly embeddedFonts?: readonly EmbeddedFontCandidate[];
  readonly bundledFonts?: readonly BundledFontCandidate[];
}

export interface RewriteParagraphResult {
  readonly bytes: Uint8Array;
  readonly updatedBlock: ExtractedTextBlock;
  readonly fontResolution: FontLadderResolution;
  readonly layout: LayoutParagraphResult;
}

export interface FindMatchItem {
  readonly matchId: string;
  readonly pageId: string;
  readonly pageNumber: number;
  readonly blockId: string;
  readonly editable: boolean;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly matchedText: string;
  readonly contextSnippet: string;
  readonly skipReason?: 'non_editable_block' | 'user_skipped' | 'vector_outline' | 'raster_image' | 'unsupported_glyphs';
}

export type FindReplaceDecision =
  | 'accept'
  | 'skip'
  | { readonly decision: 'accept' | 'skip'; readonly reason?: string };

export interface FindAndReplaceOptions {
  readonly caseSensitive?: boolean;
  readonly pageIds?: readonly string[];
  readonly fontBytes?: Uint8Array;
  readonly embeddedFonts?: readonly EmbeddedFontCandidate[];
  readonly bundledFonts?: readonly BundledFontCandidate[];
}

export interface FindAndReplaceOutcomeItem {
  readonly match: FindMatchItem;
  readonly status: 'replaced' | 'skipped';
  readonly skipReason?: string;
}

export interface FindAndReplaceResult {
  readonly document: import('@chuvadi/document-model').PdfDocumentModel;
  readonly totalMatches: number;
  readonly replacedCount: number;
  readonly skippedCount: number;
  readonly items: readonly FindAndReplaceOutcomeItem[];
}

export type { PdfMatrix, Rect, TextBlockModel, TextRunModel };
