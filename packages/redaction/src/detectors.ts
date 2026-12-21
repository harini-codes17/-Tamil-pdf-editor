import type { PiiCategory } from './types';

export interface TextSpanMatch {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly kind: 'literal' | 'regex' | 'pii';
  readonly category?: PiiCategory;
}

export function passesLuhnCheck(rawDigits: string): boolean {
  const digits = rawDigits.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  if (/^0+$/.test(digits)) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function passesIbanCheck(rawIban: string): boolean {
  const cleaned = rawIban.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(cleaned)) return false;

  const rearranged = `${cleaned.slice(4)}${cleaned.slice(0, 4)}`;
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const val = code - 55; // A=10 .. Z=35
      remainder = (remainder * 100 + val) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith('0')) return false;
    const n = Number(part);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

function isValidDobString(raw: string): boolean {
  // Numeric date: YYYY-MM-DD, MM/DD/YYYY, DD/MM/YYYY, MM-DD-YYYY
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(raw);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    return year >= 1900 && year <= 2099 && month >= 1 && month <= 12 && day >= 1 && day <= 31;
  }
  const dmyOrMdy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(raw);
  if (dmyOrMdy) {
    const a = Number(dmyOrMdy[1]);
    const b = Number(dmyOrMdy[2]);
    const year = Number(dmyOrMdy[3]);
    if (year < 1900 || year > 2099) return false;
    const validMdy = a >= 1 && a <= 12 && b >= 1 && b <= 31;
    const validDmy = b >= 1 && b <= 12 && a >= 1 && a <= 31;
    return validMdy || validDmy;
  }
  // Named month formats: Jan 15, 1990 or 15 January 1990
  const named = /^(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+(?:19|20)\d{2}|\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(?:19|20)\d{2})$/i.test(
    raw.trim()
  );
  return named;
}

function isValidSsn(raw: string): boolean {
  const m = /^(\d{3})-(\d{2})-(\d{4})$/.exec(raw);
  if (!m) return false;
  const area = Number(m[1]);
  const group = Number(m[2]);
  const serial = Number(m[3]);
  if (area === 0 || area === 666 || area >= 900) return false;
  if (group === 0 || serial === 0) return false;
  return true;
}

function isValidPhone(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  // Require 7..15 digits and ensure it doesn't look like an ISO date (YYYY-MM-DD) or SSN (NNN-NN-NNNN)
  if (digits.length < 7 || digits.length > 15) return false;
  if (/^\d{3}-\d{2}-\d{4}$/.test(raw.trim())) return false;
  if (/^\d{5}-\d{4}$/.test(raw.trim())) return false;
  if (/^\d{4}[-/]\d{2}[-/]\d{2}$/.test(raw.trim())) return false;
  // Require phone-style punctuation or country code so plain 7+ digit numbers/CCs aren't misclassified
  const hasPhonePunctuation = /[+().\s-]/.test(raw);
  if (!hasPhonePunctuation) return false;
  // Reject 13-19 digit credit-card style strings
  if (digits.length >= 13 && passesLuhnCheck(digits)) return false;
  return true;
}

const CREDIT_CARD_REGEX = /\b(?:\d[ -]*?){13,19}\b/g;
const DOB_REGEX =
  /\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+(?:19|20)\d{2}|\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(?:19|20)\d{2})\b/gi;
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const IBAN_REGEX = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/g;
const IPV4_REGEX = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const IPV6_REGEX = /\b(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}\b/g;
const PHONE_REGEX =
  /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?:[\s.-]?\d{2,4})?\b/g;
const SSN_REGEX = /\b\d{3}-\d{2}-\d{4}\b/g;
const ZIP_REGEX = /\b\d{5}(?:-\d{4})?\b/g;

export function detectPiiInText(
  text: string,
  categories: readonly PiiCategory[]
): TextSpanMatch[] {
  const matches: TextSpanMatch[] = [];
  const catSet = new Set(categories);

  const pushRegexMatches = (
    regex: RegExp,
    category: PiiCategory,
    validator?: (value: string, index: number) => boolean
  ) => {
    if (!catSet.has(category)) return;
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const matched = m[0];
      if (!matched) {
        regex.lastIndex += 1;
        continue;
      }
      if (!validator || validator(matched, m.index)) {
        matches.push({
          start: m.index,
          end: m.index + matched.length,
          text: matched,
          kind: 'pii',
          category,
        });
      }
    }
  };

  pushRegexMatches(CREDIT_CARD_REGEX, 'credit_card', (v) => passesLuhnCheck(v));
  pushRegexMatches(SSN_REGEX, 'ssn', (v) => isValidSsn(v));
  pushRegexMatches(EMAIL_REGEX, 'email');
  pushRegexMatches(IBAN_REGEX, 'iban', (v) => passesIbanCheck(v));
  pushRegexMatches(IPV4_REGEX, 'ip', (v) => isValidIpv4(v));
  pushRegexMatches(IPV6_REGEX, 'ip');
  pushRegexMatches(DOB_REGEX, 'dob', (v) => isValidDobString(v));
  pushRegexMatches(PHONE_REGEX, 'phone', (v) => isValidPhone(v));
  pushRegexMatches(ZIP_REGEX, 'zip', (v, idx) => {
    // Avoid matching the trailing 5 digits of a phone number or credit card or SSN
    const prev = idx > 0 ? text[idx - 1] : '';
    const next = idx + v.length < text.length ? text[idx + v.length] : '';
    if (prev === '-' || next === '-') return false;
    return true;
  });

  // Deduplicate exact same spans, preferring more specific categories (ssn/credit_card/dob/phone over zip)
  const priority: Record<PiiCategory, number> = {
    credit_card: 1,
    ssn: 2,
    iban: 3,
    email: 4,
    dob: 5,
    ip: 6,
    phone: 7,
    zip: 8,
  };
  matches.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.end !== b.end) return b.end - a.end;
    return (priority[a.category!] ?? 99) - (priority[b.category!] ?? 99);
  });

  const filtered: TextSpanMatch[] = [];
  for (const m of matches) {
    const overlapsHigher = filtered.some(
      (existing) => m.start >= existing.start && m.end <= existing.end
    );
    if (!overlapsHigher) {
      filtered.push(m);
    }
  }
  return filtered;
}

export function findLiteralMatchesInText(
  text: string,
  terms: readonly string[],
  caseSensitive = false
): TextSpanMatch[] {
  const out: TextSpanMatch[] = [];
  const haystack = caseSensitive ? text : text.toLowerCase();

  for (const term of terms) {
    if (!term) continue;
    const needle = caseSensitive ? term : term.toLowerCase();
    let idx = 0;
    while ((idx = haystack.indexOf(needle, idx)) !== -1) {
      out.push({
        start: idx,
        end: idx + term.length,
        text: text.slice(idx, idx + term.length),
        kind: 'literal',
      });
      idx += Math.max(1, term.length);
    }
  }

  return out;
}

export function findRegexMatchesInText(
  text: string,
  patterns: ReadonlyArray<string | RegExp>
): TextSpanMatch[] {
  const out: TextSpanMatch[] = [];

  for (const pat of patterns) {
    const flags =
      typeof pat === 'string'
        ? 'g'
        : pat.flags.includes('g')
          ? pat.flags
          : `${pat.flags}g`;
    const re = new RegExp(typeof pat === 'string' ? pat : pat.source, flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      out.push({
        start: m.index,
        end: m.index + m[0].length,
        text: m[0],
        kind: 'regex',
      });
    }
  }

  return out;
}
