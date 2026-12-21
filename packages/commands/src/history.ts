import type { PdfDocumentModel } from '@chuvadi/document-model';
import { CompressedSnapshotStore } from './snapshot-store';
import type {
  BatchCommittedListener,
  CommandBatch,
  CommandHistoryOptions,
  CommandHistoryState,
  DocumentCommand,
  HistoryStateListener,
} from './types';

export const DEFAULT_MAX_HISTORY_MEMORY_BYTES = 256 * 1024 * 1024;
export const DEFAULT_MAX_HISTORY_BATCHES = 50;
const EMPTY_BYTES = new Uint8Array(0);
const ENTRY_METADATA_OVERHEAD_BYTES = 512;

interface HistoryEntry {
  readonly batch: CommandBatch;
  readonly beforeByteHash: string;
  readonly afterByteHash: string;
  readonly beforeShell: PdfDocumentModel;
  readonly afterShell: PdfDocumentModel;
  readonly estimatedMetadataBytes: number;
}

function stripWorkingBytes(doc: PdfDocumentModel): PdfDocumentModel {
  return {
    ...doc,
    workingBytes: EMPTY_BYTES,
  };
}

function estimateMetadataSize(docBefore: PdfDocumentModel, docAfter: PdfDocumentModel): number {
  return (
    ENTRY_METADATA_OVERHEAD_BYTES +
    (docBefore.pages.length + docAfter.pages.length) * 64 +
    docBefore.bookmarks.length * 32
  );
}

export class CommandHistory {
  private currentDoc: PdfDocumentModel;
  private lastSavedRevision: number;
  private readonly maxMemoryBytes: number;
  private readonly maxBatches: number;
  private readonly snapshots = new CompressedSnapshotStore();
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];
  private readonly batchListeners = new Set<BatchCommittedListener>();
  private readonly stateListeners = new Set<HistoryStateListener>();
  private batchCounter = 0;

  constructor(initialDoc: PdfDocumentModel, options: CommandHistoryOptions = {}) {
    this.currentDoc = initialDoc;
    this.lastSavedRevision = initialDoc.revision;
    this.maxMemoryBytes = options.maxMemoryBytes ?? DEFAULT_MAX_HISTORY_MEMORY_BYTES;
    this.maxBatches = options.maxBatches ?? DEFAULT_MAX_HISTORY_BATCHES;
  }

  getDocument(): PdfDocumentModel {
    return this.currentDoc;
  }

  getState(): CommandHistoryState {
    const metadataBytes =
      this.undoStack.reduce((sum, e) => sum + e.estimatedMetadataBytes, 0) +
      this.redoStack.reduce((sum, e) => sum + e.estimatedMetadataBytes, 0);
    const estimatedMemoryBytes = this.snapshots.getCompressedBytes() + metadataBytes;
    return {
      undoDepth: this.undoStack.length,
      redoDepth: this.redoStack.length,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      lastSavedRevision: this.lastSavedRevision,
      currentRevision: this.currentDoc.revision,
      estimatedMemoryBytes,
      isDirty: this.currentDoc.revision !== this.lastSavedRevision,
    };
  }

  getSnapshotCount(): number {
    return this.snapshots.getEntryCount();
  }

  async execute(command: DocumentCommand, label?: string): Promise<PdfDocumentModel> {
    this.batchCounter += 1;
    const batch: CommandBatch = {
      batchId: `batch_${Date.now()}_${this.batchCounter}`,
      label: label ?? command.label,
      commands: [command],
    };
    return this.executeBatch(batch);
  }

  async executeBatch(batch: CommandBatch): Promise<PdfDocumentModel> {
    if (batch.commands.length === 0) {
      return this.currentDoc;
    }

    const docBefore = this.currentDoc;
    let workingDoc = docBefore;

    for (const cmd of batch.commands) {
      workingDoc = await cmd.apply(workingDoc);
    }

    const docAfter =
      workingDoc.revision === docBefore.revision
        ? { ...workingDoc, revision: docBefore.revision + 1 }
        : workingDoc;

    // Clear redo stack on new branch
    this.clearRedoStack();

    const beforeByteHash = await this.snapshots.acquire(docBefore.workingBytes);
    const afterByteHash = await this.snapshots.acquire(docAfter.workingBytes);

    this.undoStack.push({
      batch,
      beforeByteHash,
      afterByteHash,
      beforeShell: stripWorkingBytes(docBefore),
      afterShell: stripWorkingBytes(docAfter),
      estimatedMetadataBytes: estimateMetadataSize(docBefore, docAfter),
    });

    this.currentDoc = docAfter;
    this.enforceBudget();

    const state = this.getState();
    for (const listener of this.batchListeners) {
      listener(batch, this.currentDoc, state);
    }
    this.emitState();
    return this.currentDoc;
  }

  async undo(): Promise<PdfDocumentModel> {
    const entry = this.undoStack.pop();
    if (!entry) {
      return this.currentDoc;
    }

    const docAfter = this.currentDoc;
    const restoredBeforeBytes = this.snapshots.restore(entry.beforeByteHash);
    const docBeforeWithBytes: PdfDocumentModel = {
      ...entry.beforeShell,
      workingBytes: restoredBeforeBytes,
    };

    let invertedDoc = docAfter;
    for (let i = entry.batch.commands.length - 1; i >= 0; i--) {
      invertedDoc = await entry.batch.commands[i].invert(invertedDoc, docBeforeWithBytes);
    }

    // Guarantee byte-exact restoration of workingBytes if invert left docAfter's bytes
    if (
      invertedDoc.workingBytes === docAfter.workingBytes &&
      entry.beforeByteHash !== entry.afterByteHash
    ) {
      invertedDoc = {
        ...invertedDoc,
        workingBytes: restoredBeforeBytes,
      };
    }

    this.redoStack.push(entry);
    this.currentDoc = invertedDoc;
    this.emitState();
    return this.currentDoc;
  }

  async redo(): Promise<PdfDocumentModel> {
    const entry = this.redoStack.pop();
    if (!entry) {
      return this.currentDoc;
    }

    let redoneDoc = this.currentDoc;
    for (const cmd of entry.batch.commands) {
      redoneDoc = await cmd.apply(redoneDoc);
    }

    if (
      redoneDoc.workingBytes === this.currentDoc.workingBytes &&
      entry.beforeByteHash !== entry.afterByteHash
    ) {
      const restoredAfterBytes = this.snapshots.restore(entry.afterByteHash);
      redoneDoc = {
        ...redoneDoc,
        workingBytes: restoredAfterBytes,
      };
    }

    if (redoneDoc.revision === this.currentDoc.revision) {
      redoneDoc = {
        ...redoneDoc,
        revision: entry.afterShell.revision,
      };
    }

    this.undoStack.push(entry);
    this.currentDoc = redoneDoc;
    this.enforceBudget();
    this.emitState();
    return this.currentDoc;
  }

  markSaved(revision: number = this.currentDoc.revision): void {
    this.lastSavedRevision = revision;
    this.emitState();
  }

  reset(newDoc: PdfDocumentModel): void {
    while (this.undoStack.length > 0) {
      const e = this.undoStack.pop()!;
      this.snapshots.release(e.beforeByteHash);
      this.snapshots.release(e.afterByteHash);
    }
    this.clearRedoStack();
    this.snapshots.clear();
    this.currentDoc = newDoc;
    this.lastSavedRevision = newDoc.revision;
    this.emitState();
  }

  onBatchCommitted(listener: BatchCommittedListener): () => void {
    this.batchListeners.add(listener);
    return () => {
      this.batchListeners.delete(listener);
    };
  }

  subscribe(listener: HistoryStateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private clearRedoStack(): void {
    while (this.redoStack.length > 0) {
      const evicted = this.redoStack.pop()!;
      this.snapshots.release(evicted.beforeByteHash);
      this.snapshots.release(evicted.afterByteHash);
    }
  }

  private enforceBudget(): void {
    while (this.undoStack.length > this.maxBatches) {
      const oldest = this.undoStack.shift();
      if (!oldest) break;
      this.snapshots.release(oldest.beforeByteHash);
      this.snapshots.release(oldest.afterByteHash);
    }

    while (this.getState().estimatedMemoryBytes > this.maxMemoryBytes && this.undoStack.length > 0) {
      const oldest = this.undoStack.shift();
      if (!oldest) break;
      this.snapshots.release(oldest.beforeByteHash);
      this.snapshots.release(oldest.afterByteHash);
    }
  }

  private emitState(): void {
    const state = this.getState();
    for (const listener of this.stateListeners) {
      listener(state, this.currentDoc);
    }
  }
}
