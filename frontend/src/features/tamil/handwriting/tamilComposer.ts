/**
 * Pure TypeScript Tamil Unicode (NFC) syllable & grapheme composer.
 *
 * Supports:
 * 1. Logical post-base composition:
 *    - `க` + `்` -> `க்`
 *    - `த` + `ம` + `ி` + `ழ` + `்` -> `தமிழ்`
 *    - `கெ` + `ா` -> `கொ`, `கே` + `ா` -> `கோ`, `கெ` + `ௗ` -> `கௌ`
 * 2. Visual-order pre-base vowel composition (common in handwriting):
 *    - `ெ` + `க` -> `கெ`
 *    - `ே` + `க` -> `கே`
 *    - `ை` + `க` -> `கை`
 *    - `ெ` + `க` + `ா` -> `கொ`
 * 3. Grapheme-aware Backspace.
 */

const TAMIL_CONSONANT_RE = /^[\u0B95-\u0BB9]$/;
const TAMIL_CONSONANT_CLUSTER_RE = /^[\u0B95-\u0BB9](?:\u0BCD[\u0B95-\u0BB9])*$/;
const PRE_BASE_VOWEL_SIGNS = new Set(['\u0BC6', '\u0BC7', '\u0BC8']); // ெ, ே, ை
const COMBINING_VOWEL_SIGNS = new Set([
  '\u0B82', // ஂ
  '\u0BBE', // ா
  '\u0BBF', // ி
  '\u0BC0', // ீ
  '\u0BC1', // ு
  '\u0BC2', // ூ
  '\u0BC6', // ெ
  '\u0BC7', // ே
  '\u0BC8', // ை
  '\u0BCA', // ொ
  '\u0BCB', // ோ
  '\u0BCC', // ௌ
  '\u0BCD', // ்
  '\u0BD7', // ௗ
]);

export function isTamilConsonant(ch: string): boolean {
  return TAMIL_CONSONANT_RE.test(ch);
}

export function isTamilCombiningSign(ch: string): boolean {
  return COMBINING_VOWEL_SIGNS.has(ch);
}

function isStandalonePreBaseBefore(before: string): boolean {
  if (!before) return false;
  const last = before.slice(-1);
  if (!PRE_BASE_VOWEL_SIGNS.has(last)) return false;
  const prev = before.length >= 2 ? before.slice(-2, -1) : '';
  // Standalone only if NOT already attached to a Tamil consonant
  return !TAMIL_CONSONANT_RE.test(prev);
}

export function composeTamilInput(
  currentText: string,
  cursorPos: number,
  inserted: string
): { text: string; cursor: number } {
  const safeCursor = Math.max(0, Math.min(cursorPos, currentText.length));
  const before = currentText.slice(0, safeCursor);
  const after = currentText.slice(safeCursor);

  if (!inserted) {
    return { text: currentText.normalize('NFC'), cursor: safeCursor };
  }

  const insNfc = inserted.normalize('NFC');

  // Case 1: Preceding character is a standalone visual-order pre-base sign (ெ, ே, ை)
  // and user now writes a consonant (or conjunct like க்ஷ / ஸ்ரீ) -> reorder to logical order.
  if (isStandalonePreBaseBefore(before) && TAMIL_CONSONANT_CLUSTER_RE.test(insNfc)) {
    const preBase = before.slice(-1);
    const prefix = before.slice(0, -1);
    const composed = `${insNfc}${preBase}`.normalize('NFC');
    const nextBefore = `${prefix}${composed}`;
    const full = `${nextBefore}${after}`.normalize('NFC');
    return { text: full, cursor: nextBefore.length };
  }

  // Case 2: Preceding character is a consonant + ெ/ே (e.g. கெ / கே) and user adds ா or ௗ -> கொ / கோ / கௌ
  if (before.length >= 2 && insNfc.length === 1) {
    const last = before.slice(-1);
    const prev = before.slice(-2, -1);
    if (TAMIL_CONSONANT_RE.test(prev)) {
      if (last === '\u0BC6' && insNfc === '\u0BBE') {
        const nextBefore = `${before.slice(0, -1)}\u0BCA`.normalize('NFC');
        return { text: `${nextBefore}${after}`.normalize('NFC'), cursor: nextBefore.length };
      }
      if (last === '\u0BC7' && insNfc === '\u0BBE') {
        const nextBefore = `${before.slice(0, -1)}\u0BCB`.normalize('NFC');
        return { text: `${nextBefore}${after}`.normalize('NFC'), cursor: nextBefore.length };
      }
      if (last === '\u0BC6' && insNfc === '\u0BD7') {
        const nextBefore = `${before.slice(0, -1)}\u0BCC`.normalize('NFC');
        return { text: `${nextBefore}${after}`.normalize('NFC'), cursor: nextBefore.length };
      }
    }
  }

  // Case 3: General logical insertion + NFC normalization
  const rawBefore = `${before}${insNfc}`;
  const normBefore = rawBefore.normalize('NFC');
  const full = `${normBefore}${after}`.normalize('NFC');
  return { text: full, cursor: normBefore.length };
}

function splitGraphemes(text: string): string[] {
  if (!text) return [];
  const IntlAny = Intl as unknown as {
    Segmenter?: new (
      locale: string,
      opts: { granularity: 'grapheme' }
    ) => { segment(input: string): Iterable<{ segment: string }> };
  };
  if (typeof IntlAny?.Segmenter === 'function') {
    const seg = new IntlAny.Segmenter('ta', { granularity: 'grapheme' });
    return Array.from(seg.segment(text), (s) => s.segment);
  }
  // Fallback grapheme splitter covering Tamil bases + combining vowel signs/pulli
  return text.match(/[\u0B80-\u0BFF][\u0B82\u0BBE-\u0BCD\u0BD7]*|[\s\S]/gu) ?? [];
}

export function backspaceTamilGrapheme(
  currentText: string,
  cursorPos: number
): { text: string; cursor: number } {
  const safeCursor = Math.max(0, Math.min(cursorPos, currentText.length));
  if (safeCursor === 0) {
    return { text: currentText, cursor: 0 };
  }
  const before = currentText.slice(0, safeCursor);
  const after = currentText.slice(safeCursor);
  const graphemes = splitGraphemes(before);
  if (graphemes.length === 0) {
    return { text: currentText, cursor: 0 };
  }
  const nextBefore = graphemes.slice(0, -1).join('');
  return {
    text: `${nextBefore}${after}`.normalize('NFC'),
    cursor: nextBefore.length,
  };
}
