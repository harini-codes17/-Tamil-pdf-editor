export type SupportedLocale = 'en' | 'ta';
export type TextDirection = 'ltr' | 'rtl';

export type LocaleDictionary = Readonly<Record<string, string>>;

export interface LocaleSlice {
  readonly namespace: string;
  readonly en: LocaleDictionary;
  readonly ta: LocaleDictionary;
}

export type TranslationParams = Readonly<Record<string, string | number>>;
