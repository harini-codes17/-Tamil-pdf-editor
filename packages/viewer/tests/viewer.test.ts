import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandHistory } from '@chuvadi/commands';
import { createDocumentModel, createEmptyPageModel, type AnnotationModel } from '@chuvadi/document-model';
import { createPdfLibDocument, qpdfCheck } from '@chuvadi/pdf-engine-adapters';
import { PDFName, PDFString } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  BookmarkService,
  PageBitmapCache,
  PasswordCancelledError,
  PasswordRequiredError,
  SearchIndexCancelledError,
  WorkspaceTabManager,
  ZOOM_PRESETS,
  buildBitmapCacheKey,
  buildCommentsSummaryViewModel,
  buildSearchIndex,
  createBookmarkCommand,
  createThumbnailVirtualizer,
  createViewportVirtualizer,
  deleteBookmarkCommand,
  openPdfSession,
  remapBookmarksForPageIds,
  reorderBookmarkCommand,
  resolveLinkAction,
  searchDocumentIndex,
  stepZoomPreset,
  updateBookmarkCommand,
} from '../src/index';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, '../../test-fixtures/generated');

async function loadFixture(name: string): Promise<Uint8Array> {
  const buf = await readFile(path.join(fixturesDir, name));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

describe('@chuvadi/viewer', () => {
  it('virtualizes 520 pages with bounded visible ± 2 window, zoom modes, and 0.25x thumbnails', async () => {
    const bytes = await loadFixture('large-520p.pdf');
    const opened = await openPdfSession(bytes, { filename: 'large-520p.pdf' });

    expect(opened.repairedOnOpen).toBe(false);
    expect(opened.document.pages).toHaveLength(520);
    expect(opened.document.bookmarks.length).toBeGreaterThanOrEqual(4);

    // Continuous mode with fit-width
    const vCont = createViewportVirtualizer(
      opened.document.pages,
      { width: 1000, height: 900 },
      { mode: 'fit-width', customScale: 1 },
      'continuous',
      20
    );
    expect(vCont.totalHeight).toBeGreaterThan(400_000);
    expect(ZOOM_PRESETS).toContain(1);
    expect(stepZoomPreset(1, 'in')).toBe(1.25);
    expect(stepZoomPreset(1, 'out')).toBe(0.75);

    const topWindow = vCont.getLayout(0);
    expect(topWindow.visiblePages.length).toBeLessThanOrEqual(6);
    expect(topWindow.renderStartIndex).toBe(0);

    const midScroll = vCont.getPageScrollTop(259);
    const midWindow = vCont.getLayout(midScroll);
    expect(midWindow.activePageIndex).toBeGreaterThanOrEqual(258);
    expect(midWindow.activePageIndex).toBeLessThanOrEqual(260);
    const visibleSpan = midWindow.visibleEndIndex - midWindow.visibleStartIndex + 1;
    expect(midWindow.visiblePages.length).toBeLessThanOrEqual(visibleSpan + 4);

    const endScroll = vCont.getPageScrollTop(519);
    const endWindow = vCont.getLayout(endScroll);
    expect(endWindow.renderEndIndex).toBe(519);
    expect(endWindow.visiblePages.length).toBeLessThanOrEqual(visibleSpan + 4);

    // Single-page mode + fit-page & actual-size
    const vSingle = createViewportVirtualizer(
      opened.document.pages,
      { width: 1000, height: 900 },
      { mode: 'fit-page', customScale: 1 },
      'single',
      20
    );
    const singleLayout = vSingle.getLayout(0, 249);
    expect(singleLayout.visiblePages).toHaveLength(1);
    expect(singleLayout.visiblePages[0].pageNumber).toBe(250);

    const vActual = createViewportVirtualizer(
      opened.document.pages,
      900,
      { mode: 'actual-size', customScale: 2 },
      'continuous',
      16
    );
    expect(vActual.resolvedScale).toBe(1);

    // Virtualized 0.25x thumbnails
    const thumbs = createThumbnailVirtualizer(opened.document.pages, 600, 12000);
    expect(thumbs.items.length).toBeLessThanOrEqual(12);
    expect(thumbs.items[0].dpiScale).toBe(0.25);
  });

  it('computes accurate layout dimensions for mixed rotations and non-zero CropBox origins', async () => {
    const bytes = await loadFixture('mixed-rotated.pdf');
    const opened = await openPdfSession(bytes, { filename: 'mixed-rotated.pdf' });
    const pages = opened.document.pages;
    expect(pages).toHaveLength(4);

    // Page 1 has non-zero CropBox [20, 30, 595, 842] and rotation 0
    expect(pages[0].cropBox).toEqual({ x: 20, y: 30, width: 595, height: 842 });
    expect(pages[0].rotation).toBe(0);

    // Page 2 has rotation 90 and cropBox 588x756 -> swapped viewport width > height
    expect(pages[1].rotation).toBe(90);
    const virt = createViewportVirtualizer(
      pages,
      { width: 1200, height: 900 },
      { mode: 'actual-size', customScale: 1 },
      'continuous',
      16
    );
    expect(virt.allPageLayouts[0].width).toBe(595);
    expect(virt.allPageLayouts[0].height).toBe(842);
    expect(virt.allPageLayouts[1].width).toBe(756);
    expect(virt.allPageLayouts[1].height).toBe(588);
    // Page 4 is 792x612 rotated 270 -> viewport 612x792
    expect(virt.allPageLayouts[3].width).toBe(612);
    expect(virt.allPageLayouts[3].height).toBe(792);
  });

  it('enforces bounded LRU PageBitmapCache limits (max 24 canvases / 256 MB)', () => {
    let evictedCount = 0;
    const cache = new PageBitmapCache({
      maxEntries: 24,
      maxBytes: 256 * 1024 * 1024,
      onEvict: () => {
        evictedCount += 1;
      },
    });

    for (let i = 1; i <= 30; i++) {
      cache.set({
        key: buildBitmapCacheKey(`p_${i}`, 1, 0),
        pageId: `p_${i}`,
        pageNumber: i,
        scale: 1,
        revision: 0,
        width: 800,
        height: 1000,
        bitmap: { id: i },
      });
    }

    const stats = cache.getStats();
    expect(stats.entries).toBe(24);
    expect(stats.evictions).toBe(6);
    expect(evictedCount).toBe(6);
    expect(cache.has(buildBitmapCacheKey('p_1', 1, 0))).toBe(false);
    expect(cache.has(buildBitmapCacheKey('p_30', 1, 0))).toBe(true);

    // Byte-cap eviction test (small 10 KB cap)
    const byteCapped = new PageBitmapCache({ maxEntries: 24, maxBytes: 10_000 });
    for (let i = 1; i <= 5; i++) {
      byteCapped.set({
        key: `k_${i}`,
        pageId: `p_${i}`,
        pageNumber: i,
        scale: 1,
        revision: 0,
        width: 50,
        height: 20, // 50*20*4 = 4000 bytes
        bitmap: null,
      });
    }
    expect(byteCapped.getStats().byteLength).toBeLessThanOrEqual(10_000);
    expect(byteCapped.getStats().entries).toBe(2);
  });

  it('builds a cancellable full-text search index and navigates matches', async () => {
    const bytes = await loadFixture('tamil-unicode.pdf');
    const opened = await openPdfSession(bytes, { filename: 'tamil-unicode.pdf' });

    const progressEvents: number[] = [];
    const index = await buildSearchIndex(opened.document, {
      onProgress: (p) => progressEvents.push(p.ratio),
    });
    expect(progressEvents.length).toBeGreaterThan(0);
    expect(index.pages).toHaveLength(1);

    const matches = searchDocumentIndex(index, 'தமிழ்');
    expect(matches.length).toBeGreaterThan(0);
    expect(matches[0].pageNumber).toBe(1);

    // Cancellation support
    const ac = new AbortController();
    ac.abort();
    await expect(
      buildSearchIndex(opened.document, { signal: ac.signal })
    ).rejects.toBeInstanceOf(SearchIndexCancelledError);
  });

  it('opens AES-256 encrypted PDFs via passwordProvider callback and rejects without/cancelled', async () => {
    const encryptedBytes = await loadFixture('encrypted-aes256.pdf');

    await expect(
      openPdfSession(encryptedBytes, { filename: 'encrypted-aes256.pdf' })
    ).rejects.toBeInstanceOf(PasswordRequiredError);

    await expect(
      openPdfSession(encryptedBytes, {
        filename: 'encrypted-aes256.pdf',
        passwordProvider: () => null,
      })
    ).rejects.toBeInstanceOf(PasswordCancelledError);

    let attempts = 0;
    const opened = await openPdfSession(encryptedBytes, {
      filename: 'encrypted-aes256.pdf',
      passwordProvider: (ctx) => {
        attempts += 1;
        return ctx.attempt === 1 ? 'wrong-password' : 'chuvadi-user';
      },
    });
    expect(attempts).toBe(2);
    expect(opened.document.isEncrypted).toBe(true);
    expect(opened.document.pages).toHaveLength(1);
    expect(opened.passwordUsed).toBe('chuvadi-user');
  });

  it('repairs damaged xref PDFs automatically on open via QPDF WASM', async () => {
    const damagedBytes = await loadFixture('damaged-xref.pdf');
    const opened = await openPdfSession(damagedBytes, { filename: 'damaged-xref.pdf' });

    expect(opened.repairedOnOpen).toBe(true);
    expect(opened.document.pages).toHaveLength(1);

    const check = await qpdfCheck(opened.document.workingBytes);
    expect(check.exitCode).toBe(0);

    const index = await buildSearchIndex(opened.document);
    expect(index.pages[0].text).toContain('Recovered Document Body');
  });

  it('supports hierarchical Bookmark CRUD, undo/redo, destination remap, and /Outlines PDF sync', async () => {
    const pdf = await createPdfLibDocument();
    pdf.addPage([595, 842]);
    pdf.addPage([595, 842]);
    const bytes = await pdf.save({ useObjectStreams: false });

    const opened = await openPdfSession(bytes, { filename: 'bookmarks.pdf' });
    const history = new CommandHistory(opened.document);
    const p1 = opened.document.pages[0].id;
    const p2 = opened.document.pages[1].id;

    await history.execute(
      createBookmarkCommand({ id: 'bm_1', title: 'Chapter 1', targetPageId: p1 })
    );
    await history.execute(
      createBookmarkCommand({
        id: 'bm_2',
        title: 'Section 1.1',
        targetPageId: p2,
        parentId: 'bm_1',
        syncPdfBytes: true,
      })
    );
    expect(history.getDocument().bookmarks).toHaveLength(1);
    expect(history.getDocument().bookmarks[0].children).toHaveLength(1);

    // Verify /Outlines synced into PDF bytes cleanly
    const check = await qpdfCheck(history.getDocument().workingBytes);
    expect(check.exitCode).toBe(0);
    const reopened = await openPdfSession(history.getDocument().workingBytes);
    expect(reopened.document.bookmarks).toHaveLength(1);
    expect(reopened.document.bookmarks[0].title).toBe('Chapter 1');
    expect(reopened.document.bookmarks[0].children[0].title).toBe('Section 1.1');

    await history.execute(
      updateBookmarkCommand('bm_2', { title: 'Section 1.1 Revised' })
    );
    expect(history.getDocument().bookmarks[0].children[0].title).toBe('Section 1.1 Revised');

    await history.execute(reorderBookmarkCommand('bm_2', null, 0));
    expect(history.getDocument().bookmarks).toHaveLength(2);
    expect(history.getDocument().bookmarks[0].id).toBe('bm_2');

    await history.execute(deleteBookmarkCommand('bm_1'));
    expect(history.getDocument().bookmarks).toHaveLength(1);

    await history.undo();
    expect(history.getDocument().bookmarks).toHaveLength(2);

    const remapped = remapBookmarksForPageIds(
      history.getDocument().bookmarks,
      new Set([p2]),
      new Map([[p1, p2]])
    );
    expect(BookmarkService.flattenBookmarks(remapped).every((x) => x.node.targetPageId === p2)).toBe(true);
  });

  it('extracts Links + namedDestinations, filters CommentsSummaryViewModel, and isolates WorkspaceTabManager tabs', async () => {
    const doc = await createPdfLibDocument();
    const page1 = doc.addPage([595, 842]);
    const page2 = doc.addPage([595, 842]);

    const uriAnnot = doc.context.register(
      doc.context.obj({
        Type: 'Annot',
        Subtype: 'Link',
        Rect: [50, 700, 200, 725],
        A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://chuvadi.example.org') },
      })
    );
    const gotoAnnot = doc.context.register(
      doc.context.obj({
        Type: 'Annot',
        Subtype: 'Link',
        Rect: [50, 660, 200, 685],
        Dest: [page2.ref, PDFName.of('XYZ'), 0, 800, null],
      })
    );
    page1.node.set(PDFName.of('Annots'), doc.context.obj([uriAnnot, gotoAnnot]));
    const bytes = await doc.save({ useObjectStreams: false });

    const opened = await openPdfSession(bytes, { filename: 'links.pdf' });
    expect(opened.document.pages[0].links).toHaveLength(2);

    const resolvedUri = resolveLinkAction(
      opened.document.pages[0].links[0],
      opened.document.pages,
      opened.document.namedDestinations
    );
    expect(resolvedUri).toMatchObject({ kind: 'uri', uri: 'https://chuvadi.example.org/', requiresConfirmation: true });

    const resolvedGoto = resolveLinkAction(
      opened.document.pages[0].links[1],
      opened.document.pages,
      opened.document.namedDestinations
    );
    expect(resolvedGoto).toMatchObject({ kind: 'goto', pageIndex: 1, pageId: opened.document.pages[1].id });

    // Unsafe javascript: scheme blocked
    expect(
      resolveLinkAction(
        { id: 'bad', pageId: opened.document.pages[0].id, rect: { x: 0, y: 0, width: 10, height: 10 }, kind: 'uri', uri: 'javascript:alert(1)' },
        opened.document.pages
      ).kind
    ).toBe('unresolved');

    // CommentsSummaryViewModel
    const ann1: AnnotationModel = {
      id: 'a1',
      pageId: opened.document.pages[0].id,
      subtype: 'Text',
      rect: { x: 10, y: 20, width: 24, height: 24 },
      color: '#0F766E',
      opacity: 1,
      strokeWidth: 1,
      contents: 'Check Tamil heading',
      author: 'Kavin',
      resolved: false,
      modifiedAt: '2026-01-10T10:00:00Z',
    };
    const ann2: AnnotationModel = {
      ...ann1,
      id: 'a2',
      pageId: opened.document.pages[1].id,
      contents: 'Approved footer',
      author: 'Meera',
      resolved: true,
      modifiedAt: '2026-01-11T10:00:00Z',
    };
    const docWithAnnots = {
      ...opened.document,
      pages: [
        { ...opened.document.pages[0], annotations: [ann1] },
        { ...opened.document.pages[1], annotations: [ann2] },
      ],
    };
    const summaryAll = buildCommentsSummaryViewModel(docWithAnnots);
    expect(summaryAll.totalCount).toBe(2);
    expect(summaryAll.openCount).toBe(1);
    expect(summaryAll.resolvedCount).toBe(1);

    const summaryOpen = buildCommentsSummaryViewModel(docWithAnnots, { status: 'open' });
    expect(summaryOpen.items).toHaveLength(1);
    expect(summaryOpen.items[0].jumpTarget.pageIndex).toBe(0);

    // Multi-tab isolation
    const tabMgr = new WorkspaceTabManager();
    const docA = createDocumentModel({ docId: 'doc_a', filename: 'a.pdf', workingBytes: bytes, pages: [createEmptyPageModel({ id: 'a_1', pageNumber: 1 })] });
    const docB = createDocumentModel({ docId: 'doc_b', filename: 'b.pdf', workingBytes: bytes, pages: [createEmptyPageModel({ id: 'b_1', pageNumber: 1 })] });
    const tabA = tabMgr.openTab(docA);
    const tabB = tabMgr.openTab(docB);
    expect(tabMgr.listSessions()).toHaveLength(2);
    expect(tabA.history).not.toBe(tabB.history);
    expect(tabA.bitmapCache).not.toBe(tabB.bitmapCache);
    tabA.bitmapCache.set({ key: 'k1', pageId: 'a_1', pageNumber: 1, scale: 1, revision: 0, width: 100, height: 100, bitmap: null });
    expect(tabB.bitmapCache.getStats().entries).toBe(0);
    tabMgr.closeTab(tabB.tab.tabId);
    expect(tabMgr.getActiveTabId()).toBe(tabA.tab.tabId);
  });
});
