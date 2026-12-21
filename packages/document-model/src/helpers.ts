import type {
  DocumentMetadata,
  DocumentPermissions,
  PageModel,
  PdfDocumentModel,
  Rect,
} from './types';

export const DEFAULT_PERMISSIONS: DocumentPermissions = {
  print: true,
  modify: true,
  copy: true,
  annotate: true,
  fillForms: true,
};

export const EMPTY_METADATA: DocumentMetadata = {
  title: '',
  author: '',
  subject: '',
  keywords: '',
  creator: 'Chuvadi Studio',
  producer: 'Chuvadi Studio',
};

export function createEmptyPageModel(params: {
  id: string;
  pageNumber: number;
  width?: number;
  height?: number;
  mediaBox?: Rect;
  cropBox?: Rect;
}): PageModel {
  const mediaBox = params.mediaBox ?? {
    x: 0,
    y: 0,
    width: params.width ?? 595,
    height: params.height ?? 842,
  };
  const cropBox = params.cropBox ?? mediaBox;
  return {
    id: params.id,
    pageNumber: params.pageNumber,
    mediaBox,
    cropBox,
    rotation: 0,
    hasTextLayer: false,
    isScannedCandidate: false,
    textBlocks: [],
    images: [],
    annotations: [],
    formFields: [],
    links: [],
    redactionMarks: [],
    contentRevision: 0,
  };
}

export function createDocumentModel(params: {
  docId: string;
  filename: string;
  workingBytes: Uint8Array;
  pages?: readonly PageModel[];
  isEncrypted?: boolean;
  permissions?: Partial<DocumentPermissions>;
  metadata?: Partial<DocumentMetadata>;
}): PdfDocumentModel {
  const bytesCopy = params.workingBytes.slice();
  return {
    docId: params.docId,
    filename: params.filename,
    originalByteLength: bytesCopy.byteLength,
    workingBytes: bytesCopy,
    revision: 0,
    isEncrypted: params.isEncrypted ?? false,
    permissions: { ...DEFAULT_PERMISSIONS, ...params.permissions },
    pages: params.pages ?? [],
    bookmarks: [],
    namedDestinations: {},
    metadata: { ...EMPTY_METADATA, ...params.metadata },
    dirtyPageIds: new Set<string>(),
  };
}

/**
 * Updates a single page via structural sharing (untouched page references remain identical).
 */
export function withUpdatedPage(
  doc: PdfDocumentModel,
  pageId: string,
  updater: (page: PageModel) => PageModel,
  nextWorkingBytes?: Uint8Array
): PdfDocumentModel {
  let changed = false;
  const nextPages = doc.pages.map((page) => {
    if (page.id !== pageId) return page;
    const updated = updater(page);
    if (updated !== page) {
      changed = true;
    }
    return updated;
  });

  if (!changed && !nextWorkingBytes) {
    return doc;
  }

  const nextDirty = new Set(doc.dirtyPageIds);
  if (changed) {
    nextDirty.add(pageId);
  }

  return {
    ...doc,
    workingBytes: nextWorkingBytes ?? doc.workingBytes,
    revision: doc.revision + 1,
    pages: nextPages,
    dirtyPageIds: nextDirty,
  };
}
