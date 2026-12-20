import React, { useState } from 'react';
import {
  Play, Plus, Trash2, Copy, ArrowUp, ArrowDown, Download, Upload,
  CheckCircle2, Loader2, Workflow,
} from 'lucide-react';
import type { FlowDefinition, FlowStep, ToastMessage } from '../../types';
import { api, downloadBlob } from '../../lib/api';
import { FileDropzone } from '../../components/Common';

const STEP_TYPES: { type: FlowStep['type']; label: string; defaultCfg: Record<string, any> }[] = [
  { type: 'compress', label: 'Compress PDF', defaultCfg: { preset: 'balanced' } },
  { type: 'flatten', label: 'Flatten PDF', defaultCfg: { mode: 'annotations', dpi: 150 } },
  { type: 'watermark', label: 'Watermark', defaultCfg: { text: 'CONFIDENTIAL', opacity: 0.22, angle: -45, font_size: 48, color: '#0D1B3E', tile: false } },
  { type: 'stamp', label: 'Stamp', defaultCfg: { text: 'APPROVED', color: '#059669', opacity: 0.85, font_size: 24, position: 'top' } },
  { type: 'redact', label: 'Auto-Redact PII', defaultCfg: { categories: ['email', 'phone', 'ssn', 'credit_card'], keywords: [], fill_color: '#000000', overlay_text: 'REDACTED', scrub_metadata: true } },
  { type: 'header_footer', label: 'Header / Footer / Bates', defaultCfg: { footer_center: 'Page {page} of {total}', bates_enabled: false, bates_prefix: 'DOC-', bates_start: 1, bates_digits: 6 } },
  { type: 'metadata', label: 'Metadata / Scrub', defaultCfg: { clear_all: true } },
  { type: 'pdfa', label: 'Convert to PDF/A-2b', defaultCfg: {} },
  { type: 'ocr', label: 'OCR (Word Boxes)', defaultCfg: { lang: 'eng', skip_text_pages: true } },
];

export const FlowsManager: React.FC<{
  flows: FlowDefinition[];
  onSaveFlows: (flows: FlowDefinition[]) => void;
  onToast: (kind: ToastMessage['kind'], text: string) => void;
}> = ({ flows, onSaveFlows, onToast }) => {
  const [selectedId, setSelectedId] = useState<string>(flows[0]?.id || '');
  const [runFiles, setRunFiles] = useState<File[]>([]);
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<any[] | null>(null);

  const active = flows.find((f) => f.id === selectedId) || flows[0] || null;

  const updateActive = (fn: (f: FlowDefinition) => FlowDefinition) => {
    if (!active) return;
    onSaveFlows(flows.map((f) => (f.id === active.id ? { ...fn(f), updatedAt: Date.now() } : f)));
  };

  const createFlow = () => {
    const id = `flow_${Date.now()}`;
    const nf: FlowDefinition = {
      id,
      name: 'New Flow',
      description: 'Custom automated PDF pipeline',
      steps: [{ id: `st_${Date.now()}`, type: 'compress', enabled: true, config: { preset: 'balanced' } }],
      updatedAt: Date.now(),
    };
    onSaveFlows([nf, ...flows]);
    setSelectedId(id);
  };

  const duplicateFlow = (f: FlowDefinition) => {
    const id = `flow_${Date.now()}`;
    onSaveFlows([{ ...f, id, name: `${f.name} (Copy)`, updatedAt: Date.now() }, ...flows]);
    setSelectedId(id);
  };

  const deleteFlow = (id: string) => {
    const rest = flows.filter((f) => f.id !== id);
    onSaveFlows(rest);
    setSelectedId(rest[0]?.id || '');
  };

  const exportJson = () => {
    if (!active) return;
    const blob = new Blob([JSON.stringify(active, null, 2)], { type: 'application/json' });
    downloadBlob(blob, `${active.name.toLowerCase().replace(/\s+/g, '_')}.chuvadi-flow.json`);
  };

  const importJson = (file: File) => {
    file.text().then((txt) => {
      try {
        const parsed = JSON.parse(txt);
        if (!parsed.name || !Array.isArray(parsed.steps)) throw new Error('Invalid flow format.');
        const id = `flow_${Date.now()}`;
        onSaveFlows([{ ...parsed, id, updatedAt: Date.now() }, ...flows]);
        setSelectedId(id);
        onToast('success', `Imported flow "${parsed.name}".`);
      } catch (e: any) {
        onToast('error', e.message || 'Could not import flow JSON.');
      }
    });
  };

  const runFlow = async () => {
    if (!active) return;
    if (!runFiles.length) return onToast('warning', 'Select one or more PDFs to run this Flow.');
    setRunning(true);
    setReport(null);
    try {
      const fd = new FormData();
      runFiles.forEach((f) => fd.append('files', f));
      fd.append('steps_json', JSON.stringify(active.steps));
      const res = await api.postFormBlob('/tools/flows/run', fd, 'chuvadi_flow_outputs.zip');
      downloadBlob(res.blob, res.filename);
      try {
        setReport(JSON.parse(res.headers.get('X-Flow-Report') || '[]'));
      } catch {
        setReport(null);
      }
      onToast('success', `Flow "${active.name}" completed on ${runFiles.length} file(s).`);
    } catch (e: any) {
      onToast('error', e.message || 'Flow execution failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold flex items-center gap-2">
            <Workflow size={22} style={{ color: 'var(--accent)' }} /> Flows (Batch Automation)
          </h2>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            Chain Chuvadi Studio PDF operations into reusable multi-step pipelines with JSON import/export.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
            <Upload size={14} /> Import JSON
            <input
              type="file"
              accept=".json"
              aria-label="Import flow JSON file"
              className="hidden"
              onChange={(e) => { if (e.target.files?.[0]) importJson(e.target.files[0]); e.target.value = ''; }}
            />
          </label>
          <button
            onClick={createFlow}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold"
            style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
          >
            <Plus size={14} /> New Flow
          </button>
        </div>
      </div>

      <div className="grid lg:grid-cols-12 gap-5">
        {/* Saved Flows List */}
        <div className="lg:col-span-4 space-y-2.5">
          {flows.map((f) => {
            const isSel = active?.id === f.id;
            return (
              <div
                key={f.id}
                onClick={() => setSelectedId(f.id)}
                className="cursor-pointer rounded-2xl border p-4 transition-all"
                style={{
                  background: isSel ? 'var(--accent-soft)' : 'var(--surface)',
                  borderColor: isSel ? 'var(--accent)' : 'var(--border)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-semibold text-sm truncate">{f.name}</h3>
                    <p className="text-[11px] mt-0.5 line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                      {f.description}
                    </p>
                  </div>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0" style={{ background: 'var(--surface)', color: 'var(--text-muted)' }}>
                    {f.steps.filter((s) => s.enabled).length} steps
                  </span>
                </div>
                <div className="flex items-center gap-2 mt-3 pt-2 border-t text-[11px]" style={{ borderColor: 'var(--border)' }}>
                  <button onClick={(e) => { e.stopPropagation(); duplicateFlow(f); }} className="flex items-center gap-1 hover:opacity-75"><Copy size={11} /> Duplicate</button>
                  <button onClick={(e) => { e.stopPropagation(); deleteFlow(f.id); }} className="flex items-center gap-1 hover:opacity-75 ms-auto" style={{ color: 'var(--danger)' }}><Trash2 size={11} /> Delete</button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Active Flow Builder & Runner */}
        {active && (
          <div className="lg:col-span-8 space-y-5">
            <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex-1 min-w-[200px] space-y-1">
                  <input
                    aria-label="Flow name"
                    value={active.name}
                    onChange={(e) => updateActive((f) => ({ ...f, name: e.target.value }))}
                    className="w-full font-bold text-lg bg-transparent outline-none border-b border-transparent focus:border-[var(--accent)]"
                  />
                  <input
                    aria-label="Flow description"
                    value={active.description}
                    onChange={(e) => updateActive((f) => ({ ...f, description: e.target.value }))}
                    className="w-full text-xs bg-transparent outline-none"
                    style={{ color: 'var(--text-muted)' }}
                  />
                </div>
                <button
                  onClick={exportJson}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <Download size={13} /> Export JSON
                </button>
              </div>

              <div className="space-y-2.5">
                {active.steps.map((step, i) => (
                  <div
                    key={step.id}
                    className="rounded-xl border p-3 text-xs space-y-2"
                    style={{
                      background: step.enabled ? 'var(--surface-alt)' : 'transparent',
                      borderColor: 'var(--border)',
                      opacity: step.enabled ? 1 : 0.6,
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 font-semibold">
                        <input
                          type="checkbox"
                          checked={step.enabled}
                          onChange={() => updateActive((f) => ({
                            ...f,
                            steps: f.steps.map((s) => (s.id === step.id ? { ...s, enabled: !s.enabled } : s)),
                          }))}
                        />
                        <span className="font-mono-num opacity-60">#{i + 1}</span>
                        <span>{STEP_TYPES.find((t) => t.type === step.type)?.label || step.type}</span>
                      </label>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          aria-label="Move step up"
                          onClick={() => updateActive((f) => {
                            const s = [...f.steps];
                            if (i > 0) [s[i - 1], s[i]] = [s[i], s[i - 1]];
                            return { ...f, steps: s };
                          })}
                          className="p-1"
                        ><ArrowUp size={12} /></button>
                        <button
                          type="button"
                          aria-label="Move step down"
                          onClick={() => updateActive((f) => {
                            const s = [...f.steps];
                            if (i < s.length - 1) [s[i], s[i + 1]] = [s[i + 1], s[i]];
                            return { ...f, steps: s };
                          })}
                          className="p-1"
                        ><ArrowDown size={12} /></button>
                        <button
                          type="button"
                          aria-label="Remove step"
                          onClick={() => updateActive((f) => ({ ...f, steps: f.steps.filter((s) => s.id !== step.id) }))}
                          className="p-1"
                          style={{ color: 'var(--danger)' }}
                        ><Trash2 size={12} /></button>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 ps-6">
                      {step.type === 'compress' && (
                        <select
                          aria-label="Compression preset"
                          value={step.config.preset || 'balanced'}
                          onChange={(e) => updateActive((f) => ({ ...f, steps: f.steps.map((s) => s.id === step.id ? { ...s, config: { ...s.config, preset: e.target.value } } : s) }))}
                          className="rounded border px-2 py-1"
                          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                        >
                          <option value="smallest">Smallest</option>
                          <option value="balanced">Balanced</option>
                          <option value="high_quality">High Quality</option>
                          <option value="keep_original">Keep Original</option>
                        </select>
                      )}
                      {(step.type === 'watermark' || step.type === 'stamp') && (
                        <input
                          aria-label="Watermark or stamp text"
                          value={step.config.text || ''}
                          onChange={(e) => updateActive((f) => ({ ...f, steps: f.steps.map((s) => s.id === step.id ? { ...s, config: { ...s.config, text: e.target.value } } : s) }))}
                          placeholder="Text"
                          className="rounded border px-2 py-1"
                          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                        />
                      )}
                      {step.type === 'flatten' && (
                        <select
                          aria-label="Flatten mode"
                          value={step.config.mode || 'annotations'}
                          onChange={(e) => updateActive((f) => ({ ...f, steps: f.steps.map((s) => s.id === step.id ? { ...s, config: { ...s.config, mode: e.target.value } } : s) }))}
                          className="rounded border px-2 py-1"
                          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                        >
                          <option value="annotations">Annotations &amp; Forms</option>
                          <option value="rasterize">Rasterize Pages</option>
                        </select>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap gap-1.5 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
                <span className="text-[11px] font-semibold self-center me-1" style={{ color: 'var(--text-muted)' }}>Add step:</span>
                {STEP_TYPES.map((st) => (
                  <button
                    key={st.type}
                    onClick={() => updateActive((f) => ({
                      ...f,
                      steps: [...f.steps, { id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, type: st.type, enabled: true, config: { ...st.defaultCfg } }],
                    }))}
                    className="px-2.5 py-1 rounded-lg border text-[11px] font-medium hover:opacity-80"
                    style={{ borderColor: 'var(--border)', background: 'var(--surface-alt)' }}
                  >
                    + {st.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Flow Runner */}
            <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
              <h3 className="font-semibold text-sm">Run Flow on PDF(s)</h3>
              <FileDropzone
                compact
                multiple
                label={runFiles.length ? `${runFiles.length} PDF(s) queued` : 'Drop 1 or more PDFs to run this Flow'}
                sublabel="Multiple files download together as a ZIP archive"
                onFiles={(incoming) => setRunFiles(incoming)}
              />
              <button
                onClick={runFlow}
                disabled={running || !runFiles.length}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50"
                style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                {running ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />}
                {running ? 'Running Flow…' : `Run "${active.name}"`}
              </button>
              {report && (
                <div className="rounded-xl border p-3 text-xs space-y-2" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
                  <p className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--success)' }}>
                    <CheckCircle2 size={14} /> Execution Report
                  </p>
                  {report.map((r, i) => (
                    <div key={i}>
                      <span className="font-semibold">{r.file}:</span>{' '}
                      {(r.steps || []).map((s: any) => `${s.step}(${s.status}${s.reason ? `: ${s.reason}` : ''})`).join(' → ')}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
