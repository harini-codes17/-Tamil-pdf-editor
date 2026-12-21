import React, { useEffect, useState } from 'react';
import {
  Languages, Loader2, ShieldCheck,
  AlertTriangle, Copy, FileText, FileSpreadsheet, Sparkles, BookOpen,
} from 'lucide-react';
import type {
  TamilAnalysisMode,
  TamilAnalysisResponse,
  TamilDatasetSummary,
  TamilStylePreset,
  TamilTab,
  TamilValidationReport,
  ToastMessage,
} from '../../types';
import { api, downloadBlob } from '../../lib/api';
import { formatBytes } from '../../lib/storage';
import { FileDropzone } from '../../components/Common';
import { TamilHandwritingKeyboard } from './handwriting/TamilHandwritingKeyboard';
import { backspaceTamilGrapheme, composeTamilInput } from './handwriting/tamilComposer';
import { TamilMarkingPreview } from './TamilMarkingPreview';

export type { TamilTab };

export const TamilStudioView: React.FC<{
  initialTab?: TamilTab;
  onTabChange?: (tab: TamilTab) => void;
  onToast: (kind: ToastMessage['kind'], text: string) => void;
}> = ({ initialTab = 'converter', onTabChange, onToast }) => {
  const [activeTab, setActiveTab] = useState<TamilTab>(initialTab);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [pageRange, setPageRange] = useState('');

  // Converter options
  const [analysisMode, setAnalysisMode] = useState<TamilAnalysisMode>('auto');
  const [stylePreset, setStylePreset] = useState<TamilStylePreset>('preserve_template');
  const [decodeLegacyFonts, setDecodeLegacyFonts] = useState(true);
  const [cleanOcrArtifacts, setCleanOcrArtifacts] = useState(true);
  const [includePageBorders, setIncludePageBorders] = useState(false);

  // Built-in dataset indicator
  const [datasetSummary, setDatasetSummary] = useState<TamilDatasetSummary | null>(null);

  // Handwritten Tamil scratchpad drawer
  const [scratchpadOpen, setScratchpadOpen] = useState(false);
  const [scratchText, setScratchText] = useState('');
  const [scratchCursor, setScratchCursor] = useState(0);

  // Results
  const [busyAnalyze, setBusyAnalyze] = useState(false);
  const [busyExport, setBusyExport] = useState<'txt' | 'docx' | null>(null);
  const [analysis, setAnalysis] = useState<TamilAnalysisResponse | null>(null);

  const [busyValidate, setBusyValidate] = useState(false);
  const [validationReport, setValidationReport] = useState<TamilValidationReport | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    let active = true;
    api
      .getTamilDataset(false)
      .then((summary) => {
        if (active && summary && typeof summary.standard247Count === 'number') {
          setDatasetSummary(summary);
        }
      })
      .catch(() => {
        // Optional metadata indicator; ignore if unavailable
      });
    return () => {
      active = false;
    };
  }, []);

  const switchTab = (next: TamilTab) => {
    setActiveTab(next);
    onTabChange?.(next);
  };

  const handleAnalyze = async () => {
    if (!file) return onToast('warning', 'Select a Tamil PDF file to analyze.');
    setBusyAnalyze(true);
    setAnalysis(null);
    try {
      const result = await api.analyzeTamilPdf(file, {
        password: password || undefined,
        pageRange: pageRange.trim() || undefined,
        analysisMode,
        decodeLegacyFonts,
        cleanOcrArtifacts,
        includeCharacters: true,
        includePageImages: true,
        dpi: 150,
      });
      setAnalysis(result);
      onToast(
        'success',
        `Analyzed ${result.pageCount} page${result.pageCount === 1 ? '' : 's'} (${result.modeUsed}).`
      );
    } catch (e: any) {
      onToast('error', e?.message || 'Tamil PDF analysis failed.');
    } finally {
      setBusyAnalyze(false);
    }
  };

  const handleDownloadTxt = async () => {
    if (!file) return onToast('warning', 'Select a Tamil PDF file to export.');
    setBusyExport('txt');
    try {
      const res = await api.exportTamilTxt(file, {
        password: password || undefined,
        pageRange: pageRange.trim() || undefined,
        analysisMode,
        decodeLegacyFonts,
        cleanOcrArtifacts,
      });
      downloadBlob(res.blob, res.filename);
      onToast('success', `Downloaded ${res.filename}`);
    } catch (e: any) {
      onToast('error', e?.message || 'Failed to export Tamil .txt file.');
    } finally {
      setBusyExport(null);
    }
  };

  const handleDownloadDocx = async () => {
    if (!file) return onToast('warning', 'Select a Tamil PDF file to export.');
    setBusyExport('docx');
    try {
      const res = await api.exportTamilDocx(file, {
        password: password || undefined,
        pageRange: pageRange.trim() || undefined,
        analysisMode,
        stylePreset,
        includePageBorders,
        decodeLegacyFonts,
        cleanOcrArtifacts,
      });
      downloadBlob(res.blob, res.filename);
      onToast('success', `Downloaded ${res.filename}`);
    } catch (e: any) {
      onToast('error', e?.message || 'Failed to export Tamil .docx file.');
    } finally {
      setBusyExport(null);
    }
  };

  const handleValidate = async () => {
    if (!file) return onToast('warning', 'Select a PDF file to inspect.');
    setBusyValidate(true);
    setValidationReport(null);
    try {
      const report = await api.validateTamilPdf(file, password || undefined);
      setValidationReport(report);
      onToast('info', `Assessment: ${report.report.assessment}`);
    } catch (e: any) {
      onToast('error', e?.message || 'Tamil PDF validation failed.');
    } finally {
      setBusyValidate(false);
    }
  };

  const totalRegions = analysis?.pages.reduce((acc, p) => acc + (p.regions?.length ?? 0), 0) ?? 0;
  const totalWords = analysis?.pages.reduce((acc, p) => acc + (p.words?.length ?? 0), 0) ?? 0;
  const totalChars = analysis?.pages.reduce((acc, p) => acc + (p.characters?.length ?? 0), 0) ?? 0;

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold flex items-center gap-2">
            <Languages size={24} style={{ color: 'var(--accent)' }} /> Tamil Studio (தமிழ் ஸ்டுடியோ)
          </h2>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            Visual &amp; text Tamil PDF-to-Word/Text converter with character/region markings, Unicode validator, and handwritten Tamil pad.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {datasetSummary && (
            <span
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-[11px] font-semibold"
              data-testid="tamil-dataset-badge"
              style={{
                background: 'var(--surface)',
                borderColor: 'var(--border)',
                color: 'var(--text-muted)',
              }}
            >
              <BookOpen size={13} style={{ color: 'var(--accent)' }} />
              Built-in Dataset: {datasetSummary.standard247Count} Tamil Letters • {datasetSummary.granthaCount} Grantha • {datasetSummary.numeralCount} Numerals
            </span>
          )}
          <button
            type="button"
            onClick={() => setScratchpadOpen((v) => !v)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors"
            style={{
              background: scratchpadOpen ? 'var(--accent-soft)' : 'var(--surface)',
              borderColor: scratchpadOpen ? 'var(--accent)' : 'var(--border)',
              color: scratchpadOpen ? 'var(--accent)' : 'var(--text)',
            }}
          >
            ✍ Handwritten Tamil Pad
          </button>
        </div>
      </div>

      {/* Mode Tabs */}
      <div
        role="tablist"
        aria-label="Tamil Studio modes"
        className="inline-flex p-1 rounded-xl border gap-1"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'converter'}
          data-testid="tamil-tab-converter"
          onClick={() => switchTab('converter')}
          className="px-4 py-2 rounded-lg text-xs font-semibold transition-colors"
          style={{
            background: activeTab === 'converter' ? 'var(--accent)' : 'transparent',
            color: activeTab === 'converter' ? 'var(--accent-fg)' : 'var(--text-muted)',
          }}
        >
          Tamil PDF Converter (.txt / .docx)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'validator'}
          data-testid="tamil-tab-validator"
          onClick={() => switchTab('validator')}
          className="px-4 py-2 rounded-lg text-xs font-semibold transition-colors"
          style={{
            background: activeTab === 'validator' ? 'var(--accent)' : 'transparent',
            color: activeTab === 'validator' ? 'var(--accent-fg)' : 'var(--text-muted)',
          }}
        >
          Unicode &amp; Font Validator
        </button>
      </div>

      {scratchpadOpen && (
        <div className="rounded-2xl border p-5 space-y-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-semibold text-sm">✍ Handwritten Tamil Scratchpad &amp; Unicode Verifier</h3>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Write Tamil letters with your mouse to compose normalized NFC Unicode Tamil text offline.
              </p>
            </div>
            <button
              type="button"
              disabled={!scratchText}
              onClick={() => {
                navigator.clipboard?.writeText(scratchText).catch(() => {});
                onToast('success', 'Copied Tamil Unicode text to clipboard.');
              }}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg border text-xs font-semibold disabled:opacity-40"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-alt)' }}
            >
              <Copy size={13} /> Copy Text
            </button>
          </div>
          <textarea
            rows={2}
            aria-label="Handwritten Tamil scratchpad text"
            value={scratchText}
            onChange={(e) => {
              setScratchText(e.target.value);
              setScratchCursor(e.target.selectionStart ?? e.target.value.length);
            }}
            placeholder="Recognized Tamil text appears here…"
            className="w-full rounded-xl border p-3 text-base outline-none"
            style={{ background: 'var(--surface-alt)', borderColor: 'var(--border-strong)' }}
          />
          <TamilHandwritingKeyboard
            activeFontLabel="Nirmala UI (NFC Unicode)"
            onInsert={(ins) => {
              const composed = composeTamilInput(scratchText, scratchCursor, ins);
              setScratchText(composed.text);
              setScratchCursor(composed.cursor);
            }}
            onBackspace={() => {
              const next = backspaceTamilGrapheme(scratchText, scratchCursor);
              setScratchText(next.text);
              setScratchCursor(next.cursor);
            }}
            onSpace={() => {
              const composed = composeTamilInput(scratchText, scratchCursor, ' ');
              setScratchText(composed.text);
              setScratchCursor(composed.cursor);
            }}
            onClose={() => setScratchpadOpen(false)}
          />
        </div>
      )}

      {/* Shared Upload Card */}
      <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <FileDropzone
          compact={Boolean(file)}
          label={file ? `${file.name} (${formatBytes(file.size)})` : 'Drop a Tamil PDF file here or click to browse'}
          sublabel="Supports Unicode Tamil PDFs, legacy Tamil fonts (Bamini, TSCII, TAB, TAM), and scanned/visual pages"
          onFiles={(incoming) => {
            setFile(incoming[0] || null);
            setAnalysis(null);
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
          {activeTab === 'converter' && (
            <label className="block">
              <span className="font-semibold">Page Range (optional)</span>
              <input
                type="text"
                value={pageRange}
                onChange={(e) => setPageRange(e.target.value)}
                placeholder="e.g. 1-5 or 1,3,5 (blank = all)"
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              />
            </label>
          )}
        </div>
      </div>

      {activeTab === 'converter' && (
        <div className="space-y-5">
          {/* Converter Options & Action Bar */}
          <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
            <div className="grid sm:grid-cols-2 gap-3 text-xs">
              <label className="block">
                <span className="font-semibold">Analysis Mode</span>
                <select
                  aria-label="Analysis Mode"
                  value={analysisMode}
                  onChange={(e) => setAnalysisMode(e.target.value as TamilAnalysisMode)}
                  className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                  style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                >
                  <option value="auto">Auto (Embedded Text + Legacy + Visual OCR)</option>
                  <option value="text">Text Only (Embedded Unicode &amp; Legacy Fonts)</option>
                  <option value="visual">Visual OCR Only (Rendered Page Glyphs)</option>
                </select>
              </label>
              <label className="block">
                <span className="font-semibold">Word (.docx) Layout Preset</span>
                <select
                  aria-label="Layout Preset"
                  value={stylePreset}
                  onChange={(e) => setStylePreset(e.target.value as TamilStylePreset)}
                  className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                  style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                >
                  <option value="preserve_template">Preserve Original Template &amp; Geometry</option>
                  <option value="book_qa">Book Q&amp;A Study Format</option>
                  <option value="clean_document">Clean Document Flow</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={decodeLegacyFonts}
                  onChange={(e) => setDecodeLegacyFonts(e.target.checked)}
                />
                <span>Decode legacy Tamil fonts (Bamini, TSCII, TAB/TAM)</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cleanOcrArtifacts}
                  onChange={(e) => setCleanOcrArtifacts(e.target.checked)}
                />
                <span>Clean OCR artifacts &amp; normalize Tamil NFC</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includePageBorders}
                  onChange={(e) => setIncludePageBorders(e.target.checked)}
                />
                <span>Include page borders in .docx</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                data-testid="analyze-tamil-pdf-btn"
                onClick={handleAnalyze}
                disabled={busyAnalyze || !file}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm disabled:opacity-50"
                style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                {busyAnalyze ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                {busyAnalyze ? 'Analyzing & Converting…' : 'Analyze & Convert PDF'}
              </button>

              <button
                type="button"
                data-testid="download-tamil-txt-btn"
                onClick={handleDownloadTxt}
                disabled={busyExport !== null || !file}
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl border font-semibold text-sm disabled:opacity-50"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-alt)', color: 'var(--text)' }}
              >
                {busyExport === 'txt' ? <Loader2 size={15} className="animate-spin" /> : <FileText size={15} />}
                {busyExport === 'txt' ? 'Exporting .txt…' : 'Download .txt'}
              </button>

              <button
                type="button"
                data-testid="download-tamil-docx-btn"
                onClick={handleDownloadDocx}
                disabled={busyExport !== null || !file}
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl border font-semibold text-sm disabled:opacity-50"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-alt)', color: 'var(--text)' }}
              >
                {busyExport === 'docx' ? <Loader2 size={15} className="animate-spin" /> : <FileSpreadsheet size={15} />}
                {busyExport === 'docx' ? 'Exporting .docx…' : 'Download .docx'}
              </button>
            </div>
          </div>

          {/* Analysis Results: Stats + Interactive Marking Preview + Converted Tamil Text */}
          {analysis && (
            <div className="space-y-5">
              <div
                className="rounded-2xl border p-4 grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
              >
                <div>
                  <span className="block" style={{ color: 'var(--text-muted)' }}>Mode Used</span>
                  <strong className="uppercase">{analysis.modeUsed}</strong>
                </div>
                <div>
                  <span className="block" style={{ color: 'var(--text-muted)' }}>Assessment</span>
                  <strong>{analysis.assessment}</strong>
                </div>
                <div>
                  <span className="block" style={{ color: 'var(--text-muted)' }}>Pages</span>
                  <strong className="font-mono-num">{analysis.pageCount}</strong>
                </div>
                <div>
                  <span className="block" style={{ color: 'var(--text-muted)' }}>Markings (R / W / C)</span>
                  <strong className="font-mono-num">
                    {totalRegions} / {totalWords} / {totalChars}
                  </strong>
                </div>
                <div>
                  <span className="block" style={{ color: 'var(--text-muted)' }}>Tamil Characters</span>
                  <strong className="font-mono-num">
                    {analysis.stats?.tamil_char_count ??
                      (analysis.stats as Record<string, any> | undefined)?.tamilCharCount ??
                      totalChars}
                  </strong>
                </div>
              </div>

              <div className="grid lg:grid-cols-12 gap-5 items-start">
                <div
                  className="lg:col-span-7 rounded-2xl border p-4 space-y-3"
                  style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-semibold text-sm">Visual Marking Preview</h3>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {analysis.filename} ({formatBytes(analysis.sizeBytes)})
                    </span>
                  </div>
                  <TamilMarkingPreview pages={analysis.pages} filename={analysis.filename} />
                </div>

                <div
                  className="lg:col-span-5 rounded-2xl border p-4 space-y-3"
                  style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-semibold text-sm">Converted Unicode Tamil Output</h3>
                    <button
                      type="button"
                      disabled={!analysis.convertedText}
                      onClick={() => {
                        navigator.clipboard?.writeText(analysis.convertedText).catch(() => {});
                        onToast('success', 'Copied converted Tamil text to clipboard.');
                      }}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-semibold disabled:opacity-40"
                      style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-alt)' }}
                    >
                      <Copy size={12} /> Copy
                    </button>
                  </div>
                  <textarea
                    readOnly
                    rows={18}
                    data-testid="tamil-converted-text-preview"
                    aria-label="Converted Unicode Tamil text preview"
                    value={analysis.convertedText}
                    placeholder="No Tamil text extracted from this document."
                    className="w-full rounded-xl border p-3 text-sm leading-relaxed font-mono outline-none"
                    style={{
                      background: 'var(--surface-alt)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text)',
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'validator' && (
        <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <button
            type="button"
            onClick={handleValidate}
            disabled={busyValidate || !file}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm disabled:opacity-50"
            style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            {busyValidate ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
            {busyValidate ? 'Inspecting PDF…' : 'Validate Tamil Unicode & Fonts'}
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
