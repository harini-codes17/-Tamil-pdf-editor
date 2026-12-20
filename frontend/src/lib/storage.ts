import type { AppSettings, AuthSession, FlowDefinition, RecentFileEntry } from '../types';

const KEYS = {
  settings: 'chuvadi.settings.v1',
  recents: 'chuvadi.recents.v1',
  flows: 'chuvadi.flows.v1',
  signatures: 'chuvadi.signatures.v1',
  auth: 'chuvadi.auth.v1',
};

export const DEFAULT_SETTINGS: AppSettings = {
  themeMode: 'light',
  themeFlavor: 'graphite',
  language: 'en',
  showGrid: false,
  showHoverBounds: true,
  showToolLabels: true,
  liveReflow: true,
  autoHideTopBar: false,
  renderDpi: 144,
  defaultTapAction: 'editor',
};

export const DEFAULT_FLOWS: FlowDefinition[] = [
  {
    id: 'flow_archive_ready',
    name: 'Archive-Ready Pack',
    description: 'Flatten annotations, stamp watermark, compress balanced, and convert to PDF/A-2b.',
    updatedAt: Date.now(),
    steps: [
      { id: 's1', type: 'flatten', enabled: true, config: { mode: 'annotations', dpi: 150 } },
      { id: 's2', type: 'watermark', enabled: true, config: { text: 'ARCHIVED', opacity: 0.16, angle: -45, font_size: 48, color: '#0D1B3E', tile: false } },
      { id: 's3', type: 'compress', enabled: true, config: { preset: 'balanced' } },
      { id: 's4', type: 'pdfa', enabled: true, config: {} },
    ],
  },
  {
    id: 'flow_safe_share',
    name: 'Safe External Share',
    description: 'Auto-redact PII (email, phone, SSN, credit card), scrub metadata, and add Bates footer.',
    updatedAt: Date.now(),
    steps: [
      { id: 's1', type: 'redact', enabled: true, config: { categories: ['email', 'phone', 'ssn', 'credit_card'], keywords: [], fill_color: '#000000', overlay_text: 'REDACTED', scrub_metadata: true } },
      { id: 's2', type: 'header_footer', enabled: true, config: { footer_center: 'Page {page} of {total}', bates_enabled: true, bates_prefix: 'SHR-', bates_start: 1, bates_digits: 5 } },
      { id: 's3', type: 'compress', enabled: true, config: { preset: 'high_quality' } },
    ],
  },
];

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(KEYS.settings);
    return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(s: AppSettings) {
  localStorage.setItem(KEYS.settings, JSON.stringify(s));
}

export function loadRecents(): RecentFileEntry[] {
  try {
    const raw = localStorage.getItem(KEYS.recents);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveRecents(items: RecentFileEntry[]) {
  localStorage.setItem(KEYS.recents, JSON.stringify(items.slice(0, 40)));
}

export function loadFlows(): FlowDefinition[] {
  try {
    const raw = localStorage.getItem(KEYS.flows);
    return raw ? JSON.parse(raw) : DEFAULT_FLOWS;
  } catch {
    return DEFAULT_FLOWS;
  }
}

export function saveFlows(flows: FlowDefinition[]) {
  localStorage.setItem(KEYS.flows, JSON.stringify(flows));
}

export function loadSignatures(): string[] {
  try {
    const raw = localStorage.getItem(KEYS.signatures);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveSignatures(sigs: string[]) {
  localStorage.setItem(KEYS.signatures, JSON.stringify(sigs.slice(0, 12)));
}

export function loadAuthSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(KEYS.auth);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function loadAuthToken(): string | null {
  const token = loadAuthSession()?.token;
  return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
}

export function saveAuthSession(session: AuthSession | null) {
  if (!session) {
    localStorage.removeItem(KEYS.auth);
  } else {
    localStorage.setItem(KEYS.auth, JSON.stringify(session));
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
