import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  MousePointer2, Type, Edit3, Highlighter, Underline, Strikethrough, StickyNote,
  PenTool, Minus, ArrowRight, Square, Circle, Image as ImageIcon, FileSignature,
  Stamp, Link2, FormInput, ShieldAlert, Undo2, Redo2, Search, Save, Download,
  Printer, ZoomIn, ZoomOut, RotateCw, Trash2, Bookmark, MessageSquare, Layers,
  ChevronLeft, ChevronRight, Grid3x3, Plus, X, ArrowLeft, Maximize2, Check,
  Waves, ChevronDown, Languages, FileText, PackageCheck,
} from 'lucide-react';
import type {
  AppSettings, BookmarkItem, EditorOp, EditorTool, TabSession, TextBlock, TextSpan, ToastMessage,
} from '../../types';
import { api, downloadBlob } from '../../lib/api';
import { STAMP_PRESETS } from '../../lib/toolCatalog';
import { SignaturePadModal } from '../../components/Common';
import { TamilHandwritingKeyboard } from '../tamil/handwriting/TamilHandwritingKeyboard';
import { backspaceTamilGrapheme, composeTamilInput } from '../tamil/handwriting/tamilComposer';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

interface Props {
  tabs: TabSession[];
  activeTabId: string | null;
  settings: AppSettings;
  savedSignatures: string[];
  onSaveSignature: (dataUrl: string) => void;
  onDeleteSignature: (idx: number) => void;
  onSelectTab: (docId: string) => void;
  onCloseTab: (docId: string) => void;
  onOpenFilePicker: () => void;
  onBackHome: () => void;
  onUpdateTab: (docId: string, updater: (t: TabSession) => TabSession) => void;
  onToast: (kind: ToastMessage['kind'], text: string) => void;
}

const uid = () => `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

const TAMIL_UNICODE_FONTS = ['Nirmala UI', 'Nirmala Text', 'Noto Serif Tamil'];
const BASE_EDITOR_FONTS = [
  { value: 'Helvetica', label: 'Helvetica' },
  { value: 'Times', label: 'Times New Roman' },
  { value: 'Courier', label: 'Courier' },
  { value: 'Nirmala UI', label: 'Nirmala UI (Tamil)' },
  { value: 'Nirmala Text', label: 'Nirmala Text (Tamil)' },
  { value: 'Noto Serif Tamil', label: 'Noto Serif Tamil' },
];

function cleanFontFamily(raw?: string | null): string {
  if (!raw) return 'Nirmala UI';
  const stripped = raw.includes('+') ? raw.split('+', 2)[1] : raw;
  return stripped.trim() || 'Nirmala UI';
}

function formatActiveFontLabel(span: TextSpan | null, block: TextBlock): string {
  const rawFont = span?.font_family || cleanFontFamily(span?.font || block.font);
  const fullName = cleanFontFamily(span?.font || block.font);
  const hasBoldInName = /bold/i.test(rawFont) || /bold/i.test(fullName);
  const hasItalicInName = /italic|oblique/i.test(rawFont) || /italic|oblique/i.test(fullName);
  const baseName = fullName || rawFont;
  const weightSuffix = !hasBoldInName && span?.bold ? ' Bold' : '';
  const italicSuffix = !hasItalicInName && span?.italic ? ' Italic' : '';
  const size = span?.size || block.size || 12;
  return `${baseName}${weightSuffix}${italicSuffix} • ${size}pt`;
}

interface EditingBlockState {
  page: number;
  block: TextBlock;
  activeSpan: TextSpan | null;
  spanDrafts: Record<string, string>;
  draft: string;
  cursorPos: number;
  showHandwriting: boolean;
}

interface WriteTamilModalState {
  page: number;
  x: number;
  y: number;
  text: string;
  cursorPos: number;
  font: string;
  fontSize: number;
  color: string;
}

interface PromptModalState {
  title: string;
  label: string;
  placeholder: string;
  defaultValue: string;
  validate?: (value: string) => string | null;
  onConfirm: (value: string) => void;
}

export const PdfEditorWorkspace: React.FC<Props> = ({
  tabs, activeTabId, settings, savedSignatures, onSaveSignature, onDeleteSignature,
  onSelectTab, onCloseTab, onOpenFilePicker, onBackHome, onUpdateTab, onToast,
}) => {
  const activeTab = tabs.find((t) => t.doc.doc_id === activeTabId) || tabs[0] || null;
  const [tool, setTool] = useState<EditorTool>('select');
  const [sidebarTab, setSidebarTab] = useState<'thumbs' | 'outline' | 'comments' | 'forms'>('thumbs');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [showGrid, setShowGrid] = useState(settings.showGrid);

  // Contextual tool properties
  const [color, setColor] = useState('#0D1B3E');
  const [fillColor, setFillColor] = useState('transparent');
  const [highlightColor, setHighlightColor] = useState('#FDE047');
  const [fontSize, setFontSize] = useState(14);
  const [fontFamily, setFontFamily] = useState('Helvetica');
  const [textAlign, setTextAlign] = useState<'left' | 'center' | 'right'>('left');
  const [strokeWidth, setStrokeWidth] = useState(2.5);
  const [opacity, setOpacity] = useState(1);
  const [stampText, setStampText] = useState('APPROVED');
  const [stampColor, setStampColor] = useState('#059669');
  const [redactOverlay, setRedactOverlay] = useState('REDACTED');
  const [formMenuOpen, setFormMenuOpen] = useState(false);

  // Search state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<any[]>([]);
  const [searchIdx, setSearchIdx] = useState(0);

  // Modals / Inline editors
  const [sigModalOpen, setSigModalOpen] = useState(false);
  const [pendingImageUrl, setPendingImageUrl] = useState<string | null>(null);
  const [pendingSigUrl, setPendingSigUrl] = useState<string | null>(null);
  const [editingBlock, setEditingBlock] = useState<EditingBlockState | null>(null);
  const [writeTamilModal, setWriteTamilModal] = useState<WriteTamilModalState | null>(null);
  const [promptState, setPromptState] = useState<PromptModalState | null>(null);
  const [promptValue, setPromptValue] = useState('');
  const [promptError, setPromptError] = useState<string | null>(null);
  const [newBookmarkTitle, setNewBookmarkTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  const writeTamilTextareaRef = useRef<HTMLTextAreaElement>(null);

  const openPrompt = (cfg: PromptModalState) => {
    setPromptState(cfg);
    setPromptValue(cfg.defaultValue);
    setPromptError(null);
  };

  // PDF.js rendered document
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!activeTab) {
      setPdfDoc(null);
      return;
    }
    let cancelled = false;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
    setPdfDoc(null);
    const url = api.documentFileUrl(activeTab.doc.doc_id, activeTab.version);
    const loadingTask = pdfjsLib.getDocument(url);
    loadingTask.promise
      .then((doc) => {
        if (cancelled) {
          void Promise.resolve(doc.destroy?.()).catch(() => {});
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setRenderTick((x) => x + 1);
      })
      .catch(() => {
        if (!cancelled) onToast('error', 'Failed to render PDF preview in browser.');
      });
    return () => {
      cancelled = true;
      setPdfDoc(null);
      if (loadedDoc) {
        void Promise.resolve(loadedDoc.destroy?.()).catch(() => {});
        loadedDoc = null;
      }
      void Promise.resolve((loadingTask as { destroy?: () => unknown }).destroy?.()).catch(() => {});
    };
  }, [activeTab?.doc.doc_id, activeTab?.version]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeTab) return;
      const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleCommit(e.shiftKey);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !inInput) {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !inInput) {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        changeZoom(0.15);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        e.preventDefault();
        changeZoom(-0.15);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        e.preventDefault();
        setZoom(1.1);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setEditingBlock(null);
        setWriteTamilModal(null);
        setPromptState(null);
        setFormMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTab, tool]);

  if (!activeTab) {
    return (
      <div className="flex-1 flex items-center justify-center p-10 text-center">
        <div>
          <p className="text-lg font-semibold mb-2">No document open</p>
          <p className="text-sm mb-4" style={{ color: 'var(--text-muted)' }}>
            Open a PDF file to start viewing, editing, annotating, and exporting.
          </p>
          <button
            onClick={onOpenFilePicker}
            className="px-5 py-2.5 rounded-xl font-semibold text-sm"
            style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Open PDF
          </button>
        </div>
      </div>
    );
  }

  const pushOp = (op: EditorOp) => {
    onUpdateTab(activeTab.doc.doc_id, (t) => ({
      ...t,
      history: [...t.history, t.ops],
      future: [],
      ops: [...t.ops, op],
      dirty: true,
    }));
  };

  const removeOp = (opId: string) => {
    onUpdateTab(activeTab.doc.doc_id, (t) => ({
      ...t,
      history: [...t.history, t.ops],
      future: [],
      ops: t.ops.filter((o) => o.id !== opId),
      dirty: true,
    }));
  };

  const handleUndo = () => {
    onUpdateTab(activeTab.doc.doc_id, (t) => {
      if (!t.history.length) return t;
      const prev = t.history[t.history.length - 1];
      return {
        ...t,
        ops: prev,
        history: t.history.slice(0, -1),
        future: [t.ops, ...t.future],
        dirty: prev.length > 0,
      };
    });
  };

  const handleRedo = () => {
    onUpdateTab(activeTab.doc.doc_id, (t) => {
      if (!t.future.length) return t;
      const next = t.future[0];
      return {
        ...t,
        ops: next,
        history: [...t.history, t.ops],
        future: t.future.slice(1),
        dirty: true,
      };
    });
  };

  const setZoom = (z: number) => {
    const clamped = Math.max(0.4, Math.min(3.0, Number(z.toFixed(2))));
    onUpdateTab(activeTab.doc.doc_id, (t) => ({ ...t, zoom: clamped }));
  };

  const changeZoom = (delta: number) => setZoom(activeTab.zoom + delta);

  const jumpToPage = (pageNum: number) => {
    const p = Math.max(1, Math.min(activeTab.doc.page_count, pageNum));
    onUpdateTab(activeTab.doc.doc_id, (t) => ({ ...t, currentPage: p }));
    const el = document.getElementById(`chuvadi-page-${p}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const detectedDocFonts = React.useMemo(() => {
    if (!activeTab) return [];
    const seen = new Set<string>(BASE_EDITOR_FONTS.map((f) => f.value.toLowerCase()));
    const list: { value: string; label: string }[] = [];
    for (const pg of activeTab.doc.pages || []) {
      for (const pf of pg.fonts || []) {
        const fam = cleanFontFamily(pf.family || pf.basefont);
        if (!fam || pf.is_legacy_tamil) continue;
        const key = fam.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({
          value: fam,
          label: pf.is_tamil_capable ? `${fam} (Doc Tamil)` : `${fam} (Doc)`,
        });
      }
      for (const blk of pg.text_blocks || []) {
        const fams = [blk.font, ...(blk.spans || []).map((s) => s.font_family || s.font)];
        for (const raw of fams) {
          const fam = cleanFontFamily(raw);
          const key = fam.toLowerCase();
          if (!fam || seen.has(key)) continue;
          seen.add(key);
          list.push({ value: fam, label: `${fam} (Doc)` });
        }
      }
    }
    return list;
  }, [activeTab]);

  const preferredTamilFont = React.useMemo(() => {
    if (!activeTab) return 'Nirmala UI';
    for (const pg of activeTab.doc.pages || []) {
      const match = (pg.fonts || []).find((f) => f.is_tamil_capable && !f.is_legacy_tamil);
      if (match) return cleanFontFamily(match.family || match.basefont);
    }
    if (TAMIL_UNICODE_FONTS.some((f) => f.toLowerCase() === fontFamily.toLowerCase())) {
      return fontFamily;
    }
    return 'Nirmala UI';
  }, [activeTab, fontFamily]);

  const handleCommit = async (download: boolean) => {
    setSaving(true);
    try {
      const res = await api.commitEditor(activeTab.doc.doc_id, {
        operations: activeTab.ops,
        bookmarks: activeTab.bookmarks,
        save_in_place: true,
        download,
        output_filename: activeTab.doc.filename,
        auto_convert_word: !download,
      });
      if (download && res.blob) {
        downloadBlob(res.blob, res.filename || activeTab.doc.filename);
        onToast('success', `Saved & downloaded ${res.filename}`);
      } else if (res.info) {
        onUpdateTab(activeTab.doc.doc_id, (t) => ({
          ...t,
          doc: res.info!,
          bookmarks: res.info!.bookmarks,
          ops: [],
          history: [],
          future: [],
          dirty: false,
          version: t.version + 1,
        }));
        const docxMsg = res.info.paired_docx?.available ? ' Paired Word (.docx) ready.' : '';
        onToast('success', `Applied ${res.info.commit_stats?.operations_applied ?? 0} change(s) to PDF.${docxMsg}`);
      }
      if (download) {
        onUpdateTab(activeTab.doc.doc_id, (t) => ({
          ...t,
          ops: [],
          history: [],
          future: [],
          dirty: false,
          version: t.version + 1,
        }));
      }
    } catch (e: any) {
      onToast('error', e.message || 'Failed to save PDF changes.');
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadPairedWord = async () => {
    setSaving(true);
    try {
      const fallback = `${activeTab.doc.filename.replace(/\.pdf$/i, '') || 'document'}_edited.docx`;
      const res = await api.downloadPairedWord(activeTab.doc.doc_id, activeTab.doc.paired_docx?.filename || fallback);
      downloadBlob(res.blob, res.filename);
      onToast('success', `Downloaded Word file: ${res.filename}`);
    } catch (e: any) {
      onToast('error', e.message || 'Failed to download paired Word (.docx) file.');
    } finally {
      setSaving(false);
    }
  };

  const handleExportDual = async () => {
    setSaving(true);
    try {
      const res = await api.exportDual(activeTab.doc.doc_id, {
        operations: activeTab.ops,
        bookmarks: activeTab.bookmarks,
        save_in_place: true,
        output_filename: activeTab.doc.filename,
        format: 'json',
        style_preset: 'preserve_template',
      });
      if (res.pdfBlob && res.docxBlob && res.json) {
        downloadBlob(res.pdfBlob, res.json.pdfFilename || activeTab.doc.filename);
        downloadBlob(res.docxBlob, res.json.docxFilename || 'document.docx');
        onToast(
          'success',
          `Exported editable PDF (${res.json.pdfFilename}) + Word (${res.json.docxFilename}).`
        );
      } else if (res.blob) {
        downloadBlob(res.blob, res.filename || 'chuvadi-dual.zip');
        onToast('success', `Exported dual PDF + Word archive: ${res.filename}`);
      }
      onUpdateTab(activeTab.doc.doc_id, (t) => ({
        ...t,
        ops: [],
        history: [],
        future: [],
        dirty: false,
        version: t.version + 1,
      }));
    } catch (e: any) {
      onToast('error', e.message || 'Dual PDF + Word export failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleSearch = async () => {
    if (!searchQuery.trim()) {
      setSearchMatches([]);
      return;
    }
    try {
      const data = await api.searchDocument(activeTab.doc.doc_id, searchQuery.trim());
      setSearchMatches(data.matches || []);
      setSearchIdx(0);
      if (data.matches?.length) jumpToPage(data.matches[0].page);
      else onToast('info', `No matches found for "${searchQuery}"`);
    } catch (e: any) {
      onToast('error', e.message || 'Search failed.');
    }
  };

  const addBookmark = () => {
    if (!newBookmarkTitle.trim()) return;
    const item: BookmarkItem = { level: 1, title: newBookmarkTitle.trim(), page: activeTab.currentPage };
    onUpdateTab(activeTab.doc.doc_id, (t) => ({
      ...t,
      bookmarks: [...t.bookmarks, item],
      dirty: true,
    }));
    setNewBookmarkTitle('');
  };

  const deleteBookmark = (idx: number) => {
    onUpdateTab(activeTab.doc.doc_id, (t) => ({
      ...t,
      bookmarks: t.bookmarks.filter((_, i) => i !== idx),
      dirty: true,
    }));
  };

  const toolbarBtn = (id: EditorTool, icon: React.ReactNode, label: string, onClickExtra?: () => void) => {
    const active = tool === id;
    return (
      <button
        key={id}
        type="button"
        title={label}
        aria-label={label}
        onClick={() => {
          setTool(id);
          setFormMenuOpen(false);
          onClickExtra?.();
        }}
        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors shrink-0"
        style={{
          background: active ? 'var(--accent)' : 'transparent',
          color: active ? 'var(--accent-fg)' : 'var(--text)',
        }}
      >
        {icon}
        {settings.showToolLabels && <span className="hidden xl:inline">{label}</span>}
      </button>
    );
  };

  return (
    <div className="flex flex-col h-full w-full overflow-hidden">
      {/* Tab Strip */}
      <div
        className="no-print flex items-center gap-1 px-2 h-9 border-b overflow-x-auto shrink-0"
        style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
      >
        <button
          onClick={onBackHome}
          className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium hover:opacity-80 shrink-0"
          style={{ color: 'var(--text-muted)' }}
          title="Back to Home"
        >
          <ArrowLeft size={14} /> Home
        </button>
        <div className="h-4 w-px mx-1" style={{ background: 'var(--border)' }} />
        {tabs.map((tab, tabIdx) => {
          const isAct = tab.doc.doc_id === activeTab.doc.doc_id;
          return (
            <div
              key={tab.doc.doc_id ?? tabIdx}
              onClick={() => onSelectTab(tab.doc.doc_id)}
              className="group flex items-center gap-2 px-3 py-1 rounded-t-lg text-xs font-medium cursor-pointer max-w-[200px] shrink-0 border-b-2 transition-colors"
              style={{
                background: isAct ? 'var(--surface)' : 'transparent',
                borderColor: isAct ? 'var(--accent)' : 'transparent',
                color: isAct ? 'var(--text)' : 'var(--text-muted)',
              }}
            >
              <span className="truncate">{tab.doc.filename}</span>
              {tab.dirty && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: 'var(--warning)' }} />}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.doc.doc_id);
                }}
                className="opacity-50 hover:opacity-100 rounded p-0.5"
                aria-label={`Close ${tab.doc.filename}`}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          onClick={onOpenFilePicker}
          className="p-1.5 rounded hover:opacity-80 shrink-0"
          title="Open another PDF"
          aria-label="Open another PDF"
          style={{ color: 'var(--text-muted)' }}
        >
          <Plus size={14} />
        </button>
      </div>

      {/* Main Editor Toolbar */}
      <div
        className="no-print flex items-center justify-between gap-2 px-3 py-1.5 border-b overflow-x-auto shrink-0"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-0.5 shrink-0">
          {toolbarBtn('select', <MousePointer2 size={15} />, 'Select')}
          {toolbarBtn('edit_text', <Edit3 size={15} />, 'Edit Text')}
          {toolbarBtn('add_text', <Type size={15} />, 'Add Text')}
          {toolbarBtn('write_tamil', <Languages size={15} />, 'Write Tamil', () => {
            if (!TAMIL_UNICODE_FONTS.some((f) => f.toLowerCase() === fontFamily.toLowerCase())) {
              setFontFamily(preferredTamilFont);
            }
          })}
          <div className="h-5 w-px mx-1" style={{ background: 'var(--border)' }} />
          {toolbarBtn('highlight', <Highlighter size={15} />, 'Highlight')}
          {toolbarBtn('underline', <Underline size={15} />, 'Underline')}
          {toolbarBtn('squiggly', <Waves size={15} />, 'Squiggly')}
          {toolbarBtn('strikeout', <Strikethrough size={15} />, 'Strikeout')}
          {toolbarBtn('sticky_note', <StickyNote size={15} />, 'Note')}
          <div className="h-5 w-px mx-1" style={{ background: 'var(--border)' }} />
          {toolbarBtn('pen', <PenTool size={15} />, 'Pen')}
          {toolbarBtn('line', <Minus size={15} />, 'Line')}
          {toolbarBtn('arrow', <ArrowRight size={15} />, 'Arrow')}
          {toolbarBtn('rect', <Square size={15} />, 'Rect')}
          {toolbarBtn('ellipse', <Circle size={15} />, 'Circle')}
          <div className="h-5 w-px mx-1" style={{ background: 'var(--border)' }} />
          {toolbarBtn('image', <ImageIcon size={15} />, 'Image', () => imageInputRef.current?.click())}
          {toolbarBtn('signature', <FileSignature size={15} />, 'Sign', () => setSigModalOpen(true))}
          {toolbarBtn('stamp', <Stamp size={15} />, 'Stamp')}
          {toolbarBtn('link', <Link2 size={15} />, 'Link')}
          <div className="relative">
            <button
              type="button"
              onClick={() => setFormMenuOpen((v) => !v)}
              aria-label="Form fields menu"
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium"
              style={{
                background: tool.startsWith('form_') ? 'var(--accent)' : 'transparent',
                color: tool.startsWith('form_') ? 'var(--accent-fg)' : 'var(--text)',
              }}
            >
              <FormInput size={15} />
              {settings.showToolLabels && <span className="hidden xl:inline">Form</span>}
              <ChevronDown size={12} />
            </button>
            {formMenuOpen && (
              <div
                className="absolute start-0 top-full mt-1 z-40 w-44 rounded-xl border p-1 shadow-xl"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                {([
                  ['form_text', 'Text Field'],
                  ['form_checkbox', 'Checkbox'],
                  ['form_radio', 'Radio Button'],
                  ['form_dropdown', 'Dropdown / Combo'],
                  ['form_signature', 'Signature Field'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => {
                      setTool(id);
                      setFormMenuOpen(false);
                    }}
                    className="w-full text-start px-3 py-2 text-xs rounded-lg hover:opacity-80"
                    style={{
                      background: tool === id ? 'var(--accent-soft)' : 'transparent',
                      color: tool === id ? 'var(--accent)' : 'var(--text)',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {toolbarBtn('redact', <ShieldAlert size={15} />, 'Redact')}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleUndo}
            disabled={!activeTab.history.length}
            className="p-1.5 rounded-lg disabled:opacity-30 hover:opacity-80"
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            <Undo2 size={16} />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!activeTab.future.length}
            className="p-1.5 rounded-lg disabled:opacity-30 hover:opacity-80"
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
          >
            <Redo2 size={16} />
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            className="p-1.5 rounded-lg hover:opacity-80"
            title="Search (Ctrl+F)"
            aria-label="Search document"
          >
            <Search size={16} />
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="p-1.5 rounded-lg hover:opacity-80"
            title="Print (Ctrl+P)"
            aria-label="Print document"
          >
            <Printer size={16} />
          </button>
          <div className="h-5 w-px mx-1" style={{ background: 'var(--border)' }} />
          <button
            type="button"
            onClick={() => void handleCommit(false)}
            disabled={saving}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border disabled:opacity-50"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
          >
            <Save size={14} /> {saving ? 'Saving…' : 'Apply'}
          </button>
          <button
            type="button"
            onClick={() => void handleCommit(true)}
            disabled={saving}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50"
            style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            <Download size={14} /> Export PDF
          </button>
          <button
            type="button"
            onClick={() => void handleExportDual()}
            disabled={saving}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border disabled:opacity-50"
            style={{ borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }}
            title="Apply edits and download both Editable PDF and Template-Preserving Word (.docx)"
          >
            <PackageCheck size={14} /> Export PDF + Word
          </button>
          {activeTab.doc.paired_docx?.available && (
            <button
              type="button"
              onClick={() => void handleDownloadPairedWord()}
              disabled={saving}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border disabled:opacity-50"
              style={{ borderColor: 'var(--success)', color: 'var(--success)' }}
              title={`Download paired Word file (${activeTab.doc.paired_docx.filename})`}
            >
              <FileText size={14} /> Download Word (.docx)
            </button>
          )}
        </div>
      </div>

      {/* Contextual Floating Property Bar */}
      {tool !== 'select' && (
        <div
          className="no-print flex items-center gap-3 px-4 py-1.5 border-b text-xs overflow-x-auto shrink-0"
          style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
        >
          <span className="font-semibold uppercase tracking-wider text-[10px]" style={{ color: 'var(--accent)' }}>
            {tool.replace('_', ' ')}
          </span>
          {(tool === 'add_text' || tool === 'edit_text' || tool === 'write_tamil') && (
            <>
              <select
                aria-label="Font family"
                value={fontFamily}
                onChange={(e) => setFontFamily(e.target.value)}
                className="rounded border px-2 py-1 text-xs"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                {BASE_EDITOR_FONTS.map((f) => (
                  <option key={f.value} value={f.value}>{f.label}</option>
                ))}
                {detectedDocFonts.map((f) => (
                  <option key={f.value} value={f.value}>{f.label}</option>
                ))}
              </select>
              <input
                type="number"
                aria-label="Font size"
                min={6}
                max={96}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="w-16 rounded border px-2 py-1 text-xs"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
              />
              <select
                aria-label="Text alignment"
                value={textAlign}
                onChange={(e) => setTextAlign(e.target.value as any)}
                className="rounded border px-2 py-1 text-xs"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
              <input type="color" aria-label="Text color" value={color} onChange={(e) => setColor(e.target.value)} className="w-6 h-6 rounded cursor-pointer border-0" />
            </>
          )}
          {['highlight', 'underline', 'squiggly', 'strikeout'].includes(tool) && (
            <div className="flex items-center gap-1.5">
              <span>Color:</span>
              {['#FDE047', '#86EFAC', '#93C5FD', '#FCA5A5', '#D8B4FE'].map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Highlight color ${c}`}
                  onClick={() => setHighlightColor(c)}
                  className="w-5 h-5 rounded-full border-2"
                  style={{ background: c, borderColor: highlightColor === c ? 'var(--accent)' : 'transparent' }}
                />
              ))}
              <span className="ms-2">Drag over text region on page</span>
            </div>
          )}
          {['pen', 'line', 'arrow', 'rect', 'ellipse'].includes(tool) && (
            <>
              <label className="flex items-center gap-1">
                Stroke <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="w-6 h-6 rounded cursor-pointer" />
              </label>
              {(tool === 'rect' || tool === 'ellipse') && (
                <label className="flex items-center gap-1">
                  Fill
                  <select
                    value={fillColor === 'transparent' ? 'none' : 'color'}
                    onChange={(e) => setFillColor(e.target.value === 'none' ? 'transparent' : '#E0F2FE')}
                    className="rounded border px-1.5 py-0.5 text-xs"
                    style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    <option value="none">None</option>
                    <option value="color">Solid</option>
                  </select>
                  {fillColor !== 'transparent' && (
                    <input type="color" aria-label="Shape fill color" value={fillColor} onChange={(e) => setFillColor(e.target.value)} className="w-5 h-5 rounded" />
                  )}
                </label>
              )}
              <label className="flex items-center gap-1">
                Width
                <input type="range" min={1} max={14} step={0.5} value={strokeWidth} onChange={(e) => setStrokeWidth(Number(e.target.value))} className="w-20" />
                <span className="font-mono-num">{strokeWidth}</span>
              </label>
              <label className="flex items-center gap-1">
                Opacity
                <input type="range" min={0.15} max={1} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} className="w-16" />
              </label>
            </>
          )}
          {tool === 'stamp' && (
            <div className="flex items-center gap-1.5">
              {STAMP_PRESETS.map((s) => (
                <button
                  key={s.text}
                  onClick={() => { setStampText(s.text); setStampColor(s.color); }}
                  className="px-2 py-0.5 rounded text-[10px] font-bold border"
                  style={{
                    color: s.color,
                    borderColor: stampText === s.text ? s.color : 'var(--border)',
                    background: stampText === s.text ? 'var(--surface)' : 'transparent',
                  }}
                >
                  {s.text}
                </button>
              ))}
              <input
                type="text"
                aria-label="Custom stamp text"
                value={stampText}
                onChange={(e) => setStampText(e.target.value)}
                className="w-28 rounded border px-2 py-0.5 text-xs"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                placeholder="Custom stamp"
              />
            </div>
          )}
          {tool === 'redact' && (
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1">
                Fill <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="w-5 h-5" />
              </label>
              <label className="flex items-center gap-1">
                Overlay text
                <input
                  type="text"
                  value={redactOverlay}
                  onChange={(e) => setRedactOverlay(e.target.value)}
                  className="w-28 rounded border px-2 py-0.5 text-xs"
                  style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                />
              </label>
              <span style={{ color: 'var(--danger)' }}>Drag over content to permanently remove on Apply/Export</span>
            </div>
          )}
          {tool === 'edit_text' && <span style={{ color: 'var(--text-muted)' }}>Click any highlighted text block or span on the page to edit &amp; replace it while preserving original fonts.</span>}
          {tool === 'add_text' && <span style={{ color: 'var(--text-muted)' }}>Click anywhere on the page to place a new text box.</span>}
          {tool === 'write_tamil' && <span style={{ color: 'var(--text-muted)' }}>Click anywhere on the page to open the Handwritten Tamil Keyboard and place Tamil Unicode text.</span>}
          {tool === 'sticky_note' && <span style={{ color: 'var(--text-muted)' }}>Click anywhere on the page to add a sticky note.</span>}
          {tool === 'link' && <span style={{ color: 'var(--text-muted)' }}>Drag a rectangle to create a URL or Go-To-Page link.</span>}
          {tool === 'image' && (
            <button onClick={() => imageInputRef.current?.click()} className="underline font-semibold" style={{ color: 'var(--accent)' }}>
              {pendingImageUrl ? 'Image ready — click on page to place (or change)' : 'Pick image file'}
            </button>
          )}
          {tool === 'signature' && (
            <button onClick={() => setSigModalOpen(true)} className="underline font-semibold" style={{ color: 'var(--accent)' }}>
              {pendingSigUrl ? 'Signature ready — click on page to place' : 'Create / choose signature'}
            </button>
          )}
          {tool.startsWith('form_') && <span style={{ color: 'var(--text-muted)' }}>Drag a rectangle on the page to place an AcroForm field.</span>}
        </div>
      )}

      {/* Search Overlay Bar */}
      {searchOpen && (
        <div
          className="no-print flex items-center gap-2 px-4 py-2 border-b text-xs shrink-0"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <Search size={14} style={{ color: 'var(--text-muted)' }} />
          <input
            autoFocus
            type="text"
            aria-label="Find text in document"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (searchMatches.length) {
                  const next = e.shiftKey
                    ? (searchIdx - 1 + searchMatches.length) % searchMatches.length
                    : (searchIdx + 1) % searchMatches.length;
                  setSearchIdx(next);
                  jumpToPage(searchMatches[next].page);
                } else void handleSearch();
              }
            }}
            placeholder="Find text in document…"
            className="w-64 rounded border px-2.5 py-1 outline-none"
            style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
          />
          <button
            type="button"
            onClick={() => void handleSearch()}
            className="px-2.5 py-1 rounded font-semibold"
            style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            Find
          </button>
          {searchMatches.length > 0 && (
            <>
              <span className="font-mono-num" style={{ color: 'var(--text-muted)' }}>
                {searchIdx + 1} / {searchMatches.length}
              </span>
              <button
                type="button"
                aria-label="Previous search match"
                onClick={() => {
                  const prev = (searchIdx - 1 + searchMatches.length) % searchMatches.length;
                  setSearchIdx(prev);
                  jumpToPage(searchMatches[prev].page);
                }}
                className="p-1 rounded hover:opacity-75"
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                aria-label="Next search match"
                onClick={() => {
                  const next = (searchIdx + 1) % searchMatches.length;
                  setSearchIdx(next);
                  jumpToPage(searchMatches[next].page);
                }}
                className="p-1 rounded hover:opacity-75"
              >
                <ChevronRight size={14} />
              </button>
            </>
          )}
          <button type="button" aria-label="Close search" onClick={() => { setSearchOpen(false); setSearchMatches([]); }} className="ms-auto p-1 rounded hover:opacity-75">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {sidebarOpen && (
          <aside
            aria-label="Editor sidebar"
            className="no-print w-64 border-e flex-col shrink-0 hidden md:flex"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="grid grid-cols-4 border-b" style={{ borderColor: 'var(--border)' }}>
              {([
                ['thumbs', Layers, 'Pages'],
                ['outline', Bookmark, 'Outline'],
                ['comments', MessageSquare, 'Notes'],
                ['forms', FormInput, 'Forms'],
              ] as const).map(([id, Icon, label]) => (
                <button
                  key={id}
                  onClick={() => setSidebarTab(id)}
                  className="flex flex-col items-center gap-0.5 py-2 text-[10px] font-medium border-b-2"
                  style={{
                    borderColor: sidebarTab === id ? 'var(--accent)' : 'transparent',
                    color: sidebarTab === id ? 'var(--accent)' : 'var(--text-muted)',
                  }}
                >
                  <Icon size={14} />
                  {label}
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {sidebarTab === 'thumbs' &&
                activeTab.doc.pages.map((p, pageIdx) => (
                  <div
                    key={p.page_num ?? p.index ?? pageIdx}
                    onClick={() => jumpToPage(p.page_num)}
                    className="group rounded-xl border p-2 cursor-pointer transition-all"
                    style={{
                      borderColor: activeTab.currentPage === p.page_num ? 'var(--accent)' : 'var(--border)',
                      background: activeTab.currentPage === p.page_num ? 'var(--accent-soft)' : 'var(--surface-alt)',
                    }}
                  >
                    <div className="bg-white rounded-md overflow-hidden shadow-xs mb-1.5 border" style={{ borderColor: 'var(--border)' }}>
                      <img
                        src={api.pageRenderUrl(activeTab.doc.doc_id, p.page_num, 64, activeTab.version)}
                        alt={`Page ${p.page_num}`}
                        className="w-full h-auto block"
                        loading="lazy"
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold font-mono-num">Page {p.page_num}</span>
                      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100">
                        <button
                          type="button"
                          title="Rotate 90°"
                          aria-label={`Rotate page ${p.page_num} 90 degrees`}
                          onClick={(e) => {
                            e.stopPropagation();
                            pushOp({ id: uid(), type: 'page_rotate', page: p.page_num, degrees: 90 });
                            onToast('info', `Queued 90° rotation for page ${p.page_num}. Click Apply to save.`);
                          }}
                          className="p-1 rounded hover:bg-black/10"
                        >
                          <RotateCw size={11} />
                        </button>
                        {activeTab.doc.page_count > 1 && (
                          <button
                            type="button"
                            title="Delete page"
                            aria-label={`Delete page ${p.page_num}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              pushOp({ id: uid(), type: 'page_delete', page: p.page_num });
                              onToast('info', `Queued deletion of page ${p.page_num}. Click Apply to save.`);
                            }}
                            className="p-1 rounded hover:bg-red-500/20"
                            style={{ color: 'var(--danger)' }}
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}

              {sidebarTab === 'outline' && (
                <div className="space-y-2">
                  <div className="flex gap-1">
                    <input
                      type="text"
                      aria-label="New bookmark title"
                      value={newBookmarkTitle}
                      onChange={(e) => setNewBookmarkTitle(e.target.value)}
                      placeholder={`Bookmark p.${activeTab.currentPage}`}
                      className="flex-1 min-w-0 rounded border px-2 py-1 text-xs"
                      style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                      onKeyDown={(e) => { if (e.key === 'Enter') addBookmark(); }}
                    />
                    <button
                      onClick={addBookmark}
                      className="px-2 py-1 rounded text-xs font-semibold"
                      style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
                    >
                      Add
                    </button>
                  </div>
                  {activeTab.bookmarks.length === 0 ? (
                    <p className="text-xs py-6 text-center" style={{ color: 'var(--text-muted)' }}>
                      No bookmarks yet.
                    </p>
                  ) : (
                    activeTab.bookmarks.map((bm, i) => (
                      <div
                        key={i}
                        onClick={() => jumpToPage(bm.page)}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-xs cursor-pointer hover:opacity-85"
                        style={{
                          marginInlineStart: `${Math.min(24, (bm.level - 1) * 10)}px`,
                          background: 'var(--surface-alt)',
                          borderColor: 'var(--border)',
                        }}
                      >
                        <span className="truncate font-medium">{bm.title}</span>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>p.{bm.page}</span>
                          <button
                            type="button"
                            aria-label={`Delete bookmark ${bm.title}`}
                            onClick={(e) => { e.stopPropagation(); deleteBookmark(i); }}
                            className="p-0.5 opacity-60 hover:opacity-100"
                            style={{ color: 'var(--danger)' }}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {sidebarTab === 'comments' && (
                <div className="space-y-2">
                  {activeTab.doc.annotations.map((a, i) => (
                    <div
                      key={`a_${i}`}
                      onClick={() => jumpToPage(a.page)}
                      className="rounded-lg border p-2.5 text-xs cursor-pointer"
                      style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                    >
                      <div className="flex justify-between mb-1 font-semibold">
                        <span>{a.type}</span>
                        <span className="font-mono-num" style={{ color: 'var(--text-muted)' }}>p.{a.page}</span>
                      </div>
                      {a.contents && <p style={{ color: 'var(--text-muted)' }}>{a.contents}</p>}
                    </div>
                  ))}
                  {activeTab.ops.filter((o) => o.type === 'sticky_note' || o.type === 'markup').map((o, opIdx) => (
                    <div
                      key={o.id ?? opIdx}
                      className="rounded-lg border p-2.5 text-xs"
                      style={{ background: 'var(--accent-soft)', borderColor: 'var(--accent)' }}
                    >
                      <div className="flex justify-between font-semibold">
                        <span>Staged {o.type === 'sticky_note' ? 'Note' : o.subtype}</span>
                        <button type="button" aria-label="Remove staged annotation" onClick={() => removeOp(o.id)} style={{ color: 'var(--danger)' }}><Trash2 size={11} /></button>
                      </div>
                      {o.text && <p className="mt-1">{o.text}</p>}
                    </div>
                  ))}
                  {activeTab.doc.annotations.length === 0 &&
                    activeTab.ops.filter((o) => o.type === 'sticky_note' || o.type === 'markup').length === 0 && (
                      <p className="text-xs py-6 text-center" style={{ color: 'var(--text-muted)' }}>
                        No comments or highlights yet.
                      </p>
                    )}
                </div>
              )}

              {sidebarTab === 'forms' && (
                <div className="space-y-2">
                  {activeTab.doc.form_fields.map((f, i) => (
                    <div
                      key={`f_${i}`}
                      onClick={() => jumpToPage(f.page)}
                      className="rounded-lg border p-2.5 text-xs cursor-pointer"
                      style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                    >
                      <div className="flex justify-between font-semibold">
                        <span className="truncate">{f.name || f.type}</span>
                        <span className="font-mono-num text-[10px]" style={{ color: 'var(--accent)' }}>p.{f.page}</span>
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {f.type} {String(f.value) ? `• ${String(f.value)}` : ''}
                      </p>
                    </div>
                  ))}
                  {activeTab.ops.filter((o) => o.type === 'form_field').map((o, opIdx) => (
                    <div
                      key={o.id ?? opIdx}
                      className="rounded-lg border p-2.5 text-xs flex justify-between items-center"
                      style={{ background: 'var(--accent-soft)', borderColor: 'var(--accent)' }}
                    >
                      <span>Staged {o.fieldType}: {o.name}</span>
                      <button type="button" aria-label="Remove staged form field" onClick={() => removeOp(o.id)} style={{ color: 'var(--danger)' }}><Trash2 size={11} /></button>
                    </div>
                  ))}
                  {activeTab.doc.form_fields.length === 0 &&
                    activeTab.ops.filter((o) => o.type === 'form_field').length === 0 && (
                      <p className="text-xs py-6 text-center" style={{ color: 'var(--text-muted)' }}>
                        No form fields on this PDF. Use the Form menu to add fields.
                      </p>
                    )}
                </div>
              )}
            </div>
          </aside>
        )}

        {/* PDF Canvas Scroll Area */}
        <main
          ref={scrollContainerRef}
          className={`flex-1 overflow-auto p-6 flex flex-col items-center gap-6 ${showGrid ? 'canvas-grid-bg' : ''}`}
          style={{ background: 'var(--canvas-bg)' }}
        >
          {pdfDoc &&
            activeTab.doc.pages.map((pageInfo, pageIdx) => (
              <EditorPageView
                key={`${activeTab.doc.doc_id}_v${activeTab.version}_p${pageInfo.page_num ?? pageIdx}_${renderTick}`}
                pdfDoc={pdfDoc}
                pageInfo={pageInfo}
                zoom={activeTab.zoom}
                tool={tool}
                ops={activeTab.ops.filter((o) => o.page === pageInfo.page_num)}
                searchMatches={searchMatches.filter((m) => m.page === pageInfo.page_num)}
                showHoverBounds={settings.showHoverBounds}
                styleProps={{
                  color, fillColor, highlightColor, fontSize, fontFamily, textAlign,
                  strokeWidth, opacity, stampText, stampColor, redactOverlay,
                  pendingImageUrl, pendingSigUrl,
                }}
                onPushOp={pushOp}
                onRemoveOp={removeOp}
                onEditBlock={(block, clickedSpan) => {
                  const initialSpan = clickedSpan || (block.spans && block.spans.length > 0 ? block.spans[0] : null);
                  const spanDrafts: Record<string, string> = {};
                  if (block.spans && block.spans.length > 0) {
                    for (const sp of block.spans) {
                      spanDrafts[sp.span_id] = sp.decoded_text ?? sp.text;
                    }
                  }
                  const initialText = initialSpan
                    ? (initialSpan.decoded_text ?? initialSpan.text)
                    : (block.decoded_text ?? block.text);
                  setEditingBlock({
                    page: pageInfo.page_num,
                    block,
                    activeSpan: initialSpan,
                    spanDrafts,
                    draft: initialText,
                    cursorPos: initialText.length,
                    showHandwriting: false,
                  });
                }}
                onOpenWriteTamil={(pt) => {
                  setWriteTamilModal({
                    page: pageInfo.page_num,
                    x: pt.x,
                    y: pt.y,
                    text: '',
                    cursorPos: 0,
                    font: TAMIL_UNICODE_FONTS.some((f) => f.toLowerCase() === fontFamily.toLowerCase()) ||
                      detectedDocFonts.some((f) => f.value.toLowerCase() === fontFamily.toLowerCase())
                      ? fontFamily
                      : preferredTamilFont,
                    fontSize,
                    color,
                  });
                }}
                onClearPendingImage={() => { setPendingImageUrl(null); setTool('select'); }}
                onClearPendingSig={() => { setPendingSigUrl(null); setTool('select'); }}
                onRequestPrompt={openPrompt}
                onToast={onToast}
              />
            ))}
        </main>
      </div>

      {/* Bottom Status Bar */}
      <footer
        className="no-print flex items-center justify-between gap-4 px-4 h-10 border-t text-xs shrink-0"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2">
          <button
            onClick={() => setSidebarOpen((v) => !v)}
            className="px-2 py-1 rounded border text-[11px] font-medium"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            {sidebarOpen ? 'Hide Panel' : 'Show Panel'}
          </button>
          <button
            type="button"
            onClick={() => setShowGrid((v) => !v)}
            className="p-1.5 rounded hover:opacity-80"
            style={{ color: showGrid ? 'var(--accent)' : 'var(--text-muted)' }}
            title="Toggle Grid Overlay"
            aria-label="Toggle grid overlay"
          >
            <Grid3x3 size={14} />
          </button>
          {activeTab.ops.length > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
              {activeTab.ops.length} staged edit{activeTab.ops.length === 1 ? '' : 's'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button type="button" aria-label="Previous page" onClick={() => jumpToPage(activeTab.currentPage - 1)} disabled={activeTab.currentPage <= 1} className="p-1 rounded disabled:opacity-30">
            <ChevronLeft size={15} />
          </button>
          <span className="font-mono-num flex items-center gap-1">
            <input
              type="number"
              aria-label="Current page number"
              min={1}
              max={activeTab.doc.page_count}
              value={activeTab.currentPage}
              onChange={(e) => jumpToPage(Number(e.target.value) || 1)}
              className="w-11 text-center rounded border py-0.5 text-xs"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <span style={{ color: 'var(--text-muted)' }}>/ {activeTab.doc.page_count}</span>
          </span>
          <button type="button" aria-label="Next page" onClick={() => jumpToPage(activeTab.currentPage + 1)} disabled={activeTab.currentPage >= activeTab.doc.page_count} className="p-1 rounded disabled:opacity-30">
            <ChevronRight size={15} />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => changeZoom(-0.15)} className="p-1 rounded hover:opacity-80" title="Zoom out" aria-label="Zoom out">
            <ZoomOut size={15} />
          </button>
          <button type="button" onClick={() => setZoom(1.1)} className="font-mono-num w-12 text-center font-medium" title="Reset zoom">
            {Math.round(activeTab.zoom * 100)}%
          </button>
          <button type="button" onClick={() => changeZoom(0.15)} className="p-1 rounded hover:opacity-80" title="Zoom in" aria-label="Zoom in">
            <ZoomIn size={15} />
          </button>
          <button
            type="button"
            onClick={() => {
              const containerW = scrollContainerRef.current?.clientWidth || 900;
              const pageW = activeTab.doc.pages[0]?.width || 595;
              setZoom((containerW - 64) / pageW);
            }}
            className="p-1 rounded hover:opacity-80 hidden sm:inline-flex"
            title="Fit Width"
            aria-label="Fit width"
          >
            <Maximize2 size={14} />
          </button>
        </div>
      </footer>

      {/* Hidden Image Picker */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        aria-label="Upload image to place on PDF"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const reader = new FileReader();
          reader.onload = () => {
            setPendingImageUrl(String(reader.result));
            setTool('image');
            onToast('info', 'Click anywhere on a page to place the image.');
          };
          reader.readAsDataURL(f);
          e.target.value = '';
        }}
      />

      {/* Signature Modal */}
      {sigModalOpen && (
        <SignaturePadModal
          savedSignatures={savedSignatures}
          onSaveSignature={onSaveSignature}
          onDeleteSaved={onDeleteSignature}
          onSelectSignature={(url) => {
            setPendingSigUrl(url);
            setSigModalOpen(false);
            setTool('signature');
            onToast('info', 'Click anywhere on a page to place your signature.');
          }}
          onClose={() => setSigModalOpen(false)}
        />
      )}

      {/* Inline Text Block / Span Replacement Modal */}
      {editingBlock && (() => {
        const spans = editingBlock.block.spans || [];
        const activeSpan = editingBlock.activeSpan;
        const origFont = activeSpan?.font || editingBlock.block.font;
        const origFontFamily = activeSpan?.font_family || cleanFontFamily(origFont);
        const origFontXref = activeSpan?.font_xref ?? undefined;
        const origBold = activeSpan?.bold ?? /bold/i.test(origFont);
        const origItalic = activeSpan?.italic ?? /italic|oblique/i.test(origFont);
        const origSize = activeSpan?.size || editingBlock.block.size || fontSize;
        const origColor = activeSpan?.color || editingBlock.block.color || color;
        const activeFontLabel = formatActiveFontLabel(activeSpan, editingBlock.block);

        const updateActiveDraft = (nextText: string, nextCursor: number) => {
          setEditingBlock((prev) => {
            if (!prev) return null;
            const nextSpanDrafts = { ...prev.spanDrafts };
            if (prev.activeSpan) {
              nextSpanDrafts[prev.activeSpan.span_id] = nextText;
            }
            return {
              ...prev,
              draft: nextText,
              cursorPos: nextCursor,
              spanDrafts: nextSpanDrafts,
            };
          });
        };

        const handleHwInsert = (inserted: string) => {
          const curPos = editTextareaRef.current?.selectionStart ?? editingBlock.cursorPos ?? editingBlock.draft.length;
          const composed = composeTamilInput(editingBlock.draft, curPos, inserted);
          updateActiveDraft(composed.text, composed.cursor);
          setTimeout(() => {
            if (editTextareaRef.current) {
              editTextareaRef.current.selectionStart = composed.cursor;
              editTextareaRef.current.selectionEnd = composed.cursor;
            }
          }, 0);
        };

        const handleHwBackspace = () => {
          const curPos = editTextareaRef.current?.selectionStart ?? editingBlock.cursorPos ?? editingBlock.draft.length;
          const next = backspaceTamilGrapheme(editingBlock.draft, curPos);
          updateActiveDraft(next.text, next.cursor);
          setTimeout(() => {
            if (editTextareaRef.current) {
              editTextareaRef.current.selectionStart = next.cursor;
              editTextareaRef.current.selectionEnd = next.cursor;
            }
          }, 0);
        };

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
            aria-label={`Edit Text Block (Page ${editingBlock.page})`}
          >
            <div
              className={`w-full ${editingBlock.showHandwriting ? 'max-w-2xl' : 'max-w-lg'} rounded-2xl border p-6 shadow-2xl max-h-[92vh] overflow-y-auto`}
              style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="flex justify-between items-center mb-2">
                <h3 className="font-semibold text-base">Edit Text Block (Page {editingBlock.page})</h3>
                <button type="button" aria-label="Close edit text dialog" onClick={() => setEditingBlock(null)}><X size={18} /></button>
              </div>

              {/* Active Font Preservation Badge */}
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <span
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium"
                  style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                >
                  <span className="w-2.5 h-2.5 rounded-full border" style={{ background: origColor, borderColor: 'var(--border)' }} />
                  Preserving Font: <strong>{activeFontLabel}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setEditingBlock((prev) => (prev ? { ...prev, showHandwriting: !prev.showHandwriting } : null))}
                  className="px-3 py-1 rounded-lg border text-xs font-semibold transition-colors"
                  style={{
                    background: editingBlock.showHandwriting ? 'var(--accent)' : 'var(--surface-alt)',
                    color: editingBlock.showHandwriting ? 'var(--accent-fg)' : 'var(--text)',
                    borderColor: editingBlock.showHandwriting ? 'var(--accent)' : 'var(--border-strong)',
                  }}
                >
                  ✍ Handwritten Tamil Keyboard
                </button>
              </div>

              {/* Per-Span Switcher for Multi-Font / Multi-Span Blocks */}
              {spans.length > 1 && (
                <div className="mb-3 space-y-1.5">
                  <span className="text-[11px] font-semibold block" style={{ color: 'var(--text-muted)' }}>
                    Spans in this block ({spans.length}) — select span to edit without altering sibling fonts:
                  </span>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-2 rounded-xl border" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
                    {spans.map((sp) => {
                      const isAct = activeSpan?.span_id === sp.span_id;
                      const spVal = editingBlock.spanDrafts[sp.span_id] ?? sp.decoded_text ?? sp.text;
                      const spLabel = sp.font_family || cleanFontFamily(sp.font);
                      return (
                        <button
                          key={sp.span_id}
                          type="button"
                          onClick={() =>
                            setEditingBlock((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    activeSpan: sp,
                                    draft: spVal,
                                    cursorPos: spVal.length,
                                  }
                                : null
                            )
                          }
                          className="text-start px-2.5 py-1 rounded-lg border text-xs transition-colors max-w-full"
                          style={{
                            background: isAct ? 'var(--accent-soft)' : 'var(--surface)',
                            borderColor: isAct ? 'var(--accent)' : 'var(--border)',
                          }}
                        >
                          <span className="font-semibold truncate block max-w-[200px]">{spVal}</span>
                          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {spLabel} • {sp.size}pt
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <p className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>
                Only the edited span is updated using its original font; sibling spans and document layout remain unchanged.
              </p>
              <textarea
                ref={editTextareaRef}
                rows={4}
                autoFocus
                aria-label="Text block content"
                value={editingBlock.draft}
                onChange={(e) => {
                  const pos = e.target.selectionStart ?? e.target.value.length;
                  updateActiveDraft(e.target.value, pos);
                }}
                onSelect={(e) => {
                  const pos = (e.target as HTMLTextAreaElement).selectionStart ?? editingBlock.draft.length;
                  setEditingBlock((prev) => (prev ? { ...prev, cursorPos: pos } : null));
                }}
                className="w-full rounded-xl border p-3 text-sm outline-none mb-3"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
              />

              {editingBlock.showHandwriting && (
                <div className="mb-3">
                  <TamilHandwritingKeyboard
                    compact
                    activeFontLabel={activeFontLabel}
                    activeColor={origColor}
                    onInsert={handleHwInsert}
                    onBackspace={handleHwBackspace}
                    onSpace={() => handleHwInsert(' ')}
                    onClose={() => setEditingBlock((prev) => (prev ? { ...prev, showHandwriting: false } : null))}
                  />
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setEditingBlock(null)} className="px-4 py-2 rounded-lg border text-sm" style={{ borderColor: 'var(--border)' }}>Cancel</button>
                <button
                  type="button"
                  onClick={() => {
                    if (spans.length > 1) {
                      const changedSpans = spans.filter((sp) => {
                        const orig = sp.decoded_text ?? sp.text;
                        const edited = editingBlock.spanDrafts[sp.span_id];
                        return edited !== undefined && edited !== orig;
                      });
                      const toStage = changedSpans.length > 0
                        ? changedSpans
                        : activeSpan
                          ? [activeSpan]
                          : [];
                      for (const sp of toStage) {
                        const txt = editingBlock.spanDrafts[sp.span_id] ?? editingBlock.draft;
                        const spFont = sp.font;
                        const spFam = sp.font_family || cleanFontFamily(spFont);
                        const spBold = sp.bold ?? /bold/i.test(spFont);
                        const spItalic = sp.italic ?? /italic|oblique/i.test(spFont);
                        pushOp({
                          id: uid(),
                          type: 'text_replace',
                          page: editingBlock.page,
                          span_id: sp.span_id,
                          rect: sp.bbox,
                          text: txt,
                          font: spFont,
                          fontFamily: spFam,
                          fontXref: sp.font_xref ?? undefined,
                          bold: spBold,
                          italic: spItalic,
                          fontSize: sp.size || fontSize,
                          color: sp.color || color,
                          align: textAlign,
                          preserve_other_spans: true,
                          fill: null,
                        });
                      }
                    } else {
                      pushOp({
                        id: uid(),
                        type: 'text_replace',
                        page: editingBlock.page,
                        span_id: activeSpan?.span_id,
                        rect: activeSpan?.bbox || editingBlock.block.bbox,
                        text: editingBlock.draft,
                        font: origFont,
                        fontFamily: origFontFamily,
                        fontXref: origFontXref,
                        bold: origBold,
                        italic: origItalic,
                        fontSize: origSize,
                        color: origColor,
                        align: textAlign,
                        preserve_other_spans: true,
                        fill: null,
                      });
                    }
                    setEditingBlock(null);
                    onToast('success', 'Text replacement staged with original font. Click Apply or Export PDF + Word to commit.');
                  }}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold"
                  style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  <Check size={15} /> Stage Edit
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Write Tamil (Handwritten) Placement Modal */}
      {writeTamilModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Write Tamil (Page ${writeTamilModal.page})`}
        >
          <div
            className="w-full max-w-2xl rounded-2xl border p-6 shadow-2xl max-h-[92vh] overflow-y-auto space-y-3"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex justify-between items-center">
              <h3 className="font-semibold text-base">✍ Write Handwritten Tamil on Page {writeTamilModal.page}</h3>
              <button type="button" aria-label="Close write Tamil dialog" onClick={() => setWriteTamilModal(null)}>
                <X size={18} />
              </button>
            </div>

            <div className="grid sm:grid-cols-3 gap-2 text-xs">
              <label className="block">
                <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>Tamil Font</span>
                <select
                  aria-label="Tamil placement font"
                  value={writeTamilModal.font}
                  onChange={(e) => setWriteTamilModal({ ...writeTamilModal, font: e.target.value })}
                  className="mt-1 w-full rounded-lg border px-2.5 py-1.5 text-xs"
                  style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                >
                  {TAMIL_UNICODE_FONTS.map((f) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                  {detectedDocFonts.map((f) => (
                    <option key={f.value} value={f.value}>{f.label}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>Font Size</span>
                <input
                  type="number"
                  min={8}
                  max={96}
                  value={writeTamilModal.fontSize}
                  onChange={(e) => setWriteTamilModal({ ...writeTamilModal, fontSize: Number(e.target.value) || 14 })}
                  className="mt-1 w-full rounded-lg border px-2.5 py-1.5 text-xs"
                  style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                />
              </label>
              <label className="block">
                <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>Color</span>
                <input
                  type="color"
                  value={writeTamilModal.color}
                  onChange={(e) => setWriteTamilModal({ ...writeTamilModal, color: e.target.value })}
                  className="mt-1 w-full h-8 rounded-lg border cursor-pointer"
                  style={{ borderColor: 'var(--border)' }}
                />
              </label>
            </div>

            <textarea
              ref={writeTamilTextareaRef}
              rows={3}
              aria-label="Handwritten Tamil text draft"
              placeholder="Write letters below with your mouse or type Tamil Unicode…"
              value={writeTamilModal.text}
              onChange={(e) =>
                setWriteTamilModal({
                  ...writeTamilModal,
                  text: e.target.value,
                  cursorPos: e.target.selectionStart ?? e.target.value.length,
                })
              }
              onSelect={(e) =>
                setWriteTamilModal((prev) =>
                  prev ? { ...prev, cursorPos: (e.target as HTMLTextAreaElement).selectionStart ?? prev.text.length } : null
                )
              }
              className="w-full rounded-xl border p-3 text-base outline-none"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
            />

            <TamilHandwritingKeyboard
              activeFontLabel={`${writeTamilModal.font} • ${writeTamilModal.fontSize}pt`}
              activeColor={writeTamilModal.color}
              onInsert={(inserted) => {
                const cur = writeTamilTextareaRef.current?.selectionStart ?? writeTamilModal.cursorPos ?? writeTamilModal.text.length;
                const composed = composeTamilInput(writeTamilModal.text, cur, inserted);
                setWriteTamilModal({ ...writeTamilModal, text: composed.text, cursorPos: composed.cursor });
              }}
              onBackspace={() => {
                const cur = writeTamilTextareaRef.current?.selectionStart ?? writeTamilModal.cursorPos ?? writeTamilModal.text.length;
                const next = backspaceTamilGrapheme(writeTamilModal.text, cur);
                setWriteTamilModal({ ...writeTamilModal, text: next.text, cursorPos: next.cursor });
              }}
              onSpace={() => {
                const cur = writeTamilTextareaRef.current?.selectionStart ?? writeTamilModal.cursorPos ?? writeTamilModal.text.length;
                const composed = composeTamilInput(writeTamilModal.text, cur, ' ');
                setWriteTamilModal({ ...writeTamilModal, text: composed.text, cursorPos: composed.cursor });
              }}
            />

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setWriteTamilModal(null)} className="px-4 py-2 rounded-lg border text-sm" style={{ borderColor: 'var(--border)' }}>
                Cancel
              </button>
              <button
                type="button"
                disabled={!writeTamilModal.text.trim()}
                onClick={() => {
                  const chosenFont = writeTamilModal.font || preferredTamilFont || 'Nirmala UI';
                  pushOp({
                    id: uid(),
                    type: 'text_add',
                    page: writeTamilModal.page,
                    x: writeTamilModal.x,
                    y: writeTamilModal.y,
                    width: 260,
                    height: 80,
                    text: writeTamilModal.text.normalize('NFC'),
                    font: chosenFont,
                    fontFamily: chosenFont,
                    fontSize: writeTamilModal.fontSize,
                    color: writeTamilModal.color,
                    align: textAlign,
                  });
                  setWriteTamilModal(null);
                  onToast('success', 'Handwritten Tamil text staged on page. Click Apply or Export PDF + Word.');
                }}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-40"
                style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                <Check size={15} /> Place Tamil Text
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking Prompt Modal */}
      {promptState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-label={promptState.title}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const trimmed = promptValue.trim();
              const err = promptState.validate ? promptState.validate(trimmed) : (!trimmed ? 'Value cannot be empty.' : null);
              if (err) {
                setPromptError(err);
                return;
              }
              promptState.onConfirm(trimmed);
              setPromptState(null);
            }}
            className="w-full max-w-md rounded-2xl border p-6 shadow-2xl space-y-4"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-base">{promptState.title}</h3>
              <button
                type="button"
                aria-label="Close prompt"
                onClick={() => setPromptState(null)}
                className="p-1 rounded-lg hover:opacity-75"
              >
                <X size={18} />
              </button>
            </div>
            <label className="block text-xs space-y-1.5">
              <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>
                {promptState.label}
              </span>
              <input
                autoFocus
                type="text"
                value={promptValue}
                onChange={(e) => {
                  setPromptValue(e.target.value);
                  if (promptError) setPromptError(null);
                }}
                placeholder={promptState.placeholder}
                className="w-full rounded-xl border px-3 py-2 text-sm outline-none"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
              />
            </label>
            {promptError && (
              <p className="text-xs font-medium" style={{ color: 'var(--danger)' }}>
                {promptError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPromptState(null)}
                className="px-4 py-2 rounded-lg border text-sm font-medium"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg text-sm font-semibold"
                style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                Confirm
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

// ─── Individual Interactive Page Renderer ──────────────────────────────────────

const EditorPageView: React.FC<{
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageInfo: TabSession['doc']['pages'][number];
  zoom: number;
  tool: EditorTool;
  ops: EditorOp[];
  searchMatches: any[];
  showHoverBounds: boolean;
  styleProps: any;
  onPushOp: (op: EditorOp) => void;
  onRemoveOp: (id: string) => void;
  onEditBlock: (block: TextBlock, span?: TextSpan) => void;
  onOpenWriteTamil: (pt: { x: number; y: number }) => void;
  onClearPendingImage: () => void;
  onClearPendingSig: () => void;
  onRequestPrompt: (cfg: PromptModalState) => void;
  onToast: (kind: ToastMessage['kind'], text: string) => void;
}> = ({
  pdfDoc, pageInfo, zoom, tool, ops, searchMatches, showHoverBounds, styleProps,
  onPushOp, onRemoveOp, onEditBlock, onOpenWriteTamil, onClearPendingImage, onClearPendingSig, onRequestPrompt, onToast,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: pageInfo.width * zoom, h: pageInfo.height * zoom });
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const [penPoints, setPenPoints] = useState<[number, number][]>([]);

  useEffect(() => {
    let cancelled = false;
    let renderTask: any = null;
    pdfDoc.getPage(pageInfo.page_num).then((page) => {
      if (cancelled || !canvasRef.current) return;
      const viewport = page.getViewport({ scale: zoom });
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const canvas = canvasRef.current;
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      setSize({ w: viewport.width, h: viewport.height });
      const ctx = canvas.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderTask = page.render({ canvasContext: ctx, viewport });
      renderTask.promise.catch(() => {});
    });
    return () => {
      cancelled = true;
      renderTask?.cancel?.();
    };
  }, [pdfDoc, pageInfo.page_num, zoom]);

  const toPdfPt = (e: React.PointerEvent<SVGSVGElement | HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) / zoom,
      y: (e.clientY - r.top) / zoom,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (tool === 'select' || tool === 'edit_text') return;
    const pt = toPdfPt(e);
    if (tool === 'write_tamil') {
      onOpenWriteTamil(pt);
      return;
    }
    if (tool === 'add_text') {
      onRequestPrompt({
        title: 'Add Text Box',
        label: 'Enter text to add',
        placeholder: 'Type text…',
        defaultValue: '',
        onConfirm: (txt) => {
          onPushOp({
            id: uid(), type: 'text_add', page: pageInfo.page_num,
            x: pt.x, y: pt.y, width: 220, height: 60, text: txt,
            font: styleProps.fontFamily, fontSize: styleProps.fontSize,
            color: styleProps.color, align: styleProps.textAlign,
          });
        },
      });
      return;
    }
    if (tool === 'sticky_note') {
      onRequestPrompt({
        title: 'Add Sticky Note',
        label: 'Enter sticky note comment',
        placeholder: 'Write note…',
        defaultValue: '',
        onConfirm: (txt) => {
          onPushOp({ id: uid(), type: 'sticky_note', page: pageInfo.page_num, x: pt.x, y: pt.y, text: txt, author: 'Chuvadi Studio User' });
        },
      });
      return;
    }
    if (tool === 'stamp') {
      onPushOp({
        id: uid(), type: 'stamp', page: pageInfo.page_num,
        x: Math.max(0, pt.x - 75), y: Math.max(0, pt.y - 22),
        width: 150, height: 44, text: styleProps.stampText || 'APPROVED',
        color: styleProps.stampColor || '#059669', opacity: 0.85,
      });
      return;
    }
    if (tool === 'image' && styleProps.pendingImageUrl) {
      onPushOp({
        id: uid(), type: 'image', page: pageInfo.page_num,
        x: pt.x, y: pt.y, width: 160, height: 120, dataUrl: styleProps.pendingImageUrl,
      });
      onClearPendingImage();
      return;
    }
    if (tool === 'signature' && styleProps.pendingSigUrl) {
      onPushOp({
        id: uid(), type: 'signature', page: pageInfo.page_num,
        x: pt.x - 75, y: pt.y - 25, width: 150, height: 50, dataUrl: styleProps.pendingSigUrl,
      });
      onClearPendingSig();
      return;
    }
    if (tool === 'pen') {
      setPenPoints([[pt.x, pt.y]]);
    }
    setDragStart(pt);
    setDragCurrent(pt);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragStart) return;
    const pt = toPdfPt(e);
    setDragCurrent(pt);
    if (tool === 'pen') {
      setPenPoints((prev) => [...prev, [pt.x, pt.y]]);
    }
  };

  const handlePointerUp = () => {
    if (!dragStart || !dragCurrent) {
      setDragStart(null);
      setDragCurrent(null);
      setPenPoints([]);
      return;
    }
    const x0 = Math.min(dragStart.x, dragCurrent.x);
    const y0 = Math.min(dragStart.y, dragCurrent.y);
    const w = Math.abs(dragCurrent.x - dragStart.x);
    const h = Math.abs(dragCurrent.y - dragStart.y);

    if (tool === 'pen' && penPoints.length >= 2) {
      onPushOp({
        id: uid(), type: 'draw_path', page: pageInfo.page_num,
        points: penPoints, color: styleProps.color, width: styleProps.strokeWidth, opacity: styleProps.opacity,
      });
    } else if (tool === 'line' || tool === 'arrow') {
      if (w > 4 || h > 4) {
        onPushOp({
          id: uid(), type: 'shape', shape: tool, page: pageInfo.page_num,
          x: dragStart.x, y: dragStart.y, x2: dragCurrent.x, y2: dragCurrent.y,
          color: styleProps.color, strokeWidth: styleProps.strokeWidth, opacity: styleProps.opacity,
        });
      }
    } else if ((tool === 'rect' || tool === 'ellipse') && w > 4 && h > 4) {
      onPushOp({
        id: uid(), type: 'shape', shape: tool, page: pageInfo.page_num,
        x: x0, y: y0, width: w, height: h, color: styleProps.color,
        fillColor: styleProps.fillColor, strokeWidth: styleProps.strokeWidth, opacity: styleProps.opacity,
      });
    } else if (['highlight', 'underline', 'squiggly', 'strikeout'].includes(tool) && w > 4 && h > 4) {
      onPushOp({
        id: uid(), type: 'markup', subtype: tool, page: pageInfo.page_num,
        rect: [x0, y0, x0 + w, y0 + h], color: styleProps.highlightColor, opacity: 0.45,
      });
    } else if (tool === 'redact' && w > 4 && h > 4) {
      onPushOp({
        id: uid(), type: 'redact_box', page: pageInfo.page_num,
        rect: [x0, y0, x0 + w, y0 + h], color: styleProps.color, overlayText: styleProps.redactOverlay,
      });
    } else if (tool === 'link' && w > 4 && h > 4) {
      onRequestPrompt({
        title: 'Create Link',
        label: 'Enter URL (https://...) or page number (e.g. 2)',
        placeholder: 'https://example.com or 2',
        defaultValue: '',
        validate: (val) => {
          if (!val) return 'Please enter a URL or page number.';
          if (/^\d+$/.test(val)) {
            return Number(val) >= 1 ? null : 'Page number must be at least 1.';
          }
          if (/^(https?:\/\/|mailto:)/i.test(val)) return null;
          return 'URL must start with http://, https://, or mailto:, or be a page number.';
        },
        onConfirm: (target) => {
          const asPage = /^\d+$/.test(target);
          onPushOp({
            id: uid(), type: 'link', page: pageInfo.page_num,
            rect: [x0, y0, x0 + w, y0 + h],
            kind: asPage ? 'goto' : 'uri',
            uri: asPage ? undefined : target,
            targetPage: asPage ? Number(target) : undefined,
          });
        },
      });
    } else if (tool.startsWith('form_') && w > 8 && h > 8) {
      const ft = tool.replace('form_', '');
      onRequestPrompt({
        title: `Add ${ft} Field`,
        label: `Field name for ${ft}`,
        placeholder: `${ft}_${pageInfo.page_num}_${ops.length + 1}`,
        defaultValue: `${ft}_${pageInfo.page_num}_${ops.length + 1}`,
        onConfirm: (name) => {
          onPushOp({
            id: uid(), type: 'form_field', page: pageInfo.page_num,
            fieldType: ft, name, rect: [x0, y0, x0 + w, y0 + h],
            options: ft === 'dropdown' ? ['Option 1', 'Option 2', 'Option 3'] : undefined,
          });
        },
      });
    }

    setDragStart(null);
    setDragCurrent(null);
    setPenPoints([]);
  };

  const cursorClass = tool === 'select' ? 'cursor-default' : tool === 'edit_text' ? 'cursor-text' : 'cursor-crosshair';

  return (
    <div
      id={`chuvadi-page-${pageInfo.page_num}`}
      className="relative bg-white rounded-sm shrink-0"
      style={{ width: size.w, height: size.h, boxShadow: 'var(--shadow-md)' }}
    >
      <canvas ref={canvasRef} className="block" />

      {tool === 'edit_text' &&
        (pageInfo.text_blocks || []).map((b, i) => {
          const spans = b.spans;
          if (spans && spans.length > 1) {
            return (
              <React.Fragment key={`blk_${i}`}>
                {spans.map((sp, sIdx) => (
                  <div
                    key={sp.span_id || `blk_${i}_sp_${sIdx}`}
                    data-testid={`editor-span-${sp.span_id || `${i}_${sIdx}`}`}
                    onClick={() => onEditBlock(b, sp)}
                    title={`Click to edit span (${cleanFontFamily(sp.font_family || sp.font)} • ${sp.size}pt)`}
                    className="absolute cursor-pointer transition-colors rounded-xs hover:bg-cyan-400/25"
                    style={{
                      left: sp.bbox[0] * zoom,
                      top: sp.bbox[1] * zoom,
                      width: Math.max(8, (sp.bbox[2] - sp.bbox[0]) * zoom),
                      height: Math.max(8, (sp.bbox[3] - sp.bbox[1]) * zoom),
                      border: showHoverBounds ? '1px dashed rgba(0, 153, 204, 0.55)' : '1px solid transparent',
                    }}
                  />
                ))}
              </React.Fragment>
            );
          }
          const singleSpan = spans && spans.length === 1 ? spans[0] : undefined;
          return (
            <div
              key={singleSpan?.span_id || i}
              data-testid={singleSpan?.span_id ? `editor-span-${singleSpan.span_id}` : `editor-block-${i}`}
              onClick={() => onEditBlock(b, singleSpan)}
              title={`Click to edit (${cleanFontFamily(singleSpan?.font_family || singleSpan?.font || b.font)} • ${singleSpan?.size || b.size}pt)`}
              className="absolute cursor-pointer transition-colors rounded-xs hover:bg-cyan-400/20"
              style={{
                left: b.bbox[0] * zoom,
                top: b.bbox[1] * zoom,
                width: (b.bbox[2] - b.bbox[0]) * zoom,
                height: (b.bbox[3] - b.bbox[1]) * zoom,
                border: showHoverBounds ? '1px dashed rgba(0, 153, 204, 0.5)' : '1px solid transparent',
              }}
            />
          );
        })}

      <svg
        width={size.w}
        height={size.h}
        viewBox={`0 0 ${pageInfo.width} ${pageInfo.height}`}
        className={`absolute inset-0 ${cursorClass}`}
        style={{ pointerEvents: tool === 'edit_text' ? 'none' : 'auto', touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      >
        {searchMatches.map((m, mIdx) => (
          <rect
            key={m.id ?? mIdx}
            x={m.rect[0]}
            y={m.rect[1]}
            width={m.rect[2] - m.rect[0]}
            height={m.rect[3] - m.rect[1]}
            fill="rgba(250, 204, 21, 0.45)"
            stroke="#eab308"
            strokeWidth={0.8}
          />
        ))}

        {ops.map((op, opIdx) => {
          const opKey = op.id ?? opIdx;
          const ox = op.x ?? 0;
          const oy = op.y ?? 0;
          const ow = op.width ?? 0;
          const oh = op.height ?? 0;
          const fs = op.fontSize ?? 14;
          const r: [number, number, number, number] = op.rect ?? [0, 0, 0, 0];
          if (op.type === 'text_add') {
            return (
              <g key={opKey} onDoubleClick={() => onRemoveOp(op.id)} style={{ cursor: 'pointer' }}>
                <text x={ox} y={oy + fs} fontSize={fs} fill={op.color} fontFamily={op.fontFamily || op.font}>
                  {op.text}
                </text>
              </g>
            );
          }
          if (op.type === 'text_replace') {
            return (
              <g key={opKey}>
                <rect x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill="#ffffff" stroke="#0099cc" strokeDasharray="3 2" strokeWidth={0.8} />
                <text x={r[0]} y={r[1] + fs} fontSize={fs} fill={op.color} fontFamily={op.fontFamily || op.font}>{op.text}</text>
              </g>
            );
          }
          if (op.type === 'draw_path') {
            const d = op.points.map((p: number[], i: number) => `${i === 0 ? 'M' : 'L'} ${p[0]} ${p[1]}`).join(' ');
            return <path key={opKey} d={d} fill="none" stroke={op.color} strokeWidth={op.width} strokeOpacity={op.opacity} strokeLinecap="round" strokeLinejoin="round" />;
          }
          if (op.type === 'shape') {
            if (op.shape === 'rect') return <rect key={opKey} x={ox} y={oy} width={ow} height={oh} stroke={op.color} fill={op.fillColor === 'transparent' ? 'none' : op.fillColor} strokeWidth={op.strokeWidth} opacity={op.opacity} />;
            if (op.shape === 'ellipse') return <ellipse key={opKey} cx={ox + ow / 2} cy={oy + oh / 2} rx={ow / 2} ry={oh / 2} stroke={op.color} fill={op.fillColor === 'transparent' ? 'none' : op.fillColor} strokeWidth={op.strokeWidth} opacity={op.opacity} />;
            return <line key={opKey} x1={ox} y1={oy} x2={op.x2} y2={op.y2} stroke={op.color} strokeWidth={op.strokeWidth} opacity={op.opacity} />;
          }
          if (op.type === 'markup') {
            const [x0, y0, x1, y1] = r;
            if (op.subtype === 'highlight') return <rect key={opKey} x={x0} y={y0} width={x1 - x0} height={y1 - y0} fill={op.color} opacity={0.4} />;
            if (op.subtype === 'strikeout') return <line key={opKey} x1={x0} y1={(y0 + y1) / 2} x2={x1} y2={(y0 + y1) / 2} stroke={op.color} strokeWidth={2} />;
            return <line key={opKey} x1={x0} y1={y1} x2={x1} y2={y1} stroke={op.color} strokeWidth={2} strokeDasharray={op.subtype === 'squiggly' ? '3 2' : undefined} />;
          }
          if (op.type === 'sticky_note') {
            return (
              <g key={opKey} onClick={() => onToast('info', `Note: ${op.text}`)}>
                <rect x={ox} y={oy} width={18} height={18} rx={3} fill="#fef08a" stroke="#ca8a04" strokeWidth={1.2} />
                <line x1={ox + 4} y1={oy + 6} x2={ox + 14} y2={oy + 6} stroke="#854d0e" strokeWidth={1.2} />
                <line x1={ox + 4} y1={oy + 11} x2={ox + 12} y2={oy + 11} stroke="#854d0e" strokeWidth={1.2} />
              </g>
            );
          }
          if (op.type === 'image' || op.type === 'signature') {
            return <image key={opKey} href={op.dataUrl} x={ox} y={oy} width={ow} height={oh} preserveAspectRatio="xMidYMid meet" />;
          }
          if (op.type === 'stamp') {
            return (
              <g key={opKey}>
                <rect x={ox} y={oy} width={ow} height={oh} fill="none" stroke={op.color} strokeWidth={2.5} opacity={op.opacity} />
                <text x={ox + ow / 2} y={oy + oh / 2 + 6} textAnchor="middle" fontSize={18} fontWeight="bold" fill={op.color} opacity={op.opacity}>{op.text}</text>
              </g>
            );
          }
          if (op.type === 'redact_box') {
            return (
              <g key={opKey}>
                <rect x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill={op.color || '#000000'} />
                {op.overlayText && (
                  <text x={(r[0] + r[2]) / 2} y={(r[1] + r[3]) / 2 + 3} textAnchor="middle" fontSize={9} fill="#fff" fontWeight="bold">{op.overlayText}</text>
                )}
              </g>
            );
          }
          if (op.type === 'link') {
            return <rect key={opKey} x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill="rgba(0, 153, 204, 0.12)" stroke="#0099cc" strokeDasharray="4 2" />;
          }
          if (op.type === 'form_field') {
            return (
              <g key={opKey}>
                <rect x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill="rgba(224, 242, 254, 0.7)" stroke="#0d1b3e" strokeWidth={1} />
                <text x={r[0] + 4} y={r[1] + 12} fontSize={8} fill="#0d1b3e">{op.fieldType}: {op.name}</text>
              </g>
            );
          }
          return null;
        })}

        {dragStart && dragCurrent && tool === 'pen' && penPoints.length > 1 && (
          <path
            d={penPoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0]} ${p[1]}`).join(' ')}
            fill="none"
            stroke={styleProps.color}
            strokeWidth={styleProps.strokeWidth}
            strokeOpacity={styleProps.opacity}
          />
        )}
        {dragStart && dragCurrent && ['line', 'arrow'].includes(tool) && (
          <line x1={dragStart.x} y1={dragStart.y} x2={dragCurrent.x} y2={dragCurrent.y} stroke={styleProps.color} strokeWidth={styleProps.strokeWidth} />
        )}
        {dragStart && dragCurrent && !['pen', 'line', 'arrow'].includes(tool) && (
          <rect
            x={Math.min(dragStart.x, dragCurrent.x)}
            y={Math.min(dragStart.y, dragCurrent.y)}
            width={Math.abs(dragCurrent.x - dragStart.x)}
            height={Math.abs(dragCurrent.y - dragStart.y)}
            fill={tool === 'redact' ? 'rgba(0,0,0,0.65)' : tool === 'highlight' ? 'rgba(253,224,71,0.35)' : 'rgba(0,153,204,0.12)'}
            stroke={tool === 'redact' ? '#dc2626' : '#0099cc'}
            strokeDasharray="3 2"
          />
        )}
      </svg>
    </div>
  );
};
