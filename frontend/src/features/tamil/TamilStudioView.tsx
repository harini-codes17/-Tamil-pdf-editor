import React, { useEffect, useState } from 'react';
import {
  BookOpen, CheckCircle2, Download, FileSpreadsheet, Languages, Loader2, ShieldCheck,
  AlertTriangle,
} from 'lucide-react';
import type { TamilConversionStats, TamilValidationReport, ToastMessage } from '../../types';
import { api, downloadBlob } from '../../lib/api';
import { formatBytes } from '../../lib/storage';
import { FileDropzone } from '../../components/Common';

export type TamilTab = 'converter' | 'validator';

export const TamilStudioView: React.FC<{
  initialTab?: TamilTab;
  onToast: (kind: ToastMessage['kind'], text: string) => void;
}> = ({ initialTab = 'converter', onToast }) => {
  const [tab, setTab] = useState<TamilTab>(initialTab);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');

  // Converter options
  const [stylePreset, setStylePreset] = useState<'book_qa' | 'clean_document'>('book_qa');
  const [pageRange, setPageRange] = useState('');
  const [includePageBorders, setIncludePageBorders] = useState(true);
  const [cleanOcrArtifacts, setCleanOcrArtifacts] = useState(true);
  const [strictUnicode, setStrictUnicode] = useState(false);

  // Results
  const [busy, setBusy] = useState(false);
  const [conversionResult, setConversionResult] = useState<{
    filename: string;
    sizeBytes: number;
    stats: TamilConversionStats | null;
    blob: Blob;
  } | null>(null);
  const [validationReport, setValidationReport] = useState<TamilValidationReport | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const handleConvert = async () => {
    if (!file) return onToast('warning', 'Select a Tamil PDF file to convert.');
    setBusy(true);
    setConversionResult(null);
    try {
      const res = await api.convertTamilPdfToWord(file, {
        password: password || undefined,
        pageRange: pageRange.trim() || undefined,
        stylePreset,
        includePageBorders,
        cleanOcrArtifacts,
        strictUnicode,
      });
      setConversionResult({
        filename: res.filename,
        sizeBytes: res.blob.size,
        stats: res.stats,
        blob: res.blob,
      });
      downloadBlob(res.blob, res.filename);
      onToast('success', `Converted "${file.name}" to ${res.filename}`);
    } catch (e: any) {
      onToast('error', e?.message || 'Tamil PDF-to-Word conversion failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleValidate = async () => {
    if (!file) return onToast('warning', 'Select a PDF file to inspect.');
    setBusy(true);
    setValidationReport(null);
    try {
      const report = await api.validateTamilPdf(file, password || undefined);
      setValidationReport(report);
      onToast('info', `Assessment: ${report.report.assessment}`);
    } catch (e: any) {
      onToast('error', e?.message || 'Tamil PDF validation failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold flex items-center gap-2">
            <Languages size={24} style={{ color: 'var(--accent)' }} /> Tamil Studio (தமிழ் ஸ்டுடியோ)
          </h2>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            Native in-process Tamil PDF-to-Word (.docx) converter with Nirmala UI complex-script shaping &amp; /ToUnicode glyph validator.
          </p>
        </div>

        <div
          className="flex gap-1 p-1 rounded-xl border"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            onClick={() => setTab('converter')}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors"
            style={{
              background: tab === 'converter' ? 'var(--accent)' : 'transparent',
              color: tab === 'converter' ? 'var(--accent-fg)' : 'var(--text-muted)',
            }}
          >
            <FileSpreadsheet size={14} /> PDF to Word (.docx)
          </button>
          <button
            type="button"
            onClick={() => setTab('validator')}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors"
            style={{
              background: tab === 'validator' ? 'var(--accent)' : 'transparent',
              color: tab === 'validator' ? 'var(--accent-fg)' : 'var(--text-muted)',
            }}
          >
            <ShieldCheck size={14} /> Unicode Validator
          </button>
        </div>
      </div>

      {/* Shared Upload Card */}
      <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <FileDropzone
          compact={Boolean(file)}
          label={file ? `${file.name} (${formatBytes(file.size)})` : 'Drop a Tamil PDF file here or click to browse'}
          sublabel="Supports Unicode Tamil PDFs, Q&A / study books, tables, and scanned fallbacks"
          onFiles={(incoming) => {
            setFile(incoming[0] || null);
            setConversionResult(null);
            setValidationReport(null);
          }}
        />
        <div className="grid sm:grid-cols-2 gap-3 text-xs">
          <label className="block">
            <span className="font-semibold">PDF Password (optional)</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Leave blank if unencrypted"
              className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
          </label>
          {tab === 'converter' && (
            <label className="block">
              <span className="font-semibold">Page Range (optional, e.g. 1-5)</span>
              <input
                type="text"
                value={pageRange}
                onChange={(e) => setPageRange(e.target.value)}
                placeholder="All pages"
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              />
            </label>
          )}
        </div>
      </div>

      {tab === 'converter' && (
        <div className="rounded-2xl border p-5 space-y-5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div>
            <h3 className="font-semibold text-sm mb-2 flex items-center gap-2">
              <BookOpen size={15} style={{ color: 'var(--accent)' }} /> Document Style Preset
            </h3>
            <div className="grid sm:grid-cols-2 gap-3 text-xs">
              {([
                [
                  'book_qa',
                  'Book & Q/A Study Layout',
                  'Highlights numbered questions, MCQ options, section headings, tables, and optional page borders using Nirmala UI.',
                ],
                [
                  'clean_document',
                  'Clean Document Layout',
                  'Preserves headings, paragraphs, lists, and tables in a clean continuous editable Word layout.',
                ],
              ] as const).map(([id, title, desc]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setStylePreset(id)}
                  className="text-start rounded-xl border p-3.5 transition-all"
                  style={{
                    background: stylePreset === id ? 'var(--accent-soft)' : 'var(--surface-alt)',
                    borderColor: stylePreset === id ? 'var(--accent)' : 'var(--border)',
                  }}
                >
                  <div className="font-bold mb-1">{title}</div>
                  <div style={{ color: 'var(--text-muted)' }}>{desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-5 text-xs">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includePageBorders}
                onChange={(e) => setIncludePageBorders(e.target.checked)}
              />
              Include decorative page borders
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={cleanOcrArtifacts}
                onChange={(e) => setCleanOcrArtifacts(e.target.checked)}
              />
              Normalize NFC &amp; clean doubled vowel-sign artifacts
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={strictUnicode}
                onChange={(e) => setStrictUnicode(e.target.checked)}
              />
              Strict Unicode (reject non-Unicode/scanned PDFs)
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleConvert}
              disabled={busy || !file}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm disabled:opacity-50"
              style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              {busy ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
              {busy ? 'Converting to Word…' : 'Convert Tamil PDF to Word (.docx)'}
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('validator');
                if (file) void handleValidate();
              }}
              disabled={busy || !file}
              className="px-4 py-2.5 rounded-xl border text-xs font-semibold disabled:opacity-50"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-alt)' }}
            >
              Check Unicode Readiness First
            </button>
          </div>

          {conversionResult && (
            <div
              className="rounded-xl border p-4 space-y-3"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--success)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm font-semibold" style={{ color: 'var(--success)' }}>
                  <CheckCircle2 size={18} />
                  <span>Ready: {conversionResult.filename} ({formatBytes(conversionResult.sizeBytes)})</span>
                </div>
                <button
                  type="button"
                  onClick={() => downloadBlob(conversionResult.blob, conversionResult.filename)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold"
                  style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  <Download size={13} /> Download Again
                </button>
              </div>
              {conversionResult.stats && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                  <div className="rounded-lg border p-2.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                    <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>Pages Converted</span>
                    <strong className="font-mono-num">{conversionResult.stats.pages_converted ?? '—'}</strong>
                  </div>
                  <div className="rounded-lg border p-2.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                    <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>Paragraphs</span>
                    <strong className="font-mono-num">{conversionResult.stats.paragraphs_written ?? '—'}</strong>
                  </div>
                  <div className="rounded-lg border p-2.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                    <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>Tables</span>
                    <strong className="font-mono-num">{conversionResult.stats.tables_written ?? 0}</strong>
                  </div>
                  <div className="rounded-lg border p-2.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                    <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>Tamil Chars</span>
                    <strong className="font-mono-num">{conversionResult.stats.tamil_char_count ?? 0}</strong>
                  </div>
                  <div className="rounded-lg border p-2.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                    <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>Visual Warnings</span>
                    <strong className="font-mono-num">{conversionResult.stats.visual_order_warnings ?? 0}</strong>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'validator' && (
        <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <button
            type="button"
            onClick={handleValidate}
            disabled={busy || !file}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm disabled:opacity-50"
            style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
            {busy ? 'Inspecting PDF…' : 'Validate Tamil Unicode & Fonts'}
          </button>

          {validationReport && (
            <div className="rounded-xl border p-5 space-y-4" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold text-sm">
                  Report — {validationReport.filename} ({formatBytes(validationReport.sizeBytes)})
                </h3>
                <span
                  className="px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider"
                  style={{
                    background: 'var(--surface)',
                    color:
                      validationReport.report.assessment === 'unicode_ready'
                        ? 'var(--success)'
                        : validationReport.report.assessment === 'glyph_warning'
                          ? 'var(--danger)'
                          : 'var(--warning)',
                  }}
                >
                  {validationReport.report.assessment}
                </span>
              </div>

              <p className="text-sm">{validationReport.report.recommendation}</p>

              <div className="grid sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                  <span className="block" style={{ color: 'var(--text-muted)' }}>/ToUnicode CMap</span>
                  <strong>{validationReport.report.hasToUnicodeCMap ? 'Present' : 'Missing'}</strong>
                </div>
                <div className="rounded-xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                  <span className="block" style={{ color: 'var(--text-muted)' }}>Tamil Unicode (U+0B80–0BFF)</span>
                  <strong>{validationReport.report.hasTamilUnicodeCodepoints ? 'Detected' : 'Not detected'}</strong>
                </div>
                <div className="rounded-xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                  <span className="block" style={{ color: 'var(--text-muted)' }}>Tamil Characters</span>
                  <strong className="font-mono-num">{validationReport.report.tamilCharCount ?? 0}</strong>
                </div>
                <div className="rounded-xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                  <span className="block" style={{ color: 'var(--text-muted)' }}>Legacy Font Hint</span>
                  <strong>{validationReport.report.legacyTamilFontHint ?? 'None'}</strong>
                </div>
              </div>

              {validationReport.report.fontNamesDetected?.length > 0 && (
                <div className="text-xs">
                  <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>Detected Fonts: </span>
                  <span className="font-mono">{validationReport.report.fontNamesDetected.join(', ')}</span>
                </div>
              )}

              {validationReport.report.sampleTextPreview && (
                <div className="rounded-xl border p-3 text-xs space-y-1" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                  <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>Extracted Text Preview</span>
                  <p className="whitespace-pre-wrap leading-relaxed">{validationReport.report.sampleTextPreview}</p>
                </div>
              )}

              {validationReport.report.assessment !== 'unicode_ready' && (
                <div className="flex items-start gap-2 text-xs" style={{ color: 'var(--warning)' }}>
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  <span>
                    Non-Unicode or scanned PDFs can still be converted to Word using fallback mode (page snapshots + diagnostic notice).
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
