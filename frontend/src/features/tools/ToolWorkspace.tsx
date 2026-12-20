import React, { useState } from 'react';
import {
  ArrowLeft, ArrowUp, ArrowDown, Trash2, RotateCw, Plus, CheckCircle2,
  Download, Loader2, AlertTriangle, ShieldAlert, Search, Eye,
} from 'lucide-react';
import type { ToastMessage, ToolId } from '../../types';
import { api, downloadBlob } from '../../lib/api';
import { formatBytes } from '../../lib/storage';
import { IMAGE_FILTERS, PII_CATEGORIES, TOOL_CATALOG } from '../../lib/toolCatalog';
import { FileDropzone } from '../../components/Common';
import { TOOL_ICONS } from './ToolsHub';

interface Props {
  toolId: ToolId;
  onBack: () => void;
  onToast: (kind: ToastMessage['kind'], text: string) => void;
}

export const ToolWorkspace: React.FC<Props> = ({ toolId, onBack, onToast }) => {
  const meta = TOOL_CATALOG.find((t) => t.id === toolId)!;
  const [files, setFiles] = useState<File[]>([]);
  const [secondFile, setSecondFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [resultNote, setResultNote] = useState<string | null>(null);
  const [password, setPassword] = useState('');

  // Tool-specific options
  const [splitMode, setSplitMode] = useState<'ranges' | 'every_page' | 'by_size'>('ranges');
  const [splitRanges, setSplitRanges] = useState('1-2');
  const [splitMaxMb, setSplitMaxMb] = useState(5);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [splitRtl, setSplitRtl] = useState(false);

  const [compressPreset, setCompressPreset] = useState<'smallest' | 'balanced' | 'high_quality' | 'keep_original'>('balanced');
  const [flattenMode, setFlattenMode] = useState<'annotations' | 'rasterize'>('annotations');
  const [flattenDpi, setFlattenDpi] = useState(150);
  const [excelMode, setExcelMode] = useState<'tables_only' | 'full_page'>('tables_only');
  const [imgFormat, setImgFormat] = useState<'png' | 'jpeg' | 'webp'>('png');
  const [imgDpi, setImgDpi] = useState(150);
  const [imgQuality, setImgQuality] = useState(85);
  const [extractQuality, setExtractQuality] = useState<'full' | 'capped'>('full');
  const [pageSize, setPageSize] = useState<'a4' | 'letter' | 'fit'>('a4');
  const [imgOpts, setImgOpts] = useState<{ filter: string; rotate: number }[]>([]);

  // Security & Protect
  const [userPwd, setUserPwd] = useState('');
  const [ownerPwd, setOwnerPwd] = useState('');
  const [allowPrint, setAllowPrint] = useState(true);
  const [allowCopy, setAllowCopy] = useState(false);
  const [allowModify, setAllowModify] = useState(false);

  // Watermark
  const [wmText, setWmText] = useState('CONFIDENTIAL');
  const [wmOpacity, setWmOpacity] = useState(0.25);
  const [wmAngle, setWmAngle] = useState(-45);
  const [wmSize, setWmSize] = useState(48);
  const [wmColor, setWmColor] = useState('#0D1B3E');
  const [wmTile, setWmTile] = useState(false);
  const [wmImage, setWmImage] = useState<File | null>(null);

  // Header / Footer / Bates
  const [hfHeaderLeft, setHfHeaderLeft] = useState('');
  const [hfHeaderCenter, setHfHeaderCenter] = useState('');
  const [hfHeaderRight, setHfHeaderRight] = useState('');
  const [hfFooterLeft, setHfFooterLeft] = useState('');
  const [hfFooterCenter, setHfFooterCenter] = useState('Page {page} of {total}');
  const [hfFooterRight, setHfFooterRight] = useState('');
  const [batesEnabled, setBatesEnabled] = useState(false);
  const [batesPrefix, setBatesPrefix] = useState('DOC-');
  const [batesStart, setBatesStart] = useState(1);
  const [batesDigits, setBatesDigits] = useState(6);

  // Metadata
  const [metaTitle, setMetaTitle] = useState('');
  const [metaAuthor, setMetaAuthor] = useState('');
  const [metaSubject, setMetaSubject] = useState('');
  const [metaKeywords, setMetaKeywords] = useState('');
  const [metaClear, setMetaClear] = useState(false);

  // Organize plan
  const [orgPlan, setOrgPlan] = useState<{ kind: 'source' | 'blank'; page: number; rotation: number }[]>([]);

  // Redaction
  const [redactCats, setRedactCats] = useState<string[]>(['email', 'phone', 'ssn', 'credit_card']);
  const [redactKeywords, setRedactKeywords] = useState('');
  const [redactMatches, setRedactMatches] = useState<any[] | null>(null);
  const [redactColor, setRedactColor] = useState('#000000');
  const [redactOverlay, setRedactOverlay] = useState('REDACTED');
  const [redactWarning, setRedactWarning] = useState<string | null>(null);

  // Find & Replace
  const [frQuery, setFrQuery] = useState('');
  const [frReplace, setFrReplace] = useState('');
  const [frMatchCase, setFrMatchCase] = useState(false);
  const [frMatches, setFrMatches] = useState<any[] | null>(null);

  // Compare
  const [compareResult, setCompareResult] = useState<any | null>(null);
  const [compareView, setCompareView] = useState<'side' | 'overlay'>('side');
  const [comparePageIdx, setComparePageIdx] = useState(0);

  // OCR (in-process word boxes)
  const [ocrLang, setOcrLang] = useState('eng');
  const [ocrWordBoxesJson, setOcrWordBoxesJson] = useState('');

  const moveFile = (idx: number, dir: -1 | 1) => {
    const nxt = [...files];
    const target = idx + dir;
    if (target < 0 || target >= nxt.length) return;
    [nxt[idx], nxt[target]] = [nxt[target], nxt[idx]];
    setFiles(nxt);
    if (imgOpts.length === nxt.length) {
      const no = [...imgOpts];
      [no[idx], no[target]] = [no[target], no[idx]];
      setImgOpts(no);
    }
  };

  const handleLoadOrganizePages = async (f: File) => {
    setFiles([f]);
    setBusy(true);
    try {
      const info = await api.uploadDocument(f, password || undefined);
      setOrgPlan(info.pages.map((p) => ({ kind: 'source', page: p.page_num, rotation: 0 })));
      await api.deleteDocument(info.doc_id);
    } catch (e: any) {
      onToast('error', e.message || 'Could not inspect PDF pages.');
    } finally {
      setBusy(false);
    }
  };

  const runAction = async () => {
    setBusy(true);
    setResultNote(null);
    try {
      const fd = new FormData();
      if (toolId === 'merge') {
        if (files.length < 2) throw new Error('Upload at least 2 PDF files to merge.');
        files.forEach((f) => fd.append('files', f));
        const res = await api.postFormBlob('/tools/merge', fd, 'chuvadi-merged.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote(`Merged ${files.length} PDFs (${formatBytes(res.blob.size)}).`);
      } else if (toolId === 'split') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        fd.append('mode', splitMode);
        fd.append('ranges', splitRanges);
        fd.append('max_size_mb', String(splitMaxMb));
        if (password) fd.append('password', password);
        const res = await api.postFormBlob('/tools/split', fd, 'split.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote(`Split complete — downloaded ${res.filename} (${formatBytes(res.blob.size)}).`);
      } else if (toolId === 'split_middle') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        fd.append('split_ratio', String(splitRatio));
        fd.append('rtl', String(splitRtl));
        const res = await api.postFormBlob('/tools/split-middle', fd, 'split_middle.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote(`Split spreads at ${Math.round(splitRatio * 100)}% — ${formatBytes(res.blob.size)}.`);
      } else if (toolId === 'organize') {
        if (!files[0] || !orgPlan.length) throw new Error('Upload a PDF file first.');
        fd.append('file', files[0]);
        fd.append('plan_json', JSON.stringify(orgPlan));
        const res = await api.postFormBlob('/tools/organize', fd, 'organized.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote(`Organized ${orgPlan.length} pages (${formatBytes(res.blob.size)}).`);
      } else if (toolId === 'create_images') {
        if (!files.length) throw new Error('Upload one or more images.');
        files.forEach((f) => fd.append('files', f));
        fd.append('page_size', pageSize);
        fd.append('options_json', JSON.stringify(imgOpts));
        const res = await api.postFormBlob('/tools/create-from-images', fd, 'chuvadi-images.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote(`Created PDF from ${files.length} image(s) (${formatBytes(res.blob.size)}).`);
      } else if (toolId === 'compress') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        fd.append('preset', compressPreset);
        const res = await api.postFormBlob('/tools/compress', fd, 'compressed.pdf');
        downloadBlob(res.blob, res.filename);
        const orig = Number(res.headers.get('X-Original-Size') || files[0].size);
        const comp = Number(res.headers.get('X-Compressed-Size') || res.blob.size);
        const pct = res.headers.get('X-Saved-Percent') || '0';
        setResultNote(`${formatBytes(orig)} → ${formatBytes(comp)} (${pct}% saved).`);
      } else if (toolId === 'flatten') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        fd.append('mode', flattenMode);
        fd.append('dpi', String(flattenDpi));
        const res = await api.postFormBlob('/tools/flatten', fd, 'flattened.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote(`Flattened (${flattenMode}) — ${formatBytes(res.blob.size)}.`);
      } else if (toolId === 'to_docx') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        const res = await api.postFormBlob('/tools/to-docx', fd, 'converted.docx');
        downloadBlob(res.blob, res.filename);
        setResultNote(`Converted to Word (${res.filename}, ${formatBytes(res.blob.size)}).`);
      } else if (toolId === 'to_xlsx') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        fd.append('mode', excelMode);
        const res = await api.postFormBlob('/tools/to-xlsx', fd, 'converted.xlsx');
        downloadBlob(res.blob, res.filename);
        setResultNote(`Converted to Excel (${excelMode}) — ${formatBytes(res.blob.size)}.`);
      } else if (toolId === 'to_images') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        fd.append('format', imgFormat);
        fd.append('dpi', String(imgDpi));
        fd.append('quality', String(imgQuality));
        const res = await api.postFormBlob('/tools/to-images', fd, `pages_${imgFormat}.zip`);
        downloadBlob(res.blob, res.filename);
        setResultNote(`Exported ${imgFormat.toUpperCase()} archive (${formatBytes(res.blob.size)}).`);
      } else if (toolId === 'extract_images') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        fd.append('quality', extractQuality);
        const res = await api.postFormBlob('/tools/extract-images', fd, 'images.zip');
        downloadBlob(res.blob, res.filename);
        const cnt = res.headers.get('X-Image-Count') || '0';
        setResultNote(`Extracted ${cnt} embedded image(s).`);
      } else if (toolId === 'to_pdfa') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        const res = await api.postFormBlob('/tools/to-pdfa', fd, 'archival_pdfa2b.pdf');
        downloadBlob(res.blob, res.filename);
        const rep = JSON.parse(res.headers.get('X-PDFA-Report') || '{}');
        setResultNote(rep.note || 'Converted to PDF/A-2b.');
      } else if (toolId === 'protect') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        if (!userPwd && !ownerPwd) throw new Error('Enter at least a User or Owner password.');
        fd.append('file', files[0]);
        fd.append('user_password', userPwd);
        if (ownerPwd) fd.append('owner_password', ownerPwd);
        fd.append('allow_print', String(allowPrint));
        fd.append('allow_copy', String(allowCopy));
        fd.append('allow_modify', String(allowModify));
        const res = await api.postFormBlob('/tools/protect', fd, 'protected.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote('Encrypted with AES-256 password protection.');
      } else if (toolId === 'unlock') {
        if (!files[0] || !password) throw new Error('Upload an encrypted PDF and enter its password.');
        fd.append('file', files[0]);
        fd.append('password', password);
        const res = await api.postFormBlob('/tools/unlock', fd, 'unlocked.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote('Password protection stripped successfully.');
      } else if (toolId === 'watermark') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        fd.append('text', wmText);
        fd.append('opacity', String(wmOpacity));
        fd.append('angle', String(wmAngle));
        fd.append('font_size', String(wmSize));
        fd.append('color', wmColor);
        fd.append('tile', String(wmTile));
        if (wmImage) fd.append('image', wmImage);
        const res = await api.postFormBlob('/tools/watermark', fd, 'watermarked.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote('Watermark baked into PDF.');
      } else if (toolId === 'header_footer') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        fd.append('header_left', hfHeaderLeft);
        fd.append('header_center', hfHeaderCenter);
        fd.append('header_right', hfHeaderRight);
        fd.append('footer_left', hfFooterLeft);
        fd.append('footer_center', hfFooterCenter);
        fd.append('footer_right', hfFooterRight);
        fd.append('bates_enabled', String(batesEnabled));
        fd.append('bates_prefix', batesPrefix);
        fd.append('bates_start', String(batesStart));
        fd.append('bates_digits', String(batesDigits));
        const res = await api.postFormBlob('/tools/header-footer', fd, 'numbered.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote('Headers, footers & Bates numbering applied.');
      } else if (toolId === 'metadata') {
        if (!files[0]) throw new Error('Upload a PDF file.');
        fd.append('file', files[0]);
        fd.append('clear_all', String(metaClear));
        if (!metaClear) {
          if (metaTitle) fd.append('title', metaTitle);
          if (metaAuthor) fd.append('author', metaAuthor);
          if (metaSubject) fd.append('subject', metaSubject);
          if (metaKeywords) fd.append('keywords', metaKeywords);
        }
        const res = await api.postFormBlob('/tools/metadata', fd, 'metadata.pdf');
        downloadBlob(res.blob, res.filename);
        setResultNote(metaClear ? 'All metadata & XMP cleared.' : 'Metadata updated.');
      } else if (toolId === 'ocr') {
        if (!files[0]) throw new Error('Upload a scanned PDF.');
        fd.append('file', files[0]);
        fd.append('lang', ocrLang);
        if (ocrWordBoxesJson.trim()) {
          fd.append('mode', 'word_boxes');
          fd.append('word_boxes_json', ocrWordBoxesJson.trim());
        } else {
          fd.append('mode', 'auto_tesseract');
        }
        const res = await api.postFormBlob('/tools/ocr/embed', fd, 'searchable.pdf');
        downloadBlob(res.blob, res.filename);
        const stats = JSON.parse(res.headers.get('X-OCR-Stats') || '{}');
        setResultNote(`Embedded ${stats.total_words ?? 0} words across ${stats.embedded_pages ?? 0} page(s).`);
      } else if (toolId === 'compare') {
        if (!files[0] || !secondFile) throw new Error('Upload both the Old and New PDF files.');
        fd.append('old_file', files[0]);
        fd.append('new_file', secondFile);
        const res = await api.postFormJson('/tools/compare', fd);
        setCompareResult(res);
        setComparePageIdx(0);
        setResultNote(`Compared ${res.pages_compared} page(s) — avg similarity ${res.summary.average_similarity}%.`);
      }
      onToast('success', 'Processing completed successfully.');
    } catch (e: any) {
      onToast('error', e.message || 'Operation failed.');
    } finally {
      setBusy(false);
    }
  };

  const scanRedact = async () => {
    if (!files[0]) return onToast('warning', 'Upload a PDF first.');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', files[0]);
      fd.append('categories_json', JSON.stringify(redactCats));
      fd.append('keywords_json', JSON.stringify(redactKeywords.split(',').map((s) => s.trim()).filter(Boolean)));
      const res = await api.postFormJson('/tools/redact/scan', fd);
      setRedactMatches(res.matches || []);
      setRedactWarning(res.warning || null);
      onToast('info', `Found ${res.total_matches} potential sensitive match(es). Review before applying.`);
    } catch (e: any) {
      onToast('error', e.message);
    } finally {
      setBusy(false);
    }
  };

  const applyRedact = async () => {
    if (!files[0] || !redactMatches) return;
    const chosen = redactMatches.filter((m) => m.selected);
    if (!chosen.length) return onToast('warning', 'Select at least one match to redact.');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', files[0]);
      fd.append('items_json', JSON.stringify(chosen));
      fd.append('fill_color', redactColor);
      fd.append('overlay_text', redactOverlay);
      fd.append('scrub_metadata', 'true');
      const res = await api.postFormBlob('/tools/redact/apply', fd, 'redacted.pdf');
      downloadBlob(res.blob, res.filename);
      const stats = JSON.parse(res.headers.get('X-Redact-Stats') || '{}');
      setResultNote(`Permanently redacted ${stats.redactions_applied} item(s) and scrubbed metadata/XMP.`);
      onToast('success', 'Redacted PDF saved.');
    } catch (e: any) {
      onToast('error', e.message);
    } finally {
      setBusy(false);
    }
  };

  const scanFindReplace = async () => {
    if (!files[0] || !frQuery.trim()) return onToast('warning', 'Upload a PDF and enter text to find.');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', files[0]);
      fd.append('query', frQuery);
      fd.append('match_case', String(frMatchCase));
      const res = await api.postFormJson('/tools/find-replace/scan', fd);
      setFrMatches((res.matches || []).map((m: any) => ({ ...m, selected: true })));
      onToast('info', `Found ${res.count} occurrence(s).`);
    } catch (e: any) {
      onToast('error', e.message);
    } finally {
      setBusy(false);
    }
  };

  const applyFindReplace = async () => {
    if (!files[0] || !frMatches) return;
    const chosen = frMatches.filter((m) => m.selected).map((m) => ({
      page: m.page,
      rect: m.rect,
      replace_with: frReplace,
    }));
    if (!chosen.length) return onToast('warning', 'Select at least one match.');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', files[0]);
      fd.append('replacements_json', JSON.stringify(chosen));
      const res = await api.postFormBlob('/tools/find-replace/apply', fd, 'replaced.pdf');
      downloadBlob(res.blob, res.filename);
      setResultNote(`Replaced ${res.headers.get('X-Replaced-Count') || chosen.length} occurrence(s).`);
      onToast('success', 'Find & Replace complete.');
    } catch (e: any) {
      onToast('error', e.message);
    } finally {
      setBusy(false);
    }
  };

  const isMultiFile = toolId === 'merge' || toolId === 'create_images';

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="p-2 rounded-xl border hover:opacity-80"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          aria-label="Back to tools"
        >
          <ArrowLeft size={16} />
        </button>
        <div className="p-2.5 rounded-xl" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
          {TOOL_ICONS[toolId]}
        </div>
        <div>
          <h2 className="text-xl font-bold">{meta.title}</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{meta.desc}</p>
        </div>
      </div>

      {/* File Upload Card */}
      <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        {toolId === 'compare' ? (
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <p className="text-xs font-semibold mb-2">Original / Old PDF</p>
              <FileDropzone compact label={files[0]?.name || 'Drop Old PDF'} sublabel="Base version" onFiles={(f) => setFiles([f[0]])} />
            </div>
            <div>
              <p className="text-xs font-semibold mb-2">Revised / New PDF</p>
              <FileDropzone compact label={secondFile?.name || 'Drop New PDF'} sublabel="Updated version" onFiles={(f) => setSecondFile(f[0])} />
            </div>
          </div>
        ) : (
          <FileDropzone
            compact={files.length > 0}
            multiple={isMultiFile}
            accept={toolId === 'create_images' ? 'image/*' : '.pdf,application/pdf'}
            label={
              toolId === 'create_images'
                ? 'Drop images here (PNG, JPG, WebP, TIFF, BMP)'
                : isMultiFile
                ? 'Drop multiple PDFs to merge'
                : files[0]?.name || 'Drop PDF file here or click to browse'
            }
            sublabel={files.length ? `${files.length} file(s) selected` : 'Processed in-process on Chuvadi Studio backend'}
            onFiles={(incoming) => {
              if (toolId === 'organize') {
                handleLoadOrganizePages(incoming[0]);
              } else if (isMultiFile) {
                setFiles((prev) => [...prev, ...incoming]);
                if (toolId === 'create_images') {
                  setImgOpts((prev) => [...prev, ...incoming.map(() => ({ filter: 'original', rotate: 0 }))]);
                }
              } else {
                setFiles([incoming[0]]);
                setRedactMatches(null);
                setFrMatches(null);
                setCompareResult(null);
              }
            }}
          />
        )}

        {isMultiFile && files.length > 0 && (
          <div className="space-y-2">
            {files.map((f, i) => (
              <div
                key={`${f.name}_${i}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              >
                <span className="font-medium truncate max-w-[260px]">{i + 1}. {f.name} ({formatBytes(f.size)})</span>
                <div className="flex items-center gap-2">
                  {toolId === 'create_images' && (
                    <>
                      <select
                        aria-label={`Image ${i + 1} filter`}
                        value={imgOpts[i]?.filter || 'original'}
                        onChange={(e) => {
                          const next = [...imgOpts];
                          next[i] = { ...(next[i] || { rotate: 0 }), filter: e.target.value };
                          setImgOpts(next);
                        }}
                        className="rounded border px-2 py-1 text-xs"
                        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                      >
                        {IMAGE_FILTERS.map((fl) => <option key={fl.id} value={fl.id}>{fl.label}</option>)}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          const next = [...imgOpts];
                          next[i] = { ...(next[i] || { filter: 'original', rotate: 0 }), rotate: ((next[i]?.rotate || 0) + 90) % 360 };
                          setImgOpts(next);
                        }}
                        className="p-1 rounded border"
                        style={{ borderColor: 'var(--border)' }}
                        title="Rotate 90°"
                        aria-label={`Rotate image ${i + 1} 90 degrees`}
                      >
                        <RotateCw size={12} />
                      </button>
                    </>
                  )}
                  <button type="button" aria-label={`Move file ${i + 1} up`} onClick={() => moveFile(i, -1)} disabled={i === 0} className="p-1 disabled:opacity-30"><ArrowUp size={13} /></button>
                  <button type="button" aria-label={`Move file ${i + 1} down`} onClick={() => moveFile(i, 1)} disabled={i === files.length - 1} className="p-1 disabled:opacity-30"><ArrowDown size={13} /></button>
                  <button
                    type="button"
                    aria-label={`Remove file ${i + 1}`}
                    onClick={() => {
                      setFiles(files.filter((_, idx) => idx !== i));
                      setImgOpts(imgOpts.filter((_, idx) => idx !== i));
                    }}
                    className="p-1"
                    style={{ color: 'var(--danger)' }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Tool-Specific Options Card */}
      <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        {toolId === 'split' && (
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap gap-2">
              {([['ranges', 'By Ranges'], ['every_page', 'Every Page'], ['by_size', 'By Max File Size']] as const).map(([m, lbl]) => (
                <button
                  key={m}
                  onClick={() => setSplitMode(m)}
                  className="px-3.5 py-2 rounded-lg border text-xs font-semibold"
                  style={{
                    background: splitMode === m ? 'var(--accent-soft)' : 'transparent',
                    borderColor: splitMode === m ? 'var(--accent)' : 'var(--border)',
                    color: splitMode === m ? 'var(--accent)' : 'var(--text-muted)',
                  }}
                >
                  {lbl}
                </button>
              ))}
            </div>
            {splitMode === 'ranges' && (
              <label className="block text-xs">
                Page ranges (use <code>;</code> to create separate PDFs in ZIP, e.g. <code>1-2; 3-4</code>):
                <input value={splitRanges} onChange={(e) => setSplitRanges(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              </label>
            )}
            {splitMode === 'by_size' && (
              <label className="block text-xs">
                Maximum size per output PDF (MB):
                <input type="number" min={0.5} step={0.5} value={splitMaxMb} onChange={(e) => setSplitMaxMb(Number(e.target.value))} className="mt-1 w-32 rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              </label>
            )}
          </div>
        )}

        {toolId === 'split_middle' && (
          <div className="space-y-4 text-sm">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span>Split line position</span>
                <span className="font-mono-num font-bold">{Math.round(splitRatio * 100)}%</span>
              </div>
              <input type="range" aria-label="Split line position" min={0.2} max={0.8} step={0.01} value={splitRatio} onChange={(e) => setSplitRatio(Number(e.target.value))} className="w-full" />
              <div className="relative h-24 rounded-xl border mt-2 flex items-center justify-center overflow-hidden" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
                <span className="text-xs w-1/2 text-center" style={{ color: 'var(--text-muted)' }}>Left Half ({splitRtl ? 'Page 2' : 'Page 1'})</span>
                <span className="text-xs w-1/2 text-center" style={{ color: 'var(--text-muted)' }}>Right Half ({splitRtl ? 'Page 1' : 'Page 2'})</span>
                <div className="absolute top-0 bottom-0 w-0.5" style={{ left: `${splitRatio * 100}%`, background: 'var(--accent)' }} />
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={splitRtl} onChange={(e) => setSplitRtl(e.target.checked)} />
              Right-to-Left reading order (Arabic / Manga spreads)
            </label>
          </div>
        )}

        {toolId === 'organize' && (
          <div className="space-y-3">
            <div className="flex justify-between items-center">
              <span className="text-xs font-semibold">{orgPlan.length} page(s) in output plan</span>
              <button
                onClick={() => setOrgPlan((p) => [...p, { kind: 'blank', page: 0, rotation: 0 }])}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium"
                style={{ borderColor: 'var(--border)' }}
              >
                <Plus size={12} /> Insert Blank Page
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2">
              {orgPlan.map((it, i) => (
                <div key={i} className="rounded-xl border p-2.5 text-xs space-y-2" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
                  <div className="font-bold">{it.kind === 'blank' ? 'Blank Page' : `Page ${it.page}`}</div>
                  <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Pos {i + 1} • {it.rotation}°</div>
                  <div className="flex items-center gap-1">
                    <button type="button" aria-label={`Move page ${i + 1} up`} onClick={() => {
                      const n = [...orgPlan];
                      if (i > 0) { [n[i - 1], n[i]] = [n[i], n[i - 1]]; setOrgPlan(n); }
                    }} className="p-1 rounded border" style={{ borderColor: 'var(--border)' }}><ArrowUp size={11} /></button>
                    <button type="button" aria-label={`Rotate page ${i + 1} 90 degrees`} onClick={() => {
                      const n = [...orgPlan];
                      n[i] = { ...n[i], rotation: (n[i].rotation + 90) % 360 };
                      setOrgPlan(n);
                    }} className="p-1 rounded border" style={{ borderColor: 'var(--border)' }}><RotateCw size={11} /></button>
                    <button type="button" aria-label={`Remove page ${i + 1}`} onClick={() => setOrgPlan(orgPlan.filter((_, idx) => idx !== i))} className="p-1 rounded border" style={{ borderColor: 'var(--border)', color: 'var(--danger)' }}><Trash2 size={11} /></button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {toolId === 'create_images' && (
          <label className="text-xs block">
            Page Size:
            <select value={pageSize} onChange={(e) => setPageSize(e.target.value as any)} className="ms-2 rounded border px-2 py-1" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
              <option value="a4">A4</option>
              <option value="letter">US Letter</option>
              <option value="fit">Fit to Image</option>
            </select>
          </label>
        )}

        {toolId === 'compress' && (
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {([
              ['smallest', 'Smallest', 'Max 900px, JPEG 42%'],
              ['balanced', 'Balanced', 'Max 1400px, JPEG 68%'],
              ['high_quality', 'High Quality', 'Max 2200px, JPEG 85%'],
              ['keep_original', 'Keep Original', 'Lossless stream cleanup'],
            ] as const).map(([id, title, sub]) => (
              <button
                key={id}
                onClick={() => setCompressPreset(id)}
                className="text-start rounded-xl border p-3 text-xs"
                style={{
                  background: compressPreset === id ? 'var(--accent-soft)' : 'var(--surface-alt)',
                  borderColor: compressPreset === id ? 'var(--accent)' : 'var(--border)',
                }}
              >
                <div className="font-bold mb-0.5">{title}</div>
                <div style={{ color: 'var(--text-muted)' }}>{sub}</div>
              </button>
            ))}
          </div>
        )}

        {toolId === 'flatten' && (
          <div className="space-y-3 text-xs">
            <div className="grid sm:grid-cols-2 gap-3">
              {([
                ['annotations', 'Flatten Annotations & Forms', 'Bakes form fields, notes, and markups into vector content.'],
                ['rasterize', 'Rasterize Pages', 'Converts every page into a flat image (non-editable).'],
              ] as const).map(([id, title, sub]) => (
                <button key={id} onClick={() => setFlattenMode(id)} className="text-start rounded-xl border p-3" style={{ background: flattenMode === id ? 'var(--accent-soft)' : 'var(--surface-alt)', borderColor: flattenMode === id ? 'var(--accent)' : 'var(--border)' }}>
                  <div className="font-bold mb-0.5">{title}</div>
                  <div style={{ color: 'var(--text-muted)' }}>{sub}</div>
                </button>
              ))}
            </div>
            {flattenMode === 'rasterize' && (
              <label className="block">DPI: <input type="number" min={72} max={300} value={flattenDpi} onChange={(e) => setFlattenDpi(Number(e.target.value))} className="ms-2 w-20 rounded border px-2 py-1" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} /></label>
            )}
          </div>
        )}

        {toolId === 'to_xlsx' && (
          <div className="grid sm:grid-cols-2 gap-3 text-xs">
            {([
              ['tables_only', 'Tables Only', 'Detects structured tables — one sheet per table.'],
              ['full_page', 'Full Page', 'Exports every page layout row-by-row into a worksheet.'],
            ] as const).map(([id, title, sub]) => (
              <button key={id} onClick={() => setExcelMode(id)} className="text-start rounded-xl border p-3" style={{ background: excelMode === id ? 'var(--accent-soft)' : 'var(--surface-alt)', borderColor: excelMode === id ? 'var(--accent)' : 'var(--border)' }}>
                <div className="font-bold mb-0.5">{title}</div>
                <div style={{ color: 'var(--text-muted)' }}>{sub}</div>
              </button>
            ))}
          </div>
        )}

        {toolId === 'to_images' && (
          <div className="flex flex-wrap gap-4 text-xs">
            <label>Format:
              <select value={imgFormat} onChange={(e) => setImgFormat(e.target.value as any)} className="ms-2 rounded border px-2 py-1" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
                <option value="png">PNG</option>
                <option value="jpeg">JPEG</option>
                <option value="webp">WebP</option>
              </select>
            </label>
            <label>DPI: <input type="number" min={72} max={300} value={imgDpi} onChange={(e) => setImgDpi(Number(e.target.value))} className="ms-1 w-20 rounded border px-2 py-1" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} /></label>
            <label>Quality: <input type="number" min={20} max={100} value={imgQuality} onChange={(e) => setImgQuality(Number(e.target.value))} className="ms-1 w-20 rounded border px-2 py-1" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} /></label>
          </div>
        )}

        {toolId === 'extract_images' && (
          <div className="flex gap-3 text-xs">
            {([['full', 'Full Original Quality'], ['capped', 'Capped (max 1600px PNG)']] as const).map(([id, lbl]) => (
              <button key={id} onClick={() => setExtractQuality(id)} className="px-3 py-2 rounded-lg border font-semibold" style={{ background: extractQuality === id ? 'var(--accent-soft)' : 'transparent', borderColor: extractQuality === id ? 'var(--accent)' : 'var(--border)' }}>{lbl}</button>
            ))}
          </div>
        )}

        {toolId === 'protect' && (
          <div className="space-y-3 text-xs">
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="block">User Password (required to open):
                <input type="password" value={userPwd} onChange={(e) => setUserPwd(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              </label>
              <label className="block">Owner Password (optional, permissions):
                <input type="password" value={ownerPwd} onChange={(e) => setOwnerPwd(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              </label>
            </div>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={allowPrint} onChange={(e) => setAllowPrint(e.target.checked)} /> Allow printing</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={allowCopy} onChange={(e) => setAllowCopy(e.target.checked)} /> Allow copying text</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={allowModify} onChange={(e) => setAllowModify(e.target.checked)} /> Allow modifying</label>
            </div>
          </div>
        )}

        {toolId === 'unlock' && (
          <label className="block text-xs max-w-sm">Current PDF Password:
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
          </label>
        )}

        {toolId === 'watermark' && (
          <div className="space-y-3 text-xs">
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="block">Watermark Text:
                <input value={wmText} onChange={(e) => setWmText(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              </label>
              <label className="block">Or Image Watermark (optional):
                <input type="file" accept="image/*" onChange={(e) => setWmImage(e.target.files?.[0] || null)} className="mt-1 w-full text-xs" />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2">Opacity <input type="range" min={0.05} max={1} step={0.05} value={wmOpacity} onChange={(e) => setWmOpacity(Number(e.target.value))} /> {Math.round(wmOpacity * 100)}%</label>
              <label className="flex items-center gap-2">Angle <input type="number" value={wmAngle} onChange={(e) => setWmAngle(Number(e.target.value))} className="w-16 rounded border px-2 py-1" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} /></label>
              <label className="flex items-center gap-2">Size <input type="number" value={wmSize} onChange={(e) => setWmSize(Number(e.target.value))} className="w-16 rounded border px-2 py-1" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} /></label>
              <label className="flex items-center gap-2">Color <input type="color" value={wmColor} onChange={(e) => setWmColor(e.target.value)} /></label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={wmTile} onChange={(e) => setWmTile(e.target.checked)} /> Tile grid</label>
            </div>
          </div>
        )}

        {toolId === 'header_footer' && (
          <div className="space-y-3 text-xs">
            <p style={{ color: 'var(--text-muted)' }}>Tokens: <code>{'{page}'}</code>, <code>{'{total}'}</code>, <code>{'{bates}'}</code></p>
            <div className="grid grid-cols-3 gap-2">
              <input aria-label="Header Left" placeholder="Header Left" value={hfHeaderLeft} onChange={(e) => setHfHeaderLeft(e.target.value)} className="rounded border px-2.5 py-2" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              <input aria-label="Header Center" placeholder="Header Center" value={hfHeaderCenter} onChange={(e) => setHfHeaderCenter(e.target.value)} className="rounded border px-2.5 py-2" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              <input aria-label="Header Right" placeholder="Header Right" value={hfHeaderRight} onChange={(e) => setHfHeaderRight(e.target.value)} className="rounded border px-2.5 py-2" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              <input aria-label="Footer Left" placeholder="Footer Left" value={hfFooterLeft} onChange={(e) => setHfFooterLeft(e.target.value)} className="rounded border px-2.5 py-2" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              <input aria-label="Footer Center" placeholder="Footer Center" value={hfFooterCenter} onChange={(e) => setHfFooterCenter(e.target.value)} className="rounded border px-2.5 py-2" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              <input aria-label="Footer Right" placeholder="Footer Right" value={hfFooterRight} onChange={(e) => setHfFooterRight(e.target.value)} className="rounded border px-2.5 py-2" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
            </div>
            <label className="flex items-center gap-2 font-semibold pt-2">
              <input type="checkbox" checked={batesEnabled} onChange={(e) => setBatesEnabled(e.target.checked)} /> Enable Bates Numbering
            </label>
            {batesEnabled && (
              <div className="flex flex-wrap gap-3">
                <input aria-label="Bates prefix" placeholder="Prefix" value={batesPrefix} onChange={(e) => setBatesPrefix(e.target.value)} className="w-28 rounded border px-2 py-1.5" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
                <label>Start: <input type="number" value={batesStart} onChange={(e) => setBatesStart(Number(e.target.value))} className="w-20 rounded border px-2 py-1.5" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} /></label>
                <label>Digits: <input type="number" min={1} max={12} value={batesDigits} onChange={(e) => setBatesDigits(Number(e.target.value))} className="w-16 rounded border px-2 py-1.5" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} /></label>
                <span className="font-mono-num self-center" style={{ color: 'var(--accent)' }}>Preview: {batesPrefix}{String(batesStart).padStart(batesDigits, '0')}</span>
              </div>
            )}
          </div>
        )}

        {toolId === 'metadata' && (
          <div className="space-y-3 text-xs">
            <label className="flex items-center gap-2 font-semibold">
              <input type="checkbox" checked={metaClear} onChange={(e) => setMetaClear(e.target.checked)} /> Strip all metadata &amp; XMP streams
            </label>
            {!metaClear && (
              <div className="grid sm:grid-cols-2 gap-3">
                <input aria-label="Document title" placeholder="Title" value={metaTitle} onChange={(e) => setMetaTitle(e.target.value)} className="rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
                <input aria-label="Document author" placeholder="Author" value={metaAuthor} onChange={(e) => setMetaAuthor(e.target.value)} className="rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
                <input aria-label="Document subject" placeholder="Subject" value={metaSubject} onChange={(e) => setMetaSubject(e.target.value)} className="rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
                <input aria-label="Document keywords" placeholder="Keywords (comma separated)" value={metaKeywords} onChange={(e) => setMetaKeywords(e.target.value)} className="rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              </div>
            )}
          </div>
        )}

        {toolId === 'ocr' && (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border p-3 flex items-start gap-2" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
              <AlertTriangle size={15} className="shrink-0 mt-0.5" style={{ color: 'var(--warning)' }} />
              <p style={{ color: 'var(--text-muted)' }}>
                Chuvadi Studio runs purely in-process without external CLI binaries. Supply <code>word_boxes_json</code> below to embed an invisible selectable text layer; otherwise the API returns an explicit <code>503 OCR_CLIENT_BOXES_REQUIRED</code>.
              </p>
            </div>
            <label className="block">Language:
              <select value={ocrLang} onChange={(e) => setOcrLang(e.target.value)} className="ms-2 rounded border px-2 py-1" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
                <option value="eng">English (eng)</option>
                <option value="tam">Tamil (tam)</option>
                <option value="hin">Hindi (hin)</option>
                <option value="ara">Arabic (ara)</option>
                <option value="deu">German (deu)</option>
                <option value="fra">French (fra)</option>
                <option value="spa">Spanish (spa)</option>
              </select>
            </label>
            <label className="block">
              Optional Client Word Boxes JSON (supports{' '}
              <code>{'{"1":{"width":595,"height":842,"words":[{"text":"Sample","left":72,"top":72,"height":18}]}}'}</code>{' '}
              or <code>{'{"1":[{"text":"Sample","bbox":[72,72,160,92]}]}'}</code>):
              <textarea
                rows={3}
                value={ocrWordBoxesJson}
                onChange={(e) => setOcrWordBoxesJson(e.target.value)}
                placeholder='{"1": {"width": 595, "height": 842, "words": [{"text": "Sample", "left": 72, "top": 72, "height": 18}]}}'
                className="mt-1 w-full rounded-lg border p-2 font-mono text-xs"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              />
            </label>
          </div>
        )}

        {toolId === 'redact' && (
          <div className="space-y-4 text-xs">
            <div>
              <p className="font-semibold mb-2">PII Categories (8 Forensic Detectors)</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {PII_CATEGORIES.map((c) => {
                  const checked = redactCats.includes(c.id);
                  return (
                    <label key={c.id} className="flex items-center gap-2 rounded-lg border px-2.5 py-2 cursor-pointer" style={{ background: checked ? 'var(--accent-soft)' : 'var(--surface-alt)', borderColor: checked ? 'var(--accent)' : 'var(--border)' }}>
                      <input type="checkbox" checked={checked} onChange={() => setRedactCats(checked ? redactCats.filter((x) => x !== c.id) : [...redactCats, c.id])} />
                      {c.label}
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="grid sm:grid-cols-3 gap-3">
              <input aria-label="Custom keywords to redact" placeholder="Custom keywords (comma separated)" value={redactKeywords} onChange={(e) => setRedactKeywords(e.target.value)} className="rounded-lg border px-3 py-2 text-xs sm:col-span-1" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              <input aria-label="Redaction overlay text" placeholder="Overlay text (e.g. REDACTED)" value={redactOverlay} onChange={(e) => setRedactOverlay(e.target.value)} className="rounded-lg border px-3 py-2 text-xs" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              <label className="flex items-center gap-2">Mark Color <input type="color" value={redactColor} onChange={(e) => setRedactColor(e.target.value)} /></label>
            </div>
            <div className="flex gap-2">
              <button onClick={scanRedact} disabled={busy} className="flex items-center gap-2 px-4 py-2 rounded-xl font-semibold text-sm border" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}>
                <Search size={15} /> {busy ? 'Scanning…' : 'Scan Document'}
              </button>
              {redactMatches && redactMatches.length > 0 && (
                <button onClick={applyRedact} disabled={busy} className="flex items-center gap-2 px-4 py-2 rounded-xl font-semibold text-sm text-white" style={{ background: 'var(--danger)' }}>
                  <ShieldAlert size={15} /> Apply {redactMatches.filter((m) => m.selected).length} Redaction(s) &amp; Scrub
                </button>
              )}
            </div>
            {redactWarning && <p className="text-xs font-medium" style={{ color: 'var(--warning)' }}>{redactWarning}</p>}
            {redactMatches && (
              <div className="max-h-64 overflow-y-auto space-y-1.5 border rounded-xl p-2" style={{ borderColor: 'var(--border)' }}>
                {redactMatches.length === 0 && <p className="py-4 text-center" style={{ color: 'var(--text-muted)' }}>No sensitive matches found.</p>}
                {redactMatches.map((m, i) => (
                  <label key={m.id ?? i} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg" style={{ background: 'var(--surface-alt)' }}>
                    <span className="flex items-center gap-2 min-w-0">
                      <input type="checkbox" checked={m.selected} onChange={() => {
                        const nxt = [...redactMatches];
                        nxt[i] = { ...nxt[i], selected: !nxt[i].selected };
                        setRedactMatches(nxt);
                      }} />
                      <span className="font-semibold truncate">{m.text}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/10">{m.category_label}</span>
                    </span>
                    <span className="font-mono-num shrink-0" style={{ color: 'var(--text-muted)' }}>p.{m.page}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        {toolId === 'find_replace' && (
          <div className="space-y-3 text-xs">
            <div className="grid sm:grid-cols-2 gap-3">
              <input aria-label="Find text" placeholder="Find text…" value={frQuery} onChange={(e) => setFrQuery(e.target.value)} className="rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
              <input aria-label="Replace with text" placeholder="Replace with (leave empty to delete)" value={frReplace} onChange={(e) => setFrReplace(e.target.value)} className="rounded-lg border px-3 py-2 text-sm" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }} />
            </div>
            <label className="flex items-center gap-2"><input type="checkbox" checked={frMatchCase} onChange={(e) => setFrMatchCase(e.target.checked)} /> Match case</label>
            <div className="flex gap-2">
              <button onClick={scanFindReplace} disabled={busy} className="flex items-center gap-2 px-4 py-2 rounded-xl font-semibold text-sm border" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}>
                <Search size={15} /> Find Matches
              </button>
              {frMatches && frMatches.length > 0 && (
                <button onClick={applyFindReplace} disabled={busy} className="flex items-center gap-2 px-4 py-2 rounded-xl font-semibold text-sm" style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}>
                  <Download size={15} /> Replace {frMatches.filter((m) => m.selected).length} Match(es)
                </button>
              )}
            </div>
            {frMatches && (
              <div className="max-h-60 overflow-y-auto space-y-1.5 border rounded-xl p-2" style={{ borderColor: 'var(--border)' }}>
                {frMatches.map((m, i) => (
                  <label key={m.id ?? i} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg" style={{ background: 'var(--surface-alt)' }}>
                    <span className="flex items-center gap-2 min-w-0">
                      <input type="checkbox" checked={m.selected} onChange={() => {
                        const nxt = [...frMatches];
                        nxt[i] = { ...nxt[i], selected: !nxt[i].selected };
                        setFrMatches(nxt);
                      }} />
                      <span className="truncate">{m.snippet}</span>
                    </span>
                    <span className="font-mono-num shrink-0" style={{ color: 'var(--text-muted)' }}>p.{m.page}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Default Run Button for standard tools */}
        {!['redact', 'find_replace'].includes(toolId) && (
          <div className="pt-2 flex flex-wrap items-center gap-3">
            <button
              onClick={runAction}
              disabled={busy}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-semibold text-sm disabled:opacity-50"
              style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              {busy ? <Loader2 size={16} className="animate-spin" /> : toolId === 'compare' ? <Eye size={16} /> : <Download size={16} />}
              {busy ? 'Processing…' : toolId === 'compare' ? 'Compare Documents' : `Run ${meta.title}`}
            </button>
            {resultNote && (
              <span className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--success)' }}>
                <CheckCircle2 size={14} /> {resultNote}
              </span>
            )}
          </div>
        )}
        {['redact', 'find_replace'].includes(toolId) && resultNote && (
          <span className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--success)' }}>
            <CheckCircle2 size={14} /> {resultNote}
          </span>
        )}
      </div>

      {/* Compare Results View */}
      {toolId === 'compare' && compareResult && (
        <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2 text-xs font-semibold">
              <span className="px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-600">Modified: {compareResult.summary.modified_pages}</span>
              <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-600">Inserted: {compareResult.summary.inserted_pages}</span>
              <span className="px-2.5 py-1 rounded-full bg-red-500/15 text-red-600">Deleted: {compareResult.summary.deleted_pages}</span>
              <span className="px-2.5 py-1 rounded-full bg-slate-500/15">Identical: {compareResult.summary.identical_pages}</span>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setCompareView('side')} className="px-3 py-1 rounded-lg border text-xs font-semibold" style={{ background: compareView === 'side' ? 'var(--accent-soft)' : 'transparent', borderColor: compareView === 'side' ? 'var(--accent)' : 'var(--border)' }}>Side-by-Side</button>
              <button onClick={() => setCompareView('overlay')} className="px-3 py-1 rounded-lg border text-xs font-semibold" style={{ background: compareView === 'overlay' ? 'var(--accent-soft)' : 'transparent', borderColor: compareView === 'overlay' ? 'var(--accent)' : 'var(--border)' }}>Visual Overlay</button>
            </div>
          </div>

          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {compareResult.pages.map((p: any, i: number) => (
              <button
                key={p.page ?? i}
                onClick={() => setComparePageIdx(i)}
                className="px-2.5 py-1 rounded-lg border text-xs font-mono-num shrink-0"
                style={{
                  borderColor: comparePageIdx === i ? 'var(--accent)' : 'var(--border)',
                  background: p.status === 'modified' ? 'rgba(245, 158, 11, 0.14)' : p.status === 'inserted' ? 'rgba(16, 185, 129, 0.14)' : p.status === 'deleted' ? 'rgba(239, 68, 68, 0.14)' : 'transparent',
                }}
              >
                P{p.page} ({p.similarity_percent}%)
              </button>
            ))}
          </div>

          {(() => {
            const pg = compareResult.pages[comparePageIdx];
            if (!pg) return null;
            return (
              <div className="space-y-4">
                {compareView === 'side' ? (
                  <div className="grid sm:grid-cols-2 gap-4">
                    <div className="rounded-xl border p-2 bg-white">
                      <p className="text-[11px] font-bold text-slate-600 mb-1">OLD (Page {pg.page})</p>
                      {pg.old_image ? <img src={pg.old_image} alt="Old" className="w-full h-auto" /> : <p className="p-8 text-center text-xs text-slate-400">Page not in old file</p>}
                    </div>
                    <div className="rounded-xl border p-2 bg-white">
                      <p className="text-[11px] font-bold text-slate-600 mb-1">NEW (Page {pg.page})</p>
                      {pg.new_image ? <img src={pg.new_image} alt="New" className="w-full h-auto" /> : <p className="p-8 text-center text-xs text-slate-400">Page not in new file</p>}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border p-3 bg-white max-w-2xl mx-auto">
                    <p className="text-[11px] font-bold text-slate-600 mb-2">Visual Diff Overlay — {pg.visual_diff_percent}% pixels changed</p>
                    {pg.diff_image && <img src={pg.diff_image} alt="Diff overlay" className="w-full h-auto" />}
                  </div>
                )}

                {pg.text_diffs?.length > 0 && (
                  <div className="rounded-xl border p-3 space-y-1.5 max-h-56 overflow-y-auto text-xs" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
                    <p className="font-semibold mb-1">Token Text Diffs</p>
                    {pg.text_diffs.map((d: any, i: number) => (
                      <div key={i} className="flex flex-wrap gap-2">
                        <span className="uppercase text-[10px] font-bold px-1.5 py-0.5 rounded bg-black/10">{d.type}</span>
                        {d.old && <span className="line-through text-red-600">{d.old}</span>}
                        {d.new && <span className="text-emerald-600 font-medium">{d.new}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
};
