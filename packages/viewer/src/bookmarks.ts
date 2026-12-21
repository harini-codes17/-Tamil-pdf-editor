import type { DocumentCommand } from '@chuvadi/commands';
import type { BookmarkNode, PdfDocumentModel } from '@chuvadi/document-model';
import { loadPdfLibDocument } from '@chuvadi/pdf-engine-adapters';
import { PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef } from 'pdf-lib';

function cloneBookmarks(nodes: readonly BookmarkNode[]): BookmarkNode[] {
  return nodes.map((node) => ({
    ...node,
    children: cloneBookmarks(node.children),
  }));
}

export function findBookmarkById(
  nodes: readonly BookmarkNode[],
  id: string
): BookmarkNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findBookmarkById(node.children, id);
    if (found) return found;
  }
  return null;
}

export function flattenBookmarks(
  nodes: readonly BookmarkNode[],
  depth = 0
): Array<{ node: BookmarkNode; depth: number }> {
  const out: Array<{ node: BookmarkNode; depth: number }> = [];
  for (const node of nodes) {
    out.push({ node, depth });
    if (node.children.length > 0) {
      out.push(...flattenBookmarks(node.children, depth + 1));
    }
  }
  return out;
}

function insertBookmarkIntoTree(
  nodes: readonly BookmarkNode[],
  parentId: string | null,
  newNode: BookmarkNode,
  index?: number
): BookmarkNode[] {
  if (parentId === null) {
    const next = [...nodes];
    const insertAt =
      index !== undefined ? Math.max(0, Math.min(next.length, index)) : next.length;
    next.splice(insertAt, 0, newNode);
    return next;
  }

  return nodes.map((node) => {
    if (node.id === parentId) {
      const nextChildren = [...node.children];
      const insertAt =
        index !== undefined
          ? Math.max(0, Math.min(nextChildren.length, index))
          : nextChildren.length;
      nextChildren.splice(insertAt, 0, newNode);
      return { ...node, children: nextChildren };
    }
    if (node.children.length > 0) {
      return {
        ...node,
        children: insertBookmarkIntoTree(node.children, parentId, newNode, index),
      };
    }
    return node;
  });
}

function updateBookmarkInTree(
  nodes: readonly BookmarkNode[],
  bookmarkId: string,
  patch: Partial<Pick<BookmarkNode, 'title' | 'targetPageId' | 'targetDestName' | 'top'>>
): BookmarkNode[] {
  return nodes.map((node) => {
    const updatedChildren =
      node.children.length > 0
        ? updateBookmarkInTree(node.children, bookmarkId, patch)
        : node.children;
    if (node.id === bookmarkId) {
      return {
        ...node,
        ...patch,
        children: updatedChildren,
      };
    }
    if (updatedChildren !== node.children) {
      return { ...node, children: updatedChildren };
    }
    return node;
  });
}

function removeBookmarkFromTree(
  nodes: readonly BookmarkNode[],
  bookmarkId: string
): { remaining: BookmarkNode[]; removed: BookmarkNode | null } {
  let removed: BookmarkNode | null = null;
  const remaining: BookmarkNode[] = [];

  for (const node of nodes) {
    if (node.id === bookmarkId) {
      removed = node;
      continue;
    }
    if (node.children.length > 0) {
      const sub = removeBookmarkFromTree(node.children, bookmarkId);
      if (sub.removed) removed = sub.removed;
      remaining.push(
        sub.removed ? { ...node, children: sub.remaining } : node
      );
    } else {
      remaining.push(node);
    }
  }

  return { remaining, removed };
}

/**
 * Remaps bookmark destinations after pages are reordered, duplicated, or deleted.
 */
export function remapBookmarksForPageIds(
  nodes: readonly BookmarkNode[],
  validPageIds: ReadonlySet<string>,
  idRemap?: ReadonlyMap<string, string>
): BookmarkNode[] {
  return nodes.map((node) => {
    let nextTarget = node.targetPageId;
    if (nextTarget && idRemap?.has(nextTarget)) {
      nextTarget = idRemap.get(nextTarget) ?? null;
    }
    if (nextTarget && !validPageIds.has(nextTarget)) {
      nextTarget = null;
    }
    return {
      ...node,
      targetPageId: nextTarget,
      children: remapBookmarksForPageIds(node.children, validPageIds, idRemap),
    };
  });
}

/**
 * Writes `PdfDocumentModel.bookmarks` into the PDF's `/Outlines` catalog dictionary.
 */
export async function syncBookmarksToPdfBytes(doc: PdfDocumentModel): Promise<Uint8Array> {
  const pdfLibDoc = await loadPdfLibDocument(doc.workingBytes, { ignoreEncryption: true });
  const pages = pdfLibDoc.getPages();
  const pageIndexById = new Map<string, number>();
  doc.pages.forEach((p, idx) => pageIndexById.set(p.id, idx));

  if (doc.bookmarks.length === 0) {
    pdfLibDoc.catalog.delete(PDFName.of('Outlines'));
    return pdfLibDoc.save({ useObjectStreams: false });
  }

  const outlineRootRef = pdfLibDoc.context.nextRef();

  const buildLevel = (
    items: readonly BookmarkNode[],
    parentRef: PDFRef
  ): { first: PDFRef; last: PDFRef; visibleCount: number } => {
    const refs = items.map(() => pdfLibDoc.context.nextRef());
    let visibleCount = items.length;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const ref = refs[i];
      const dict = pdfLibDoc.context.obj({
        Title: PDFHexString.fromText(item.title),
        Parent: parentRef,
      }) as PDFDict;

      if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
      if (i < items.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);

      const pageIdx =
        item.targetPageId !== null ? pageIndexById.get(item.targetPageId) : undefined;
      if (pageIdx !== undefined && pageIdx >= 0 && pageIdx < pages.length) {
        const targetPage = pages[pageIdx];
        const top = item.top ?? targetPage.getHeight();
        dict.set(
          PDFName.of('Dest'),
          pdfLibDoc.context.obj([targetPage.ref, PDFName.of('XYZ'), 0, top, null])
        );
      }

      if (item.children.length > 0) {
        const sub = buildLevel(item.children, ref);
        dict.set(PDFName.of('First'), sub.first);
        dict.set(PDFName.of('Last'), sub.last);
        dict.set(PDFName.of('Count'), PDFNumber.of(sub.visibleCount));
        visibleCount += sub.visibleCount;
      }

      pdfLibDoc.context.assign(ref, dict);
    }

    return {
      first: refs[0],
      last: refs[refs.length - 1],
      visibleCount,
    };
  };

  const rootLevel = buildLevel(doc.bookmarks, outlineRootRef);
  const rootDict = pdfLibDoc.context.obj({
    Type: 'Outlines',
    First: rootLevel.first,
    Last: rootLevel.last,
    Count: rootLevel.visibleCount,
  });
  pdfLibDoc.context.assign(outlineRootRef, rootDict);
  pdfLibDoc.catalog.set(PDFName.of('Outlines'), outlineRootRef);
  return pdfLibDoc.save({ useObjectStreams: false });
}

export interface CreateBookmarkInput {
  readonly id?: string;
  readonly title: string;
  readonly targetPageId: string | null;
  readonly targetDestName?: string;
  readonly top?: number;
  readonly parentId?: string | null;
  readonly index?: number;
  readonly syncPdfBytes?: boolean;
}

export function createBookmarkCommand(input: CreateBookmarkInput): DocumentCommand {
  const newNode: BookmarkNode = {
    id: input.id ?? `bm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: input.title.trim() || 'Untitled Bookmark',
    targetPageId: input.targetPageId,
    targetDestName: input.targetDestName,
    top: input.top,
    children: [],
  };

  return {
    id: `cmd_bm_create_${newNode.id}`,
    label: `Add bookmark "${newNode.title}"`,
    timestamp: Date.now(),
    async apply(doc) {
      const nextBookmarks = insertBookmarkIntoTree(
        doc.bookmarks,
        input.parentId ?? null,
        newNode,
        input.index
      );
      const nextDoc: PdfDocumentModel = {
        ...doc,
        bookmarks: nextBookmarks,
        revision: doc.revision + 1,
      };
      if (input.syncPdfBytes) {
        return { ...nextDoc, workingBytes: await syncBookmarksToPdfBytes(nextDoc) };
      }
      return nextDoc;
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        bookmarks: cloneBookmarks(docBefore.bookmarks),
        workingBytes: docBefore.workingBytes,
        revision: docBefore.revision,
      };
    },
  };
}

export function updateBookmarkCommand(
  bookmarkId: string,
  patch: Partial<Pick<BookmarkNode, 'title' | 'targetPageId' | 'targetDestName' | 'top'>>,
  syncPdfBytes = false
): DocumentCommand {
  return {
    id: `cmd_bm_update_${bookmarkId}_${Date.now()}`,
    label: 'Update bookmark',
    timestamp: Date.now(),
    async apply(doc) {
      const nextBookmarks = updateBookmarkInTree(doc.bookmarks, bookmarkId, patch);
      const nextDoc: PdfDocumentModel = {
        ...doc,
        bookmarks: nextBookmarks,
        revision: doc.revision + 1,
      };
      if (syncPdfBytes) {
        return { ...nextDoc, workingBytes: await syncBookmarksToPdfBytes(nextDoc) };
      }
      return nextDoc;
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        bookmarks: cloneBookmarks(docBefore.bookmarks),
        workingBytes: docBefore.workingBytes,
        revision: docBefore.revision,
      };
    },
  };
}

export function deleteBookmarkCommand(
  bookmarkId: string,
  syncPdfBytes = false
): DocumentCommand {
  return {
    id: `cmd_bm_delete_${bookmarkId}_${Date.now()}`,
    label: 'Delete bookmark',
    timestamp: Date.now(),
    async apply(doc) {
      const { remaining } = removeBookmarkFromTree(doc.bookmarks, bookmarkId);
      const nextDoc: PdfDocumentModel = {
        ...doc,
        bookmarks: remaining,
        revision: doc.revision + 1,
      };
      if (syncPdfBytes) {
        return { ...nextDoc, workingBytes: await syncBookmarksToPdfBytes(nextDoc) };
      }
      return nextDoc;
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        bookmarks: cloneBookmarks(docBefore.bookmarks),
        workingBytes: docBefore.workingBytes,
        revision: docBefore.revision,
      };
    },
  };
}

export function reorderBookmarkCommand(
  bookmarkId: string,
  targetParentId: string | null,
  targetIndex: number,
  syncPdfBytes = false
): DocumentCommand {
  return {
    id: `cmd_bm_reorder_${bookmarkId}_${Date.now()}`,
    label: 'Reorder bookmark',
    timestamp: Date.now(),
    async apply(doc) {
      const { remaining, removed } = removeBookmarkFromTree(doc.bookmarks, bookmarkId);
      if (!removed) return doc;
      const nextBookmarks = insertBookmarkIntoTree(
        remaining,
        targetParentId,
        removed,
        targetIndex
      );
      const nextDoc: PdfDocumentModel = {
        ...doc,
        bookmarks: nextBookmarks,
        revision: doc.revision + 1,
      };
      if (syncPdfBytes) {
        return { ...nextDoc, workingBytes: await syncBookmarksToPdfBytes(nextDoc) };
      }
      return nextDoc;
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        bookmarks: cloneBookmarks(docBefore.bookmarks),
        workingBytes: docBefore.workingBytes,
        revision: docBefore.revision,
      };
    },
  };
}

export const BookmarkService = {
  createBookmarkCommand,
  updateBookmarkCommand,
  deleteBookmarkCommand,
  reorderBookmarkCommand,
  remapBookmarksForPageIds,
  flattenBookmarks,
  findBookmarkById,
  syncBookmarksToPdfBytes,
};
