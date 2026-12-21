import type { PdfDocumentModel } from '@chuvadi/document-model';

export interface DocumentCommand {
  readonly id: string;
  readonly label: string;
  readonly timestamp: number;
  apply(doc: PdfDocumentModel): Promise<PdfDocumentModel> | PdfDocumentModel;
  invert(docAfter: PdfDocumentModel, docBefore: PdfDocumentModel): Promise<PdfDocumentModel> | PdfDocumentModel;
}

export interface CommandBatch {
  readonly batchId: string;
  readonly label: string;
  readonly commands: readonly DocumentCommand[];
}

export interface CommandHistoryState {
  readonly undoDepth: number;
  readonly redoDepth: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly lastSavedRevision: number;
  readonly currentRevision: number;
  readonly estimatedMemoryBytes: number;
  readonly isDirty: boolean;
}

export interface CommandHistoryOptions {
  readonly maxMemoryBytes?: number;
  readonly maxBatches?: number;
}

export type BatchCommittedListener = (
  batch: CommandBatch,
  doc: PdfDocumentModel,
  state: CommandHistoryState
) => void;

export type HistoryStateListener = (
  state: CommandHistoryState,
  doc: PdfDocumentModel
) => void;
