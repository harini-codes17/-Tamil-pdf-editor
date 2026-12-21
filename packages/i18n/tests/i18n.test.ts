import { describe, expect, it, vi } from 'vitest';
import { getLocaleDirection, I18nRegistry } from '../src/index';

const EMOJI_REGEX = /\p{Extended_Pictographic}/u;

describe('@chuvadi/i18n', () => {
  it('maintains 100% EN/TA key parity and zero emojis across all slices', () => {
    const registry = new I18nRegistry();
    const report = registry.validateParity();

    expect(report.missingInTa).toEqual([]);
    expect(report.missingInEn).toEqual([]);
    expect(report.valid).toBe(true);
    expect(report.totalKeys).toBeGreaterThan(40);

    const { en, ta } = registry.getAllDictionaries();
    for (const [key, value] of Object.entries(en)) {
      expect(EMOJI_REGEX.test(value), `Emoji found in EN key ${key}`).toBe(false);
    }
    for (const [key, value] of Object.entries(ta)) {
      expect(EMOJI_REGEX.test(value), `Emoji found in TA key ${key}`).toBe(false);
    }
  });

  it('interpolates parameters and switches locales with RTL direction metadata', () => {
    const registry = new I18nRegistry();
    const listener = vi.fn();
    registry.subscribe(listener);

    expect(registry.getLocale()).toBe('en');
    expect(registry.getDirection()).toBe('ltr');
    expect(registry.t('viewer.pageOf', { current: 2, total: 10 })).toBe('Page 2 of 10');

    registry.setLocale('ta');
    expect(listener).toHaveBeenCalledWith('ta', 'ltr');
    expect(registry.t('viewer.pageOf', { current: 2, total: 10 })).toBe('பக்கம் 2 / 10');
    expect(registry.t('app.worksOffline')).toBe('ஆஃப்லைனில் இயங்கும்');

    expect(getLocaleDirection('ar')).toBe('rtl');
    expect(getLocaleDirection('en')).toBe('ltr');
    expect(getLocaleDirection('ta')).toBe('ltr');
  });

  it('supports additive registerLocaleSlice extensions', () => {
    const registry = new I18nRegistry();
    registry.registerLocaleSlice(
      'custom',
      { 'custom.hello': 'Hello {name}' },
      { 'custom.hello': 'வணக்கம் {name}' }
    );
    expect(registry.validateParity().valid).toBe(true);
    expect(registry.t('custom.hello', { name: 'Chuvadi' }, 'ta')).toBe('வணக்கம் Chuvadi');
  });
});
