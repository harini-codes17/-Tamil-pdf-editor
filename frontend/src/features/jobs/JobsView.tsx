import React, { useCallback, useEffect, useState } from 'react';
import {
  Briefcase, CheckCircle2, Clock, Download, Loader2, Play, RefreshCw, Trash2, AlertTriangle,
} from 'lucide-react';
import type { ProcessingJobRecord, ToastMessage } from '../../types';
import { api, downloadBlob } from '../../lib/api';
import { formatBytes } from '../../lib/storage';
import { FileDropzone } from '../../components/Common';

const OPERATIONS = [
  { id: 'compress', label: 'Compress PDF' },
  { id: 'rotate', label: 'Rotate Pages' },
  { id: 'split', label: 'Split PDF' },
  { id: 'organize', label: 'Organize Pages' },
  { id: 'page-numbers', label: 'Add Page Numbers' },
  { id: 'watermark', label: 'Watermark PDF' },
  { id: 'to_docx', label: 'PDF to Word (.docx)' },
  { id: 'tamil_pdf_to_word', label: 'Tamil PDF to Word (.docx)' },
] as const;

export const JobsView: React.FC<{
  onToast: (kind: ToastMessage['kind'], text: string) => void;
}> = ({ onToast }) => {
  const [jobs, setJobs] = useState<ProcessingJobRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [file, setFile] = useState<File | null>(null);
  const [operation, setOperation] = useState<string>('compress');
  const [pages, setPages] = useState('1');
  const [angle, setAngle] = useState<90 | 180 | 270>(90);
  const [pageOrder, setPageOrder] = useState('1');
  const [watermarkText, setWatermarkText] = useState('CONFIDENTIAL');
  const [stylePreset, setStylePreset] = useState<'book_qa' | 'clean_document'>('book_qa');
  const [ttlSeconds, setTtlSeconds] = useState(7200);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.listJobs();
      setJobs(data.jobs || []);
    } catch (e: any) {
      onToast('error', e?.message || 'Failed to load background jobs.');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  // Auto-poll while any job is queued or processing
  useEffect(() => {
    const hasPending = jobs.some((j) => j.status === 'queued' || j.status === 'processing');
    if (!hasPending) return;
    const id = setInterval(() => {
      void loadJobs();
    }, 1500);
    return () => clearInterval(id);
  }, [jobs, loadJobs]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return onToast('warning', 'Select a PDF file first.');
    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('operation', operation);
      fd.append('ttlSeconds', String(ttlSeconds));
      if (operation === 'split' || operation === 'rotate') {
        if (pages.trim()) fd.append('pages', pages.trim());
      }
      if (operation === 'rotate') fd.append('angle', String(angle));
      if (operation === 'organize') fd.append('pageOrder', pageOrder.trim() || '1');
      if (operation === 'watermark') fd.append('text', watermarkText.trim() || 'CONFIDENTIAL');
      if (operation === 'tamil_pdf_to_word') fd.append('style_preset', stylePreset);

      const res = await api.createJob(fd);
      onToast('success', `Queued job ${res.job.id.slice(0, 8)} (${res.job.operation})`);
      setFile(null);
      await loadJobs();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not queue job.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownload = async (job: ProcessingJobRecord) => {
    try {
      const res = await api.downloadJobOutput(job.id, job.outputFilename);
      downloadBlob(res.blob, res.filename);
      onToast('success', `Downloaded ${res.filename}`);
    } catch (err: any) {
      onToast('error', err?.message || 'Download failed.');
      void loadJobs();
    }
  };

  const handleDelete = async (jobId: string) => {
    try {
      await api.deleteJob(jobId);
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      onToast('info', 'Job deleted and output purged.');
    } catch (err: any) {
      onToast('error', err?.message || 'Could not delete job.');
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold flex items-center gap-2">
            <Briefcase size={22} style={{ color: 'var(--accent)' }} /> Async Processing Jobs
          </h2>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            Queue long-running PDF or Tamil DOCX conversions with SQLite-backed TTL retention.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadJobs()}
          className="flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      {/* Create Job Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-2xl border p-5 space-y-4"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <h3 className="font-semibold text-sm">Queue New Background Job</h3>
        <FileDropzone
          compact
          label={file ? `${file.name} (${formatBytes(file.size)})` : 'Drop PDF file for background job'}
          sublabel="Supports PDF tools and native Tamil PDF-to-Word conversion"
          onFiles={(fs) => setFile(fs[0] || null)}
        />

        <div className="grid sm:grid-cols-3 gap-3 text-xs">
          <label className="block">
            <span className="font-semibold">Operation</span>
            <select
              value={operation}
              onChange={(e) => setOperation(e.target.value)}
              className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            >
              {OPERATIONS.map((op) => (
                <option key={op.id} value={op.id}>
                  {op.label}
                </option>
              ))}
            </select>
          </label>

          {operation === 'rotate' && (
            <label className="block">
              <span className="font-semibold">Angle</span>
              <select
                value={angle}
                onChange={(e) => setAngle(Number(e.target.value) as 90 | 180 | 270)}
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              >
                <option value={90}>90° clockwise</option>
                <option value={180}>180° flip</option>
                <option value={270}>270° clockwise</option>
              </select>
            </label>
          )}

          {(operation === 'split' || operation === 'rotate') && (
            <label className="block">
              <span className="font-semibold">Pages</span>
              <input
                value={pages}
                onChange={(e) => setPages(e.target.value)}
                placeholder="e.g. 1-2"
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              />
            </label>
          )}

          {operation === 'organize' && (
            <label className="block">
              <span className="font-semibold">Page Order</span>
              <input
                value={pageOrder}
                onChange={(e) => setPageOrder(e.target.value)}
                placeholder="e.g. 2, 1"
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              />
            </label>
          )}

          {operation === 'watermark' && (
            <label className="block">
              <span className="font-semibold">Watermark Text</span>
              <input
                value={watermarkText}
                onChange={(e) => setWatermarkText(e.target.value)}
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              />
            </label>
          )}

          {operation === 'tamil_pdf_to_word' && (
            <label className="block">
              <span className="font-semibold">Tamil DOCX Preset</span>
              <select
                value={stylePreset}
                onChange={(e) => setStylePreset(e.target.value as 'book_qa' | 'clean_document')}
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              >
                <option value="book_qa">Book &amp; Q/A Layout</option>
                <option value="clean_document">Clean Document</option>
              </select>
            </label>
          )}

          <label className="block">
            <span className="font-semibold">Retention TTL (seconds)</span>
            <input
              type="number"
              min={60}
              max={86400}
              value={ttlSeconds}
              onChange={(e) => setTtlSeconds(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
          </label>
        </div>

        <button
          type="submit"
          disabled={submitting || !file}
          className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50"
          style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
        >
          {submitting ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
          {submitting ? 'Queuing…' : 'Submit Background Job'}
        </button>
      </form>

      {/* Jobs Table */}
      <div className="rounded-2xl border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <div className="px-5 py-3 border-b flex items-center justify-between" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
          <span className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
            Job Queue ({jobs.length})
          </span>
        </div>
        {jobs.length === 0 ? (
          <div className="p-10 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
            No jobs submitted yet. Upload a PDF above to run an async job.
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
            {jobs.map((job) => (
              <div key={job.id} className="p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold truncate max-w-[260px]">{job.outputFilename}</span>
                    <span
                      className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full"
                      style={{ background: 'var(--surface-alt)', color: 'var(--text-muted)' }}
                    >
                      {job.operation}
                    </span>
                    <span
                      className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full"
                      style={{
                        background: 'var(--surface-alt)',
                        color:
                          job.status === 'completed'
                            ? 'var(--success)'
                            : job.status === 'failed' || job.status === 'expired'
                              ? 'var(--danger)'
                              : 'var(--warning)',
                      }}
                    >
                      {job.status === 'completed' ? (
                        <CheckCircle2 size={12} />
                      ) : job.status === 'failed' || job.status === 'expired' ? (
                        <AlertTriangle size={12} />
                      ) : (
                        <Clock size={12} />
                      )}
                      {job.status}
                    </span>
                  </div>
                  <div className="text-xs flex flex-wrap gap-3" style={{ color: 'var(--text-muted)' }}>
                    <span>Source: {job.originalFilename}</span>
                    {job.outputSizeBytes != null && <span className="font-mono-num">{formatBytes(job.outputSizeBytes)}</span>}
                    <span>Expires: {new Date(job.expiresAt).toLocaleString()}</span>
                  </div>
                  {job.errorMessage && (
                    <p className="text-xs" style={{ color: 'var(--danger)' }}>{job.errorMessage}</p>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {job.status === 'completed' && (
                    <button
                      type="button"
                      onClick={() => void handleDownload(job)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold"
                      style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
                    >
                      <Download size={13} /> Download
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDelete(job.id)}
                    className="p-2 rounded-lg border hover:opacity-80"
                    style={{ borderColor: 'var(--border)', color: 'var(--danger)' }}
                    title="Delete job"
                    aria-label={`Delete job ${job.id}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
