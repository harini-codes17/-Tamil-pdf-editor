import type { CanvasBackground, ViewMode, ZoomMode } from '@chuvadi/document-model';

export const CHUVADI_DB_NAME = 'chuvadi_local_v1';
export const CHUVADI_DB_VERSION = 1;
export const BOOT_PREFS_STORAGE_KEY = 'chuvadi.boot_prefs.v1';
export const MAX_RECENT_DOCUMENTS = 40;

export const STORE_NAMES = [
  'autosaves',
  'recents',
  'workflows',
  'signatures',
  'settings',
  'ocrCache',
] as const;

export type StoreName = (typeof STORE_NAMES)[number];

export interface AutosaveRecord {
  readonly docId: string;
  readonly filename: string;
  readonly workingBytes: ArrayBuffer;
  readonly modelSnapshotJson: string;
  readonly revision: number;
  readonly savedAt: string;
}

export interface RecentDocumentRecord {
  readonly docId: string;
  readonly filename: string;
  readonly pageCount: number;
  readonly byteLength: number;
  readonly thumbnailDataUrl?: string;
  readonly starred: boolean;
  readonly openedAt: string;
}

export interface WorkflowStepRecord {
  readonly op: string;
  readonly params: Record<string, unknown>;
}

export interface WorkflowRecord {
  readonly id: string;
  readonly name: string;
  readonly steps: readonly WorkflowStepRecord[];
  readonly updatedAt: string;
}

export interface SignatureRecord {
  readonly id: string;
  readonly label: string;
  readonly dataUrl: string;
  readonly kind: 'signature' | 'initials';
  readonly usage: 'drawn' | 'typed' | 'uploaded';
  readonly createdAt: string;
}

export interface AppSettingsRecord {
  readonly key: 'app_settings';
  readonly themeMode: 'light' | 'dark';
  readonly language: string;
  readonly renderDpi: number;
  readonly defaultViewMode: ViewMode;
  readonly zoomMode: ZoomMode;
  readonly canvasBackground: CanvasBackground;
}

export interface OcrCacheRecord {
  readonly langCode: string;
  readonly data: Uint8Array;
  readonly cachedAt: string;
}

export interface BootPrefs {
  readonly themeMode: 'light' | 'dark';
  readonly language: string;
}

export interface StorageBackend {
  get<T>(store: StoreName, key: string): Promise<T | undefined>;
  getAll<T>(store: StoreName): Promise<T[]>;
  put<T>(store: StoreName, value: T): Promise<void>;
  delete(store: StoreName, key: string): Promise<void>;
  clear(store: StoreName): Promise<void>;
}
