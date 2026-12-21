import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, Layers, Sparkles } from 'lucide-react';
import type { TamilAnalysisPage, TamilMarkingBox } from '../../types';

interface TamilMarkingPreviewProps {
  pages: TamilAnalysisPage[];
  filename?: string;
}

const LAYER_STYLES: Record<
  'region' | 'table' | 'word' | 'character' | 'line',
  { stroke: string; fill: string; badge: string; label: string }
> = {
  region: {
    stroke: '#0ea5e9',
    fill: 'rgba(14, 165, 233, 0.08)',
    badge: '#0ea5e9',
    label: 'Region',
  },
  table: {
    stroke: '#10b981',
    fill: 'rgba(16, 185, 129, 0.10)',
    badge: '#10b981',
    label: 'Table',
  },
  line: {
    stroke: '#8b5cf6',
    fill: 'rgba(139, 92, 246, 0.06)',
    badge: '#8b5cf6',
    label: 'Line',
  },
  word: {
    stroke: '#f59e0b',
    fill: 'rgba(245, 158, 11, 0.12)',
    badge: '#d97706',
    label: 'Word',
  },
  character: {
    stroke: '#ec4899',
    fill: 'rgba(236, 72, 153, 0.10)',
    badge: '#db2777',
    label: 'Char',
  },
};

function formatConfidence(confidence: number): string {
  if (!Number.isFinite(confidence)) return '—';
  const pct = confidence <= 1 ? confidence * 100 : confidence;
  return `${Math.round(pct)}%`;
}

function formatBbox(bbox: [number, number, number, number]): string {
  return `[${bbox.map((n) => Number(n).toFixed(1)).join(', ')}]`;
}

export const TamilMarkingPreview: React.FC<TamilMarkingPreviewProps> = ({ pages, filename }) => {
  const [pageIndex, setPageIndex] = useState(0);
  const [showRegions, setShowRegions] = useState(true);
  const [showWords, setShowWords] = useState(true);
  const [showCharacters, setShowCharacters] = useState(true);
  const [selectedBox, setSelectedBox] = useState<TamilMarkingBox | null>(null);
  const [hoveredBox, setHoveredBox] = useState<TamilMarkingBox | null>(null);

  useEffect(() => {
    setPageIndex(0);
    setSelectedBox(null);
    setHoveredBox(null);
  }, [pages]);

  const safeIndex = pages.length > 0 ? Math.min(Math.max(0, pageIndex), pages.length - 1) : 0;
  const page = pages[safeIndex];

  const activeBox = hoveredBox ?? selectedBox;

  const visibleBoxes = useMemo(() => {
    if (!page) return [] as TamilMarkingBox[];
    const items: TamilMarkingBox[] = [];
    if (showRegions && Array.isArray(page.regions)) {
      items.push(...page.regions);
    }
    if (showWords && Array.isArray(page.words)) {
      items.push(...page.words);
    }
    if (showCharacters && Array.isArray(page.characters)) {
      items.push(...page.characters);
    }
    return items;
  }, [page, showRegions, showWords, showCharacters]);

  if (!page) {
    return (
      <div
        className="rounded-xl border p-8 text-center text-xs"
        style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}
      >
        No analyzed pages to preview yet.
      </div>
    );
  }

  const widthPt = Math.max(1, Number(page.widthPt) || 595);
  const heightPt = Math.max(1, Number(page.heightPt) || 842);
  const imageSrc = page.pageImageBase64
    ? page.pageImageBase64.startsWith('data:')
      ? page.pageImageBase64
      : `data:image/png;base64,${page.pageImageBase64}`
    : null;

  const regionCount = page.regions?.length ?? 0;
  const wordCount = page.words?.length ?? 0;
  const charCount = page.characters?.length ?? 0;

  return (
    <div className="space-y-3" data-testid="tamil-marking-preview">
      {/* Toolbar: Layer toggles + Pagination */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="inline-flex items-center gap-1 font-semibold me-1" style={{ color: 'var(--text-muted)' }}>
            <Layers size={14} /> Layers:
          </span>
          <button
            type="button"
            aria-pressed={showRegions}
            data-testid="toggle-layer-regions"
            onClick={() => setShowRegions((v) => !v)}
            className="px-2.5 py-1 rounded-lg border font-medium transition-colors"
            style={{
              borderColor: showRegions ? '#0ea5e9' : 'var(--border)',
              background: showRegions ? 'rgba(14, 165, 233, 0.12)' : 'var(--surface-alt)',
              color: showRegions ? '#0284c7' : 'var(--text-muted)',
            }}
          >
            Regions ({regionCount})
          </button>
          <button
            type="button"
            aria-pressed={showWords}
            data-testid="toggle-layer-words"
            onClick={() => setShowWords((v) => !v)}
            className="px-2.5 py-1 rounded-lg border font-medium transition-colors"
            style={{
              borderColor: showWords ? '#f59e0b' : 'var(--border)',
              background: showWords ? 'rgba(245, 158, 11, 0.14)' : 'var(--surface-alt)',
              color: showWords ? '#b45309' : 'var(--text-muted)',
            }}
          >
            Words ({wordCount})
          </button>
          <button
            type="button"
            aria-pressed={showCharacters}
            data-testid="toggle-layer-characters"
            onClick={() => setShowCharacters((v) => !v)}
            className="px-2.5 py-1 rounded-lg border font-medium transition-colors"
            style={{
              borderColor: showCharacters ? '#ec4899' : 'var(--border)',
              background: showCharacters ? 'rgba(236, 72, 153, 0.12)' : 'var(--surface-alt)',
              color: showCharacters ? '#be185d' : 'var(--text-muted)',
            }}
          >
            Characters ({charCount})
          </button>
        </div>

        <div className="flex items-center gap-1.5 text-xs">
          <button
            type="button"
            aria-label="Previous page"
            disabled={safeIndex <= 0}
            onClick={() => {
              setPageIndex((i) => Math.max(0, i - 1));
              setSelectedBox(null);
              setHoveredBox(null);
            }}
            className="p-1.5 rounded-lg border disabled:opacity-40"
            style={{ borderColor: 'var(--border)', background: 'var(--surface-alt)' }}
          >
            <ChevronLeft size={14} />
          </button>
          <span className="px-2 font-mono-num font-semibold" data-testid="tamil-preview-page-indicator">
            Page {page.pageNum ?? safeIndex + 1} / {pages.length}
          </span>
          <button
            type="button"
            aria-label="Next page"
            disabled={safeIndex >= pages.length - 1}
            onClick={() => {
              setPageIndex((i) => Math.min(pages.length - 1, i + 1));
              setSelectedBox(null);
              setHoveredBox(null);
            }}
            className="p-1.5 rounded-lg border disabled:opacity-40"
            style={{ borderColor: 'var(--border)', background: 'var(--surface-alt)' }}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      {/* Page Surface + 1:1 SVG Marking Overlay */}
      <div
        className="rounded-xl border p-2 sm:p-3 overflow-auto flex justify-center"
        style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
      >
        <div
          className="relative w-full max-w-[640px] rounded-lg overflow-hidden border shadow-sm"
          data-testid="tamil-preview-canvas-container"
          style={{
            aspectRatio: `${widthPt} / ${heightPt}`,
            background: '#ffffff',
            borderColor: 'var(--border-strong)',
          }}
        >
          {imageSrc ? (
            <img
              src={imageSrc}
              alt={`${filename ? `${filename} — ` : ''}Page ${page.pageNum ?? safeIndex + 1} preview`}
              className="w-full h-full object-contain block select-none"
              draggable={false}
            />
          ) : (
            <div
              className="w-full h-full flex flex-col items-center justify-center p-4 text-center select-none"
              data-testid="tamil-preview-aspect-fallback"
              style={{
                background:
                  'linear-gradient(to right, rgba(148,163,184,0.08) 1px, transparent 1px) 0 0 / 24px 24px, linear-gradient(to bottom, rgba(148,163,184,0.08) 1px, transparent 1px) 0 0 / 24px 24px, #ffffff',
                color: '#64748b',
              }}
            >
              <Eye size={18} className="mb-1 opacity-50" />
              <span className="text-[11px] font-medium">
                Page {page.pageNum ?? safeIndex + 1} ({Math.round(widthPt)} × {Math.round(heightPt)} pt)
              </span>
              <span className="text-[10px] opacity-75">Vector coordinate marking overlay</span>
            </div>
          )}

          <svg
            viewBox={`0 0 ${widthPt} ${heightPt}`}
            preserveAspectRatio="none"
            data-testid="tamil-marking-overlay"
            aria-label={`Tamil markings overlay for page ${page.pageNum ?? safeIndex + 1}`}
            className="absolute inset-0 w-full h-full"
          >
            {visibleBoxes.map((box, idx) => {
              const [x0, y0, x1, y1] = box.bbox;
              const w = Math.max(0.5, x1 - x0);
              const h = Math.max(0.5, y1 - y0);
              const styleCfg = LAYER_STYLES[box.kind] ?? LAYER_STYLES.word;
              const isActive = activeBox?.id === box.id;
              return (
                <rect
                  key={box.id || `${box.kind}_${idx}`}
                  x={x0}
                  y={y0}
                  width={w}
                  height={h}
                  fill={isActive ? styleCfg.stroke : styleCfg.fill}
                  fillOpacity={isActive ? 0.24 : 1}
                  stroke={styleCfg.stroke}
                  strokeWidth={isActive ? 1.8 : box.kind === 'character' ? 0.7 : 1.1}
                  data-marking-kind={box.kind}
                  data-marking-id={box.id}
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={() => setHoveredBox(box)}
                  onMouseLeave={() => setHoveredBox((curr) => (curr?.id === box.id ? null : curr))}
                  onClick={() => setSelectedBox((curr) => (curr?.id === box.id ? null : box))}
                >
                  <title>{`${box.kind}: ${box.text} (${formatConfidence(box.confidence)})`}</title>
                </rect>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Hover / Click Box Inspector */}
      <div
        className="rounded-xl border p-3 text-xs"
        data-testid="tamil-marking-inspector"
        style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
      >
        {activeBox ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider text-white"
                style={{ background: (LAYER_STYLES[activeBox.kind] ?? LAYER_STYLES.word).badge }}
              >
                {activeBox.kind}
              </span>
              <span className="font-bold text-sm break-all" style={{ color: 'var(--text)' }}>
                {activeBox.text || '(empty)'}
              </span>
              {activeBox.category && (
                <span
                  className="px-2 py-0.5 rounded-md border text-[11px]"
                  style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}
                >
                  category: <strong>{activeBox.category}</strong>
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 font-mono-num" style={{ color: 'var(--text-muted)' }}>
              <span>
                source: <strong style={{ color: 'var(--text)' }}>{activeBox.source}</strong>
              </span>
              <span>
                confidence: <strong style={{ color: 'var(--text)' }}>{formatConfidence(activeBox.confidence)}</strong>
              </span>
              <span>
                bbox: <strong style={{ color: 'var(--text)' }}>{formatBbox(activeBox.bbox)}</strong>
              </span>
              {activeBox.fontName && (
                <span>
                  font: <strong style={{ color: 'var(--text)' }}>{activeBox.fontName}</strong>
                  {activeBox.fontSize ? ` (${activeBox.fontSize.toFixed(1)}pt)` : ''}
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2" style={{ color: 'var(--text-muted)' }}>
            <span className="inline-flex items-center gap-1.5">
              <Sparkles size={13} style={{ color: 'var(--accent)' }} />
              Hover or click any highlighted marking box above to inspect Tamil text, category, source, confidence, and coordinates.
            </span>
            <span className="font-mono-num">
              Mode: <strong>{page.modeUsed}</strong>
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
