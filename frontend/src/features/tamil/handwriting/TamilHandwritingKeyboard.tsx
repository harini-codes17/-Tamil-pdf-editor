import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Delete, Eraser, RotateCcw, Sparkles, Space, X } from 'lucide-react';
import {
  recognizeTamilStrokes,
  type RecognitionCandidate,
  type Stroke,
  type StrokePoint,
} from './tamilRecognizer';

export interface TamilHandwritingKeyboardProps {
  activeFontLabel?: string;
  activeColor?: string;
  onInsert: (text: string) => void;
  onBackspace?: () => void;
  onSpace?: () => void;
  onClose?: () => void;
  autoInsertDefault?: boolean;
  compact?: boolean;
}

const TAMIL_VOWELS = ['அ', 'ஆ', 'இ', 'ஈ', 'உ', 'ஊ', 'எ', 'ஏ', 'ஐ', 'ஒ', 'ஓ', 'ஔ', 'ஃ'];
const TAMIL_CONSONANTS = [
  'க', 'ங', 'ச', 'ஞ', 'ட', 'ண', 'த', 'ந', 'ப', 'ம',
  'ய', 'ர', 'ல', 'வ', 'ழ', 'ள', 'ற', 'ன',
  'ஜ', 'ஷ', 'ஸ', 'ஹ', 'க்ஷ', 'ஸ்ரீ',
];

const QUICK_MODIFIERS = [
  { label: '்', title: 'Pulli (மெய்)' },
  { label: 'ா', title: 'Aa sign' },
  { label: 'ி', title: 'I sign' },
  { label: 'ீ', title: 'Ii sign' },
  { label: 'ு', title: 'U sign' },
  { label: 'ூ', title: 'Uu sign' },
  { label: 'ெ', title: 'E sign' },
  { label: 'ே', title: 'Ee sign' },
  { label: 'ை', title: 'Ai sign' },
  { label: 'ொ', title: 'O sign' },
  { label: 'ோ', title: 'Oo sign' },
  { label: 'ௌ', title: 'Au sign' },
];

const CANVAS_W = 320;
const CANVAS_H = 190;

export const TamilHandwritingKeyboard: React.FC<TamilHandwritingKeyboardProps> = ({
  activeFontLabel = 'Nirmala UI • 14pt',
  activeColor = '#0D1B3E',
  onInsert,
  onBackspace,
  onSpace,
  onClose,
  autoInsertDefault = false,
  compact = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [activeStroke, setActiveStroke] = useState<Stroke | null>(null);
  const [candidates, setCandidates] = useState<RecognitionCandidate[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [autoInsert, setAutoInsert] = useState(autoInsertDefault);
  const [inputMode, setInputMode] = useState<'handwriting' | 'keyboard'>('handwriting');
  const activePointerIdRef = useRef<number | null>(null);

  const drawCanvas = useCallback(
    (allStrokes: Stroke[], current: Stroke | null) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext?.('2d');
      if (!ctx) return;

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Subtle guide grid (baseline + midline)
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, h * 0.5);
      ctx.lineTo(w, h * 0.5);
      ctx.moveTo(w * 0.5, 0);
      ctx.lineTo(w * 0.5, h);
      ctx.moveTo(12, h * 0.78);
      ctx.lineTo(w - 12, h * 0.78);
      ctx.stroke();
      ctx.restore();

      const renderStroke = (stroke: Stroke, isCurrent: boolean) => {
        if (stroke.length === 0) return;
        ctx.save();
        ctx.strokeStyle = isCurrent ? '#0284c7' : '#0f172a';
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (stroke.length === 1) {
          ctx.beginPath();
          ctx.arc(stroke[0].x, stroke[0].y, 2.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(stroke[0].x, stroke[0].y);
          for (let i = 1; i < stroke.length; i++) {
            const prev = stroke[i - 1];
            const cur = stroke[i];
            const midX = (prev.x + cur.x) / 2;
            const midY = (prev.y + cur.y) / 2;
            ctx.quadraticCurveTo(prev.x, prev.y, midX, midY);
          }
          const last = stroke[stroke.length - 1];
          ctx.lineTo(last.x, last.y);
          ctx.stroke();
        }
        ctx.restore();
      };

      for (const s of allStrokes) renderStroke(s, false);
      if (current) renderStroke(current, true);
    },
    []
  );

  useEffect(() => {
    drawCanvas(strokes, activeStroke);
  }, [strokes, activeStroke, drawCanvas]);

  const toCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>): StrokePoint => {
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect?.() ?? { left: 0, top: 0, width: 0, height: 0 };
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
      t: Date.now(),
    };
  };

  const runRecognition = useCallback(
    (targetStrokes: Stroke[], allowAutoInsert: boolean) => {
      const ranked = recognizeTamilStrokes(targetStrokes, 5);
      setCandidates(ranked);
      setSelectedIndex(0);
      if (allowAutoInsert && ranked.length > 0) {
        onInsert(ranked[0].text);
        setStrokes([]);
        setActiveStroke(null);
        setCandidates([]);
      }
    },
    [onInsert]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore in synthetic/jsdom tests
    }
    activePointerIdRef.current = e.pointerId;
    const pt = toCanvasPoint(e);
    setActiveStroke([pt]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current === null) return;
    if (activePointerIdRef.current !== e.pointerId && e.pointerId !== undefined) return;
    const pt = toCanvasPoint(e);
    setActiveStroke((prev) => (prev ? [...prev, pt] : [pt]));
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current === null) return;
    activePointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    const endPt = toCanvasPoint(e);
    const finalized = activeStroke ? [...activeStroke, endPt] : [endPt];
    setActiveStroke(null);
    const nextStrokes = [...strokes, finalized];
    setStrokes(nextStrokes);
    runRecognition(nextStrokes, autoInsert);
  };

  const handleClear = () => {
    activePointerIdRef.current = null;
    setActiveStroke(null);
    setStrokes([]);
    setCandidates([]);
    setSelectedIndex(0);
  };

  const handleUndo = () => {
    const next = strokes.slice(0, -1);
    setStrokes(next);
    if (next.length === 0) {
      setCandidates([]);
      setSelectedIndex(0);
    } else {
      runRecognition(next, false);
    }
  };

  const handleRecognizeClick = () => {
    runRecognition(strokes, false);
  };

  const handleInsertCandidate = (text: string) => {
    if (!text) return;
    onInsert(text);
    handleClear();
  };

  const primaryCandidate = candidates[selectedIndex]?.text || candidates[0]?.text || '';

  return (
    <div
      className="rounded-xl border p-3 space-y-2.5 select-none"
      style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
    >
      {/* Header & Active Span Font Badge */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-bold">✍ Handwritten Tamil Keyboard</span>
          <span
            data-testid="tamil-hw-active-font"
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium truncate"
            style={{
              background: 'var(--surface)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          >
            <span
              className="w-2.5 h-2.5 rounded-full border shrink-0"
              style={{ background: activeColor || '#0D1B3E', borderColor: 'var(--border)' }}
            />
            Font: {activeFontLabel}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div
            className="inline-flex rounded-lg border p-0.5 text-[11px]"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <button
              type="button"
              data-testid="tamil-mode-handwriting"
              onClick={() => setInputMode('handwriting')}
              className="px-2 py-0.5 rounded font-medium"
              style={{
                background: inputMode === 'handwriting' ? 'var(--accent)' : 'transparent',
                color: inputMode === 'handwriting' ? 'var(--accent-fg)' : 'var(--text-muted)',
              }}
            >
              ✍ Handwritten
            </button>
            <button
              type="button"
              data-testid="tamil-mode-keyboard"
              onClick={() => setInputMode('keyboard')}
              className="px-2 py-0.5 rounded font-medium"
              style={{
                background: inputMode === 'keyboard' ? 'var(--accent)' : 'transparent',
                color: inputMode === 'keyboard' ? 'var(--accent-fg)' : 'var(--text-muted)',
              }}
            >
              ⌨ Tamil Keys
            </button>
          </div>
          {inputMode === 'handwriting' && (
            <label className="flex items-center gap-1 text-[11px] cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <input
                type="checkbox"
                checked={autoInsert}
                onChange={(e) => setAutoInsert(e.target.checked)}
              />
              Auto-insert
            </label>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close handwritten Tamil keyboard"
              className="p-1 rounded hover:opacity-75"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {inputMode === 'handwriting' ? (
        <>
          {/* Drawing Canvas */}
          <div
            className="relative rounded-lg border overflow-hidden bg-white"
            style={{ borderColor: 'var(--border-strong)' }}
          >
            <canvas
              ref={canvasRef}
              data-testid="tamil-handwriting-canvas"
              width={CANVAS_W}
              height={compact ? 150 : CANVAS_H}
              className="w-full block cursor-crosshair"
              style={{ height: compact ? 150 : CANVAS_H, touchAction: 'none' }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishStroke}
              onPointerCancel={finishStroke}
            />
            {strokes.length === 0 && !activeStroke && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-400">
                Write a Tamil letter with your mouse or stylus (e.g. அ, க, த, ம, ழ, ஃ)
              </div>
            )}
          </div>

          {/* Top-5 Ranked Candidates */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
              Matches:
            </span>
            <div data-testid="tamil-hw-candidates" className="flex items-center gap-1.5 flex-wrap">
              {candidates.length === 0 ? (
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Draw strokes above…
                </span>
              ) : (
                candidates.map((cand, idx) => {
                  const isSelected = idx === selectedIndex;
                  return (
                    <button
                      key={`${cand.text}_${idx}`}
                      type="button"
                      data-candidate={cand.text}
                      onClick={() => {
                        setSelectedIndex(idx);
                        handleInsertCandidate(cand.text);
                      }}
                      title={`${cand.text} (${Math.round(cand.score * 100)}%)`}
                      className="px-2.5 py-1 rounded-lg border text-base font-semibold transition-colors flex items-center gap-1"
                      style={{
                        background: isSelected ? 'var(--accent)' : 'var(--surface)',
                        color: isSelected ? 'var(--accent-fg)' : 'var(--text)',
                        borderColor: isSelected ? 'var(--accent)' : 'var(--border-strong)',
                      }}
                    >
                      <span>{cand.text}</span>
                      <span className="text-[10px] opacity-75 font-mono-num">
                        {Math.round(cand.score * 100)}%
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Pad Action Controls */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="tamil-hw-undo-btn"
              onClick={handleUndo}
              disabled={strokes.length === 0}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium disabled:opacity-40"
              style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <RotateCcw size={12} /> Undo
            </button>
            <button
              type="button"
              data-testid="tamil-hw-clear-btn"
              onClick={handleClear}
              disabled={strokes.length === 0 && candidates.length === 0}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium disabled:opacity-40"
              style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <Eraser size={12} /> Clear
            </button>
            <button
              type="button"
              data-testid="tamil-hw-recognize-btn"
              onClick={handleRecognizeClick}
              disabled={strokes.length === 0}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-semibold disabled:opacity-40"
              style={{ background: 'var(--surface)', borderColor: 'var(--border-strong)' }}
            >
              <Sparkles size={12} /> Recognize
            </button>
            <button
              type="button"
              data-testid="tamil-hw-insert-btn"
              onClick={() => handleInsertCandidate(primaryCandidate)}
              disabled={!primaryCandidate}
              className="ms-auto flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-semibold disabled:opacity-40"
              style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              <Check size={12} /> Insert {primaryCandidate ? `"${primaryCandidate}"` : ''}
            </button>
          </div>
        </>
      ) : (
        <div data-testid="tamil-onscreen-keyboard" className="space-y-2">
          <div className="flex flex-wrap gap-1">
            {TAMIL_VOWELS.map((ch) => (
              <button
                key={ch}
                type="button"
                onClick={() => onInsert(ch)}
                className="px-2 py-1 rounded border text-sm font-semibold hover:opacity-80"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                {ch}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1">
            {TAMIL_CONSONANTS.map((ch) => (
              <button
                key={ch}
                type="button"
                onClick={() => onInsert(ch)}
                className="px-2 py-1 rounded border text-sm font-semibold hover:opacity-80"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                {ch}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Quick Vowel Modifier / Pulli / Space / Backspace Bar */}
      <div className="flex flex-wrap items-center gap-1 pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
        {QUICK_MODIFIERS.map((m) => (
          <button
            key={m.label}
            type="button"
            title={m.title}
            onClick={() => onInsert(m.label)}
            className="px-2 py-0.5 rounded border text-sm font-medium hover:opacity-80"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            {m.label}
          </button>
        ))}
        <button
          type="button"
          title="Insert Space"
          onClick={() => (onSpace ? onSpace() : onInsert(' '))}
          className="flex items-center gap-1 px-2.5 py-0.5 rounded border text-xs font-medium ms-auto"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <Space size={12} /> Space
        </button>
        {onBackspace && (
          <button
            type="button"
            title="Backspace Tamil grapheme"
            onClick={onBackspace}
            className="flex items-center gap-1 px-2.5 py-0.5 rounded border text-xs font-medium"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <Delete size={12} /> Backspace
          </button>
        )}
      </div>
    </div>
  );
};
