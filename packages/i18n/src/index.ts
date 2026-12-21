import { ALL_LOCALE_SLICES } from './slices/index';
import type {
  LocaleDictionary,
  LocaleSlice,
  SupportedLocale,
  TextDirection,
  TranslationParams,
} from './types';

export * from './types';
export * from './slices/index';

const RTL_LOCALES = new Set(['ar', 'he', 'fa', 'ur']);

export function getLocaleDirection(locale: string): TextDirection {
  const base = locale.toLowerCase().split('-')[0];
  return RTL_LOCALES.has(base) ? 'rtl' : 'ltr';
}

export interface LocaleParityReport {
  readonly valid: boolean;
  readonly missingInTa: readonly string[];
  readonly missingInEn: readonly string[];
  readonly totalKeys: number;
}

export class I18nRegistry {
  private locale: SupportedLocale = 'en';
  private readonly enDict = new Map<string, string>();
  private readonly taDict = new Map<string, string>();
  private readonly listeners = new Set<(locale: SupportedLocale, dir: TextDirection) => void>();

  constructor(initialSlices: readonly LocaleSlice[] = ALL_LOCALE_SLICES) {
    for (const slice of initialSlices) {
      this.registerLocaleSlice(slice.namespace, slice.en, slice.ta);
    }
  }

  registerLocaleSlice(
    _namespace: string,
    enSlice: LocaleDictionary,
    taSlice: LocaleDictionary
  ): void {
    for (const [k, v] of Object.entries(enSlice)) {
      this.enDict.set(k, v);
    }
    for (const [k, v] of Object.entries(taSlice)) {
      this.taDict.set(k, v);
    }
  }

  getLocale(): SupportedLocale {
    return this.locale;
  }

  getDirection(): TextDirection {
    return getLocaleDirection(this.locale);
  }

  setLocale(locale: SupportedLocale): void {
    if (this.locale === locale) return;
    this.locale = locale;
    const dir = this.getDirection();
    for (const cb of this.listeners) {
      cb(locale, dir);
    }
  }

  subscribe(listener: (locale: SupportedLocale, dir: TextDirection) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  t(key: string, params?: TranslationParams, localeOverride?: SupportedLocale): string {
    const lang = localeOverride ?? this.locale;
    const primary = lang === 'ta' ? this.taDict.get(key) : this.enDict.get(key);
    const template = primary ?? this.enDict.get(key) ?? key;
    if (!params) return template;
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token: string) => {
      if (Object.prototype.hasOwnProperty.call(params, token)) {
        return String(params[token]);
      }
      return match;
    });
  }

  validateParity(): LocaleParityReport {
    const missingInTa: string[] = [];
    const missingInEn: string[] = [];

    for (const key of this.enDict.keys()) {
      const val = this.taDict.get(key);
      if (val === undefined || val.trim().length === 0) {
        missingInTa.push(key);
      }
    }
    for (const key of this.taDict.keys()) {
      const val = this.enDict.get(key);
      if (val === undefined || val.trim().length === 0) {
        missingInEn.push(key);
      }
    }

    return {
      valid: missingInTa.length === 0 && missingInEn.length === 0,
      missingInTa,
      missingInEn,
      totalKeys: this.enDict.size,
    };
  }

  getAllDictionaries(): { en: Record<string, string>; ta: Record<string, string> } {
    return {
      en: Object.fromEntries(this.enDict.entries()),
      ta: Object.fromEntries(this.taDict.entries()),
    };
  }
}

export const defaultI18n = new I18nRegistry();

export function t(key: string, params?: TranslationParams, localeOverride?: SupportedLocale): string {
  return defaultI18n.t(key, params, localeOverride);
}

export function registerLocaleSlice(
  namespace: string,
  enSlice: LocaleDictionary,
  taSlice: LocaleDictionary
): void {
  defaultI18n.registerLocaleSlice(namespace, enSlice, taSlice);
}
