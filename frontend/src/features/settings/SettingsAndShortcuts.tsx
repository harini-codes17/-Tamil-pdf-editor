import React, { useEffect, useState } from 'react';
import { Sun, Moon, Monitor, Globe, Keyboard, Info, Server } from 'lucide-react';
import type { AppSettings, ThemeFlavor, ThemeMode } from '../../types';
import { SUPPORTED_LANGUAGES } from '../../i18n/translations';
import { api } from '../../lib/api';

const FLAVORS: { id: ThemeFlavor; label: string; swatch: string; desc: string }[] = [
  { id: 'graphite', label: 'Graphite', swatch: '#007ea8', desc: 'Crisp Chuvadi navy & cyan slate' },
  { id: 'matcha', label: 'Matcha', swatch: '#2f6e39', desc: 'Calm botanical sage green palette' },
  { id: 'coffee', label: 'Coffee', swatch: '#8f4f24', desc: 'Warm espresso & palm-leaf parchment' },
];

export const SettingsView: React.FC<{
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
}> = ({ settings, onChange }) => {
  const [health, setHealth] = useState<any>(null);
  useEffect(() => {
    api.health().then(setHealth).catch(() => setHealth({ status: 'unreachable' }));
  }, []);

  const update = <K extends keyof AppSettings>(key: K, val: AppSettings[K]) => {
    onChange({ ...settings, [key]: val });
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h2 className="text-2xl font-bold">Settings</h2>
        <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
          Appearance flavors, 17-language &amp; RTL localization, editor preferences, and Chuvadi Studio diagnostics.
        </p>
      </div>

      {/* Appearance */}
      <section className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <h3 className="font-semibold text-sm">Theme &amp; Flavor</h3>
        <div className="flex flex-wrap gap-2">
          {([
            ['light', Sun, 'Light'],
            ['dark', Moon, 'Dark'],
            ['system', Monitor, 'System'],
          ] as [ThemeMode, any, string][]).map(([id, Icon, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => update('themeMode', id)}
              className="flex items-center gap-2 px-4 py-2 rounded-xl border text-xs font-semibold"
              style={{
                background: settings.themeMode === id ? 'var(--accent-soft)' : 'var(--surface-alt)',
                borderColor: settings.themeMode === id ? 'var(--accent)' : 'var(--border)',
                color: settings.themeMode === id ? 'var(--accent)' : 'var(--text)',
              }}
            >
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>

        <div className="grid sm:grid-cols-3 gap-3">
          {FLAVORS.map((fl) => (
            <button
              key={fl.id}
              type="button"
              onClick={() => update('themeFlavor', fl.id)}
              className="text-start rounded-xl border p-3.5 transition-all"
              style={{
                background: settings.themeFlavor === fl.id ? 'var(--accent-soft)' : 'var(--surface-alt)',
                borderColor: settings.themeFlavor === fl.id ? 'var(--accent)' : 'var(--border)',
              }}
            >
              <div className="flex items-center gap-2 mb-1">
                <span className="w-4 h-4 rounded-full shrink-0" style={{ background: fl.swatch }} />
                <span className="font-semibold text-sm">{fl.label}</span>
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{fl.desc}</p>
            </button>
          ))}
        </div>
      </section>

      {/* Language */}
      <section className="rounded-2xl border p-5 space-y-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <h3 className="font-semibold text-sm flex items-center gap-2"><Globe size={15} /> Language (17 Languages incl. Tamil &amp; Arabic RTL)</h3>
        <select
          aria-label="Language"
          value={settings.language}
          onChange={(e) => update('language', e.target.value)}
          className="w-full sm:w-72 rounded-xl border px-3 py-2 text-sm"
          style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)', color: 'var(--text)' }}
        >
          {SUPPORTED_LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>{l.label}</option>
          ))}
        </select>
      </section>

      {/* Editor Preferences */}
      <section className="rounded-2xl border p-5 space-y-3 text-sm" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <h3 className="font-semibold text-sm">Editor &amp; Viewer Preferences</h3>
        <label className="flex items-center justify-between py-1">
          <span>Show tool labels on desktop toolbar</span>
          <input type="checkbox" checked={settings.showToolLabels} onChange={(e) => update('showToolLabels', e.target.checked)} />
        </label>
        <label className="flex items-center justify-between py-1">
          <span>Show hover bounds in Edit Text mode</span>
          <input type="checkbox" checked={settings.showHoverBounds} onChange={(e) => update('showHoverBounds', e.target.checked)} />
        </label>
        <label className="flex items-center justify-between py-1">
          <span>Show grid overlay by default</span>
          <input type="checkbox" checked={settings.showGrid} onChange={(e) => update('showGrid', e.target.checked)} />
        </label>
        <label className="flex items-center justify-between py-1">
          <span>Enable paragraph reflow box expansion</span>
          <input type="checkbox" checked={settings.liveReflow} onChange={(e) => update('liveReflow', e.target.checked)} />
        </label>
      </section>

      {/* Diagnostics */}
      <section className="rounded-2xl border p-5 space-y-2 text-xs" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <h3 className="font-semibold text-sm flex items-center gap-2"><Server size={15} /> Engine Diagnostics</h3>
        {health ? (
          <div className="grid sm:grid-cols-2 gap-2" style={{ color: 'var(--text-muted)' }}>
            <div>Status: <strong style={{ color: health.status === 'ok' ? 'var(--success)' : 'var(--danger)' }}>{health.status}</strong></div>
            <div>Platform: <strong>{health.app || 'Chuvadi Studio'} {health.version || '1.0.0'}</strong></div>
            <div>PDF Engine: <strong>PyMuPDF {health.pymupdf_version || '—'}</strong></div>
            <div>OCR Mode: <strong>{health.ocr_mode || 'in_process_word_boxes_only'}</strong></div>
          </div>
        ) : (
          <p style={{ color: 'var(--text-muted)' }}>Checking backend…</p>
        )}
      </section>

      <section className="rounded-2xl border p-5 text-xs flex items-start gap-2.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
        <Info size={16} className="shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
        <p>
          <strong>Chuvadi Studio</strong> unifies multi-tab PDF editing, 21 document workflows, automated Flows, native Tamil PDF-to-Word conversion, and permission-gated Document Intelligence.
        </p>
      </section>
    </div>
  );
};

export const ShortcutsView: React.FC = () => {
  const sections = [
    {
      title: 'General',
      items: [
        ['Ctrl + O', 'Open PDF file'],
        ['Ctrl + ,', 'Open Settings'],
      ],
    },
    {
      title: 'Viewer & Navigation',
      items: [
        ['Ctrl + F', 'Search inside document'],
        ['Enter / Shift + Enter', 'Next / Previous search match'],
        ['Esc', 'Close search / active modal'],
        ['Ctrl + + / - / 0', 'Zoom in / Zoom out / Reset zoom'],
      ],
    },
    {
      title: 'Editor Workspace',
      items: [
        ['Ctrl + S', 'Apply & save changes to session'],
        ['Ctrl + Shift + S', 'Save & download updated PDF'],
        ['Ctrl + Z', 'Undo last staged edit'],
        ['Ctrl + Y / Ctrl + Shift + Z', 'Redo edit'],
        ['Ctrl + P', 'Print active document'],
      ],
    },
  ];
  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div>
        <h2 className="text-2xl font-bold flex items-center gap-2"><Keyboard size={22} style={{ color: 'var(--accent)' }} /> Keyboard Shortcuts</h2>
        <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>Fast keyboard navigation across the Chuvadi Studio editor and workspace.</p>
      </div>
      {sections.map((sec) => (
        <div key={sec.title} className="rounded-2xl border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
          <div className="px-4 py-2.5 text-xs font-bold uppercase tracking-wider border-b" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
            {sec.title}
          </div>
          <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
            {sec.items.map(([key, label]) => (
              <div key={key} className="flex items-center justify-between px-4 py-3 text-sm">
                <span>{label}</span>
                <kbd className="px-2.5 py-1 rounded-lg border text-xs font-mono" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border-strong)' }}>{key}</kbd>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
};
