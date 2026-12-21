import type { CachedPageBitmap, PageBitmapCacheStats } from './types';

export const DEFAULT_MAX_CACHED_CANVASES = 24;
export const DEFAULT_MAX_CACHE_BYTES = 256 * 1024 * 1024;

export interface PageBitmapCacheOptions {
  readonly maxEntries?: number;
  readonly maxBytes?: number;
  readonly onEvict?: (entry: CachedPageBitmap) => void;
}

export function buildBitmapCacheKey(pageId: string, scale: number, revision: number): string {
  return `${pageId}@${scale.toFixed(3)}@r${revision}`;
}

function disposeBitmapIfSupported(bitmap: unknown): void {
  if (!bitmap || typeof bitmap !== 'object') return;
  const candidate = bitmap as { close?: () => void; width?: number; height?: number };
  if (typeof candidate.close === 'function') {
    try {
      candidate.close();
    } catch {
      // ignore disposal failures
    }
  }
}

export class PageBitmapCache {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly onEvict?: (entry: CachedPageBitmap) => void;
  private readonly map = new Map<string, CachedPageBitmap>();
  private currentBytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(options: PageBitmapCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_CACHED_CANVASES);
    this.maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_MAX_CACHE_BYTES);
    this.onEvict = options.onEvict;
  }

  get(key: string): CachedPageBitmap | undefined {
    const existing = this.map.get(key);
    if (!existing) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, existing);
    return existing;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  set(entry: Omit<CachedPageBitmap, 'byteLength' | 'createdAt'> & { byteLength?: number }): CachedPageBitmap {
    const byteLength = Math.max(
      1,
      entry.byteLength ?? Math.max(1, entry.width) * Math.max(1, entry.height) * 4
    );

    const fullEntry: CachedPageBitmap = {
      ...entry,
      byteLength,
      createdAt: Date.now(),
    };

    const existing = this.map.get(fullEntry.key);
    if (existing) {
      this.currentBytes -= existing.byteLength;
      this.map.delete(fullEntry.key);
      if (existing.bitmap !== fullEntry.bitmap) {
        disposeBitmapIfSupported(existing.bitmap);
        this.onEvict?.(existing);
      }
    }

    // If a single entry alone exceeds maxBytes, clear everything else first and store only if <= maxBytes
    if (fullEntry.byteLength > this.maxBytes) {
      this.clear();
      return fullEntry;
    }

    this.map.set(fullEntry.key, fullEntry);
    this.currentBytes += fullEntry.byteLength;
    this.enforceLimits();
    return fullEntry;
  }

  invalidatePage(pageId: string): number {
    let removed = 0;
    for (const [key, entry] of Array.from(this.map.entries())) {
      if (entry.pageId === pageId) {
        this.map.delete(key);
        this.currentBytes -= entry.byteLength;
        disposeBitmapIfSupported(entry.bitmap);
        this.onEvict?.(entry);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    for (const entry of this.map.values()) {
      disposeBitmapIfSupported(entry.bitmap);
      this.onEvict?.(entry);
    }
    this.map.clear();
    this.currentBytes = 0;
  }

  getStats(): PageBitmapCacheStats {
    return {
      entries: this.map.size,
      maxEntries: this.maxEntries,
      byteLength: this.currentBytes,
      maxBytes: this.maxBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  private enforceLimits(): void {
    while (this.map.size > this.maxEntries || this.currentBytes > this.maxBytes) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldest) {
        this.currentBytes -= oldest.byteLength;
        this.evictions += 1;
        disposeBitmapIfSupported(oldest.bitmap);
        this.onEvict?.(oldest);
      }
    }
  }
}
