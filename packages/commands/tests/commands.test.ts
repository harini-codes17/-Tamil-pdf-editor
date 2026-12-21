import { describe, expect, it, vi } from 'vitest';
import {
  createDocumentModel,
  createEmptyPageModel,
  withUpdatedPage,
  type PdfDocumentModel,
} from '@chuvadi/document-model';
import { CommandHistory, sha256Hex, type DocumentCommand } from '../src/index';

function makeByteMutatingCommand(id: string, deltaByte: number, targetByteOffset = 0): DocumentCommand {
  return {
    id,
    label: `Mutate byte ${id}`,
    timestamp: Date.now(),
    apply(doc: PdfDocumentModel): PdfDocumentModel {
      const nextBytes = doc.workingBytes.slice();
      nextBytes[targetByteOffset] = (nextBytes[targetByteOffset] + deltaByte) & 0xff;
      return withUpdatedPage(
        doc,
        doc.pages[0].id,
        (p) => ({ ...p, contentRevision: p.contentRevision + 1 }),
        nextBytes
      );
    },
    invert(docAfter: PdfDocumentModel, docBefore: PdfDocumentModel): PdfDocumentModel {
      return {
        ...docBefore,
        workingBytes: docBefore.workingBytes.slice(),
        revision: docAfter.revision + 1,
      };
    },
  };
}

describe('@chuvadi/commands', () => {
  it('restores exact workingBytes SHA-256 across undo and redo', async () => {
    const raw = new Uint8Array(4096);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 17) & 0xff;
    const hash0 = await sha256Hex(raw);

    const doc0 = createDocumentModel({
      docId: 'doc-cmd-1',
      filename: 'cmd.pdf',
      workingBytes: raw,
      pages: [createEmptyPageModel({ id: 'p1', pageNumber: 1 })],
    });

    const history = new CommandHistory(doc0);
    const batchSpy = vi.fn();
    history.onBatchCommitted(batchSpy);

    const doc1 = await history.execute(makeByteMutatingCommand('c1', 7, 10));
    const hash1 = await sha256Hex(doc1.workingBytes);
    expect(hash1).not.toBe(hash0);
    expect(batchSpy).toHaveBeenCalledTimes(1);

    const doc2 = await history.execute(makeByteMutatingCommand('c2', 13, 200));
    const hash2 = await sha256Hex(doc2.workingBytes);
    expect(hash2).not.toBe(hash1);
    expect(history.getState().undoDepth).toBe(2);

    const undone1 = await history.undo();
    expect(await sha256Hex(undone1.workingBytes)).toBe(hash1);
    expect(history.getState().redoDepth).toBe(1);

    const undone0 = await history.undo();
    expect(await sha256Hex(undone0.workingBytes)).toBe(hash0);
    expect(history.getState().canUndo).toBe(false);
    expect(history.getState().canRedo).toBe(true);

    const redone1 = await history.redo();
    expect(await sha256Hex(redone1.workingBytes)).toBe(hash1);

    const redone2 = await history.redo();
    expect(await sha256Hex(redone2.workingBytes)).toBe(hash2);
    expect(history.getState().canRedo).toBe(false);
  });

  it('supports multi-command batches and clears redo on new edit', async () => {
    const doc0 = createDocumentModel({
      docId: 'doc-batch',
      filename: 'batch.pdf',
      workingBytes: new Uint8Array([10, 20, 30, 40]),
      pages: [createEmptyPageModel({ id: 'p1', pageNumber: 1 })],
    });
    const history = new CommandHistory(doc0);

    const docAfterBatch = await history.executeBatch({
      batchId: 'b1',
      label: 'Two byte mutations',
      commands: [
        makeByteMutatingCommand('c1', 1, 0),
        makeByteMutatingCommand('c2', 2, 1),
      ],
    });

    expect(docAfterBatch.workingBytes[0]).toBe(11);
    expect(docAfterBatch.workingBytes[1]).toBe(22);
    expect(history.getState().undoDepth).toBe(1);

    await history.undo();
    expect(history.getDocument().workingBytes[0]).toBe(10);
    expect(history.getDocument().workingBytes[1]).toBe(20);
    expect(history.getState().redoDepth).toBe(1);

    await history.execute(makeByteMutatingCommand('c3', 5, 2));
    expect(history.getState().redoDepth).toBe(0);
    expect(history.getDocument().workingBytes[2]).toBe(35);
  });

  it('evicts oldest undo batches when exceeding maxBatches or maxMemoryBytes', async () => {
    // High-entropy pseudo-random bytes so zlib compression cannot shrink them below budget
    const base = new Uint8Array(2048);
    let seed = 1337;
    for (let i = 0; i < base.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      base[i] = (seed >>> 24) & 0xff;
    }

    const doc0 = createDocumentModel({
      docId: 'doc-mem',
      filename: 'mem.pdf',
      workingBytes: base,
      pages: [createEmptyPageModel({ id: 'p1', pageNumber: 1 })],
    });

    const historyByBatches = new CommandHistory(doc0, { maxBatches: 3 });
    for (let i = 0; i < 6; i++) {
      await historyByBatches.execute(makeByteMutatingCommand(`b_${i}`, 1, i));
    }
    expect(historyByBatches.getState().undoDepth).toBe(3);

    const historyByBytes = new CommandHistory(doc0, { maxMemoryBytes: 5000, maxBatches: 50 });
    for (let i = 0; i < 6; i++) {
      await historyByBytes.execute(makeByteMutatingCommand(`m_${i}`, 1, i * 10));
    }
    expect(historyByBytes.getState().undoDepth).toBeLessThan(6);
    expect(historyByBytes.getState().estimatedMemoryBytes).toBeLessThanOrEqual(5000);
  });
});
