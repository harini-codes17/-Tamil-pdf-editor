import type {
  AnnotationModel,
  CanvasBackground,
  LinkModel,
  PageModel,
  PdfDocumentModel,
  Rect,
  ViewMode,
  WorkspaceTabModel,
  ZoomMode,
} from '@chuvadi/document-model';
import type { CommandHistory } from '@chuvadi/commands';

export const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

export interface ZoomState {
  readonly mode: ZoomMode;
  /** Explicit scale when `mode === 'custom'`, or resolved scale fallback. */
  readonly customScale: number;
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface VirtualPageLayout {
  readonly pageIndex: number;
  readonly pageId: string;
  readonly pageNumber: number;
  readonly scale: number;
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface ViewportVirtualizationResult {
  readonly mode: ViewMode;
  readonly totalHeight: number;
  readonly totalWidth: number;
  readonly resolvedScale: number;
  readonly activePageIndex: number;
  readonly visibleStartIndex: number;
  readonly visibleEndIndex: number;
  readonly renderStartIndex: number;
  readonly renderEndIndex: number;
  readonly visiblePages: readonly VirtualPageLayout[];
  readonly allPageLayouts: readonly VirtualPageLayout[];
}

export interface ThumbnailLayoutItem {
  readonly pageIndex: number;
  readonly pageId: string;
  readonly pageNumber: number;
  readonly top: number;
  readonly height: number;
  readonly width: number;
  readonly dpiScale: number;
}

export interface ThumbnailVirtualizationResult {
  readonly totalHeight: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly items: readonly ThumbnailLayoutItem[];
}

export interface CachedPageBitmap {
  readonly key: string;
  readonly pageId: string;
  readonly pageNumber: number;
  readonly scale: number;
  readonly revision: number;
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
  readonly bitmap: unknown;
  readonly createdAt: number;
}

export interface PageBitmapCacheStats {
  readonly entries: number;
  readonly maxEntries: number;
  readonly byteLength: number;
  readonly maxBytes: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
}

export type CommentFilterStatus = 'all' | 'open' | 'resolved';

export interface CommentsFilterOptions {
  readonly status?: CommentFilterStatus;
  readonly author?: string;
  readonly pageId?: string;
  readonly query?: string;
  readonly sortBy?: 'page' | 'recent' | 'author';
}

export interface CommentSummaryItem {
  readonly annotation: AnnotationModel;
  readonly pageIndex: number;
  readonly pageNumber: number;
  readonly pageId: string;
  readonly jumpTarget: {
    readonly pageIndex: number;
    readonly pageId: string;
    readonly rect: Rect;
  };
}

export interface CommentsSummaryViewModel {
  readonly totalCount: number;
  readonly openCount: number;
  readonly resolvedCount: number;
  readonly authors: readonly string[];
  readonly items: readonly CommentSummaryItem[];
}

export type ResolvedLinkAction =
  | {
      readonly kind: 'goto';
      readonly linkId: string;
      readonly pageIndex: number;
      readonly pageId: string;
      readonly top?: number;
    }
  | {
      readonly kind: 'uri';
      readonly linkId: string;
      readonly uri: string;
      readonly requiresConfirmation: true;
    }
  | {
      readonly kind: 'unresolved';
      readonly linkId: string;
      readonly reason: string;
    };

export interface SearchIndexPageEntry {
  readonly pageIndex: number;
  readonly pageId: string;
  readonly pageNumber: number;
  readonly text: string;
  readonly normalizedText: string;
}

export interface DocumentSearchIndex {
  readonly docId: string;
  readonly revision: number;
  readonly pages: readonly SearchIndexPageEntry[];
  readonly builtAt: string;
}

export interface SearchMatch {
  readonly pageIndex: number;
  readonly pageId: string;
  readonly pageNumber: number;
  readonly matchIndex: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly snippet: string;
}

export interface PasswordPromptContext {
  readonly filename: string;
  readonly reason: 'need_password' | 'incorrect_password';
  readonly attempt: number;
}

export type PasswordProvider = (
  ctx: PasswordPromptContext
) => Promise<string | null | undefined> | string | null | undefined;

export interface OpenPdfSessionOptions {
  readonly docId?: string;
  readonly filename?: string;
  readonly initialPassword?: string;
  readonly passwordProvider?: PasswordProvider;
  readonly workerSrc?: string;
  readonly standardFontDataUrl?: string;
  readonly disableWorker?: boolean;
  readonly onProgress?: (progress: { ratio: number; stage: string; currentPage?: number; totalPages?: number }) => void;
  readonly signal?: AbortSignal;
}

export interface OpenPdfSessionResult {
  readonly document: PdfDocumentModel;
  readonly repairedOnOpen: boolean;
  readonly diagnostics: readonly string[];
  readonly passwordUsed?: string;
}

export interface ViewerTabSession {
  readonly tab: WorkspaceTabModel;
  readonly history: CommandHistory;
  readonly bitmapCache: import('./cache').PageBitmapCache;
  readonly searchIndex: DocumentSearchIndex | null;
}

export type { CanvasBackground, LinkModel, PageModel, PdfDocumentModel, ViewMode, WorkspaceTabModel, ZoomMode };
