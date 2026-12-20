import React, { useEffect, useId, useRef, useState } from 'react';
import { Upload, Lock, X, CheckCircle2, AlertTriangle, Info, Trash2, PenTool, Type } from 'lucide-react';
import type { ToastMessage } from '../types';

export const FileDropzone: React.FC<{
  accept?: string;
  multiple?: boolean;
  label?: string;
  sublabel?: string;
  onFiles: (files: File[]) => void;
  compact?: boolean;
}> = ({
  accept = '.pdf,application/pdf',
  multiple = false,
  label = 'Drop PDF file here or click to browse',
  sublabel = 'Up to 100 MB per file',
  onFiles,
  compact = false,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [dragging, setDragging] = useState(false);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const list = Array.from(e.dataTransfer.files || []);
    if (list.length) onFiles(multiple ? list : [list[0]]);
  };

  return (
    <div
      onClick={() => inputRef.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
      }}
      className={`cursor-pointer rounded-xl border-2 border-dashed transition-all flex flex-col items-center justify-center text-center select-none ${
        compact ? 'p-5 gap-2' : 'p-10 gap-3'
      }`}
      style={{
        borderColor: dragging ? 'var(--accent)' : 'var(--border-strong)',
        background: dragging ? 'var(--accent-soft)' : 'var(--surface-alt)',
      }}
    >
      <div
        className="rounded-full p-3"
        style={{ background: 'var(--surface)', color: 'var(--accent)', boxShadow: 'var(--shadow-sm)' }}
      >
        <Upload size={compact ? 18 : 24} />
      </div>
      <div>
        <p className="font-semibold text-sm" style={{ color: 'var(--text)' }}>
          {label}
        </p>
        <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
          {sublabel}
        </p>
      </div>
      <input
        id={inputId}
        name={inputId}
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        aria-label={label}
        className="hidden"
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          if (list.length) onFiles(multiple ? list : [list[0]]);
          e.target.value = '';
        }}
      />
    </div>
  );
};

export const PasswordModal: React.FC<{
  filename: string;
  error?: string;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}> = ({ filename, error, onSubmit, onCancel }) => {
  const [pwd, setPwd] = useState('');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Password protected document ${filename}`}
    >
      <div
        className="w-full max-w-md rounded-2xl border p-6 shadow-2xl"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
              <Lock size={18} />
            </div>
            <div>
              <h3 className="font-semibold text-base">Password Protected</h3>
              <p className="text-xs truncate max-w-[260px]" style={{ color: 'var(--text-muted)' }}>
                {filename}
              </p>
            </div>
          </div>
          <button onClick={onCancel} className="p-1.5 rounded-lg hover:opacity-70" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <p className="text-sm mb-3" style={{ color: 'var(--text-muted)' }}>
          This document is encrypted. Enter its password to unlock and open it.
        </p>
        <input
          type="password"
          autoFocus
          value={pwd}
          onChange={(e) => setPwd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && pwd) onSubmit(pwd);
          }}
          placeholder="Enter password"
          className="w-full rounded-lg border px-3 py-2.5 text-sm outline-none mb-2"
          style={{ background: 'var(--surface-alt)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
        />
        {error && <p className="text-xs mb-3 font-medium" style={{ color: 'var(--danger)' }}>{error}</p>}
        <div className="flex justify-end gap-2 mt-4">
          <button
            onClick={onCancel}
            className="px-4 py-2 rounded-lg text-sm font-medium border"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            Cancel
          </button>
          <button
            onClick={() => onSubmit(pwd)}
            disabled={!pwd}
            className="px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-50"
            style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Unlock
          </button>
        </div>
      </div>
    </div>
  );
};

export const ToastStack: React.FC<{ toasts: ToastMessage[]; onDismiss: (id: string) => void }> = ({
  toasts,
  onDismiss,
}) => {
  if (!toasts.length) return null;
  return (
    <div className="fixed bottom-4 end-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
      {toasts.map((toast) => {
        const icon =
          toast.kind === 'success' ? (
            <CheckCircle2 size={16} style={{ color: 'var(--success)' }} />
          ) : toast.kind === 'error' ? (
            <AlertTriangle size={16} style={{ color: 'var(--danger)' }} />
          ) : toast.kind === 'warning' ? (
            <AlertTriangle size={16} style={{ color: 'var(--warning)' }} />
          ) : (
            <Info size={16} style={{ color: 'var(--accent)' }} />
          );
        return (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-3 shadow-lg text-sm"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <span className="mt-0.5 shrink-0">{icon}</span>
            <span className="flex-1 leading-snug">{toast.text}</span>
            <button onClick={() => onDismiss(toast.id)} className="opacity-60 hover:opacity-100" aria-label="Dismiss">
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
};

export const SignaturePadModal: React.FC<{
  savedSignatures: string[];
  onSaveSignature: (dataUrl: string) => void;
  onSelectSignature: (dataUrl: string) => void;
  onDeleteSaved: (index: number) => void;
  onClose: () => void;
}> = ({ savedSignatures, onSaveSignature, onSelectSignature, onDeleteSaved, onClose }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<'draw' | 'type'>('draw');
  const [typedText, setTypedText] = useState('');
  const [inkColor, setInkColor] = useState('#0D1B3E');
  const [drawing, setDrawing] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const getPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * e.currentTarget.width,
      y: ((e.clientY - rect.top) / rect.height) * e.currentTarget.height,
    };
  };

  const clearCanvas = () => {
    const ctx = canvasRef.current?.getContext('2d');
    if (ctx && canvasRef.current) ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
  };

  const exportSignature = () => {
    if (mode === 'draw' && canvasRef.current) {
      const dataUrl = canvasRef.current.toDataURL('image/png');
      onSaveSignature(dataUrl);
      onSelectSignature(dataUrl);
    } else if (mode === 'type' && typedText.trim()) {
      const c = document.createElement('canvas');
      c.width = 480;
      c.height = 140;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = inkColor;
      ctx.font = 'italic 54px Georgia, "Times New Roman", serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(typedText.trim(), 24, 72);
      const dataUrl = c.toDataURL('image/png');
      onSaveSignature(dataUrl);
      onSelectSignature(dataUrl);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Create or Pick Signature"
    >
      <div
        className="w-full max-w-lg rounded-2xl border p-6 shadow-2xl"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-base">Create or Pick Signature</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:opacity-70" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="flex gap-2 mb-4">
          <button
            onClick={() => setMode('draw')}
            className="flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-medium border"
            style={{
              background: mode === 'draw' ? 'var(--accent-soft)' : 'transparent',
              borderColor: mode === 'draw' ? 'var(--accent)' : 'var(--border)',
              color: mode === 'draw' ? 'var(--accent)' : 'var(--text-muted)',
            }}
          >
            <PenTool size={15} /> Draw
          </button>
          <button
            onClick={() => setMode('type')}
            className="flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-medium border"
            style={{
              background: mode === 'type' ? 'var(--accent-soft)' : 'transparent',
              borderColor: mode === 'type' ? 'var(--accent)' : 'var(--border)',
              color: mode === 'type' ? 'var(--accent)' : 'var(--text-muted)',
            }}
          >
            <Type size={15} /> Type
          </button>
        </div>

        <div className="flex items-center gap-2 mb-3">
          <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>Ink Color:</span>
          {['#0D1B3E', '#000000', '#1D4ED8', '#DC2626'].map((c) => (
            <button
              key={c}
              onClick={() => setInkColor(c)}
              className="w-6 h-6 rounded-full border-2"
              style={{ background: c, borderColor: inkColor === c ? 'var(--accent)' : 'transparent' }}
              aria-label={`Color ${c}`}
            />
          ))}
        </div>

        {mode === 'draw' ? (
          <div className="rounded-xl border overflow-hidden bg-white">
            <canvas
              ref={canvasRef}
              width={480}
              height={160}
              className="w-full h-40 touch-none cursor-crosshair"
              onPointerDown={(e) => {
                setDrawing(true);
                const ctx = canvasRef.current?.getContext('2d');
                if (!ctx) return;
                const p = getPos(e);
                ctx.strokeStyle = inkColor;
                ctx.lineWidth = 3;
                ctx.lineCap = 'round';
                ctx.lineJoin = 'round';
                ctx.beginPath();
                ctx.moveTo(p.x, p.y);
              }}
              onPointerMove={(e) => {
                if (!drawing) return;
                const ctx = canvasRef.current?.getContext('2d');
                if (!ctx) return;
                const p = getPos(e);
                ctx.lineTo(p.x, p.y);
                ctx.stroke();
              }}
              onPointerUp={() => setDrawing(false)}
              onPointerLeave={() => setDrawing(false)}
            />
          </div>
        ) : (
          <input
            type="text"
            aria-label="Typed signature text"
            value={typedText}
            onChange={(e) => setTypedText(e.target.value)}
            placeholder="Type your signature…"
            className="w-full h-24 rounded-xl border px-4 text-3xl italic bg-white text-center outline-none"
            style={{ fontFamily: 'Georgia, serif', color: inkColor, borderColor: 'var(--border-strong)' }}
          />
        )}

        <div className="flex items-center justify-between mt-3">
          <button
            onClick={mode === 'draw' ? clearCanvas : () => setTypedText('')}
            className="text-xs font-medium px-2 py-1 rounded hover:opacity-75"
            style={{ color: 'var(--text-muted)' }}
          >
            Clear
          </button>
          <button
            onClick={exportSignature}
            className="px-4 py-2 rounded-lg text-sm font-semibold"
            style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Use Signature
          </button>
        </div>

        {savedSignatures.length > 0 && (
          <div className="mt-5 pt-4 border-t" style={{ borderColor: 'var(--border)' }}>
            <p className="text-xs font-semibold mb-2" style={{ color: 'var(--text-muted)' }}>
              Saved Signatures
            </p>
            <div className="grid grid-cols-3 gap-2">
              {savedSignatures.map((sig, i) => (
                <div
                  key={i}
                  className="relative group rounded-lg border bg-white p-1.5 cursor-pointer hover:ring-2"
                  style={{ borderColor: 'var(--border)' }}
                  onClick={() => onSelectSignature(sig)}
                >
                  <img src={sig} alt={`Signature ${i + 1}`} className="w-full h-10 object-contain" />
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteSaved(i);
                    }}
                    className="absolute top-0.5 end-0.5 p-1 rounded bg-white/90 text-red-600 opacity-0 group-hover:opacity-100"
                    aria-label="Delete signature"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
