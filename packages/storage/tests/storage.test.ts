import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandHistory, type DocumentCommand } from '@chuvadi/commands';
import {
  createDocumentModel,
  createEmptyPageModel,
  withUpdatedPage,
  type PdfDocumentModel,
} from '@chuvadi/document-model';
import {
  applyBootPrefsToDocument,
  AutosaveScheduler,
  ChuvadiLocalStorage,
  deserializeAutosaveRecord,
  MemoryStorageBackend,
  readBootPrefs,
  writeBootPrefs,
} from '../src/index';

function makeDummyCommand(id: string): DocumentCommand {
  return {
    id,
    label: id,
    timestamp: Date.now(),
    apply(doc: PdfDocumentModel): PdfDocumentModel {
      const next = doc.workingBytes.slice();
      next[0] = (next[0] + 1) & 0xff;
      return withUpdatedPage(
        doc,
        doc.pages[0].id,
        (p) => ({ ...p, contentRevision: p.contentRevision + 1 }),
        next
      );
    },
    invert(_after: PdfDocumentModel, before: PdfDocumentModel): PdfDocumentModel {
      return before;
    },
  };
}

describe('@chuvadi/storage', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('persists autosaves immediately post-batch and on the 10-second interval, and supports recovery', async () => {
    vi.useFakeTimers();

    const backend = new MemoryStorageBackend();
    const storage = new ChuvadiLocalStorage(backend);
    const doc0 = createDocumentModel({
      docId: 'doc-auto-1',
      filename: 'tamil-doc.pdf',
      workingBytes: new Uint8Array([37, 80, 68, 70]),
      pages: [createEmptyPageModel({ id: 'p1', pageNumber: 1 })],
    });
    const history = new CommandHistory(doc0);
    const onSaved = vi.fn();

    const scheduler = new AutosaveScheduler({
      storage,
      history,
      intervalMs: 10_000,
      onSaved,
    });
    scheduler.start();

    // 1. Immediate post-batch autosave
    await history.execute(makeDummyCommand('edit-1'));
    await vi.advanceTimersByTimeAsync(0);
    expect(onSaved).toHaveBeenCalledTimes(1);

    const recoverable = await storage.listRecoverableAutosaves();
    expect(recoverable).toHaveLength(1);
    expect(recoverable[0].docId).toBe('doc-auto-1');
    expect(recoverable[0].revision).toBe(1);

    const restored = deserializeAutosaveRecord(recoverable[0]);
    expect(restored.workingBytes[0]).toBe(38);
    expect(restored.dirtyPageIds.has('p1')).toBe(true);

    // 2. 10-second timer picks up dirty state if needed
    history.markSaved(0); // ensure isDirty is true even at same revision
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onSaved).toHaveBeenCalledTimes(2);

    scheduler.stop();
  });

  it('stores and mirrors boot prefs synchronously to avoid theme/RTL flash', async () => {
    const map = new Map<string, string>();
    const syncStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    const attrs = new Map<string, string>();
    const mockDocEl = {
      setAttribute: (k: string, v: string) => {
        attrs.set(k, v);
      },
    };

    const written = writeBootPrefs({ themeMode: 'dark', language: 'ta' }, syncStorage);
    expect(readBootPrefs(syncStorage)).toEqual(written);

    applyBootPrefsToDocument(written, mockDocEl);
    expect(attrs.get('data-theme')).toBe('dark');
    expect(attrs.get('lang')).toBe('ta');
    expect(attrs.get('dir')).toBe('ltr');

    applyBootPrefsToDocument({ themeMode: 'light', language: 'ar' }, mockDocEl);
    expect(attrs.get('dir')).toBe('rtl');
  });

  it('supports signature store with kind signature | initials and caps recents at 40', async () => {
    const storage = new ChuvadiLocalStorage(new MemoryStorageBackend());
    await storage.saveSignature({
      id: 'sig-1',
      label: 'Primary Signature',
      dataUrl: 'data:image/png;base64,AA==',
      kind: 'signature',
      usage: 'drawn',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    await storage.saveSignature({
      id: 'init-1',
      label: 'Initials',
      dataUrl: 'data:image/png;base64,BB==',
      kind: 'initials',
      usage: 'typed',
      createdAt: '2026-01-01T00:00:01.000Z',
    });

    expect(await storage.listSignatures('signature')).toHaveLength(1);
    expect(await storage.listSignatures('initials')).toHaveLength(1);

    for (let i = 0; i < 45; i++) {
      await storage.upsertRecent({
        docId: `doc-${i}`,
        filename: `file-${i}.pdf`,
        pageCount: 1,
        byteLength: 100,
        starred: false,
        openedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
      });
    }
    const recents = await storage.listRecents();
    expect(recents).toHaveLength(40);
  });
});
