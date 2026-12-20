import React from 'react';
import { Lock, ShieldCheck, Trash2, Zap, FileText, Cpu, Globe } from 'lucide-react';
import { ChuvadiLogo } from './ChuvadiLogo';

export const SecurityView: React.FC = () => {
  const pillars = [
    {
      icon: Trash2,
      title: 'Isolated temp handling & TTL auto-cleanup',
      description:
        'Each document session and async job writes into a UUID-isolated temporary folder checked against path traversal. Background TTL reapers purge expired sessions, job outputs, and orphaned files automatically.',
    },
    {
      icon: ShieldCheck,
      title: 'Bounded chunked streaming & magic-byte validation',
      description:
        'Uploads stream in 1 MiB chunks, aborting immediately on size limit exceedance (413) and verifying binary file signatures (%PDF-, PNG, JPEG, WebP) before PyMuPDF or python-docx processes them.',
    },
    {
      icon: Lock,
      title: 'Scrypt auth, RBAC & self-approval protection',
      description:
        'Credentials use salted scrypt hashing with constant-time comparison and SHA-256 Bearer tokens. Orchestrator approval gates strictly block self-approval and enforce authorization declarations.',
    },
    {
      icon: Zap,
      title: 'In-process deterministic execution',
      description:
        'All PDF workflows, Tamil script validation, and native Tamil PDF-to-Word conversion execute strictly in-process without spawning external CLI binaries or writing outside ephemeral temp storage.',
    },
  ];

  return (
    <section className="max-w-5xl mx-auto space-y-6" aria-labelledby="security-heading">
      <div>
        <h2 id="security-heading" className="text-2xl font-bold">
          Security &amp; Privacy by Design
        </h2>
        <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
          Chuvadi Studio handles uploads ephemerally with layered defenses against malformed PDFs, path traversal, and unbounded resource usage.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {pillars.map((pillar) => {
          const Icon = pillar.icon;
          return (
            <div
              key={pillar.title}
              className="rounded-2xl border p-5 space-y-3"
              style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-sm)' }}
            >
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <Icon size={20} />
              </div>
              <h3 className="font-semibold text-base">{pillar.title}</h3>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {pillar.description}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export const AboutView: React.FC = () => {
  return (
    <section className="max-w-4xl mx-auto space-y-6" aria-labelledby="about-heading">
      <div
        className="rounded-2xl border p-6 flex flex-col sm:flex-row sm:items-center gap-4"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-sm)' }}
      >
        <ChuvadiLogo size={52} className="shrink-0" />
        <div>
          <h2 id="about-heading" className="text-2xl font-bold">
            About Chuvadi Studio
          </h2>
          <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            Named after <em>Chuvadi</em> (சுவடி, classical Tamil palm-leaf codex), Chuvadi Studio unites a multi-tab PDF editor, 21 document tools, batch Flows, Tamil script validation &amp; native Tamil PDF-to-Word conversion, and permission-gated Document Intelligence in one cohesive local-first platform.
          </p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {[
          {
            icon: FileText,
            title: 'PDF Studio & 21 Tools',
            desc: 'PDF.js interactive canvas paired with PyMuPDF vector/stream editing, AES-256 encryption, PDF/A-2b archival, redaction, and compare.',
          },
          {
            icon: Globe,
            title: 'Native Tamil Engine',
            desc: 'In-process BookBuilder & Nirmala UI complex-script DOCX converter with Unicode NFC normalization and /ToUnicode glyph validation.',
          },
          {
            icon: Cpu,
            title: 'Intelligence & DAG',
            desc: 'SQLite WAL-backed Projects, Evidence, Findings verification, 12-agent Registry, topological wave planner, and immutable audit logs.',
          },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.title}
              className="rounded-2xl border p-5 space-y-2"
              style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div
                className="w-9 h-9 rounded-lg flex items-center justify-center"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <Icon size={18} />
              </div>
              <h3 className="font-semibold text-sm">{item.title}</h3>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {item.desc}
              </p>
            </div>
          );
        })}
      </div>

      <div
        className="rounded-2xl border p-5 space-y-2 text-xs"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}
      >
        <h3 className="font-semibold text-sm" style={{ color: 'var(--text)' }}>
          Technology Stack
        </h3>
        <ul className="list-disc ps-5 space-y-1">
          <li>Frontend: React 19, TypeScript 5.7, Vite 6, Tailwind CSS 4, PDF.js, Lucide Icons.</li>
          <li>Backend: Python 3.12, FastAPI, Uvicorn, Pydantic v2, PyMuPDF, python-docx, openpyxl, Pillow, SQLite (WAL + FK).</li>
          <li>Accessibility: WCAG 2.1 AA token contrast, Noto Sans Tamil typography, 17 UI languages, and full RTL layout support.</li>
        </ul>
      </div>
    </section>
  );
};
