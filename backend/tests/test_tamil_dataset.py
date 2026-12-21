from __future__ import annotations

import unicodedata

import pytest

from tamil_pdf_to_word.tamil_dataset import (
    AU_LENGTH_MARK,
    PULLI,
    TAMIL_AYTHAM,
    TAMIL_CONSONANTS,
    TAMIL_DATASET_INDEX,
    TAMIL_GRANTHA_ALL,
    TAMIL_GRANTHA_BASES,
    TAMIL_MEI,
    TAMIL_NUMERALS,
    TAMIL_STANDARD_247,
    TAMIL_SYMBOLS,
    TAMIL_UYIR,
    TAMIL_UYIRMEI,
    TAMIL_VOWEL_SIGNS,
    TamilCharEntry,
    compose_syllable,
    get_dataset_summary,
    lookup_tamil_entry,
    resolve_tamil_sequence,
    segment_tamil_graphemes,
)


def test_standard_247_counts_uniqueness_and_nfc():
    assert len(TAMIL_UYIR) == 12
    assert TAMIL_UYIR == ("அ", "ஆ", "இ", "ஈ", "உ", "ஊ", "எ", "ஏ", "ஐ", "ஒ", "ஓ", "ஔ")
    assert TAMIL_AYTHAM == "ஃ"
    assert len(TAMIL_CONSONANTS) == 18
    assert len(TAMIL_MEI) == 18
    assert len(TAMIL_UYIRMEI) == 216

    assert len(TAMIL_STANDARD_247) == 247
    assert len(set(TAMIL_STANDARD_247)) == 247
    assert 12 + 1 + 18 + 216 == 247

    # Disjointness across standard subsets
    assert set(TAMIL_UYIR).isdisjoint(TAMIL_MEI)
    assert set(TAMIL_UYIR).isdisjoint(TAMIL_UYIRMEI)
    assert set(TAMIL_MEI).isdisjoint(TAMIL_UYIRMEI)
    assert TAMIL_AYTHAM not in set(TAMIL_UYIR) | set(TAMIL_MEI) | set(TAMIL_UYIRMEI)

    for ch in TAMIL_STANDARD_247:
        assert ch == unicodedata.normalize("NFC", ch)
        entry = lookup_tamil_entry(ch)
        assert entry is not None, f"Missing dataset entry for standard letter {ch!r}"
        assert entry.char == ch


def test_grantha_numerals_and_symbols_coverage():
    expected_grantha_bases = ("ஜ", "ஷ", "ஸ", "ஹ", "ஶ", "க்ஷ", "ஸ்ரீ", "ஶ்ரீ")
    for base in expected_grantha_bases:
        assert base in TAMIL_GRANTHA_BASES
        assert base in TAMIL_GRANTHA_ALL
        entry = lookup_tamil_entry(base)
        assert entry is not None
        assert entry.category == "grantha"

    # 6 Grantha consonants * (1 Mei + 12 Uyirmei) + 2 ligatures = 80 unique NFC entries
    assert len(TAMIL_GRANTHA_ALL) == 80
    assert len(set(TAMIL_GRANTHA_ALL)) == 80
    for g in TAMIL_GRANTHA_ALL:
        assert g == unicodedata.normalize("NFC", g)
        entry = lookup_tamil_entry(g)
        assert entry is not None
        assert entry.category == "grantha"

    expected_numerals = ("௦", "௧", "௨", "௩", "௪", "௫", "௬", "௭", "௮", "௯", "௰", "௱", "௲")
    assert TAMIL_NUMERALS == expected_numerals
    for num in TAMIL_NUMERALS:
        entry = lookup_tamil_entry(num)
        assert entry is not None
        assert entry.category == "numeral"

    assert TAMIL_SYMBOLS == ("௳", "௴", "௵", "௶", "௷", "௸", "௹", "௺")
    for sym in TAMIL_SYMBOLS:
        entry = lookup_tamil_entry(sym)
        assert entry is not None
        assert entry.category == "symbol"

    assert set(TAMIL_VOWEL_SIGNS.keys()) == set(TAMIL_UYIR)


@pytest.mark.parametrize(
    ("char", "expected_category", "expected_base", "expected_vowel", "expected_visual_parts"),
    [
        ("க", "uyirmei", "க", "அ", ("க",)),
        ("ங", "uyirmei", "ங", "அ", ("ங",)),
        ("ச", "uyirmei", "ச", "அ", ("ச",)),
        ("ஞ", "uyirmei", "ஞ", "அ", ("ஞ",)),
        ("ஈ", "uyir", None, "ஈ", ("ஈ",)),
        ("ஔ", "uyir", None, "ஔ", ("ஒ", AU_LENGTH_MARK)),
        ("ஃ", "aytham", None, None, ("ஃ",)),
        ("க்", "mei", "க", None, ("க்",)),
        ("கொ", "uyirmei", "க", "ஒ", ("ெ", "க", "ா")),
        ("கௌ", "uyirmei", "க", "ஔ", ("ெ", "க", AU_LENGTH_MARK)),
        ("க்ஷ", "grantha", "க்ஷ", "அ", ("க்ஷ",)),
        ("ஸ்ரீ", "grantha", "ஸ்ரீ", "ஈ", ("ஸ்ரீ",)),
        ("௧", "numeral", None, None, ("௧",)),
    ],
)
def test_lookup_tamil_entry_spot_checks(
    char: str,
    expected_category: str,
    expected_base: str | None,
    expected_vowel: str | None,
    expected_visual_parts: tuple[str, ...],
):
    entry = lookup_tamil_entry(char)
    assert isinstance(entry, TamilCharEntry)
    assert entry.char == char
    assert entry.category == expected_category
    assert entry.base_consonant == expected_base
    assert entry.vowel == expected_vowel
    assert entry.visual_parts == expected_visual_parts
    assert entry.codepoints == tuple(ord(c) for c in char)


def test_lookup_handles_nfd_and_unknown_inputs():
    nfd_ko = unicodedata.normalize("NFD", "கொ")
    assert nfd_ko != "கொ"
    entry = lookup_tamil_entry(nfd_ko)
    assert entry is not None
    assert entry.char == "கொ"

    assert lookup_tamil_entry("") is None
    assert lookup_tamil_entry("A") is None
    assert lookup_tamil_entry("வந்து") is None


@pytest.mark.parametrize(
    ("consonant", "vowel_or_sign", "expected"),
    [
        ("க", "", "க"),
        ("க", "அ", "க"),
        ("க", "இ", "கி"),
        ("க", "ஈ", "கீ"),
        ("க", "ஒ", "கொ"),
        ("க", "ஔ", "கௌ"),
        ("க்", "உ", "கு"),
        ("த்", "உ", "து"),
        ("ந", PULLI, "ந்"),
        ("க", "\u0bbf", "கி"),
        ("க", "\u0bc6\u0bbe", "கொ"),
        ("க", "\u0bc7\u0bbe", "கோ"),
        ("க", "\u0bc6\u0bd7", "கௌ"),
        ("க", "\u0bc6ள", "கௌ"),
        ("க்ஷ", "ஆ", "க்ஷா"),
        ("க்ஷ்", "இ", "க்ஷி"),
    ],
)
def test_compose_syllable(consonant: str, vowel_or_sign: str, expected: str):
    result = compose_syllable(consonant, vowel_or_sign)
    assert result == expected
    assert result == unicodedata.normalize("NFC", result)


def test_compose_syllable_rejects_empty_consonant():
    with pytest.raises(ValueError):
        compose_syllable("", "அ")


@pytest.mark.parametrize(
    ("tokens", "expected"),
    [
        # Component & syllable joining
        (["வ", "ந", "்", "த", "ு"], "வந்து"),
        (["வ", "ந்", "து"], "வந்து"),
        ("வந\u0bcdது", "வந்து"),
        (["த", "ம", "ி", "ழ", "்"], "தமிழ்"),
        (["ஈ"], "ஈ"),
        # Visual-order pre-base & split vowel reordering
        (["ெ", "க", "ா", "ட", "ை"], "கொடை"),
        (["ே", "க", "ா"], "கோ"),
        (["ெ", "க", "ௗ"], "கௌ"),
        (["ெ", "க", "ள"], "கௌ"),
        (["ெ", "க"], "கெ"),
        (["ே", "க"], "கே"),
        (["ை", "க"], "கை"),
        # Logical-order split vowel signs
        (["க", "ெ", "ா"], "கொ"),
        (["க", "ே", "ா"], "கோ"),
        (["க", "ெ", "ௗ"], "கௌ"),
        (["க", "ெ", "ள"], "கௌ"),
        # Split ஔ
        (["ஒ", "ள"], "ஔ"),
        (["ஒ", "ௗ"], "ஔ"),
        # Grantha conjuncts & ligatures
        (["க", "்", "ஷ"], "க்ஷ"),
        (["ஸ", "்", "ர", "ீ"], "ஸ்ரீ"),
        (["ஶ", "்", "ர", "ீ"], "ஶ்ரீ"),
        (["ெ", "க", "்", "ஷ", "ா"], "க்ஷொ"),
        # False-merge guard: ள + vowel sign or pulli MUST NOT become ௌ / ஔ
        ("தெளி", "தெளி"),
        (["ெ", "த", "ள", "ி"], "தெளி"),
        ("வெள்ளி", "வெள்ளி"),
        (["ெ", "வ", "ள", "்", "ள", "ி"], "வெள்ளி"),
        ("கொள்ளி", "கொள்ளி"),
        (["ெ", "க", "ா", "ள", "்", "ள", "ி"], "கொள்ளி"),
        ("ஒளி", "ஒளி"),
        (["ஒ", "ள", "ி"], "ஒளி"),
        # Mixed/non-Tamil & edge cases
        ("", ""),
        ([], ""),
        (["ெ", " "], "ெ "),
        (["க", "1", "2"], "க12"),
    ],
)
def test_resolve_tamil_sequence(tokens, expected: str):
    resolved = resolve_tamil_sequence(tokens)
    assert resolved == expected
    assert resolved == unicodedata.normalize("NFC", resolved)


def test_segment_tamil_graphemes():
    assert segment_tamil_graphemes("") == []
    assert segment_tamil_graphemes("வந்து") == ["வ", "ந்", "து"]
    assert segment_tamil_graphemes("கொடை") == ["கொ", "டை"]
    assert segment_tamil_graphemes("தெளி") == ["தெ", "ளி"]
    assert segment_tamil_graphemes("வெள்ளி") == ["வெ", "ள்", "ளி"]
    assert segment_tamil_graphemes("க்ஷத்திரியன்") == ["க்ஷ", "த்", "தி", "ரி", "ய", "ன்"]
    assert segment_tamil_graphemes("ஸ்ரீராம்") == ["ஸ்ரீ", "ரா", "ம்"]
    assert segment_tamil_graphemes("ஶ்ரீ") == ["ஶ்ரீ"]
    assert segment_tamil_graphemes("அஃது ௧௨௩ A1") == [
        "அ",
        "ஃ",
        "து",
        " ",
        "௧",
        "௨",
        "௩",
        " ",
        "A",
        "1",
    ]


def test_get_dataset_summary():
    summary = get_dataset_summary(include_entries=False)
    assert summary["standard247Count"] == 247
    assert summary["uyirCount"] == 12
    assert summary["aythamCount"] == 1
    assert summary["meiCount"] == 18
    assert summary["uyirmeiCount"] == 216
    assert summary["granthaCount"] == len(TAMIL_GRANTHA_ALL)
    assert summary["numeralCount"] == len(TAMIL_NUMERALS)
    assert summary["symbolCount"] == len(TAMIL_SYMBOLS)
    assert summary["totalIndexedCount"] == len(TAMIL_DATASET_INDEX)
    assert "entries" not in summary

    full_summary = get_dataset_summary(include_entries=True)
    assert "entries" in full_summary
    assert len(full_summary["entries"]) == len(TAMIL_DATASET_INDEX)
    sample_chars = {item["char"] for item in full_summary["entries"]}
    for expected_char in ("க", "ங", "ச", "ஞ", "ஈ", "ஃ", "ஜ", "ஷ", "ஸ", "ஹ", "க்ஷ", "ஸ்ரீ", "௧"):
        assert expected_char in sample_chars


def test_tamil_dataset_http_endpoint(client):
    r_summary = client.get("/api/v1/tamil/dataset")
    assert r_summary.status_code == 200, r_summary.text
    body = r_summary.json()
    assert body["standard247Count"] == 247
    assert body["uyirCount"] == 12
    assert body["aythamCount"] == 1
    assert body["meiCount"] == 18
    assert body["uyirmeiCount"] == 216
    assert body["granthaCount"] == len(TAMIL_GRANTHA_ALL)
    assert body["numeralCount"] == len(TAMIL_NUMERALS)
    assert body["symbolCount"] == len(TAMIL_SYMBOLS)
    assert body["totalEntries"] == body["totalIndexedCount"]
    assert "entries" not in body

    for key in ("uyir", "aytham", "consonants", "mei", "uyirmei", "granthaBases", "granthaAll", "numerals", "symbols", "vowelSigns"):
        assert key in body

    r_full = client.get("/api/v1/tamil/dataset?include_entries=true")
    assert r_full.status_code == 200, r_full.text
    full_body = r_full.json()
    assert full_body["standard247Count"] == 247
    assert "entries" in full_body
    assert len(full_body["entries"]) == full_body["totalIndexedCount"]
    chars = {e["char"] for e in full_body["entries"]}
    assert {"க", "ங", "ச", "ஞ", "ஈ", "ஃ", "ஜ", "ஷ", "ஸ", "ஹ", "க்ஷ", "ஸ்ரீ", "ஶ்ரீ", "௧"}.issubset(chars)

