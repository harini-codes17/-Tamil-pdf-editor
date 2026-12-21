import type { DocumentCommand } from '@chuvadi/commands';
import {
  withUpdatedPage,
  type AnnotationModel,
  type AnnotationSubtype,
  type PdfDocumentModel,
  type Rect,
} from '@chuvadi/document-model';
import { writeAnnotationsToPdf } from './pdf-writer';
import { eraseInkPaths } from './smoothing';
import type {
  AnnotationCommandOptions,
  CreateAnnotationInput,
  Point2D,
  UpdateAnnotationPatch,
} from './types';

let annotCounter = 0;

function nextAnnotId(): string {
  annotCounter += 1;
  return `annot_${Date.now()}_${annotCounter}`;
}

function defaultColorForSubtype(subtype: AnnotationSubtype): string {
  switch (subtype) {
    case 'Highlight':
      return '#FACC15';
    case 'Underline':
    case 'Squiggly':
      return '#0F766E';
    case 'StrikeOut':
      return '#DC2626';
    case 'Text':
      return '#F59E0B';
    case 'Stamp':
      return '#0F766E';
    case 'Link':
      return '#0284C7';
    default:
      return '#0F766E';
  }
}

function computeRectFromInk(inkPaths: ReadonlyArray<ReadonlyArray<Point2D>>, fallback: Rect): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of inkPaths) {
    for (const pt of path) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  if (!Number.isFinite(minX)) return fallback;
  return {
    x: minX - 2,
    y: minY - 2,
    width: Math.max(4, maxX - minX + 4),
    height: Math.max(4, maxY - minY + 4),
  };
}

export function normalizeCreateAnnotationInput(input: CreateAnnotationInput): AnnotationModel {
  const isArrow = input.subtype === 'Arrow';
  const subtype: AnnotationSubtype = isArrow ? 'Line' : input.subtype;
  return {
    id: input.id ?? nextAnnotId(),
    pageId: input.pageId,
    subtype,
    rect: input.rect,
    quadPoints: input.quadPoints ? [...input.quadPoints] : undefined,
    inkPaths: input.inkPaths
      ? input.inkPaths.map((p) => p.map((pt) => ({ x: pt.x, y: pt.y })))
      : undefined,
    color: input.color ?? defaultColorForSubtype(subtype),
    fillColor: input.fillColor,
    opacity: input.opacity ?? (subtype === 'Highlight' ? 0.35 : 1),
    strokeWidth: input.strokeWidth ?? (subtype === 'Link' ? 0 : 1.75),
    contents: input.contents,
    author: input.author,
    resolved: input.resolved ?? false,
    modifiedAt: input.modifiedAt ?? new Date().toISOString(),
    stampText: input.stampText,
    arrowEnd: isArrow ? (input.arrowEnd && input.arrowEnd !== 'none' ? input.arrowEnd : 'open') : input.arrowEnd,
    linkTarget: input.linkTarget,
  };
}

async function maybeSyncPdfBytes(
  doc: PdfDocumentModel,
  options?: AnnotationCommandOptions
): Promise<PdfDocumentModel> {
  if (!options?.syncPdf || doc.workingBytes.byteLength === 0) {
    return doc;
  }
  const { bytes } = await writeAnnotationsToPdf(doc.workingBytes, doc.pages);
  return { ...doc, workingBytes: bytes };
}

export function createAnnotationCommand(
  input: CreateAnnotationInput,
  options: AnnotationCommandOptions = {}
): DocumentCommand {
  const model = normalizeCreateAnnotationInput(input);
  return {
    id: `cmd_annot_create_${model.id}`,
    label: `Create ${input.subtype} annotation`,
    timestamp: Date.now(),
    async apply(doc) {
      const updated = withUpdatedPage(doc, model.pageId, (page) => ({
        ...page,
        annotations: [...page.annotations, model],
        contentRevision: page.contentRevision + 1,
      }));
      return maybeSyncPdfBytes(updated, options);
    },
    async invert(_docAfter, docBefore) {
      const prevPage = docBefore.pages.find((p) => p.id === model.pageId);
      const restored = withUpdatedPage(
        _docAfter,
        model.pageId,
        (page) => ({
          ...page,
          annotations: prevPage ? prevPage.annotations : page.annotations.filter((a) => a.id !== model.id),
          contentRevision: prevPage ? prevPage.contentRevision : page.contentRevision + 1,
        }),
        docBefore.workingBytes
      );
      return restored;
    },
  };
}

export function updateAnnotationCommand(
  pageId: string,
  annotId: string,
  patch: UpdateAnnotationPatch,
  options: AnnotationCommandOptions = {}
): DocumentCommand {
  return {
    id: `cmd_annot_update_${annotId}_${Date.now()}`,
    label: 'Update annotation',
    timestamp: Date.now(),
    async apply(doc) {
      const updated = withUpdatedPage(doc, pageId, (page) => ({
        ...page,
        annotations: page.annotations.map((a) =>
          a.id === annotId
            ? {
                ...a,
                ...patch,
                modifiedAt: patch.modifiedAt ?? new Date().toISOString(),
              }
            : a
        ),
        contentRevision: page.contentRevision + 1,
      }));
      return maybeSyncPdfBytes(updated, options);
    },
    async invert(docAfter, docBefore) {
      const prevPage = docBefore.pages.find((p) => p.id === pageId);
      if (!prevPage) return docAfter;
      return withUpdatedPage(
        docAfter,
        pageId,
        () => prevPage,
        docBefore.workingBytes
      );
    },
  };
}

export function deleteAnnotationCommand(
  pageId: string,
  annotId: string,
  options: AnnotationCommandOptions = {}
): DocumentCommand {
  return {
    id: `cmd_annot_delete_${annotId}_${Date.now()}`,
    label: 'Delete annotation',
    timestamp: Date.now(),
    async apply(doc) {
      const updated = withUpdatedPage(doc, pageId, (page) => ({
        ...page,
        annotations: page.annotations.filter((a) => a.id !== annotId),
        contentRevision: page.contentRevision + 1,
      }));
      return maybeSyncPdfBytes(updated, options);
    },
    async invert(docAfter, docBefore) {
      const prevPage = docBefore.pages.find((p) => p.id === pageId);
      if (!prevPage) return docAfter;
      return withUpdatedPage(
        docAfter,
        pageId,
        () => prevPage,
        docBefore.workingBytes
      );
    },
  };
}

export function resolveAnnotationCommand(
  pageId: string,
  annotId: string,
  resolved: boolean,
  options: AnnotationCommandOptions = {}
): DocumentCommand {
  return updateAnnotationCommand(pageId, annotId, { resolved }, options);
}

export function eraseInkSegmentCommand(
  pageId: string,
  annotId: string,
  eraserPoint: Point2D,
  radius: number,
  options: AnnotationCommandOptions = {}
): DocumentCommand {
  return {
    id: `cmd_annot_erase_ink_${annotId}_${Date.now()}`,
    label: 'Erase ink segment',
    timestamp: Date.now(),
    async apply(doc) {
      const updated = withUpdatedPage(doc, pageId, (page) => {
        const target = page.annotations.find((a) => a.id === annotId);
        if (!target || target.subtype !== 'Ink' || !target.inkPaths) {
          return page;
        }
        const { paths, modified } = eraseInkPaths(target.inkPaths, eraserPoint, radius);
        if (!modified) {
          return page;
        }
        if (paths.length === 0) {
          return {
            ...page,
            annotations: page.annotations.filter((a) => a.id !== annotId),
            contentRevision: page.contentRevision + 1,
          };
        }
        return {
          ...page,
          annotations: page.annotations.map((a) =>
            a.id === annotId
              ? {
                  ...a,
                  inkPaths: paths,
                  rect: computeRectFromInk(paths, a.rect),
                  modifiedAt: new Date().toISOString(),
                }
              : a
          ),
          contentRevision: page.contentRevision + 1,
        };
      });
      return maybeSyncPdfBytes(updated, options);
    },
    async invert(docAfter, docBefore) {
      const prevPage = docBefore.pages.find((p) => p.id === pageId);
      if (!prevPage) return docAfter;
      return withUpdatedPage(
        docAfter,
        pageId,
        () => prevPage,
        docBefore.workingBytes
      );
    },
  };
}
