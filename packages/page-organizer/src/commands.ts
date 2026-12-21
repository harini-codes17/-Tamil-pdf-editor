import type { DocumentCommand } from '@chuvadi/commands';
import {
  createEmptyPageModel,
  normalizeRotation,
  type PageModel,
  type PageRotation,
  type PdfDocumentModel,
} from '@chuvadi/document-model';
import {
  extractBoxRect,
  loadPdfLibDocument,
  openPdfjsDocument,
  extractPageGeometry,
} from '@chuvadi/pdf-engine-adapters';
import { remapBookmarksForPageIds } from '@chuvadi/viewer';
import { degrees } from 'pdf-lib';
import { CannotDeleteLastPageError, InvalidPageSelectionError } from './errors';

function renumberPages(pages: readonly PageModel[]): PageModel[] {
  return pages.map((page, index) =>
    page.pageNumber === index + 1 ? page : { ...page, pageNumber: index + 1 }
  );
}

function remapNamedDestinations(
  namedDestinations: PdfDocumentModel['namedDestinations'],
  validPageIds: ReadonlySet<string>,
  idRemap?: ReadonlyMap<string, string>
): PdfDocumentModel['namedDestinations'] {
  const out: Record<string, { pageId: string; top?: number }> = {};
  for (const [name, dest] of Object.entries(namedDestinations)) {
    const mappedId = idRemap?.get(dest.pageId) ?? dest.pageId;
    if (validPageIds.has(mappedId)) {
      out[name] = { pageId: mappedId, top: dest.top };
    }
  }
  return out;
}

export function reorderPagesCommand(newOrderPageIds: readonly string[]): DocumentCommand {
  return {
    id: `cmd_org_reorder_${Date.now()}`,
    label: 'Reorder pages',
    timestamp: Date.now(),
    async apply(doc) {
      if (newOrderPageIds.length !== doc.pages.length) {
        throw new InvalidPageSelectionError(
          `Expected ${doc.pages.length} page IDs for reorder, got ${newOrderPageIds.length}`
        );
      }

      const indexById = new Map<string, number>();
      doc.pages.forEach((p, idx) => indexById.set(p.id, idx));

      const seen = new Set<string>();
      const sourceIndices: number[] = [];
      const reorderedModels: PageModel[] = [];

      for (const pageId of newOrderPageIds) {
        if (seen.has(pageId)) {
          throw new InvalidPageSelectionError(`Duplicate page ID in reorder: ${pageId}`);
        }
        const idx = indexById.get(pageId);
        if (idx === undefined) {
          throw new InvalidPageSelectionError(`Unknown page ID in reorder: ${pageId}`);
        }
        seen.add(pageId);
        sourceIndices.push(idx);
        reorderedModels.push(doc.pages[idx]);
      }

      const srcPdf = await loadPdfLibDocument(doc.workingBytes, { ignoreEncryption: true });
      const outPdf = await loadPdfLibDocument(doc.workingBytes, { ignoreEncryption: true });
      // Remove all pages from outPdf and copy in requested order for clean /Pages Kids tree
      while (outPdf.getPageCount() > 0) {
        outPdf.removePage(outPdf.getPageCount() - 1);
      }
      const copied = await outPdf.copyPages(srcPdf, sourceIndices);
      for (const page of copied) {
        outPdf.addPage(page);
      }

      const nextBytes = await outPdf.save({ useObjectStreams: false });
      return {
        ...doc,
        workingBytes: nextBytes,
        pages: renumberPages(reorderedModels),
        revision: doc.revision + 1,
      };
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        workingBytes: docBefore.workingBytes,
        pages: docBefore.pages,
        bookmarks: docBefore.bookmarks,
        namedDestinations: docBefore.namedDestinations,
        revision: docBefore.revision,
      };
    },
  };
}

export function rotatePagesCommand(
  pageIds: readonly string[],
  deltaDegrees: 90 | 180 | 270 | -90
): DocumentCommand {
  const targetIds = new Set(pageIds);

  return {
    id: `cmd_org_rotate_${Date.now()}`,
    label: `Rotate ${pageIds.length} page(s) by ${deltaDegrees}deg`,
    timestamp: Date.now(),
    async apply(doc) {
      if (targetIds.size === 0) return doc;
      const pdfDoc = await loadPdfLibDocument(doc.workingBytes, { ignoreEncryption: true });
      const pdfPages = pdfDoc.getPages();

      const nextPages = doc.pages.map((page, idx) => {
        if (!targetIds.has(page.id)) return page;
        const nextRot = normalizeRotation(page.rotation + deltaDegrees) as PageRotation;
        const pdfPage = pdfPages[idx];
        if (pdfPage) {
          pdfPage.setRotation(degrees(nextRot));
        }
        return {
          ...page,
          rotation: nextRot,
          contentRevision: page.contentRevision + 1,
        };
      });

      const nextBytes = await pdfDoc.save({ useObjectStreams: false });
      return {
        ...doc,
        workingBytes: nextBytes,
        pages: nextPages,
        revision: doc.revision + 1,
      };
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        workingBytes: docBefore.workingBytes,
        pages: docBefore.pages,
        revision: docBefore.revision,
      };
    },
  };
}

export function deletePagesCommand(pageIds: readonly string[]): DocumentCommand {
  const toDelete = new Set(pageIds);

  return {
    id: `cmd_org_delete_${Date.now()}`,
    label: `Delete ${pageIds.length} page(s)`,
    timestamp: Date.now(),
    async apply(doc) {
      const remaining = doc.pages.filter((p) => !toDelete.has(p.id));
      if (remaining.length === 0) {
        throw new CannotDeleteLastPageError();
      }
      if (remaining.length === doc.pages.length) {
        return doc;
      }

      const pdfDoc = await loadPdfLibDocument(doc.workingBytes, { ignoreEncryption: true });
      const indicesDesc: number[] = [];
      doc.pages.forEach((p, idx) => {
        if (toDelete.has(p.id)) indicesDesc.push(idx);
      });
      indicesDesc.sort((a, b) => b - a);
      for (const idx of indicesDesc) {
        pdfDoc.removePage(idx);
      }

      const nextPages = renumberPages(remaining);
      const validIds = new Set(nextPages.map((p) => p.id));
      const nextBytes = await pdfDoc.save({ useObjectStreams: false });

      return {
        ...doc,
        workingBytes: nextBytes,
        pages: nextPages,
        bookmarks: remapBookmarksForPageIds(doc.bookmarks, validIds),
        namedDestinations: remapNamedDestinations(doc.namedDestinations, validIds),
        revision: doc.revision + 1,
      };
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        workingBytes: docBefore.workingBytes,
        pages: docBefore.pages,
        bookmarks: docBefore.bookmarks,
        namedDestinations: docBefore.namedDestinations,
        revision: docBefore.revision,
      };
    },
  };
}

export function duplicatePagesCommand(pageIds: readonly string[]): DocumentCommand {
  const toDup = new Set(pageIds);

  return {
    id: `cmd_org_duplicate_${Date.now()}`,
    label: `Duplicate ${pageIds.length} page(s)`,
    timestamp: Date.now(),
    async apply(doc) {
      if (toDup.size === 0) return doc;
      const pdfDoc = await loadPdfLibDocument(doc.workingBytes, { ignoreEncryption: true });

      const nextPages: PageModel[] = [];
      let insertOffset = 0;

      for (let i = 0; i < doc.pages.length; i++) {
        const page = doc.pages[i];
        nextPages.push(page);
        if (toDup.has(page.id)) {
          const currentPdfIdx = i + insertOffset;
          const [copied] = await pdfDoc.copyPages(pdfDoc, [currentPdfIdx]);
          pdfDoc.insertPage(currentPdfIdx + 1, copied);
          insertOffset += 1;
          nextPages.push({
            ...page,
            id: `${page.id}_dup_${Date.now().toString(36)}_${insertOffset}`,
            contentRevision: page.contentRevision + 1,
          });
        }
      }

      const nextBytes = await pdfDoc.save({ useObjectStreams: false });
      return {
        ...doc,
        workingBytes: nextBytes,
        pages: renumberPages(nextPages),
        revision: doc.revision + 1,
      };
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        workingBytes: docBefore.workingBytes,
        pages: docBefore.pages,
        revision: docBefore.revision,
      };
    },
  };
}

export async function extractPages(
  source: Uint8Array | PdfDocumentModel,
  pageNumbers1Based: readonly number[]
): Promise<Uint8Array> {
  const bytes = source instanceof Uint8Array ? source : source.workingBytes;
  const srcPdf = await loadPdfLibDocument(bytes, { ignoreEncryption: true });
  const total = srcPdf.getPageCount();
  if (pageNumbers1Based.length === 0) {
    throw new InvalidPageSelectionError('Must select at least one page to extract.');
  }

  const indices: number[] = [];
  for (const num of pageNumbers1Based) {
    if (!Number.isInteger(num) || num < 1 || num > total) {
      throw new InvalidPageSelectionError(
        `Invalid 1-based page number ${num} (document has ${total} pages).`
      );
    }
    indices.push(num - 1);
  }

  const outPdf = await loadPdfLibDocument(bytes, { ignoreEncryption: true });
  while (outPdf.getPageCount() > 0) {
    outPdf.removePage(outPdf.getPageCount() - 1);
  }
  const copied = await outPdf.copyPages(srcPdf, indices);
  for (const p of copied) {
    outPdf.addPage(p);
  }
  return outPdf.save({ useObjectStreams: false });
}

export function insertBlankPageCommand(
  afterIndex: number,
  size: { readonly width?: number; readonly height?: number } = {}
): DocumentCommand {
  return {
    id: `cmd_org_insert_blank_${Date.now()}`,
    label: 'Insert blank page',
    timestamp: Date.now(),
    async apply(doc) {
      const pdfDoc = await loadPdfLibDocument(doc.workingBytes, { ignoreEncryption: true });
      const refPage =
        doc.pages[Math.max(0, Math.min(doc.pages.length - 1, afterIndex))] ?? doc.pages[0];
      const width = size.width ?? refPage?.mediaBox.width ?? 595;
      const height = size.height ?? refPage?.mediaBox.height ?? 842;

      const insertIdx = Math.max(0, Math.min(doc.pages.length, afterIndex + 1));
      pdfDoc.insertPage(insertIdx, [width, height]);

      const newModel = createEmptyPageModel({
        id: `${doc.docId}_blank_${Date.now().toString(36)}_${insertIdx + 1}`,
        pageNumber: insertIdx + 1,
        width,
        height,
      });

      const nextPages = [...doc.pages];
      nextPages.splice(insertIdx, 0, newModel);
      const nextBytes = await pdfDoc.save({ useObjectStreams: false });

      return {
        ...doc,
        workingBytes: nextBytes,
        pages: renumberPages(nextPages),
        revision: doc.revision + 1,
      };
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        workingBytes: docBefore.workingBytes,
        pages: docBefore.pages,
        revision: docBefore.revision,
      };
    },
  };
}

export function insertPagesFromPdfCommand(
  afterIndex: number,
  sourceBytes: Uint8Array,
  sourcePageNumbers1Based?: readonly number[]
): DocumentCommand {
  const bytesCopy = sourceBytes.slice();

  return {
    id: `cmd_org_insert_pdf_${Date.now()}`,
    label: 'Insert pages from PDF',
    timestamp: Date.now(),
    async apply(doc) {
      const targetPdf = await loadPdfLibDocument(doc.workingBytes, { ignoreEncryption: true });
      const srcPdf = await loadPdfLibDocument(bytesCopy, { ignoreEncryption: true });
      const srcCount = srcPdf.getPageCount();

      const requestedNums =
        sourcePageNumbers1Based && sourcePageNumbers1Based.length > 0
          ? sourcePageNumbers1Based
          : Array.from({ length: srcCount }, (_, i) => i + 1);

      const indices: number[] = [];
      for (const n of requestedNums) {
        if (!Number.isInteger(n) || n < 1 || n > srcCount) {
          throw new InvalidPageSelectionError(
            `Source PDF page ${n} out of range (1..${srcCount}).`
          );
        }
        indices.push(n - 1);
      }

      const pdfjsSrc = await openPdfjsDocument(bytesCopy);
      const geoms: Array<{ mediaBox: PageModel['mediaBox']; cropBox: PageModel['cropBox']; rotation: PageRotation }> = [];
      try {
        for (const idx of indices) {
          const p = await pdfjsSrc.getPage(idx + 1);
          geoms.push(extractPageGeometry(p));
          p.cleanup();
        }
      } finally {
        await pdfjsSrc.destroy();
      }

      const copied = await targetPdf.copyPages(srcPdf, indices);
      const insertAt = Math.max(0, Math.min(doc.pages.length, afterIndex + 1));

      const insertedModels: PageModel[] = [];
      for (let i = 0; i < copied.length; i++) {
        const pdfPage = copied[i];
        targetPdf.insertPage(insertAt + i, pdfPage);
        const geom = geoms[i];
        const fallbackBox = extractBoxRect([0, 0, pdfPage.getWidth(), pdfPage.getHeight()], {
          x: 0,
          y: 0,
          width: 595,
          height: 842,
        });
        const empty = createEmptyPageModel({
          id: `${doc.docId}_ins_${Date.now().toString(36)}_${i + 1}`,
          pageNumber: insertAt + i + 1,
          mediaBox: geom?.mediaBox ?? fallbackBox,
          cropBox: geom?.cropBox ?? fallbackBox,
        });
        insertedModels.push({
          ...empty,
          rotation: geom?.rotation ?? 0,
        });
      }

      const nextPages = [...doc.pages];
      nextPages.splice(insertAt, 0, ...insertedModels);
      const nextBytes = await targetPdf.save({ useObjectStreams: false });

      return {
        ...doc,
        workingBytes: nextBytes,
        pages: renumberPages(nextPages),
        revision: doc.revision + 1,
      };
    },
    async invert(docAfter, docBefore) {
      return {
        ...docAfter,
        workingBytes: docBefore.workingBytes,
        pages: docBefore.pages,
        revision: docBefore.revision,
      };
    },
  };
}
