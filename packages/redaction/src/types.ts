import type { Rect, RedactionMarkModel } from '@chuvadi/document-model';
import type { RasterizerAdapter } from '@chuvadi/pdf-engine-adapters';

export type PiiCategory =
  | 'credit_card'
  | 'dob'
  | 'email'
  | 'iban'
  | 'ip'
  | 'phone'
  | 'ssn'
  | 'zip';

export const ALL_PII_CATEGORIES: readonly PiiCategory[] = [
  'credit_card',
  'dob',
  'email',
  'iban',
  'ip',
  'phone',
  'ssn',
  'zip',
];

export interface RedactionSearchQuery {
  readonly literalTerms?: readonly string[];
  readonly caseSensitive?: boolean;
  readonly regexPatterns?: ReadonlyArray<string | RegExp>;
  readonly piiCategories?: readonly PiiCategory[];
  readonly areaMarks?: readonly RedactionMarkModel[];
  readonly pageNumbers?: readonly number[];
  readonly fillColor?: string;
  readonly overlayText?: string;
  readonly password?: string;
}

export interface RedactionTargetMatch {
  readonly id: string;
  readonly pageId: string;
  readonly pageNumber: number;
  readonly kind: 'area' | 'literal' | 'regex' | 'pii';
  readonly category?: PiiCategory;
  readonly matchedText: string;
  readonly rect: Rect;
  readonly mark: RedactionMarkModel;
}

export interface FindRedactionTargetsResult {
  readonly targets: readonly RedactionTargetMatch[];
  readonly ocrMissingWarning: boolean;
  readonly scannedPageNumbers: readonly number[];
}

export interface RedactionMarkInput extends RedactionMarkModel {
  readonly pageNumber?: number;
}

export interface ApplyRedactionsOptions {
  readonly sanitizeMetadata: boolean;
  readonly overlayText?: string;
  readonly fillColor?: string;
  readonly rasterizer?: RasterizerAdapter;
  readonly verifyTerms?: readonly string[];
  readonly verifyPatterns?: ReadonlyArray<string | RegExp>;
  readonly verifyPiiCategories?: readonly PiiCategory[];
  readonly verifyDpi?: number;
  readonly password?: string;
}

export interface RedactionLeakReport {
  readonly location: 'page_text' | 'annotation' | 'form_field' | 'bookmark' | 'metadata' | 'struct_tree' | 'pixel_fill';
  readonly pageNumber?: number;
  readonly detail: string;
}

export interface RedactionVerificationResult {
  readonly verified: boolean;
  readonly checkedPages: readonly number[];
  readonly pixelFillVerified: boolean;
  readonly textExtractionVerified: boolean;
  readonly leakedMatches: readonly RedactionLeakReport[];
}

export interface ApplyRedactionsResult {
  readonly bytes: Uint8Array;
  readonly verification: RedactionVerificationResult;
  readonly redactedMarkCount: number;
  readonly excisedGlyphRuns: number;
  readonly modifiedImagesCount: number;
  readonly strippedAnnotationsCount: number;
  readonly strippedFormFieldsCount: number;
  readonly strippedBookmarksCount: number;
  readonly scrubbedStructEntriesCount: number;
  readonly metadataSanitized: boolean;
}

export class RedactionVerificationError extends Error {
  readonly leaks: readonly RedactionLeakReport[];

  constructor(message: string, leaks: readonly RedactionLeakReport[]) {
    super(message);
    this.name = 'RedactionVerificationError';
    this.leaks = leaks;
  }
}
