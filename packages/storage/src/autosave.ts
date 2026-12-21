import type { CommandHistory } from '@chuvadi/commands';
import type { PdfDocumentModel } from '@chuvadi/document-model';
import type { ChuvadiLocalStorage } from './store';
import type { AutosaveRecord } from './types';

export const DEFAULT_AUTOSAVE_INTERVAL_MS = 10_000;

export interface AutosaveSchedulerOptions {
  readonly storage: ChuvadiLocalStorage;
  readonly history: CommandHistory;
  readonly intervalMs?: number;
  readonly onSaved?: (record: AutosaveRecord) => void;
  readonly onError?: (err: unknown) => void;
}

export class AutosaveScheduler {
  private readonly storage: ChuvadiLocalStorage;
  private readonly history: CommandHistory;
  private readonly intervalMs: number;
  private readonly onSaved?: (record: AutosaveRecord) => void;
  private readonly onError?: (err: unknown) => void;

  private timerId: ReturnType<typeof setInterval> | null = null;
  private unsubscribeBatch: (() => void) | null = null;
  private lastSavedRevision = -1;
  private inflight: Promise<void> | null = null;
  private running = false;

  constructor(options: AutosaveSchedulerOptions) {
    this.storage = options.storage;
    this.history = options.history;
    this.intervalMs = options.intervalMs ?? DEFAULT_AUTOSAVE_INTERVAL_MS;
    this.onSaved = options.onSaved;
    this.onError = options.onError;
  }

  start(): void {
    if (this.running) return;
    this.running = true;

    this.unsubscribeBatch = this.history.onBatchCommitted((_batch, doc) => {
      void this.flushDocument(doc);
    });

    this.timerId = setInterval(() => {
      const state = this.history.getState();
      const doc = this.history.getDocument();
      if (state.isDirty || doc.revision !== this.lastSavedRevision) {
        void this.flushDocument(doc);
      }
    }, this.intervalMs);
  }

  stop(): void {
    this.running = false;
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.unsubscribeBatch) {
      this.unsubscribeBatch();
      this.unsubscribeBatch = null;
    }
  }

  async flushNow(): Promise<void> {
    return this.flushDocument(this.history.getDocument());
  }

  private async flushDocument(doc: PdfDocumentModel): Promise<void> {
    if (this.inflight) {
      await this.inflight;
    }
    if (doc.revision === this.lastSavedRevision && !this.history.getState().isDirty) {
      return;
    }

    const job = (async () => {
      try {
        const record = await this.storage.saveAutosave(doc);
        this.lastSavedRevision = doc.revision;
        this.onSaved?.(record);
      } catch (err) {
        this.onError?.(err);
      }
    })();

    this.inflight = job;
    try {
      await job;
    } finally {
      this.inflight = null;
    }
  }
}
