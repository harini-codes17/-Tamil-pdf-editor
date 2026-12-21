# -*- coding: utf-8 -*-
"""
Deterministic legacy 8-bit Tamil encoding detectors & decoders (pure in-process).

Supports:
  - Bamini (ASCII-mapped DTP font)
  - TSCII (v1.6 / v1.7, raw 0x80-0xFF & WinAnsi/CP1252 remapped PDF streams)
  - TAB (Tamil Bilingual standard)
  - TAM (Tamil Monolingual standard)
  - Vanavil / Anjal (Vanavil-Avvaiyar / Anjal 8-bit layouts)

Also provides visual-order pre-base vowel reordering (`ெ`, `ே`, `ை`) and
Unicode NFC normalization.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Optional

# Canonical encoding identifiers
ENCODING_BAMINI = "legacy_bamini"
ENCODING_TSCII = "legacy_tscii"
ENCODING_TAB = "legacy_tab"
ENCODING_TAM = "legacy_tam"
ENCODING_VANAVIL = "legacy_vanavil"

_FONT_DETECTION_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"bamini", re.IGNORECASE), ENCODING_BAMINI),
    (re.compile(r"tscii|tscu|tsc[\-_]", re.IGNORECASE), ENCODING_TSCII),
    (re.compile(r"(?:^|[\W_])tab(?:$|[\W_])|tab[\-_]|\btab\b", re.IGNORECASE), ENCODING_TAB),
    (re.compile(r"(?:^|[\W_])tam(?:$|[\W_])|tam[\-_]|\btam\b|ltm", re.IGNORECASE), ENCODING_TAM),
    (re.compile(r"vanavil|avvaiyar|anjal|mylai", re.IGNORECASE), ENCODING_VANAVIL),
)

# Visual-order anomaly pattern: pre-base vowel sign (`ெ`, `ே`, `ை`) appearing
# before a Tamil consonant without a preceding Tamil consonant.
VISUAL_ORDER_ANOMALY_RE = re.compile(r"(?:^|[^\u0b95-\u0bb9])[\u0bc6\u0bc7\u0bc8][\u0b95-\u0bb9]")

# Match pre-base vowel sign (`ெ`, `ே`, `ை`) not preceded by a Tamil consonant,
# followed by a Tamil consonant (or `க்ஷ` conjunct) and optional `ா` / `ௗ`.
_REORDER_PREBASE_RE = re.compile(
    r"(^|[^\u0b95-\u0bb9])([\u0bc6\u0bc7\u0bc8])(\u0b95\u0bcd\u0bb7|[\u0b95-\u0bb9])([\u0bbe\u0bd7])?"
)

# Also fix split `ஒ` + `ள`/`ௗ` -> `ஔ` when produced from legacy glyphs, or `ெ`+C+`ள` -> C+`ௌ`
# False-merge guard: do NOT merge when `ள` is followed by a Tamil vowel sign or pulli (`்`).
_LA_FOLLOWER_GUARD = r"(?![\u0bbe-\u0bcd\u0bd7])"
_POST_BASE_FOLLOWER_GUARD = r"(?![\u0bbe-\u0bc2\u0bca-\u0bcd\u0bd7])"
_PRE_SPLIT_AU_CONSONANT_RE = re.compile(
    rf"\u0bc6(\u0b95\u0bcd\u0bb7|[\u0b95-\u0bb9])\u0bb3{_POST_BASE_FOLLOWER_GUARD}"
)
_PRE_SPLIT_AU_VOWEL_RE = re.compile(rf"\u0b92\u0bb3{_POST_BASE_FOLLOWER_GUARD}")
_SPLIT_AU_CONSONANT_RE = re.compile(rf"([\u0b95-\u0bb9])\u0bc6\u0bb3{_LA_FOLLOWER_GUARD}")
_SPLIT_AU_VOWEL_RE = re.compile(rf"\u0b92\u0bb3{_LA_FOLLOWER_GUARD}")


def _finalize_legacy_tamil(raw_decoded: str) -> str:
    """
    Merge visual-order split ஔ / Cௌ before reordering (protecting ள + post-base
    vowel signs/pulli so following pre-base signs like ைவ in ஔவையார் still reorder),
    reorder visual pre-base vowel signs, then apply guarded post-reorder ஔ / Cௌ merges.
    """
    res = _PRE_SPLIT_AU_CONSONANT_RE.sub(lambda m: f"{m.group(1)}\u0bcc", raw_decoded)
    res = _PRE_SPLIT_AU_VOWEL_RE.sub("\u0b94", res)
    res = reorder_visual_tamil_and_normalize(res)
    res = _SPLIT_AU_CONSONANT_RE.sub(lambda m: f"{m.group(1)}\u0bcc", res)
    res = _SPLIT_AU_VOWEL_RE.sub("\u0b94", res)
    return unicodedata.normalize("NFC", res)

# CP1252 Unicode characters back to 0x80..0x9F raw byte values (used when PDFs
# extract 8-bit TSCII/TAM bytes through WinAnsiEncoding).
_CP1252_REVERSE: dict[str, int] = {
    "\u20ac": 0x80,
    "\u201a": 0x82,
    "\u0192": 0x83,
    "\u201e": 0x84,
    "\u2026": 0x85,
    "\u2020": 0x86,
    "\u2021": 0x87,
    "\u02c6": 0x88,
    "\u2030": 0x89,
    "\u0160": 0x8A,
    "\u2039": 0x8B,
    "\u0152": 0x8C,
    "\u017d": 0x8E,
    "\u2018": 0x91,
    "\u2019": 0x92,
    "\u201c": 0x93,
    "\u201d": 0x94,
    "\u2022": 0x95,
    "\u2013": 0x96,
    "\u2014": 0x97,
    "\u02dc": 0x98,
    "\u2122": 0x99,
    "\u0161": 0x9A,
    "\u203a": 0x9B,
    "\u0153": 0x9C,
    "\u017e": 0x9E,
    "\u0178": 0x9F,
}


def _normalize_winansi_bytes(text: str) -> list[int]:
    """Convert a Python string extracted from a PDF into raw 0..255 byte codes."""
    out: list[int] = []
    for ch in text:
        if ch in _CP1252_REVERSE:
            out.append(_CP1252_REVERSE[ch])
        else:
            o = ord(ch)
            out.append(o)
    return out


def count_visual_order_anomalies(text: str) -> int:
    """Count visual-order pre-base vowel anomalies before repair."""
    if not text:
        return 0
    return len(VISUAL_ORDER_ANOMALY_RE.findall(text))


def reorder_visual_tamil_and_normalize(text: str) -> str:
    """
    Deterministically reorder visual-order Tamil pre-base vowel signs (`ெ`, `ே`, `ை`)
    from visual-left to logical post-consonant position and normalize to NFC.
    Example: `ெகா` -> `கொ`, `ெக` -> `கெ`, `ேம` -> `மே`, `ைப` -> `பை`.
    """
    if not text:
        return ""
    s = text.replace("\u00a0", " ")
    s = unicodedata.normalize("NFC", s)
    # Apply iteratively in case adjacent syllables follow one another (`ெகெச` -> `கெசெ`)
    for _ in range(3):
        new_s = _REORDER_PREBASE_RE.sub(
            lambda m: f"{m.group(1)}{m.group(3)}{m.group(2)}{m.group(4) or ''}",
            s,
        )
        if new_s == s:
            break
        s = new_s
    return unicodedata.normalize("NFC", s)


# ─── Bamini Mapping Table ─────────────────────────────────────────────────────
# Ordered longest-key-first during decoding.
_BAMINI_MULTI: dict[str, str] = {
    "sp": "ளி",
    "sP": "ளீ",
    "fp": "கி",
    "fP": "கீ",
    "qp": "ஙி",
    "qP": "ஙீ",
    "rp": "சி",
    "rP": "சீ",
    "Qp": "ஞி",
    "QP": "ஞீ",
    "lp": "டி",
    "lP": "டீ",
    "zp": "ணி",
    "zP": "ணீ",
    "jp": "தி",
    "jP": "தீ",
    "ep": "நி",
    "eP": "நீ",
    "gp": "பி",
    "gP": "பீ",
    "kp": "மி",
    "kP": "மீ",
    "ap": "யி",
    "aP": "யீ",
    "up": "ரி",
    "uP": "ரீ",
    "yp": "லி",
    "yP": "லீ",
    "tp": "வி",
    "tP": "வீ",
    "op": "ழி",
    "oP": "ழீ",
    "wp": "றி",
    "wP": "றீ",
    "dp": "னி",
    "dP": "னீ",
    "f;\\": "க்ஷ்",
    "f\\": "க்ஷ",
}

_BAMINI_SINGLE: dict[str, str] = {
    # Vowels
    "m": "அ",
    "M": "ஆ",
    ",": "இ",
    "<": "ஈ",
    "c": "உ",
    "C": "ஊ",
    "v": "எ",
    "V": "ஏ",
    "I": "ஐ",
    "x": "ஒ",
    "X": "ஓ",
    # Consonants
    "f": "க",
    "q": "ங",
    "r": "ச",
    "Q": "ஞ",
    "l": "ட",
    "z": "ண",
    "j": "த",
    "e": "ந",
    "g": "ப",
    "k": "ம",
    "a": "ய",
    "u": "ர",
    "y": "ல",
    "t": "வ",
    "o": "ழ",
    "s": "ள",
    "w": "ற",
    "d": "ன",
    # Grantha
    "[": "ஜ",
    "\\": "ஷ",
    "]": "ஸ",
    "`": "ஹ",
    "=": "ஸ்ரீ",
    "~": "ஸ்ரீ",
    "$": "க்ஷ",
    # Vowel signs & pulli
    ";": "்",
    "h": "ா",
    "p": "ி",
    "P": "ீ",
    "n": "ெ",
    "N": "ே",
    "i": "ை",
    # Ligatures (`ு` / `ூ` / `டி` / `டீ`)
    "F": "கு",
    "T": "கூ",
    "R": "சு",
    "S": "சூ",
    "L": "டு",
    "^": "டூ",
    "Z": "ணு",
    "J": "து",
    "E": "நு",
    "G": "பு",
    "K": "மு",
    "A": "யு",
    "U": "ரு",
    "Y": "லு",
    "W": "வு",
    "O": "ழு",
    "H": "ளு",
    "D": "னு",
    "b": "டி",
    "B": "டீ",
    "{": "றூ",
    "}": "லு",
    "_": "றூ",
    "|": "ூ",
    "+": "ு",
    "&": "ஃ",
}

_BAMINI_ALL: dict[str, str] = {**_BAMINI_SINGLE, **_BAMINI_MULTI}
_BAMINI_RE = re.compile(
    "|".join(re.escape(k) for k in sorted(_BAMINI_ALL.keys(), key=len, reverse=True))
)


def _decode_bamini(text: str) -> str:
    # Handle `ெ` + consonant + `s` (`ள` acting as `ௗ`) pattern after char substitution
    out = _BAMINI_RE.sub(lambda m: _BAMINI_ALL[m.group(0)], text)
    return _finalize_legacy_tamil(out)


# ─── TSCII 1.6 / 1.7 Table (0x80..0xFE) ──────────────────────────────────────
_TSCII_MAP: dict[int, str] = {
    0x80: "\u0be6",  # ௦
    0x81: "\u0be7",  # ௧
    0x82: "\u0bb8\u0bcd\u0bb0\u0bc0",  # ஸ்ரீ
    0x83: "\u0b9c",  # ஜ
    0x84: "\u0bb7",  # ஷ
    0x85: "\u0bb8",  # ஸ
    0x86: "\u0bb9",  # ஹ
    0x87: "\u0b95\u0bcd\u0bb7",  # க்ஷ
    0x88: "\u0b9c\u0bcd",  # ஜ்
    0x89: "\u0bb7\u0bcd",  # ஷ்
    0x8A: "\u0bb8\u0bcd",  # ஸ்
    0x8B: "\u0bb9\u0bcd",  # ஹ்
    0x8C: "\u0b95\u0bcd\u0bb7\u0bcd",  # க்ஷ்
    0x8D: "\u0be8",  # ௨
    0x8E: "\u0be9",  # ௩
    0x8F: "\u0bea",  # ௪
    0x90: "\u0beb",  # ௫
    0x91: "\u2018",
    0x92: "\u2019",
    0x93: "\u201c",
    0x94: "\u201d",
    0x95: "\u0bec",  # ௬
    0x96: "\u0bed",  # ௭
    0x97: "\u0bee",  # ௮
    0x98: "\u0bef",  # ௯
    0x99: "\u0b99\u0bc1",  # ஙு
    0x9A: "\u0b9e\u0bc1",  # ஞு
    0x9B: "\u0b99\u0bc2",  # ஙூ
    0x9C: "\u0b9e\u0bc2",  # ஞூ
    0x9D: "\u0bf0",  # ௰
    0x9E: "\u0bf1",  # ௱
    0x9F: "\u0bf2",  # ௲
    0xA1: "\u0bbe",  # ா
    0xA2: "\u0bbf",  # ி
    0xA3: "\u0bc0",  # ீ
    0xA4: "\u0bc1",  # ு
    0xA5: "\u0bc2",  # ூ
    0xA6: "\u0bc6",  # ெ
    0xA7: "\u0bc7",  # ே
    0xA8: "\u0bc8",  # ை
    0xA9: "\u00a9",
    0xAA: "\u0bd7",  # ௗ
    0xAB: "\u0b85",  # அ
    0xAC: "\u0b86",  # ஆ
    0xAD: "\u0b87",  # இ (1.7 alias)
    0xAE: "\u0b88",  # ஈ
    0xAF: "\u0b89",  # உ
    0xB0: "\u0b8a",  # ஊ
    0xB1: "\u0b8e",  # எ
    0xB2: "\u0b8f",  # ஏ
    0xB3: "\u0b90",  # ஐ
    0xB4: "\u0b92",  # ஒ
    0xB5: "\u0b93",  # ஓ
    0xB6: "\u0b94",  # ஔ
    0xB7: "\u0b83",  # ஃ
    0xB8: "\u0b95",  # க
    0xB9: "\u0b99",  # ங
    0xBA: "\u0b9a",  # ச
    0xBB: "\u0b9e",  # ஞ
    0xBC: "\u0b9f",  # ட
    0xBD: "\u0ba3",  # ண
    0xBE: "\u0ba4",  # த
    0xBF: "\u0ba8",  # ந
    0xC0: "\u0baa",  # ப
    0xC1: "\u0bae",  # ம
    0xC2: "\u0baf",  # ய
    0xC3: "\u0bb0",  # ர
    0xC4: "\u0bb2",  # ல
    0xC5: "\u0bb5",  # வ
    0xC6: "\u0bb4",  # ழ
    0xC7: "\u0bb3",  # ள
    0xC8: "\u0bb1",  # ற
    0xC9: "\u0ba9",  # ன
    0xCA: "\u0b9f\u0bbf",  # டி
    0xCB: "\u0b9f\u0bc0",  # டீ
    0xCC: "\u0b95\u0bc1",  # கு
    0xCD: "\u0b9a\u0bc1",  # சு
    0xCE: "\u0b9f\u0bc1",  # டு
    0xCF: "\u0ba3\u0bc1",  # ணு
    0xD0: "\u0ba4\u0bc1",  # து
    0xD1: "\u0ba8\u0bc1",  # நு
    0xD2: "\u0baa\u0bc1",  # பு
    0xD3: "\u0bae\u0bc1",  # மு
    0xD4: "\u0baf\u0bc1",  # யு
    0xD5: "\u0bb0\u0bc1",  # ரு
    0xD6: "\u0bb2\u0bc1",  # லு
    0xD7: "\u0bb5\u0bc1",  # வு
    0xD8: "\u0bb4\u0bc1",  # ழு
    0xD9: "\u0bb3\u0bc1",  # ளு
    0xDA: "\u0bb1\u0bc1",  # று
    0xDB: "\u0ba9\u0bc1",  # னு
    0xDC: "\u0b95\u0bc2",  # கூ
    0xDD: "\u0b9a\u0bc2",  # சூ
    0xDE: "\u0b9f\u0bc2",  # டூ
    0xDF: "\u0ba3\u0bc2",  # ணூ
    0xE0: "\u0ba4\u0bc2",  # தூ
    0xE1: "\u0ba8\u0bc2",  # நூ
    0xE2: "\u0baa\u0bc2",  # பூ
    0xE3: "\u0bae\u0bc2",  # மூ
    0xE4: "\u0baf\u0bc2",  # யூ
    0xE5: "\u0bb0\u0bc2",  # ரூ
    0xE6: "\u0bb2\u0bc2",  # லூ
    0xE7: "\u0bb5\u0bc2",  # வூ
    0xE8: "\u0bb4\u0bc2",  # ழூ
    0xE9: "\u0bb3\u0bc2",  # ளூ
    0xEA: "\u0bb1\u0bc2",  # றூ
    0xEB: "\u0ba9\u0bc2",  # னூ
    0xEC: "\u0b95\u0bcd",  # க்
    0xED: "\u0b99\u0bcd",  # ங்
    0xEE: "\u0b9a\u0bcd",  # ச்
    0xEF: "\u0b9e\u0bcd",  # ஞ்
    0xF0: "\u0b9f\u0bcd",  # ட்
    0xF1: "\u0ba3\u0bcd",  # ண்
    0xF2: "\u0ba4\u0bcd",  # த்
    0xF3: "\u0ba8\u0bcd",  # ந்
    0xF4: "\u0baa\u0bcd",  # ப்
    0xF5: "\u0bae\u0bcd",  # ம்
    0xF6: "\u0baf\u0bcd",  # ய்
    0xF7: "\u0bb0\u0bcd",  # ர்
    0xF8: "\u0bb2\u0bcd",  # ல்
    0xF9: "\u0bb5\u0bcd",  # வ்
    0xFA: "\u0bb4\u0bcd",  # ழ்
    0xFB: "\u0bb3\u0bcd",  # ள்
    0xFC: "\u0bb1\u0bcd",  # ற்
    0xFD: "\u0ba9\u0bcd",  # ன்
    0xFE: "\u0b87",  # இ
}


def _decode_tscii(text: str) -> str:
    codes = _normalize_winansi_bytes(text)
    out = []
    for c in codes:
        if c in _TSCII_MAP:
            out.append(_TSCII_MAP[c])
        elif c <= 0xFF:
            out.append(chr(c))
        else:
            out.append(chr(c))
    res = "".join(out)
    return _finalize_legacy_tamil(res)


# ─── TAB & TAM Mappings ───────────────────────────────────────────────────────
_TAB_COMMON: dict[int, str] = {
    0xA2: "\u0bcd",  # ் (or 0xA2/0xE8)
    0xA3: "\u0bbe",  # ா
    0xA4: "\u0bbf",  # ி
    0xA5: "\u0bc0",  # ீ
    0xA6: "\u0bc1",  # ு
    0xA7: "\u0bc2",  # ூ
    0xA8: "\u0bc6",  # ெ
    0xAA: "\u0bc7",  # ே
    0xAC: "\u0bc8",  # ை
    0xAD: "\u0bd7",  # ௗ
    0xAE: "\u0b9f\u0bbf",  # டி
    0xAF: "\u0b9f\u0bc0",  # டீ
    0xB0: "\u0b95\u0bc1",
    0xB1: "\u0b99\u0bc1",
    0xB2: "\u0b9a\u0bc1",
    0xB3: "\u0b9e\u0bc1",
    0xB4: "\u0b9f\u0bc1",
    0xB5: "\u0ba3\u0bc1",
    0xB6: "\u0ba4\u0bc1",
    0xB7: "\u0ba8\u0bc1",
    0xB8: "\u0baa\u0bc1",
    0xB9: "\u0bae\u0bc1",
    0xBA: "\u0baf\u0bc1",
    0xBB: "\u0bb0\u0bc1",
    0xBC: "\u0bb2\u0bc1",
    0xBD: "\u0bb5\u0bc1",
    0xBE: "\u0bb4\u0bc1",
    0xBF: "\u0bb3\u0bc1",
    0xC0: "\u0bb1\u0bc1",
    0xC1: "\u0ba9\u0bc1",
    0xC2: "\u0b95\u0bc2",
    0xC3: "\u0b99\u0bc2",
    0xC4: "\u0b9a\u0bc2",
    0xC5: "\u0b9e\u0bc2",
    0xC6: "\u0b9f\u0bc2",
    0xC7: "\u0ba3\u0bc2",
    0xC8: "\u0ba4\u0bc2",
    0xC9: "\u0ba8\u0bc2",
    0xCA: "\u0baa\u0bc2",
    0xCB: "\u0bae\u0bc2",
    0xCC: "\u0baf\u0bc2",
    0xCD: "\u0bb0\u0bc2",
    0xCE: "\u0bb2\u0bc2",
    0xCF: "\u0bb5\u0bc2",
    0xD0: "\u0bb4\u0bc2",
    0xD1: "\u0bb3\u0bc2",
    0xD2: "\u0bb1\u0bc2",
    0xD3: "\u0ba9\u0bc2",
    0xDC: "\u0b85",  # அ
    0xDD: "\u0b86",  # ஆ
    0xDE: "\u0b87",  # இ
    0xDF: "\u0b88",  # ஈ
    0xE0: "\u0b89",  # உ
    0xE1: "\u0b8a",  # ஊ
    0xE2: "\u0b8e",  # எ
    0xE3: "\u0b8f",  # ஏ
    0xE4: "\u0b90",  # ஐ
    0xE5: "\u0b92",  # ஒ
    0xE6: "\u0b93",  # ஓ
    0xE7: "\u0b83",  # ஃ
    0xE8: "\u0b95",  # க
    0xE9: "\u0b99",  # ங
    0xEA: "\u0b9a",  # ச
    0xEB: "\u0b9e",  # ஞ
    0xEC: "\u0b9f",  # ட
    0xED: "\u0ba3",  # ண
    0xEE: "\u0ba4",  # த
    0xEF: "\u0ba8",  # ந
    0xF0: "\u0baa",  # ப
    0xF1: "\u0bae",  # ம
    0xF2: "\u0baf",  # ய
    0xF3: "\u0bb0",  # ர
    0xF4: "\u0bb2",  # ல
    0xF5: "\u0bb5",  # வ
    0xF6: "\u0bb4",  # ழ
    0xF7: "\u0bb3",  # ள
    0xF8: "\u0bb1",  # ற
    0xF9: "\u0ba9",  # ன
    0xFA: "\u0bb8",  # ஸ
    0xFB: "\u0bb7",  # ஷ
    0xFC: "\u0b9c",  # ஜ
    0xFD: "\u0bb9",  # ஹ
    0xFE: "\u0b95\u0bcd\u0bb7",  # க்ஷ
    0xFF: "\u0bb8\u0bcd\u0bb0\u0bc0",  # ஸ்ரீ
}

_TAM_EXTRA: dict[int, str] = {
    **_TAB_COMMON,
    0x80: "\u0be6",
    0x81: "\u0be7",
    0x82: "\u0be8",
    0x83: "\u0be9",
    0x84: "\u0bea",
    0x85: "\u0beb",
    0x86: "\u0bec",
    0x87: "\u0bed",
    0x88: "\u0bee",
    0x89: "\u0bef",
    0x8A: "\u0bf0",
    0x8B: "\u0bf1",
    0x8C: "\u0bf2",
    0x91: "\u2018",
    0x92: "\u2019",
    0x93: "\u201c",
    0x94: "\u201d",
}


def _decode_tab_tam(text: str, table: dict[int, str]) -> str:
    codes = _normalize_winansi_bytes(text)
    out = [table.get(c, chr(c)) for c in codes]
    return _finalize_legacy_tamil("".join(out))


# ─── Vanavil / Anjal Mapping ──────────────────────────────────────────────────
# Vanavil Avvaiyar shares many ASCII/extended-ASCII slots with Bamini + extended pulli/ligatures.
_VANAVIL_MAP: dict[str, str] = {
    **_BAMINI_ALL,
    "¡": "்",
    "¢": "ி",
    "£": "ீ",
    "¤": "ு",
    "¥": "ூ",
    "¦": "ெ",
    "§": "ே",
    "¨": "ை",
    "©": "ா",
    "«": "்",
    "®": "ரீ",
    "°": "டி",
    "±": "டீ",
    "²": "கு",
    "³": "கூ",
    "µ": "மு",
    "¶": "மூ",
    "¹": "சு",
    "º": "சூ",
    "¼": "து",
    "½": "தூ",
    "¾": "பு",
    "¿": "பூ",
}
_VANAVIL_RE = re.compile(
    "|".join(re.escape(k) for k in sorted(_VANAVIL_MAP.keys(), key=len, reverse=True))
)


def _decode_vanavil(text: str) -> str:
    out = _VANAVIL_RE.sub(lambda m: _VANAVIL_MAP[m.group(0)], text)
    return _finalize_legacy_tamil(out)


# ─── Public Detection & Decoding API ──────────────────────────────────────────

def detect_legacy_encoding(font_name: str, sample_text: str = "") -> Optional[str]:
    """
    Detect whether a PDF font name (and optional sample text) corresponds to a
    supported legacy 8-bit Tamil font encoding.
    Returns one of:
      'legacy_bamini', 'legacy_tscii', 'legacy_tab', 'legacy_tam', 'legacy_vanavil'
    or None if the font is Unicode / non-legacy.
    """
    cleaned_font = (font_name or "").strip()
    if "+" in cleaned_font:
        cleaned_font = cleaned_font.split("+", 1)[1]

    for pat, enc in _FONT_DETECTION_RULES:
        if cleaned_font and pat.search(cleaned_font):
            return enc

    # Conservative text-level fallback only when sample_text has unmistakable
    # legacy signatures and zero Tamil Unicode characters.
    if sample_text and not re.search(r"[\u0B80-\u0BFF]", sample_text):
        # High density of TSCII Tamil consonant/vowel bytes (0xA1..0xFE)
        high_bytes = [ord(c) for c in sample_text if 0xA1 <= ord(c) <= 0xFE]
        if len(high_bytes) >= 4 and len(high_bytes) / max(1, len(sample_text.strip())) > 0.35:
            # Distinguish TSCII consonants (0xB8..0xC9) + pulli (0xEC..0xFD)
            tscii_hits = sum(1 for b in high_bytes if (0xB8 <= b <= 0xFE) or (0xA1 <= b <= 0xA8))
            if tscii_hits >= 4:
                return ENCODING_TSCII
    return None


def decode_legacy_tamil(text: str, encoding_name: str) -> str:
    """
    Deterministically decode legacy 8-bit Tamil encoded text into NFC Unicode.
    Accepts either canonical `'legacy_bamini'` or short `'bamini'` forms.
    """
    if not text:
        return ""
    enc = (encoding_name or "").strip().lower()
    if not enc.startswith("legacy_") and enc in ("bamini", "tscii", "tab", "tam", "vanavil", "anjal", "mylai"):
        enc = f"legacy_{'vanavil' if enc in ('anjal', 'mylai') else enc}"

    if enc == ENCODING_BAMINI:
        return _decode_bamini(text)
    if enc == ENCODING_TSCII:
        return _decode_tscii(text)
    if enc == ENCODING_TAB:
        return _decode_tab_tam(text, _TAB_COMMON)
    if enc == ENCODING_TAM:
        return _decode_tab_tam(text, _TAM_EXTRA)
    if enc == ENCODING_VANAVIL:
        return _decode_vanavil(text)
    return reorder_visual_tamil_and_normalize(text)
