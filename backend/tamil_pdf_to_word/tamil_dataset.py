# -*- coding: utf-8 -*-
"""
Built-in pure-Python Tamil script dataset and syllable/word sequence resolver.

Covers the complete standard 247 Tamil letters (12 Uyir, 1 Aytham, 18 Mei,
216 Uyirmei), Grantha letters (ஜ, ஷ, ஸ, ஹ, ஶ, க்ஷ, ஸ்ரீ, ஶ்ரீ + Mei/Uyirmei),
Tamil numerals (௦..௯, ௰, ௱, ௲), symbols (௳..௺), combining signs, and
deterministic visual/component-to-NFC Unicode assembly.

Zero external file or network dependencies.
"""

from __future__ import annotations

import unicodedata
from dataclasses import asdict, dataclass
from typing import Any, Literal, Optional, Sequence

TamilCategory = Literal[
    "uyir",
    "aytham",
    "mei",
    "uyirmei",
    "grantha",
    "numeral",
    "vowel_sign",
    "pulli",
    "symbol",
]

PULLI = "\u0bcd"  # ்
AU_LENGTH_MARK = "\u0bd7"  # ௗ

# 12 Uyir (Vowels)
TAMIL_UYIR: tuple[str, ...] = (
    "அ",
    "ஆ",
    "இ",
    "ஈ",
    "உ",
    "ஊ",
    "எ",
    "ஏ",
    "ஐ",
    "ஒ",
    "ஓ",
    "ஔ",
)

# 1 Aytham
TAMIL_AYTHAM: str = "ஃ"

# 18 Base Consonants in canonical Tamil alphabetical order
TAMIL_CONSONANTS: tuple[str, ...] = (
    "க",
    "ங",
    "ச",
    "ஞ",
    "ட",
    "ண",
    "த",
    "ந",
    "ப",
    "ம",
    "ய",
    "ர",
    "ல",
    "வ",
    "ழ",
    "ள",
    "ற",
    "ன",
)

# 18 Mei (Pure consonants with pulli)
TAMIL_MEI: tuple[str, ...] = tuple(
    unicodedata.normalize("NFC", f"{c}{PULLI}") for c in TAMIL_CONSONANTS
)

# Combining vowel signs keyed by Uyir vowel
TAMIL_VOWEL_SIGNS: dict[str, str] = {
    "அ": "",
    "ஆ": "\u0bbe",  # ா
    "இ": "\u0bbf",  # ி
    "ஈ": "\u0bc0",  # ீ
    "உ": "\u0bc1",  # ு
    "ஊ": "\u0bc2",  # ூ
    "எ": "\u0bc6",  # ெ
    "ஏ": "\u0bc7",  # ே
    "ஐ": "\u0bc8",  # ை
    "ஒ": "\u0bca",  # ொ
    "ஓ": "\u0bcb",  # ோ
    "ஔ": "\u0bcc",  # ௌ
}

_SIGN_TO_VOWEL: dict[str, str] = {
    sign: vowel for vowel, sign in TAMIL_VOWEL_SIGNS.items() if sign
}
_SIGN_TO_VOWEL[AU_LENGTH_MARK] = "ஔ"

# 216 Uyirmei (ordered 18 consonants × 12 vowels)
TAMIL_UYIRMEI: tuple[str, ...] = tuple(
    unicodedata.normalize("NFC", f"{c}{TAMIL_VOWEL_SIGNS[v]}")
    for c in TAMIL_CONSONANTS
    for v in TAMIL_UYIR
)

# Exact 247 unique NFC standard Tamil letters (12 + 1 + 18 + 216)
TAMIL_STANDARD_247: tuple[str, ...] = (
    TAMIL_UYIR
    + (TAMIL_AYTHAM,)
    + TAMIL_MEI
    + TAMIL_UYIRMEI
)

# Grantha bases & complete series
TAMIL_GRANTHA_BASES: tuple[str, ...] = (
    "ஜ",
    "ஷ",
    "ஸ",
    "ஹ",
    "ஶ",
    "க்ஷ",
    "ஸ்ரீ",
    "ஶ்ரீ",
)

_GRANTHA_CONSONANTS: tuple[str, ...] = ("ஜ", "ஷ", "ஸ", "ஹ", "ஶ", "க்ஷ")
_GRANTHA_LIGATURES: tuple[str, ...] = ("ஸ்ரீ", "ஶ்ரீ")

_grantha_all_list: list[str] = []
_grantha_seen: set[str] = set()
for _gc in _GRANTHA_CONSONANTS:
    _mei = unicodedata.normalize("NFC", f"{_gc}{PULLI}")
    if _mei not in _grantha_seen:
        _grantha_seen.add(_mei)
        _grantha_all_list.append(_mei)
    for _v in TAMIL_UYIR:
        _syll = unicodedata.normalize("NFC", f"{_gc}{TAMIL_VOWEL_SIGNS[_v]}")
        if _syll not in _grantha_seen:
            _grantha_seen.add(_syll)
            _grantha_all_list.append(_syll)
for _lig in _GRANTHA_LIGATURES:
    _norm_lig = unicodedata.normalize("NFC", _lig)
    if _norm_lig not in _grantha_seen:
        _grantha_seen.add(_norm_lig)
        _grantha_all_list.append(_norm_lig)

TAMIL_GRANTHA_ALL: tuple[str, ...] = tuple(_grantha_all_list)

# Tamil numerals (0..9, 10, 100, 1000)
TAMIL_NUMERALS: tuple[str, ...] = (
    "௦",
    "௧",
    "௨",
    "௩",
    "௪",
    "௫",
    "௬",
    "௭",
    "௮",
    "௯",
    "௰",
    "௱",
    "௲",
)

# Tamil traditional symbols / signs
TAMIL_SYMBOLS: tuple[str, ...] = (
    "௳",
    "௴",
    "௵",
    "௶",
    "௷",
    "௸",
    "௹",
    "௺",
)

_UYIR_TRANSLIT: dict[str, str] = {
    "அ": "a",
    "ஆ": "aa",
    "இ": "i",
    "ஈ": "ii",
    "உ": "u",
    "ஊ": "uu",
    "எ": "e",
    "ஏ": "ee",
    "ஐ": "ai",
    "ஒ": "o",
    "ஓ": "oo",
    "ஔ": "au",
}

_CONSONANT_TRANSLIT: dict[str, str] = {
    "க": "k",
    "ங": "ng",
    "ச": "ch",
    "ஞ": "nj",
    "ட": "t",
    "ண": "n",
    "த": "th",
    "ந": "nh",
    "ப": "p",
    "ம": "m",
    "ய": "y",
    "ர": "r",
    "ல": "l",
    "வ": "v",
    "ழ": "zh",
    "ள": "ll",
    "ற": "rr",
    "ன": "nn",
    "ஜ": "j",
    "ஷ": "sh",
    "ஸ": "s",
    "ஹ": "h",
    "ஶ": "sh",
    "க்ஷ": "ksh",
}

_NUMERAL_TRANSLIT: dict[str, str] = {
    "௦": "0",
    "௧": "1",
    "௨": "2",
    "௩": "3",
    "௪": "4",
    "௫": "5",
    "௬": "6",
    "௭": "7",
    "௮": "8",
    "௯": "9",
    "௰": "10",
    "௱": "100",
    "௲": "1000",
}

_SYMBOL_TRANSLIT: dict[str, str] = {
    "௳": "day",
    "௴": "month",
    "௵": "year",
    "௶": "debit",
    "௷": "credit",
    "௸": "as_above",
    "௹": "rupee",
    "௺": "number",
}


@dataclass(frozen=True)
class TamilCharEntry:
    """Canonical metadata entry for a Tamil script character, syllable, or sign."""

    char: str
    codepoints: tuple[int, ...]
    category: TamilCategory
    base_consonant: Optional[str]
    vowel: Optional[str]
    vowel_sign: Optional[str]
    transliteration: str
    visual_parts: tuple[str, ...]


def _visual_parts_for_syllable(base: str, sign: str, composed: str) -> tuple[str, ...]:
    if sign == "":
        return (base,)
    if sign == "\u0bbe":  # ா
        return (base, "\u0bbe")
    if sign == "\u0bc6":  # ெ
        return ("\u0bc6", base)
    if sign == "\u0bc7":  # ே
        return ("\u0bc7", base)
    if sign == "\u0bc8":  # ை
        return ("\u0bc8", base)
    if sign == "\u0bca":  # ொ
        return ("\u0bc6", base, "\u0bbe")
    if sign == "\u0bcb":  # ோ
        return ("\u0bc7", base, "\u0bbe")
    if sign == "\u0bcc":  # ௌ
        return ("\u0bc6", base, AU_LENGTH_MARK)
    return (composed,)


def _build_dataset_index() -> dict[str, TamilCharEntry]:
    index: dict[str, TamilCharEntry] = {}

    def _add(entry: TamilCharEntry) -> None:
        index[entry.char] = entry

    # 12 Uyir
    for u in TAMIL_UYIR:
        v_parts = ("ஒ", AU_LENGTH_MARK) if u == "ஔ" else (u,)
        _add(
            TamilCharEntry(
                char=u,
                codepoints=tuple(ord(ch) for ch in u),
                category="uyir",
                base_consonant=None,
                vowel=u,
                vowel_sign=None,
                transliteration=_UYIR_TRANSLIT[u],
                visual_parts=v_parts,
            )
        )

    # 1 Aytham
    _add(
        TamilCharEntry(
            char=TAMIL_AYTHAM,
            codepoints=(ord(TAMIL_AYTHAM),),
            category="aytham",
            base_consonant=None,
            vowel=None,
            vowel_sign=None,
            transliteration="ak",
            visual_parts=(TAMIL_AYTHAM,),
        )
    )

    # 18 Mei + 216 Uyirmei
    for c in TAMIL_CONSONANTS:
        c_tr = _CONSONANT_TRANSLIT[c]
        mei = unicodedata.normalize("NFC", f"{c}{PULLI}")
        _add(
            TamilCharEntry(
                char=mei,
                codepoints=tuple(ord(ch) for ch in mei),
                category="mei",
                base_consonant=c,
                vowel=None,
                vowel_sign=PULLI,
                transliteration=c_tr,
                visual_parts=(mei,),
            )
        )
        for v in TAMIL_UYIR:
            sign = TAMIL_VOWEL_SIGNS[v]
            syll = unicodedata.normalize("NFC", f"{c}{sign}")
            _add(
                TamilCharEntry(
                    char=syll,
                    codepoints=tuple(ord(ch) for ch in syll),
                    category="uyirmei",
                    base_consonant=c,
                    vowel=v,
                    vowel_sign=sign,
                    transliteration=f"{c_tr}{_UYIR_TRANSLIT[v]}",
                    visual_parts=_visual_parts_for_syllable(c, sign, syll),
                )
            )

    # Grantha Mei + Uyirmei + Ligatures
    for gc in _GRANTHA_CONSONANTS:
        gc_tr = _CONSONANT_TRANSLIT[gc]
        gmei = unicodedata.normalize("NFC", f"{gc}{PULLI}")
        _add(
            TamilCharEntry(
                char=gmei,
                codepoints=tuple(ord(ch) for ch in gmei),
                category="grantha",
                base_consonant=gc,
                vowel=None,
                vowel_sign=PULLI,
                transliteration=gc_tr,
                visual_parts=(gmei,),
            )
        )
        for v in TAMIL_UYIR:
            sign = TAMIL_VOWEL_SIGNS[v]
            gsyll = unicodedata.normalize("NFC", f"{gc}{sign}")
            _add(
                TamilCharEntry(
                    char=gsyll,
                    codepoints=tuple(ord(ch) for ch in gsyll),
                    category="grantha",
                    base_consonant=gc,
                    vowel=v,
                    vowel_sign=sign,
                    transliteration=f"{gc_tr}{_UYIR_TRANSLIT[v]}",
                    visual_parts=_visual_parts_for_syllable(gc, sign, gsyll),
                )
            )

    for lig in _GRANTHA_LIGATURES:
        norm_lig = unicodedata.normalize("NFC", lig)
        _add(
            TamilCharEntry(
                char=norm_lig,
                codepoints=tuple(ord(ch) for ch in norm_lig),
                category="grantha",
                base_consonant=norm_lig,
                vowel="ஈ",
                vowel_sign="\u0bc0",
                transliteration="shri",
                visual_parts=(norm_lig,),
            )
        )

    # Numerals
    for num in TAMIL_NUMERALS:
        _add(
            TamilCharEntry(
                char=num,
                codepoints=(ord(num),),
                category="numeral",
                base_consonant=None,
                vowel=None,
                vowel_sign=None,
                transliteration=_NUMERAL_TRANSLIT[num],
                visual_parts=(num,),
            )
        )

    # Combining vowel signs + AU length mark
    for sign, vowel in _SIGN_TO_VOWEL.items():
        _add(
            TamilCharEntry(
                char=sign,
                codepoints=(ord(sign),),
                category="vowel_sign",
                base_consonant=None,
                vowel=vowel,
                vowel_sign=sign,
                transliteration=_UYIR_TRANSLIT[vowel],
                visual_parts=(sign,),
            )
        )

    # Pulli
    _add(
        TamilCharEntry(
            char=PULLI,
            codepoints=(ord(PULLI),),
            category="pulli",
            base_consonant=None,
            vowel=None,
            vowel_sign=PULLI,
            transliteration="",
            visual_parts=(PULLI,),
        )
    )

    # Symbols
    for sym in TAMIL_SYMBOLS:
        _add(
            TamilCharEntry(
                char=sym,
                codepoints=(ord(sym),),
                category="symbol",
                base_consonant=None,
                vowel=None,
                vowel_sign=None,
                transliteration=_SYMBOL_TRANSLIT[sym],
                visual_parts=(sym,),
            )
        )

    return index


TAMIL_DATASET_INDEX: dict[str, TamilCharEntry] = _build_dataset_index()

# ─── Internal State-Machine Constants for Syllable & Sequence Resolution ──────

_ALL_SINGLE_CONSONANTS: frozenset[str] = frozenset(
    TAMIL_CONSONANTS + ("ஜ", "ஷ", "ஸ", "ஹ", "ஶ")
)
_PRE_BASE_SIGNS: frozenset[str] = frozenset(("\u0bc6", "\u0bc7", "\u0bc8"))  # ெ, ே, ை
_ALL_VOWEL_SIGNS: frozenset[str] = frozenset(
    s for s in TAMIL_VOWEL_SIGNS.values() if s
) | frozenset((AU_LENGTH_MARK,))
_ALL_VOWEL_SIGNS_AND_PULLI: frozenset[str] = _ALL_VOWEL_SIGNS | frozenset((PULLI,))

# False-merge guard followers: if ள is followed by any vowel sign or pulli,
# it represents a genuine ள-syllable (e.g. தெளி, வெள்ளி, கொள்ளி), NOT ௗ (AU mark).
_LA_GUARD_FOLLOWERS: frozenset[str] = frozenset(
    (
        "\u0bbf",  # ி
        "\u0bc0",  # ீ
        "\u0bc1",  # ு
        "\u0bc2",  # ூ
        "\u0bc6",  # ெ
        "\u0bc7",  # ே
        "\u0bc8",  # ை
        "\u0bbe",  # ா
        "\u0bca",  # ொ
        "\u0bcb",  # ோ
        "\u0bcc",  # ௌ
        "\u0bcd",  # ்
    )
)

_SPLIT_SIGN_ALIASES: dict[str, str] = {
    "\u0bc6\u0bbe": "\u0bca",  # ெ + ா -> ொ
    "\u0bc7\u0bbe": "\u0bcb",  # ே + ா -> ோ
    "\u0bc6\u0bd7": "\u0bcc",  # ெ + ௗ -> ௌ
    "\u0bc6\u0bb3": "\u0bcc",  # ெ + ள -> ௌ
}


def compose_syllable(consonant: str, vowel_or_sign: str) -> str:
    """
    Combine a base Tamil/Grantha consonant (or pulled Mei) with an Uyir vowel,
    combining vowel sign, split sign, or pulli into canonical NFC Tamil Unicode.
    """
    if not consonant:
        raise ValueError("consonant must not be empty")
    c_norm = unicodedata.normalize("NFC", consonant)
    # Allow passing Mei like 'க்' or 'க்ஷ்' by stripping trailing pulli
    if c_norm.endswith(PULLI) and len(c_norm) >= 2:
        base = c_norm[:-1]
    else:
        base = c_norm

    if not vowel_or_sign:
        return base

    v_norm = unicodedata.normalize("NFC", vowel_or_sign)
    if v_norm == PULLI:
        return unicodedata.normalize("NFC", f"{base}{PULLI}")
    if v_norm in TAMIL_VOWEL_SIGNS:
        return unicodedata.normalize("NFC", f"{base}{TAMIL_VOWEL_SIGNS[v_norm]}")
    if v_norm in _SPLIT_SIGN_ALIASES:
        return unicodedata.normalize("NFC", f"{base}{_SPLIT_SIGN_ALIASES[v_norm]}")
    if v_norm in _ALL_VOWEL_SIGNS:
        return unicodedata.normalize("NFC", f"{base}{v_norm}")

    return unicodedata.normalize("NFC", f"{base}{v_norm}")


def _read_consonant_unit(s: str, pos: int) -> tuple[Optional[str], int]:
    """
    Read either the Grantha conjunct 'க்ஷ' (3 codepoints) or a single Tamil/Grantha
    consonant starting at `pos`. Returns (unit_str, next_pos) or (None, pos).
    """
    if s.startswith("க\u0bcdஷ", pos):
        return "க\u0bcdஷ", pos + 3
    if pos < len(s) and s[pos] in _ALL_SINGLE_CONSONANTS:
        return s[pos], pos + 1
    return None, pos


def resolve_tamil_sequence(tokens: Sequence[str] | str) -> str:
    """
    Deterministically resolve component tokens, visual-order pre-base vowel signs,
    split vowel signs, and Grantha conjuncts into canonical NFC Tamil Unicode.

    Handles:
      - Component & syllable joining: ['வ', 'ந', '்', 'த', 'ு'] -> 'வந்து',
        ['வ', 'ந்', 'து'] -> 'வந்து'
      - Visual-order pre-base reordering & split signs:
        ['ெ', 'க', 'ா', 'ட', 'ை'] -> 'கொடை', ['ெ', 'க', 'ௗ'] -> 'கௌ',
        ['ெ', 'க', 'ள'] -> 'கௌ'
      - Logical-order split signs: ['க', 'ெ', 'ா'] -> 'கொ', ['க', 'ே', 'ா'] -> 'கோ',
        ['க', 'ெ', 'ௗ'] -> 'கௌ'
      - Split ஔ: ['ஒ', 'ள'] -> 'ஔ', ['ஒ', 'ௗ'] -> 'ஔ'
      - Grantha conjuncts: ['க', '்', 'ஷ'] -> 'க்ஷ', ['ஸ', '்', 'ர', 'ீ'] -> 'ஸ்ரீ',
        ['ஶ', '்', 'ர', 'ீ'] -> 'ஶ்ரீ'
      - False-merge guard: preserves 'ள' followed by a vowel sign or pulli
        (e.g. 'தெளி', 'வெள்ளி', 'கொள்ளி', ['ெ', 'த', 'ள', 'ி'] -> 'தெளி')
    """
    if isinstance(tokens, str):
        raw = tokens
    else:
        raw = "".join(str(t) for t in tokens if t is not None)
    if not raw:
        return ""

    s = unicodedata.normalize("NFC", raw)
    n = len(s)
    out: list[str] = []
    i = 0

    while i < n:
        ch = s[i]

        # 1. Pre-base visual-order vowel sign (ெ, ே, ை) preceding a consonant unit
        if ch in _PRE_BASE_SIGNS:
            cons, j = _read_consonant_unit(s, i + 1)
            if cons is not None:
                if ch == "\u0bc6" and j < n:  # ெ
                    nxt = s[j]
                    if nxt == "\u0bbe":  # ா -> ொ
                        out.append(f"{cons}\u0bca")
                        i = j + 1
                        continue
                    if nxt == AU_LENGTH_MARK:  # ௗ -> ௌ
                        out.append(f"{cons}\u0bcc")
                        i = j + 1
                        continue
                    if nxt == "ள":
                        # False-merge guard: protect ள + vowel_sign/pulli
                        if j + 1 < n and s[j + 1] in _LA_GUARD_FOLLOWERS:
                            out.append(f"{cons}\u0bc6")
                            i = j
                            continue
                        out.append(f"{cons}\u0bcc")
                        i = j + 1
                        continue
                elif ch == "\u0bc7" and j < n and s[j] == "\u0bbe":  # ே + C + ா -> Cோ
                    out.append(f"{cons}\u0bcb")
                    i = j + 1
                    continue

                out.append(f"{cons}{ch}")
                i = j
                continue

            # Standalone pre-base sign not followed by a consonant
            out.append(ch)
            i += 1
            continue

        # 2. Special ligatures ஸ்ரீ / ஶ்ரீ (preserve intact before general consonant rules)
        if s.startswith("ஸ்ரீ", i) or s.startswith("ஶ்ரீ", i):
            out.append(s[i : i + 4])
            i += 4
            continue

        # 3. Consonant unit (க்ஷ or single consonant)
        cons, j = _read_consonant_unit(s, i)
        if cons is not None:
            if j < n:
                nxt = s[j]
                if nxt == "\u0bc6":  # ெ after consonant
                    if j + 1 < n:
                        after = s[j + 1]
                        if after == "\u0bbe":  # ெ + ா -> ொ
                            out.append(f"{cons}\u0bca")
                            i = j + 2
                            continue
                        if after == AU_LENGTH_MARK:  # ெ + ௗ -> ௌ
                            out.append(f"{cons}\u0bcc")
                            i = j + 2
                            continue
                        if after == "ள":
                            # False-merge guard: protect ள + vowel_sign/pulli
                            if j + 2 < n and s[j + 2] in _LA_GUARD_FOLLOWERS:
                                out.append(f"{cons}\u0bc6")
                                i = j + 1
                                continue
                            out.append(f"{cons}\u0bcc")
                            i = j + 2
                            continue
                    out.append(f"{cons}\u0bc6")
                    i = j + 1
                    continue
                if nxt == "\u0bc7":  # ே after consonant
                    if j + 1 < n and s[j + 1] == "\u0bbe":  # ே + ா -> ோ
                        out.append(f"{cons}\u0bcb")
                        i = j + 2
                        continue
                    out.append(f"{cons}\u0bc7")
                    i = j + 1
                    continue
                if nxt in _ALL_VOWEL_SIGNS_AND_PULLI:
                    out.append(f"{cons}{nxt}")
                    i = j + 1
                    continue

            out.append(cons)
            i = j
            continue

        # 4. Split independent vowel ஔ (ஒ + ௗ / ஒ + ள) with false-merge guard
        if ch == "ஒ" and i + 1 < n:
            nxt = s[i + 1]
            if nxt == AU_LENGTH_MARK:
                out.append("ஔ")
                i += 2
                continue
            if nxt == "ள":
                if i + 2 < n and s[i + 2] in _LA_GUARD_FOLLOWERS:
                    out.append("ஒ")
                    i += 1
                    continue
                out.append("ஔ")
                i += 2
                continue

        # 5. Any other character (Uyir, Aytham, numeral, punctuation, whitespace, Latin)
        out.append(ch)
        i += 1

    return unicodedata.normalize("NFC", "".join(out))


def segment_tamil_graphemes(text: str) -> list[str]:
    """
    Segment NFC Tamil text into orthographic clusters / graphemes:
    'ஸ்ரீ', 'ஶ்ரீ', 'க்ஷ'+sign/pulli, consonant+sign/pulli, independent vowels,
    Aytham, numerals, symbols, or individual non-Tamil characters.
    """
    if not text:
        return []

    s = unicodedata.normalize("NFC", text)
    n = len(s)
    clusters: list[str] = []
    i = 0

    while i < n:
        if s.startswith("ஸ்ரீ", i) or s.startswith("ஶ்ரீ", i):
            clusters.append(s[i : i + 4])
            i += 4
            continue

        cons, j = _read_consonant_unit(s, i)
        if cons is not None:
            if j < n and s[j] in _ALL_VOWEL_SIGNS_AND_PULLI:
                clusters.append(s[i : j + 1])
                i = j + 1
            else:
                clusters.append(cons)
                i = j
            continue

        clusters.append(s[i])
        i += 1

    return clusters


def lookup_tamil_entry(ch: str) -> Optional[TamilCharEntry]:
    """Look up a canonical TamilCharEntry by character/syllable (NFC normalized)."""
    if not ch:
        return None
    return TAMIL_DATASET_INDEX.get(unicodedata.normalize("NFC", ch))


def get_dataset_summary(include_entries: bool = False) -> dict[str, Any]:
    """Return a structured summary (and optional full entries) of the built-in dataset."""
    category_counts: dict[str, int] = {}
    for entry in TAMIL_DATASET_INDEX.values():
        category_counts[entry.category] = category_counts.get(entry.category, 0) + 1

    summary: dict[str, Any] = {
        "standard247Count": len(TAMIL_STANDARD_247),
        "uyirCount": len(TAMIL_UYIR),
        "aythamCount": 1,
        "meiCount": len(TAMIL_MEI),
        "uyirmeiCount": len(TAMIL_UYIRMEI),
        "granthaCount": len(TAMIL_GRANTHA_ALL),
        "numeralCount": len(TAMIL_NUMERALS),
        "symbolCount": len(TAMIL_SYMBOLS),
        "totalIndexedCount": len(TAMIL_DATASET_INDEX),
        "categoryCounts": category_counts,
        "uyir": list(TAMIL_UYIR),
        "aytham": TAMIL_AYTHAM,
        "consonants": list(TAMIL_CONSONANTS),
        "mei": list(TAMIL_MEI),
        "uyirmei": list(TAMIL_UYIRMEI),
        "granthaBases": list(TAMIL_GRANTHA_BASES),
        "granthaAll": list(TAMIL_GRANTHA_ALL),
        "numerals": list(TAMIL_NUMERALS),
        "symbols": list(TAMIL_SYMBOLS),
        "vowelSigns": dict(TAMIL_VOWEL_SIGNS),
    }

    if include_entries:
        summary["entries"] = [asdict(entry) for entry in TAMIL_DATASET_INDEX.values()]

    return summary


__all__ = [
    "AU_LENGTH_MARK",
    "PULLI",
    "TAMIL_AYTHAM",
    "TAMIL_CONSONANTS",
    "TAMIL_DATASET_INDEX",
    "TAMIL_GRANTHA_ALL",
    "TAMIL_GRANTHA_BASES",
    "TAMIL_MEI",
    "TAMIL_NUMERALS",
    "TAMIL_STANDARD_247",
    "TAMIL_SYMBOLS",
    "TAMIL_UYIR",
    "TAMIL_UYIRMEI",
    "TAMIL_VOWEL_SIGNS",
    "TamilCategory",
    "TamilCharEntry",
    "compose_syllable",
    "get_dataset_summary",
    "lookup_tamil_entry",
    "resolve_tamil_sequence",
    "segment_tamil_graphemes",
]
