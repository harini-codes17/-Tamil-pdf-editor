import type { PdfDocumentModel } from '@chuvadi/document-model';
import { createDefaultStorageBackend } from './backend';
import { applyBootPrefsToDocument, writeBootPrefs, type SimpleSyncStorage } from './boot-prefs';
import {
  MAX_RECENT_DOCUMENTS,
  type AppSettingsRecord,
  type AutosaveRecord,
  type OcrCacheRecord,
  type RecentDocumentRecord,
  type SignatureRecord,
  type StorageBackend,
  type WorkflowRecord,
} from './types';

export const DEFAULT_APP_SETTINGS: AppSettingsRecord = {
  key: 'app_settings',
  themeMode: 'light',
  language: 'en',
  renderDpi: 150,
  defaultViewMode: 'continuous',
  zoomMode: 'fit-width',
  canvasBackground: 'plain',
};

interface SerializedModelSnapshot {
  readonly docId: string;
  readonly filename: string;
  readonly originalByteLength: number;
  readonly revision: number;
  readonly isEncrypted: boolean;
  readonly permissions: PdfDocumentModel['permissions'];
  readonly pages: PdfDocumentModel['pages'];
  readonly bookmarks: PdfDocumentModel['bookmarks'];
  readonly namedDestinations: PdfDocumentModel['namedDestinations'];
  readonly metadata: PdfDocumentModel['metadata'];
  readonly dirtyPageIds: string[];
}

export function serializeDocumentForAutosave(doc: PdfDocumentModel): AutosaveRecord {
  const bytesCopy = new Uint8Array(doc.workingBytes.byteLength);
  bytesCopy.set(doc.workingBytes);

  const snapshot: SerializedModelSnapshot = {
    docId: doc.docId,
    filename: doc.filename,
    originalByteLength: doc.originalByteLength,
    revision: doc.revision,
    isEncrypted: doc.isEncrypted,
    permissions: doc.permissions,
    pages: doc.pages,
    bookmarks: doc.bookmarks,
    namedDestinations: doc.namedDestinations,
    metadata: doc.metadata,
    dirtyPageIds: Array.from(doc.dirtyPageIds),
  };

  return {
    docId: doc.docId,
    filename: doc.filename,
    workingBytes: bytesCopy.buffer,
    modelSnapshotJson: JSON.stringify(snapshot),
    revision: doc.revision,
    savedAt: new Date().toISOString(),
  };
}

export function deserializeAutosaveRecord(record: AutosaveRecord): PdfDocumentModel {
  const parsed = JSON.parse(record.modelSnapshotJson) as SerializedModelSnapshot;
  return {
    docId: parsed.docId,
    filename: parsed.filename,
    originalByteLength: parsed.originalByteLength,
    workingBytes: new Uint8Array(record.workingBytes.slice(0)),
    revision: parsed.revision,
    isEncrypted: parsed.isEncrypted,
    permissions: parsed.permissions,
    pages: parsed.pages,
    bookmarks: parsed.bookmarks,
    namedDestinations: parsed.namedDestinations,
    metadata: parsed.metadata,
    dirtyPageIds: new Set(parsed.dirtyPageIds ?? []),
  };
}

export class ChuvadiLocalStorage {
  private readonly backend: StorageBackend;
  private readonly syncStorage?: SimpleSyncStorage;

  constructor(
    backend: StorageBackend = createDefaultStorageBackend(),
    syncStorage?: SimpleSyncStorage
  ) {
    this.backend = backend;
    this.syncStorage = syncStorage;
  }

  // Autosaves
  async saveAutosave(doc: PdfDocumentModel): Promise<AutosaveRecord> {
    const record = serializeDocumentForAutosave(doc);
    await this.backend.put('autosaves', record);
    return record;
  }

  async getAutosave(docId: string): Promise<AutosaveRecord | undefined> {
    return this.backend.get<AutosaveRecord>('autosaves', docId);
  }

  async listRecoverableAutosaves(): Promise<AutosaveRecord[]> {
    const all = await this.backend.getAll<AutosaveRecord>('autosaves');
    return all.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  async deleteAutosave(docId: string): Promise<void> {
    await this.backend.delete('autosaves', docId);
  }

  // Recents (max 40)
  async upsertRecent(recent: RecentDocumentRecord): Promise<void> {
    await this.backend.put('recents', recent);
    const all = await this.listRecents();
    if (all.length > MAX_RECENT_DOCUMENTS) {
      const unstarredOldest = [...all]
        .reverse()
        .filter((r) => !r.starred);
      const excess = all.length - MAX_RECENT_DOCUMENTS;
      for (let i = 0; i < excess; i++) {
        const victim = unstarredOldest[i] ?? all[all.length - 1 - i];
        if (victim) {
          await this.backend.delete('recents', victim.docId);
        }
      }
    }
  }

  async listRecents(): Promise<RecentDocumentRecord[]> {
    const all = await this.backend.getAll<RecentDocumentRecord>('recents');
    return all.sort((a, b) => {
      if (a.starred !== b.starred) return a.starred ? -1 : 1;
      return b.openedAt.localeCompare(a.openedAt);
    });
  }

  async removeRecent(docId: string): Promise<void> {
    await this.backend.delete('recents', docId);
  }

  // Workflows
  async saveWorkflow(workflow: WorkflowRecord): Promise<void> {
    await this.backend.put('workflows', workflow);
  }

  async listWorkflows(): Promise<WorkflowRecord[]> {
    const all = await this.backend.getAll<WorkflowRecord>('workflows');
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async deleteWorkflow(id: string): Promise<void> {
    await this.backend.delete('workflows', id);
  }

  // Signatures (signature | initials)
  async saveSignature(sig: SignatureRecord): Promise<void> {
    await this.backend.put('signatures', sig);
  }

  async listSignatures(kind?: 'signature' | 'initials'): Promise<SignatureRecord[]> {
    const all = await this.backend.getAll<SignatureRecord>('signatures');
    const filtered = kind ? all.filter((s) => s.kind === kind) : all;
    return filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async deleteSignature(id: string): Promise<void> {
    await this.backend.delete('signatures', id);
  }

  // Settings + boot-pref mirror sync
  async getSettings(): Promise<AppSettingsRecord> {
    const existing = await this.backend.get<AppSettingsRecord>('settings', 'app_settings');
    return existing ?? DEFAULT_APP_SETTINGS;
  }

  async saveSettings(partial: Partial<Omit<AppSettingsRecord, 'key'>>): Promise<AppSettingsRecord> {
    const current = await this.getSettings();
    const updated: AppSettingsRecord = {
      ...current,
      ...partial,
      key: 'app_settings',
    };
    await this.backend.put('settings', updated);
    const prefs = writeBootPrefs(
      { themeMode: updated.themeMode, language: updated.language },
      this.syncStorage
    );
    applyBootPrefsToDocument(prefs);
    return updated;
  }

  // OCR Cache
  async getCachedOcrLanguage(langCode: string): Promise<OcrCacheRecord | undefined> {
    return this.backend.get<OcrCacheRecord>('ocrCache', langCode);
  }

  async setCachedOcrLanguage(langCode: string, data: Uint8Array): Promise<void> {
    await this.backend.put<OcrCacheRecord>('ocrCache', {
      langCode,
      data: data.slice(),
      cachedAt: new Date().toISOString(),
    });
  }
}
