import { createPdfCoordinateTransform, type PageModel, type ViewMode } from '@chuvadi/document-model';
import {
  ZOOM_PRESETS,
  type ThumbnailLayoutItem,
  type ThumbnailVirtualizationResult,
  type ViewportSize,
  type ViewportVirtualizationResult,
  type VirtualPageLayout,
  type ZoomState,
} from './types';

export const DEFAULT_PAGE_GAP_PX = 20;
export const DEFAULT_OVERSCAN_PAGES = 2;
export const DEFAULT_THUMBNAIL_DPI_SCALE = 0.25;

export function clampZoomScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(4, Math.max(0.25, scale));
}

export function stepZoomPreset(currentScale: number, direction: 'in' | 'out'): number {
  const clamped = clampZoomScale(currentScale);
  if (direction === 'in') {
    for (const preset of ZOOM_PRESETS) {
      if (preset > clamped + 0.001) return preset;
    }
    return ZOOM_PRESETS[ZOOM_PRESETS.length - 1];
  }
  for (let i = ZOOM_PRESETS.length - 1; i >= 0; i--) {
    if (ZOOM_PRESETS[i] < clamped - 0.001) return ZOOM_PRESETS[i];
  }
  return ZOOM_PRESETS[0];
}

export function resolvePageScale(
  page: PageModel,
  containerSize: ViewportSize,
  zoomState: ZoomState,
  paddingPx = 32
): number {
  const baseTransform = createPdfCoordinateTransform(page.mediaBox, page.cropBox, page.rotation, 1);
  const pageWidthPt = Math.max(1, baseTransform.viewportWidth);
  const pageHeightPt = Math.max(1, baseTransform.viewportHeight);

  const availW = Math.max(120, containerSize.width - paddingPx);
  const availH = Math.max(120, containerSize.height - paddingPx);

  switch (zoomState.mode) {
    case 'fit-width':
      return clampZoomScale(availW / pageWidthPt);
    case 'fit-page':
      return clampZoomScale(Math.min(availW / pageWidthPt, availH / pageHeightPt));
    case 'actual-size':
      return 1;
    case 'custom':
    default:
      return clampZoomScale(zoomState.customScale);
  }
}

export interface ViewportVirtualizer {
  readonly mode: ViewMode;
  readonly totalHeight: number;
  readonly totalWidth: number;
  readonly resolvedScale: number;
  readonly allPageLayouts: readonly VirtualPageLayout[];
  getLayout(scrollTop: number, activePageIndex?: number, overscan?: number): ViewportVirtualizationResult;
  getPageScrollTop(pageIndex: number): number;
}

function findFirstIndexAtOrAfter(
  layouts: readonly VirtualPageLayout[],
  targetBottom: number
): number {
  let lo = 0;
  let hi = layouts.length - 1;
  let ans = layouts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = layouts[mid];
    if (item.top + item.height >= targetBottom) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return Math.max(0, ans);
}

function findLastIndexBefore(
  layouts: readonly VirtualPageLayout[],
  targetTop: number
): number {
  let lo = 0;
  let hi = layouts.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = layouts[mid];
    if (item.top <= targetTop) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(0, ans);
}

export function createViewportVirtualizer(
  pages: readonly PageModel[],
  containerSizeOrHeight: number | ViewportSize,
  zoomState: ZoomState = { mode: 'fit-width', customScale: 1 },
  mode: ViewMode = 'continuous',
  gapPx: number = DEFAULT_PAGE_GAP_PX
): ViewportVirtualizer {
  const containerSize: ViewportSize =
    typeof containerSizeOrHeight === 'number'
      ? { width: 960, height: Math.max(100, containerSizeOrHeight) }
      : {
          width: Math.max(100, containerSizeOrHeight.width),
          height: Math.max(100, containerSizeOrHeight.height),
        };

  if (pages.length === 0) {
    return {
      mode,
      totalHeight: 0,
      totalWidth: containerSize.width,
      resolvedScale: clampZoomScale(zoomState.customScale),
      allPageLayouts: [],
      getLayout: () => ({
        mode,
        totalHeight: 0,
        totalWidth: containerSize.width,
        resolvedScale: clampZoomScale(zoomState.customScale),
        activePageIndex: 0,
        visibleStartIndex: 0,
        visibleEndIndex: -1,
        renderStartIndex: 0,
        renderEndIndex: -1,
        visiblePages: [],
        allPageLayouts: [],
      }),
      getPageScrollTop: () => 0,
    };
  }

  const primaryScale = resolvePageScale(pages[0], containerSize, zoomState);
  const allPageLayouts: VirtualPageLayout[] = [];
  let cursorY = gapPx;
  let maxWidth = 0;

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const scale =
      zoomState.mode === 'fit-width' || zoomState.mode === 'fit-page'
        ? resolvePageScale(page, containerSize, zoomState)
        : primaryScale;
    const tx = createPdfCoordinateTransform(page.mediaBox, page.cropBox, page.rotation, scale);
    const width = Math.max(1, Math.round(tx.viewportWidth));
    const height = Math.max(1, Math.round(tx.viewportHeight));
    if (width > maxWidth) maxWidth = width;
    allPageLayouts.push({
      pageIndex: i,
      pageId: page.id,
      pageNumber: page.pageNumber,
      scale,
      top: mode === 'continuous' ? cursorY : gapPx,
      left: Math.max(0, Math.floor((containerSize.width - width) / 2)),
      width,
      height,
    });
    if (mode === 'continuous') {
      cursorY += height + gapPx;
    }
  }

  const totalWidth = Math.max(containerSize.width, maxWidth + gapPx * 2);
  const totalHeight =
    mode === 'continuous'
      ? cursorY
      : (allPageLayouts[0]?.height ?? 0) + gapPx * 2;

  const getLayout = (
    scrollTop: number,
    activePageIndex = 0,
    overscan = DEFAULT_OVERSCAN_PAGES
  ): ViewportVirtualizationResult => {
    const clampedActive = Math.max(0, Math.min(pages.length - 1, activePageIndex));
    const boundedOverscan = Math.max(0, Math.min(4, Math.floor(overscan)));

    if (mode === 'single') {
      const activeLayout = allPageLayouts[clampedActive];
      return {
        mode,
        totalHeight: activeLayout.height + gapPx * 2,
        totalWidth,
        resolvedScale: activeLayout.scale,
        activePageIndex: clampedActive,
        visibleStartIndex: clampedActive,
        visibleEndIndex: clampedActive,
        renderStartIndex: clampedActive,
        renderEndIndex: clampedActive,
        visiblePages: [activeLayout],
        allPageLayouts,
      };
    }

    const clampedScrollTop = Math.max(0, scrollTop);
    const viewBottom = clampedScrollTop + containerSize.height;

    const visibleStartIndex = findFirstIndexAtOrAfter(allPageLayouts, clampedScrollTop);
    const visibleEndIndex = Math.max(
      visibleStartIndex,
      findLastIndexBefore(allPageLayouts, viewBottom)
    );

    const renderStartIndex = Math.max(0, visibleStartIndex - boundedOverscan);
    const renderEndIndex = Math.min(pages.length - 1, visibleEndIndex + boundedOverscan);

    // Determine active page as the one covering the vertical midpoint of the viewport
    const midY = clampedScrollTop + containerSize.height * 0.35;
    let derivedActive = visibleStartIndex;
    for (let i = visibleStartIndex; i <= visibleEndIndex; i++) {
      const layout = allPageLayouts[i];
      if (layout.top <= midY && layout.top + layout.height >= midY) {
        derivedActive = i;
        break;
      }
      if (layout.top <= midY) {
        derivedActive = i;
      }
    }

    return {
      mode,
      totalHeight,
      totalWidth,
      resolvedScale: primaryScale,
      activePageIndex: derivedActive,
      visibleStartIndex,
      visibleEndIndex,
      renderStartIndex,
      renderEndIndex,
      visiblePages: allPageLayouts.slice(renderStartIndex, renderEndIndex + 1),
      allPageLayouts,
    };
  };

  const getPageScrollTop = (pageIndex: number): number => {
    const idx = Math.max(0, Math.min(allPageLayouts.length - 1, pageIndex));
    if (mode === 'single') return 0;
    return Math.max(0, allPageLayouts[idx].top - gapPx);
  };

  return {
    mode,
    totalHeight,
    totalWidth,
    resolvedScale: primaryScale,
    allPageLayouts,
    getLayout,
    getPageScrollTop,
  };
}

export function createThumbnailVirtualizer(
  pages: readonly PageModel[],
  containerHeight: number,
  scrollTop: number,
  options: {
    readonly itemHeightPx?: number;
    readonly gapPx?: number;
    readonly overscan?: number;
    readonly dpiScale?: number;
  } = {}
): ThumbnailVirtualizationResult {
  const itemHeightPx = options.itemHeightPx ?? 148;
  const gapPx = options.gapPx ?? 10;
  const overscan = options.overscan ?? 3;
  const dpiScale = options.dpiScale ?? DEFAULT_THUMBNAIL_DPI_SCALE;

  if (pages.length === 0) {
    return { totalHeight: 0, startIndex: 0, endIndex: -1, items: [] };
  }

  const stride = itemHeightPx + gapPx;
  const totalHeight = pages.length * stride + gapPx;
  const clampedScroll = Math.max(0, scrollTop);
  const visibleStart = Math.max(0, Math.floor(clampedScroll / stride));
  const visibleEnd = Math.min(
    pages.length - 1,
    Math.ceil((clampedScroll + Math.max(100, containerHeight)) / stride)
  );
  const startIndex = Math.max(0, visibleStart - overscan);
  const endIndex = Math.min(pages.length - 1, visibleEnd + overscan);

  const items: ThumbnailLayoutItem[] = [];
  for (let i = startIndex; i <= endIndex; i++) {
    const page = pages[i];
    const tx = createPdfCoordinateTransform(page.mediaBox, page.cropBox, page.rotation, dpiScale);
    items.push({
      pageIndex: i,
      pageId: page.id,
      pageNumber: page.pageNumber,
      top: gapPx + i * stride,
      width: Math.max(1, Math.round(tx.viewportWidth)),
      height: Math.max(1, Math.round(tx.viewportHeight)),
      dpiScale,
    });
  }

  return { totalHeight, startIndex, endIndex, items };
}
