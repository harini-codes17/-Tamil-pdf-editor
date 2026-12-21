import { CommandHistory } from '@chuvadi/commands';
import {
  DEFAULT_PERMISSIONS,
  createDocumentModel,
  createEmptyPageModel,
  type BookmarkNode,
  type CanvasBackground,
  type DocumentPermissions,
  type LinkModel,
  type PageModel,
  type PdfDocumentModel,
  type Rect,
  type ViewMode,
  type WorkspaceTabModel,
  type ZoomMode,
} from '@chuvadi/document-model';
import {
  extractBoxRect,
  extractPageGeometry,
  extractPdfjsMetadata,
  extractPdfjsOutlines,
  openPdfjsDocument,
  openWithQpdfRepairFallback,
  qpdfRepair,
} from '@chuvadi/pdf-engine-adapters';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { PageBitmapCache } from './cache';
import type {
  DocumentSearchIndex,
  OpenPdfSessionOptions,
  OpenPdfSessionResult,
  ViewerTabSession,
} from './types';

export class PasswordRequiredError extends Error {
  constructor(filename: string) {
    super(`Password required to open "${filename}"`);
    this.name = 'PasswordRequiredError';
  }
}

export class PasswordCancelledError extends Error {
  constructor(filename: string) {
    super(`Password entry cancelled for "${filename}"`);
    this.name = 'PasswordCancelledError';
  }
}

function isPasswordError(err: unknown): { isPassword: boolean; incorrect: boolean } {
  if (!err || typeof err !== 'object') {
    return { isPassword: false, incorrect: false };
  }
  const e = err as { name?: string; code?: number; message?: string };
  if (e.name === 'PasswordException') {
    return { isPassword: true, incorrect: e.code === 2 };
  }
  const msg = (e.message ?? '').toLowerCase();
  if (msg.includes('password')) {
    return { isPassword: true, incorrect: msg.includes('incorrect') };
  }
  return { isPassword: false, incorrect: false };
}

async function resolveDestToPageId(
  pdfjsDoc: PDFDocumentProxy,
  dest: unknown,
  pageIds: readonly string[]
): Promise<{ pageId: string | null; top?: number }> {
  let resolved: unknown = dest;
  if (typeof dest === 'string') {
    resolved = await pdfjsDoc.getDestination(dest).catch(() => null);
  }
  if (!Array.isArray(resolved) || resolved.length === 0 || !resolved[0]) {
    return { pageId: null };
  }
  const idx = await pdfjsDoc.getPageIndex(resolved[0] as never).catch(() => -1);
  if (idx < 0 || idx >= pageIds.length) {
    return { pageId: null };
  }
  let top: number | undefined;
  if (typeof resolved[3] === 'number' && Number.isFinite(resolved[3])) {
    top = resolved[3];
  } else if (typeof resolved[2] === 'number' && Number.isFinite(resolved[2])) {
    top = resolved[2];
  }
  return { pageId: pageIds[idx], top };
}

async function extractNamedDestinations(
  pdfjsDoc: PDFDocumentProxy,
  pageIds: readonly string[]
): Promise<Record<string, { pageId: string; top?: number }>> {
  const raw = (await pdfjsDoc.getDestinations().catch(() => null)) as Record<
    string,
    unknown[]
  > | null;
  if (!raw) return {};
  const result: Record<string, { pageId: string; top?: number }> = {};
  for (const [name, destArr] of Object.entries(raw)) {
    const resolved = await resolveDestToPageId(pdfjsDoc, destArr, pageIds);
    if (resolved.pageId) {
      result[name] = { pageId: resolved.pageId, top: resolved.top };
    }
  }
  return result;
}

function mapPdfjsPermissions(raw: number[] | null): DocumentPermissions {
  if (!raw || raw.length === 0) return { ...DEFAULT_PERMISSIONS };
  const set = new Set(raw);
  // PDF permission flags in pdfjs PermissionFlag enum: PRINT=0x04, MODIFY_CONTENTS=0x08, COPY=0x10, MODIFY_ANNOTATIONS=0x20, FILL_INTERACTIVE_FORMS=0x100
  return {
    print: set.has(0x04) || set.has(0x800),
    modify: set.has(0x08),
    copy: set.has(0x10),
    annotate: set.has(0x20),
    fillForms: set.has(0x100),
  };
}

function rectFromAnnotation(rawRect: number[] | undefined): Rect {
  return extractBoxRect(rawRect, { x: 0, y: 0, width: 0, height: 0 });
}

export async function openPdfSession(
  bytes: Uint8Array,
  options: OpenPdfSessionOptions = {}
): Promise<OpenPdfSessionResult> {
  const filename = options.filename ?? 'document.pdf';
  const docId =
    options.docId ??
    `doc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const diagnostics: string[] = [];

  if (options.signal?.aborted) {
    throw new Error('Open PDF session aborted');
  }

  let workingBytes: Uint8Array = bytes.slice();
  let passwordUsed = options.initialPassword;
  let isEncrypted = false;
  let repairedOnOpen = false;
  let pdfjsDoc: PDFDocumentProxy | null = null;

  options.onProgress?.({ ratio: 0.05, stage: 'opening' });

  // Attempt open with password retry loop
  let attempt = 0;
  while (!pdfjsDoc) {
    if (options.signal?.aborted) {
      throw new Error('Open PDF session aborted');
    }
    try {
      pdfjsDoc = await openPdfjsDocument(workingBytes, {
        password: passwordUsed,
        workerSrc: options.workerSrc,
        standardFontDataUrl: options.standardFontDataUrl,
        disableWorker: options.disableWorker,
      });
    } catch (err) {
      const pw = isPasswordError(err);
      if (pw.isPassword) {
        isEncrypted = true;
        if (!options.passwordProvider) {
          throw new PasswordRequiredError(filename);
        }
        attempt += 1;
        const provided = await options.passwordProvider({
          filename,
          reason: pw.incorrect ? 'incorrect_password' : 'need_password',
          attempt,
        });
        if (provided === null || provided === undefined) {
          throw new PasswordCancelledError(filename);
        }
        passwordUsed = provided;
        continue;
      }

      // Non-password parse failure: attempt QPDF structural/xref repair
      diagnostics.push(`pdfjs open error: ${err instanceof Error ? err.message : String(err)}`);
      const repaired = await qpdfRepair(workingBytes, passwordUsed);
      workingBytes = repaired.bytes;
      repairedOnOpen = true;
      if (repaired.stderr) diagnostics.push(repaired.stderr);

      pdfjsDoc = await openPdfjsDocument(workingBytes, {
        password: passwordUsed,
        workerSrc: options.workerSrc,
        standardFontDataUrl: options.standardFontDataUrl,
        disableWorker: options.disableWorker,
      });
    }
  }

  try {
    // Structural xref check via QPDF repair fallback (catches damaged startxref even if pdfjs recovers)
    if (!repairedOnOpen) {
      const repairCheck = await openWithQpdfRepairFallback(workingBytes, passwordUsed);
      if (repairCheck.repairedOnOpen) {
        workingBytes = repairCheck.bytes;
        repairedOnOpen = true;
        diagnostics.push(...repairCheck.diagnostics);
        await pdfjsDoc.destroy();
        pdfjsDoc = await openPdfjsDocument(workingBytes, {
          password: passwordUsed,
          workerSrc: options.workerSrc,
          standardFontDataUrl: options.standardFontDataUrl,
          disableWorker: options.disableWorker,
        });
      }
    }

    const pageCount = pdfjsDoc.numPages;
    const pageIds = Array.from({ length: pageCount }, (_, i) => `${docId}_p_${i + 1}`);
    const [metadata, bookmarks, namedDestinations, rawPermissions] = await Promise.all([
      extractPdfjsMetadata(pdfjsDoc),
      extractPdfjsOutlines(pdfjsDoc, pageIds),
      extractNamedDestinations(pdfjsDoc, pageIds),
      pdfjsDoc.getPermissions().catch(() => null),
    ]);

    const pages: PageModel[] = [];
    for (let i = 1; i <= pageCount; i++) {
      if (options.signal?.aborted) {
        throw new Error('Open PDF session aborted');
      }
      const page = await pdfjsDoc.getPage(i);
      const geom = extractPageGeometry(page);
      const rawAnnots = (await page.getAnnotations().catch(() => [])) as Array<
        Record<string, unknown>
      >;

      const links: LinkModel[] = [];
      let linkIdx = 0;
      for (const annot of rawAnnots) {
        if (annot.subtype === 'Link') {
          linkIdx += 1;
          const rect = rectFromAnnotation(annot.rect as number[] | undefined);
          if (typeof annot.url === 'string' && annot.url.length > 0) {
            links.push({
              id: `${pageIds[i - 1]}_lnk_${linkIdx}`,
              pageId: pageIds[i - 1],
              rect,
              kind: 'uri',
              uri: annot.url,
            });
          } else if (annot.dest !== undefined && annot.dest !== null) {
            const target = await resolveDestToPageId(pdfjsDoc, annot.dest, pageIds);
            links.push({
              id: `${pageIds[i - 1]}_lnk_${linkIdx}`,
              pageId: pageIds[i - 1],
              rect,
              kind: 'goto',
              targetPageId: target.pageId,
              targetDestName: typeof annot.dest === 'string' ? annot.dest : undefined,
              top: target.top,
            });
          }
        }
      }

      // Lightweight text presence probe only on smaller docs or first pages; defer full extraction
      let hasTextLayer = false;
      if (pageCount <= 40 || i <= 5) {
        const tc = await page.getTextContent().catch(() => ({ items: [] }));
        hasTextLayer = tc.items.some((item) => 'str' in item && item.str.trim().length > 0);
      }

      const empty = createEmptyPageModel({
        id: pageIds[i - 1],
        pageNumber: i,
        mediaBox: geom.mediaBox,
        cropBox: geom.cropBox,
      });

      pages.push({
        ...empty,
        rotation: geom.rotation,
        hasTextLayer,
        links,
      });

      page.cleanup();

      if (i % 10 === 0 || i === pageCount) {
        options.onProgress?.({
          ratio: 0.1 + 0.9 * (i / Math.max(1, pageCount)),
          stage: 'loading_pages',
          currentPage: i,
          totalPages: pageCount,
        });
      }
    }

    const baseDoc = createDocumentModel({
      docId,
      filename,
      workingBytes,
      pages,
      isEncrypted: isEncrypted || Boolean(passwordUsed),
      permissions: mapPdfjsPermissions(rawPermissions),
      metadata,
    });

    const document: PdfDocumentModel = {
      ...baseDoc,
      originalByteLength: bytes.byteLength,
      bookmarks,
      namedDestinations,
    };

    return {
      document,
      repairedOnOpen,
      diagnostics,
      passwordUsed,
    };
  } finally {
    await pdfjsDoc?.destroy();
  }
}

export interface OpenTabOptions {
  readonly tabId?: string;
  readonly viewMode?: ViewMode;
  readonly zoomMode?: ZoomMode;
  readonly zoomScale?: number;
  readonly canvasBackground?: CanvasBackground;
  readonly repairedOnOpen?: boolean;
  readonly activeToolId?: string;
}

export type TabManagerListener = (
  sessions: readonly ViewerTabSession[],
  activeTabId: string | null
) => void;

export class WorkspaceTabManager {
  private readonly sessions = new Map<string, ViewerTabSession>();
  private readonly order: string[] = [];
  private activeTabId: string | null = null;
  private readonly listeners = new Set<TabManagerListener>();
  private tabCounter = 0;

  openTab(doc: PdfDocumentModel, options: OpenTabOptions = {}): ViewerTabSession {
    this.tabCounter += 1;
    const tabId = options.tabId ?? `tab_${Date.now().toString(36)}_${this.tabCounter}`;
    const history = new CommandHistory(doc);
    const bitmapCache = new PageBitmapCache();

    const tab: WorkspaceTabModel = {
      tabId,
      docId: doc.docId,
      filename: doc.filename,
      activePageIndex: 0,
      viewMode: options.viewMode ?? 'continuous',
      zoomMode: options.zoomMode ?? 'fit-width',
      zoomScale: options.zoomScale ?? 1,
      canvasBackground: options.canvasBackground ?? 'plain',
      scrollTop: 0,
      scrollLeft: 0,
      dirty: false,
      repairedOnOpen: options.repairedOnOpen ?? false,
      activeToolId: options.activeToolId,
    };

    const session: ViewerTabSession = {
      tab,
      history,
      bitmapCache,
      searchIndex: null,
    };

    this.sessions.set(tabId, session);
    if (!this.order.includes(tabId)) {
      this.order.push(tabId);
    }
    this.activeTabId = tabId;
    this.emit();
    return session;
  }

  closeTab(tabId: string): boolean {
    const existing = this.sessions.get(tabId);
    if (!existing) return false;
    existing.bitmapCache.clear();
    this.sessions.delete(tabId);
    const idx = this.order.indexOf(tabId);
    if (idx >= 0) {
      this.order.splice(idx, 1);
    }
    if (this.activeTabId === tabId) {
      this.activeTabId =
        this.order.length > 0
          ? this.order[Math.max(0, Math.min(this.order.length - 1, idx))]
          : null;
    }
    this.emit();
    return true;
  }

  setActiveTab(tabId: string): ViewerTabSession | null {
    const session = this.sessions.get(tabId);
    if (!session) return null;
    this.activeTabId = tabId;
    this.emit();
    return session;
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  getActiveSession(): ViewerTabSession | null {
    return this.activeTabId ? this.sessions.get(this.activeTabId) ?? null : null;
  }

  getTabSession(tabId: string): ViewerTabSession | null {
    return this.sessions.get(tabId) ?? null;
  }

  listSessions(): ViewerTabSession[] {
    return this.order
      .map((id) => this.sessions.get(id))
      .filter((s): s is ViewerTabSession => Boolean(s));
  }

  updateTabState(
    tabId: string,
    patch: Partial<
      Pick<
        WorkspaceTabModel,
        | 'activePageIndex'
        | 'viewMode'
        | 'zoomMode'
        | 'zoomScale'
        | 'canvasBackground'
        | 'scrollTop'
        | 'scrollLeft'
        | 'dirty'
        | 'activeToolId'
        | 'filename'
      >
    >
  ): ViewerTabSession | null {
    const current = this.sessions.get(tabId);
    if (!current) return null;
    const updated: ViewerTabSession = {
      ...current,
      tab: {
        ...current.tab,
        ...patch,
      },
    };
    this.sessions.set(tabId, updated);
    this.emit();
    return updated;
  }

  setTabSearchIndex(tabId: string, searchIndex: DocumentSearchIndex | null): void {
    const current = this.sessions.get(tabId);
    if (!current) return;
    this.sessions.set(tabId, { ...current, searchIndex });
    this.emit();
  }

  replaceTabDocument(tabId: string, nextDoc: PdfDocumentModel, resetHistory = false): void {
    const current = this.sessions.get(tabId);
    if (!current) return;
    if (resetHistory) {
      current.history.reset(nextDoc);
    }
    current.bitmapCache.clear();
    const clampedPage = Math.max(
      0,
      Math.min(nextDoc.pages.length - 1, current.tab.activePageIndex)
    );
    this.sessions.set(tabId, {
      ...current,
      searchIndex: null,
      tab: {
        ...current.tab,
        docId: nextDoc.docId,
        filename: nextDoc.filename,
        activePageIndex: clampedPage,
        dirty: current.history.getState().isDirty,
      },
    });
    this.emit();
  }

  subscribe(listener: TabManagerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  clearAll(): void {
    for (const s of this.sessions.values()) {
      s.bitmapCache.clear();
    }
    this.sessions.clear();
    this.order.length = 0;
    this.activeTabId = null;
    this.emit();
  }

  private emit(): void {
    const snapshot = this.listSessions();
    for (const cb of this.listeners) {
      cb(snapshot, this.activeTabId);
    }
  }
}

export function createSimpleBookmarkFromPage(
  pageId: string,
  title: string
): BookmarkNode {
  return {
    id: `bm_${Date.now().toString(36)}`,
    title,
    targetPageId: pageId,
    children: [],
  };
}
