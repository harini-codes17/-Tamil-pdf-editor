import { getLocaleDirection } from '@chuvadi/i18n';
import { BOOT_PREFS_STORAGE_KEY, type BootPrefs } from './types';

export interface SimpleSyncStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const DEFAULT_BOOT_PREFS: BootPrefs = {
  themeMode: 'light',
  language: 'en',
};

function resolveSyncStorage(explicit?: SimpleSyncStorage): SimpleSyncStorage | null {
  if (explicit) return explicit;
  if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  return null;
}

export function readBootPrefs(storage?: SimpleSyncStorage): BootPrefs {
  const store = resolveSyncStorage(storage);
  if (!store) return DEFAULT_BOOT_PREFS;
  try {
    const raw = store.getItem(BOOT_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_BOOT_PREFS;
    const parsed = JSON.parse(raw) as Partial<BootPrefs>;
    const themeMode = parsed.themeMode === 'dark' ? 'dark' : 'light';
    const language = typeof parsed.language === 'string' && parsed.language.length > 0 ? parsed.language : 'en';
    return { themeMode, language };
  } catch {
    return DEFAULT_BOOT_PREFS;
  }
}

export function writeBootPrefs(prefs: BootPrefs, storage?: SimpleSyncStorage): BootPrefs {
  const normalized: BootPrefs = {
    themeMode: prefs.themeMode === 'dark' ? 'dark' : 'light',
    language: prefs.language || 'en',
  };
  const store = resolveSyncStorage(storage);
  if (store) {
    store.setItem(BOOT_PREFS_STORAGE_KEY, JSON.stringify(normalized));
  }
  return normalized;
}

export function applyBootPrefsToDocument(
  prefs: BootPrefs,
  docElement?: { setAttribute(name: string, value: string): void }
): void {
  const el =
    docElement ??
    (typeof document !== 'undefined' ? document.documentElement : undefined);
  if (!el) return;
  el.setAttribute('data-theme', prefs.themeMode);
  el.setAttribute('lang', prefs.language);
  el.setAttribute('dir', getLocaleDirection(prefs.language));
}
