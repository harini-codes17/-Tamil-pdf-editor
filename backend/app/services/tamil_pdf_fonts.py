# -*- coding: utf-8 -*-
"""
Tamil PDF font resolver, HarfBuzz Story shaper, /ToUnicode ligature CMap patcher,
and geometry-preserving /ActualText BDC/EMC content-stream emitter.

Tier 1: Exact embedded PDF font bytes (via doc.extract_font(xref) + fontTools cmap check)
Tier 2: Exact OS / bundled font family match (Nirmala.ttc subfonts 0..5, Latha, Vijaya,
        Arial, Times New Roman, Courier New, Linux fonts)
Tier 3: Script-safe Tamil Unicode fallback (Nirmala UI / MuPDF built-in Noto Serif Tamil)
        — Base-14 (helv/tiro/cour) is NEVER used for Tamil or non-WinAnsi characters.
"""

from __future__ import annotations

import hashlib
import io
import math
import os
import re
import threading
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

import pymupdf
from fontTools.ttLib import TTCollection, TTFont

from .tamil_legacy_encoding import detect_legacy_encoding

TAMIL_CHAR_RE = re.compile(r"[\u0B80-\u0BFF]")
_WINANSI_UNSAFE_RE = re.compile(r"[^\x00-\xff]")
_TAMIL_PROBE_CODEPOINTS = (0x0B85, 0x0B95, 0x0BA4, 0x0BAE, 0x0BB4)

_LOCK = threading.Lock()
_SYSTEM_FONT_CACHE: Optional[dict[tuple[str, bool, bool], "SystemFontEntry"]] = None
_G2U_CACHE: dict[str, tuple[dict[int, str], Optional[int], dict[int, float]]] = {}


@dataclass(frozen=True)
class SystemFontEntry:
    family: str
    full_name: str
    bold: bool
    italic: bool
    font_bytes: bytes
    ext: str
    is_tamil_capable: bool


@dataclass
class ResolvedFont:
    family: str
    font_name: str
    font_bytes: Optional[bytes]
    font_ext: str  # "ttf", "otf", "builtin", "base14"
    bold: bool
    italic: bool
    tier: int
    source: str  # "embedded_pdf", "system_font", "mupdf_noto_serif_tamil", "base14_latin"
    font_fallback_applied: bool
    is_tamil_capable: bool


def contains_tamil(text: str) -> bool:
    return bool(text and TAMIL_CHAR_RE.search(text))


def needs_unicode_shaping(text: str) -> bool:
    """True if text contains Tamil or any character outside WinAnsi/Latin-1."""
    if not text:
        return False
    return bool(TAMIL_CHAR_RE.search(text) or _WINANSI_UNSAFE_RE.search(text))


def clean_font_family(font_name: str) -> tuple[str, bool, bool]:
    """
    Strip PDF subset tags (`ABCDEF+`) and style suffixes, returning
    `(clean_family, is_bold, is_italic)`.
    """
    raw = (font_name or "").strip()
    if "+" in raw:
        raw = raw.split("+", 1)[1].strip()
    if not raw:
        return "Helvetica", False, False

    low = raw.lower()
    is_bold = any(tok in low for tok in ("bold", "gras", "semibold", "demi", "heavy", "black", "-bd"))
    is_italic = any(tok in low for tok in ("italic", "oblique", "slant", "-it", "boldit"))

    # Normalize well-known PostScript / PDF font names
    compact = re.sub(r"[\s\-_]+", "", low)
    if "nirmalaui" in compact:
        return "Nirmala UI", is_bold, is_italic
    if "nirmalatext" in compact:
        return "Nirmala Text", is_bold, is_italic
    if "nirmala" in compact:
        return "Nirmala UI", is_bold, is_italic
    if "notoseriftamil" in compact:
        return "Noto Serif Tamil", is_bold, is_italic
    if "notosanstamil" in compact:
        return "Noto Sans Tamil", is_bold, is_italic
    if "latha" in compact:
        return "Latha", is_bold, is_italic
    if "vijaya" in compact:
        return "Vijaya", is_bold, is_italic
    if "timesnewroman" in compact or compact.startswith("times-") or compact in ("times", "tiro", "timesroman"):
        return "Times New Roman", is_bold, is_italic
    if "couriernew" in compact or compact.startswith("courier") or compact == "cour":
        return "Courier New", is_bold, is_italic
    if "arial" in compact:
        return "Arial", is_bold, is_italic
    if "helvetica" in compact or compact == "helv":
        return "Helvetica", is_bold, is_italic

    cleaned = re.sub(
        r"[\s,\-]*(?:Regular|Normal|BoldItalic|BoldOblique|Bold|Gras|Semibold|Semilight|Light|Italic|Oblique|MT|PSMT|PS)+$",
        "",
        raw,
        flags=re.IGNORECASE,
    ).strip(" -_,")
    return (cleaned or raw), is_bold, is_italic


def _analyze_ttfont(font_bytes: bytes) -> tuple[dict[int, str], Optional[int], dict[int, float]]:
    """
    Parse TTF/OTF bytes with fontTools, returning:
      - gid_to_unicode: GID -> Unicode string (including GSUB ligatures)
      - space_gid: GID mapped to U+0020 (or None)
      - hmtx_widths: GID -> width per 1000 em units
    """
    key = hashlib.sha256(font_bytes).hexdigest()
    with _LOCK:
        cached = _G2U_CACHE.get(key)
        if cached is not None:
            return cached

    tf = TTFont(io.BytesIO(font_bytes))
    try:
        cmap = tf.getBestCmap() or {}
        g2u: dict[int, str] = {}
        space_gid: Optional[int] = None
        for cp, gname in cmap.items():
            try:
                gid = tf.getGlyphID(gname)
            except Exception:
                continue
            if cp == 0x20:
                space_gid = gid
                g2u[gid] = " "
            elif gid not in g2u:
                g2u[gid] = chr(cp)
            elif 0x0B80 <= cp <= 0x0BFF and not (0x0B80 <= ord(g2u[gid][0]) <= 0x0BFF):
                g2u[gid] = chr(cp)

        n2u: dict[str, str] = {}
        for gid, u in g2u.items():
            try:
                n2u[tf.getGlyphName(gid)] = u
            except Exception:
                pass

        if "GSUB" in tf and getattr(tf["GSUB"], "table", None) is not None:
            gsub = tf["GSUB"].table
            if gsub.LookupList and gsub.LookupList.Lookup:
                lookups = gsub.LookupList.Lookup
                for _ in range(4):
                    changed = False
                    for lk in lookups:
                        for st in lk.SubTable:
                            ltype = getattr(lk, "LookupType", None)
                            if ltype == 7 or getattr(st, "LookupType", None) == 7:
                                st = st.ExtSubTable
                                ltype = st.LookupType
                            if ltype == 1 and hasattr(st, "mapping"):
                                for src, dst in st.mapping.items():
                                    if src in n2u and dst not in n2u:
                                        n2u[dst] = n2u[src]
                                        changed = True
                            elif ltype == 2 and hasattr(st, "mapping"):
                                for src, dst_list in st.mapping.items():
                                    if src in n2u and len(dst_list) == 1 and dst_list[0] not in n2u:
                                        n2u[dst_list[0]] = n2u[src]
                                        changed = True
                            elif ltype == 4 and hasattr(st, "ligatures"):
                                for first, lig_list in st.ligatures.items():
                                    if first not in n2u:
                                        continue
                                    for lig in lig_list:
                                        parts = [first] + list(lig.Component)
                                        if all(p in n2u for p in parts):
                                            cand_u = "".join(n2u[p] for p in parts)
                                            prev_u = n2u.get(lig.LigGlyph)
                                            # Prefer canonical ஸ்ரீ (\u0bb8...) over ஶ்ரீ (\u0bb6...)
                                            if prev_u is None or (
                                                prev_u.startswith("\u0bb6\u0bcd\u0bb0")
                                                and cand_u.startswith("\u0bb8\u0bcd\u0bb0")
                                            ):
                                                n2u[lig.LigGlyph] = cand_u
                                                changed = True
                    if not changed:
                        break

        res_g2u: dict[int, str] = dict(g2u)
        for gname, u in n2u.items():
            try:
                gid = tf.getGlyphID(gname)
                if gid not in res_g2u:
                    res_g2u[gid] = u
            except Exception:
                pass
        if space_gid is not None:
            res_g2u[space_gid] = " "

        widths: dict[int, float] = {}
        upem = float(tf["head"].unitsPerEm) if "head" in tf else 1000.0
        if "hmtx" in tf:
            hmtx = tf["hmtx"]
            for gid, gname in enumerate(tf.getGlyphOrder()):
                if gname in hmtx.metrics:
                    widths[gid] = float(hmtx.metrics[gname][0]) * 1000.0 / upem

        result = (res_g2u, space_gid, widths)
    finally:
        tf.close()

    with _LOCK:
        if len(_G2U_CACHE) > 64:
            _G2U_CACHE.clear()
        _G2U_CACHE[key] = result
    return result


def _font_covers_text(font_bytes: bytes, text: str) -> bool:
    """Return True if all non-whitespace characters in `text` exist in the font's cmap."""
    try:
        tf = TTFont(io.BytesIO(font_bytes))
        try:
            cmap = tf.getBestCmap() or {}
            if not text:
                return any(cp in cmap for cp in _TAMIL_PROBE_CODEPOINTS) or len(cmap) > 0
            for ch in text:
                if ch.isspace():
                    continue
                if ord(ch) not in cmap:
                    return False
            return True
        finally:
            tf.close()
    except Exception:
        return False


def _font_has_tamil(font_bytes: bytes) -> bool:
    try:
        tf = TTFont(io.BytesIO(font_bytes))
        try:
            cmap = tf.getBestCmap() or {}
            return all(cp in cmap for cp in _TAMIL_PROBE_CODEPOINTS)
        finally:
            tf.close()
    except Exception:
        return False


def _register_ttfont_entry(
    registry: dict[tuple[str, bool, bool], SystemFontEntry],
    tf: TTFont,
    font_bytes: bytes,
    ext: str,
    override_family: Optional[str] = None,
    override_bold: Optional[bool] = None,
    override_italic: Optional[bool] = None,
) -> None:
    try:
        names = {}
        if "name" in tf:
            for rec in tf["name"].names:
                if rec.nameID in (1, 2, 4, 6) and rec.nameID not in names:
                    try:
                        names[rec.nameID] = rec.toUnicode()
                    except Exception:
                        pass
        raw_full = names.get(4) or names.get(6) or names.get(1) or ""
        raw_sub = (names.get(2) or "").lower()
        fam, det_b, det_i = clean_font_family(override_family or raw_full)
        is_b = override_bold if override_bold is not None else (det_b or "bold" in raw_sub or "gras" in raw_sub)
        is_i = override_italic if override_italic is not None else (det_i or "italic" in raw_sub or "oblique" in raw_sub)
        cmap = tf.getBestCmap() or {}
        has_tamil = all(cp in cmap for cp in _TAMIL_PROBE_CODEPOINTS)
        key = (fam.lower(), bool(is_b), bool(is_i))
        if key not in registry:
            registry[key] = SystemFontEntry(
                family=fam,
                full_name=raw_full or fam,
                bold=bool(is_b),
                italic=bool(is_i),
                font_bytes=font_bytes,
                ext=ext,
                is_tamil_capable=has_tamil,
            )
    except Exception:
        pass


def _build_system_font_registry() -> dict[tuple[str, bool, bool], SystemFontEntry]:
    global _SYSTEM_FONT_CACHE
    with _LOCK:
        if _SYSTEM_FONT_CACHE is not None:
            return _SYSTEM_FONT_CACHE

    registry: dict[tuple[str, bool, bool], SystemFontEntry] = {}
    search_dirs = [
        Path(r"C:\Windows\Fonts"),
        Path("/usr/share/fonts"),
        Path("/usr/local/share/fonts"),
    ]

    # 1. Windows Nirmala.ttc (extract subfonts 0..5 cleanly in-memory)
    nirmala_ttc = Path(r"C:\Windows\Fonts\Nirmala.ttc")
    if nirmala_ttc.exists():
        try:
            ttc = TTCollection(str(nirmala_ttc))
            subfont_meta = {
                0: ("Nirmala UI", False, False),
                1: ("Nirmala UI", True, False),
                2: ("Nirmala UI Semilight", False, False),
                3: ("Nirmala Text", False, False),
                4: ("Nirmala Text", True, False),
                5: ("Nirmala Text Semilight", False, False),
            }
            for idx, tf in enumerate(ttc.fonts):
                buf = io.BytesIO()
                tf.save(buf)
                fam, b, it = subfont_meta.get(idx, (None, None, None))
                _register_ttfont_entry(
                    registry,
                    tf,
                    buf.getvalue(),
                    "ttf",
                    override_family=fam,
                    override_bold=b,
                    override_italic=it,
                )
        except Exception:
            pass

    # 2. Key standard & Tamil TTF/OTF files
    target_files = (
        "latha.ttf",
        "lathab.ttf",
        "vijaya.ttf",
        "vijayab.ttf",
        "arial.ttf",
        "arialbd.ttf",
        "ariali.ttf",
        "arialbi.ttf",
        "times.ttf",
        "timesbd.ttf",
        "timesi.ttf",
        "timesbi.ttf",
        "cour.ttf",
        "courbd.ttf",
        "couri.ttf",
        "courbi.ttf",
    )
    for d in search_dirs:
        if not d.exists():
            continue
        for fname in target_files:
            fp = d / fname
            if fp.exists():
                try:
                    raw = fp.read_bytes()
                    tf = TTFont(io.BytesIO(raw))
                    _register_ttfont_entry(registry, tf, raw, fp.suffix.lstrip(".").lower() or "ttf")
                    tf.close()
                except Exception:
                    pass
        # Also pick up Noto Tamil / Lohit Tamil / FreeSerif on Linux or custom installs
        if d.as_posix().startswith("/usr"):
            for fp in d.rglob("*.ttf"):
                low = fp.name.lower()
                if any(k in low for k in ("tamil", "nirmala", "lohit", "noto", "liberation", "dejavu")):
                    try:
                        raw = fp.read_bytes()
                        tf = TTFont(io.BytesIO(raw))
                        _register_ttfont_entry(registry, tf, raw, "ttf")
                        tf.close()
                    except Exception:
                        pass

    with _LOCK:
        _SYSTEM_FONT_CACHE = registry
    return registry


def is_font_tamil_capable(doc: pymupdf.Document, font_xref: int, basefont: str = "") -> bool:
    """Determine if a PDF font xref supports Tamil Unicode codepoints (non-legacy)."""
    if detect_legacy_encoding(basefont) is not None:
        return False
    if doc is not None and font_xref and font_xref > 0:
        try:
            _, ext, _, fbytes = doc.extract_font(font_xref)
            if fbytes and ext.lower() in ("ttf", "otf"):
                if _font_has_tamil(fbytes):
                    return True
                return False
        except Exception:
            pass
    fam, _, _ = clean_font_family(basefont)
    return fam in ("Nirmala UI", "Nirmala Text", "Noto Serif Tamil", "Noto Sans Tamil", "Latha", "Vijaya")


def resolve_font_for_text(
    doc: Optional[pymupdf.Document] = None,
    *,
    font_xref: Optional[int] = None,
    font_name: Optional[str] = None,
    font_family: Optional[str] = None,
    bold: Optional[bool] = None,
    italic: Optional[bool] = None,
    text: str = "",
) -> ResolvedFont:
    """
    3-tier font resolution preserving exact embedded / system fonts whenever
    their cmap covers `text`, and safely falling back to Tamil-capable Unicode
    fonts (never Base-14) when Tamil or non-WinAnsi characters are present.
    """
    clean_req, req_b, req_i = clean_font_family(font_family or font_name or "")
    eff_bold = req_b if bold is None else bool(bold)
    eff_italic = req_i if italic is None else bool(italic)
    needs_shaping = needs_unicode_shaping(text)

    # ── Tier 1: Exact embedded PDF font ───────────────────────────────────────
    if doc is not None and font_xref and int(font_xref) > 0:
        try:
            ext_name, ext, _, fbytes = doc.extract_font(int(font_xref))
            bf_clean, emb_b, emb_i = clean_font_family(ext_name or font_name or clean_req)
            if bold is None:
                eff_bold = emb_b
            if italic is None:
                eff_italic = emb_i
            if (
                fbytes
                and ext.lower() in ("ttf", "otf")
                and detect_legacy_encoding(ext_name or font_name or "") is None
                and _font_covers_text(fbytes, text)
            ):
                return ResolvedFont(
                    family=bf_clean,
                    font_name=ext_name or bf_clean,
                    font_bytes=fbytes,
                    font_ext=ext.lower(),
                    bold=eff_bold,
                    italic=eff_italic,
                    tier=1,
                    source="embedded_pdf",
                    font_fallback_applied=False,
                    is_tamil_capable=_font_has_tamil(fbytes),
                )
            if bf_clean and not font_family:
                clean_req = bf_clean
        except Exception:
            pass

    # ── Tier 2: Exact OS / bundled font family match ──────────────────────────
    registry = _build_system_font_registry()
    req_low = clean_req.lower()

    # Built-in MuPDF Noto Serif Tamil matches "Noto Serif Tamil" directly
    if req_low == "noto serif tamil" and (not text or not any(ord(c) > 0x0BFF and not c.isspace() for c in text)):
        # Check if on disk first, else built-in MuPDF Noto Serif Tamil
        entry = registry.get((req_low, eff_bold, eff_italic)) or registry.get((req_low, False, False))
        if entry and _font_covers_text(entry.font_bytes, text):
            return ResolvedFont(
                family=entry.family,
                font_name=entry.full_name,
                font_bytes=entry.font_bytes,
                font_ext=entry.ext,
                bold=eff_bold,
                italic=eff_italic,
                tier=2,
                source="system_font",
                font_fallback_applied=False,
                is_tamil_capable=entry.is_tamil_capable,
            )
        if contains_tamil(text) or not text:
            return ResolvedFont(
                family="Noto Serif Tamil",
                font_name="Noto Serif Tamil Regular",
                font_bytes=None,
                font_ext="builtin",
                bold=eff_bold,
                italic=eff_italic,
                tier=2,
                source="mupdf_noto_serif_tamil",
                font_fallback_applied=False,
                is_tamil_capable=True,
            )

    alias_candidates = [req_low]
    if req_low in ("helvetica", "helv", "inter"):
        alias_candidates.append("arial")
    elif req_low in ("times", "tiro", "times roman"):
        alias_candidates.append("times new roman")
    elif req_low in ("courier", "cour"):
        alias_candidates.append("courier new")

    for fam_key in alias_candidates:
        for style_try in (
            (fam_key, eff_bold, eff_italic),
            (fam_key, eff_bold, False),
            (fam_key, False, eff_italic),
            (fam_key, False, False),
        ):
            entry = registry.get(style_try)
            if entry and _font_covers_text(entry.font_bytes, text):
                return ResolvedFont(
                    family=entry.family,
                    font_name=entry.full_name,
                    font_bytes=entry.font_bytes,
                    font_ext=entry.ext,
                    bold=eff_bold,
                    italic=eff_italic,
                    tier=2,
                    source="system_font",
                    font_fallback_applied=False,
                    is_tamil_capable=entry.is_tamil_capable,
                )

    # ── Tier 3: Script-safe Tamil / Unicode fallback ──────────────────────────
    if needs_shaping:
        tamil_fallback_order = ("nirmala ui", "nirmala text", "latha", "vijaya", "noto serif tamil", "noto sans tamil")
        for fam_key in tamil_fallback_order:
            for style_try in ((fam_key, eff_bold, False), (fam_key, False, False)):
                entry = registry.get(style_try)
                if entry and _font_covers_text(entry.font_bytes, text):
                    return ResolvedFont(
                        family=entry.family,
                        font_name=entry.full_name,
                        font_bytes=entry.font_bytes,
                        font_ext=entry.ext,
                        bold=eff_bold,
                        italic=eff_italic,
                        tier=3,
                        source="system_font",
                        font_fallback_applied=(req_low != entry.family.lower()),
                        is_tamil_capable=True,
                    )
        # Ultimate built-in MuPDF HarfBuzz Noto Serif Tamil (works on Windows & Linux with zero disk fonts)
        return ResolvedFont(
            family="Noto Serif Tamil",
            font_name="Noto Serif Tamil Regular",
            font_bytes=None,
            font_ext="builtin",
            bold=eff_bold,
            italic=eff_italic,
            tier=3,
            source="mupdf_noto_serif_tamil",
            font_fallback_applied=(req_low != "noto serif tamil"),
            is_tamil_capable=True,
        )

    # Pure Latin WinAnsi fallback
    for fam_key in ("arial", "times new roman", "courier new"):
        entry = registry.get((fam_key, eff_bold, eff_italic)) or registry.get((fam_key, False, False))
        if entry and _font_covers_text(entry.font_bytes, text):
            return ResolvedFont(
                family=entry.family,
                font_name=entry.full_name,
                font_bytes=entry.font_bytes,
                font_ext=entry.ext,
                bold=eff_bold,
                italic=eff_italic,
                tier=3,
                source="system_font",
                font_fallback_applied=(req_low not in (fam_key, "helvetica", "helv")),
                is_tamil_capable=entry.is_tamil_capable,
            )

    base14 = "helv"
    if "times" in req_low or req_low == "tiro":
        base14 = "tiro"
    elif "cour" in req_low:
        base14 = "cour"
    return ResolvedFont(
        family=clean_req or "Helvetica",
        font_name=base14,
        font_bytes=None,
        font_ext="base14",
        bold=eff_bold,
        italic=eff_italic,
        tier=3,
        source="base14_latin",
        font_fallback_applied=False,
        is_tamil_capable=False,
    )


# ─── PDF /W Widths & /ToUnicode CMap Patching ────────────────────────────────

def _parse_descendant_w_array(doc: pymupdf.Document, font_xref: int) -> dict[int, float]:
    """Read exact PDF /W glyph widths (in 1/1000 em units) from a Type0 font."""
    widths: dict[int, float] = {}
    try:
        desc = doc.xref_get_key(font_xref, "DescendantFonts")
        if desc[0] != "array":
            return widths
        m = re.search(r"(\d+)\s+0\s+R", desc[1])
        if not m:
            return widths
        dx = int(m.group(1))
        w_key = doc.xref_get_key(dx, "W")
        if w_key[0] == "xref":
            wx = int(w_key[1].split()[0])
            w_str = doc.xref_object(wx).strip()
        elif w_key[0] == "array":
            w_str = w_key[1].strip()
        else:
            return widths
        if w_str.startswith("[") and w_str.endswith("]"):
            w_str = w_str[1:-1]
        tokens = re.findall(r"\[[^\]]*\]|-?\d+(?:\.\d+)?", w_str)
        i = 0
        while i < len(tokens):
            if i + 1 < len(tokens) and tokens[i + 1].startswith("["):
                cid = int(tokens[i])
                arr = [float(x) for x in tokens[i + 1][1:-1].split()]
                for off, val in enumerate(arr):
                    widths[cid + off] = val
                i += 2
            elif i + 2 < len(tokens):
                c1, c2, val = int(tokens[i]), int(tokens[i + 1]), float(tokens[i + 2])
                for c in range(c1, c2 + 1):
                    widths[c] = val
                i += 3
            else:
                i += 1
    except Exception:
        pass
    return widths


def _parse_existing_tounicode(cmap_text: str) -> dict[int, str]:
    """Parse existing beginbfrange / beginbfchar mappings from a /ToUnicode stream."""
    mapping: dict[int, str] = {}
    if not cmap_text:
        return mapping

    for blk in re.finditer(r"beginbfrange\s+(.*?)\s+endbfrange", cmap_text, re.DOTALL):
        for line in blk.group(1).splitlines():
            m = re.match(r"\s*<([0-9A-Fa-f]+)>\s+<([0-9A-Fa-f]+)>\s+<([0-9A-Fa-f]+)>\s*", line)
            if m:
                s_gid = int(m.group(1), 16)
                e_gid = int(m.group(2), 16)
                start_cp = int(m.group(3), 16)
                for offset in range(e_gid - s_gid + 1):
                    try:
                        mapping[s_gid + offset] = chr(start_cp + offset)
                    except ValueError:
                        pass

    for blk in re.finditer(r"beginbfchar\s+(.*?)\s+endbfchar", cmap_text, re.DOTALL):
        for line in blk.group(1).splitlines():
            m = re.match(r"\s*<([0-9A-Fa-f]+)>\s+<([0-9A-Fa-f]+)>\s*", line)
            if m:
                gid = int(m.group(1), 16)
                raw_hex = m.group(2)
                try:
                    mapping[gid] = bytes.fromhex(raw_hex).decode("utf-16-be")
                except Exception:
                    pass
    return mapping


def _build_tounicode_cmap_bytes(gid_map: dict[int, str]) -> bytes:
    """
    Build a valid PDF /ToUnicode CMap stream with `beginbfchar` sections
    strictly chunked to <= 100 entries per block per PDF CMap spec.
    """
    items = sorted((gid, u) for gid, u in gid_map.items() if u)
    lines = [
        "/CIDInit /ProcSet findresource begin",
        "12 dict begin",
        "begincmap",
        "/CIDSystemInfo <</Registry(Adobe)/Ordering(UCS)/Supplement 0>> def",
        "/CMapName /Adobe-Identity-UCS def",
        "/CMapType 2 def",
        "1 begincodespacerange",
        "<0000> <FFFF>",
        "endcodespacerange",
    ]
    for i in range(0, len(items), 100):
        chunk = items[i : i + 100]
        lines.append(f"{len(chunk)} beginbfchar")
        for gid, u in chunk:
            u_hex = u.encode("utf-16-be").hex().upper()
            lines.append(f"<{gid:04x}> <{u_hex}>")
        lines.append("endbfchar")
    lines.extend([
        "endcmap",
        "CMapName currentdict /CMap defineresource pop",
        "end",
        "end",
    ])
    return ("\n".join(lines) + "\n").encode("latin1")


# ─── Content Stream /ActualText + hmtx/TJ Rewriter ────────────────────────────

@dataclass
class _FontStreamMeta:
    res_name: str
    xref: int
    space_gids: set[int]
    widths: dict[int, float]
    gid_to_unicode: dict[int, str]
    used_gids: set[int]
    tounicode_xref: Optional[int]


def _collect_font_stream_meta(doc: pymupdf.Document, page: pymupdf.Page) -> dict[str, _FontStreamMeta]:
    metas: dict[str, _FontStreamMeta] = {}
    for f in page.get_fonts(full=True):
        fx = int(f[0])
        res_name = str(f[4] or "")
        if not res_name or fx <= 0:
            continue

        widths = _parse_descendant_w_array(doc, fx)
        tu_key = doc.xref_get_key(fx, "ToUnicode")
        tu_xref = int(tu_key[1].split()[0]) if tu_key[0] == "xref" else None
        existing_u: dict[int, str] = {}
        if tu_xref:
            try:
                existing_u = _parse_existing_tounicode(doc.xref_stream(tu_xref).decode("latin1", errors="ignore"))
            except Exception:
                pass

        g2u: dict[int, str] = dict(existing_u)
        space_gids: set[int] = set()

        # Find space GIDs from existing /ToUnicode (e.g. Charis SIL / Nimbus Sans /F0 has <0001> -> <0020>)
        for gid, ch in existing_u.items():
            if ch in (" ", "\u00a0"):
                space_gids.add(gid)
                g2u[gid] = " "

        # Extract SFNT font bytes if available for full GSUB + dynamic space GID
        try:
            _, ext, _, fbytes = doc.extract_font(fx)
            if fbytes and ext.lower() in ("ttf", "otf"):
                sfnt_g2u, sfnt_space_gid, hmtx_widths = _analyze_ttfont(fbytes)
                for gid, w_val in hmtx_widths.items():
                    if gid not in widths:
                        widths[gid] = w_val
                if sfnt_space_gid is not None:
                    space_gids.add(sfnt_space_gid)
                    sfnt_g2u = dict(sfnt_g2u)
                    sfnt_g2u[sfnt_space_gid] = " "
                g2u.update(sfnt_g2u)
        except Exception:
            pass

        metas[res_name] = _FontStreamMeta(
            res_name=res_name,
            xref=fx,
            space_gids=space_gids,
            widths=widths,
            gid_to_unicode=g2u,
            used_gids=set(),
            tounicode_xref=tu_xref,
        )
    return metas


def _tokenize_tj_array(tj_body: str) -> list[tuple[str, Any]]:
    """
    Tokenize PDF TJ array content (inside `[ ... ]`) into:
      ("gid", gid_int) and ("kern", float_val)
    Splitting packed multi-glyph hex strings `<0b8f0003>` into individual 2-byte GIDs.
    """
    tokens: list[tuple[str, Any]] = []
    for m in re.finditer(r"<([0-9A-Fa-f]+)>|(-?\d+(?:\.\d+)?)", tj_body):
        if m.group(1) is not None:
            hex_str = m.group(1)
            for i in range(0, len(hex_str) - 3, 4):
                tokens.append(("gid", int(hex_str[i : i + 4], 16)))
        elif m.group(2) is not None:
            tokens.append(("kern", float(m.group(2))))
    return tokens


def _format_tj_tokens(tokens: list[tuple[str, Any]]) -> str:
    """Serialize `('gid', int)` and `('kern', num)` back to compact `[...]TJ`."""
    parts: list[str] = []
    hex_run: list[str] = []

    def flush_hex() -> None:
        if hex_run:
            parts.append("<" + "".join(hex_run) + ">")
            hex_run.clear()

    for kind, val in tokens:
        if kind == "gid":
            hex_run.append(f"{int(val):04x}")
        else:
            flush_hex()
            if isinstance(val, float) and val.is_integer():
                parts.append(str(int(val)))
            else:
                parts.append(f"{val:g}")
    flush_hex()
    return "[" + "".join(parts) + "]TJ"


def _rewrite_bt_et_block(
    bt_body: str,
    font_metas: dict[str, _FontStreamMeta],
    expected_words: list[str],
    word_cursor_start: int,
    invisible: bool = False,
) -> tuple[str, int]:
    """
    Rewrite a `BT ... ET` block:
      - Split `TJ`/`Tj` runs at space GIDs while tracking cumulative `hmtx`/`/W` + `TJ` x-offsets
      - Merge adjacent non-space runs with no space separator (e.g. mixed Tamil+Latin)
      - Wrap Tamil words in `/Span << /ActualText <FEFF...> >> BDC ... EMC`
      - Inject `3 Tr` when `invisible=True`
    """
    # Parse line-by-line / operator-by-operator
    op_re = re.compile(
        r"/([A-Za-z0-9_.\-]+)\s+(\d+(?:\.\d+)?)\s+Tf"
        r"|(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm"
        r"|(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(?:Td|TD)"
        r"|\[(.*?)\]\s*TJ"
        r"|<([0-9A-Fa-f]+)>\s*Tj",
        re.DOTALL,
    )

    cur_font: Optional[str] = None
    cur_size: float = 12.0
    tlm = [1.0, 0.0, 0.0, -1.0, 0.0, 0.0]
    tm = list(tlm)

    # Collect segments: each item is either ("word", runs_list) or ("space", font, size, tm_snap, gid)
    # where runs_list holds (font, size, tm_snap, tj_tokens, end_x)
    items: list[dict[str, Any]] = []
    other_lines: list[tuple[int, str]] = []

    pos = 0
    for m in op_re.finditer(bt_body):
        inter = bt_body[pos : m.start()].strip()
        if inter:
            # Preserve color/graphics state ops (like `0 0 0 rg`)
            other_lines.append((len(items), inter))
        pos = m.end()

        if m.group(1) is not None:
            cur_font = m.group(1)
            cur_size = float(m.group(2))
        elif m.group(3) is not None:
            tlm = [float(m.group(i)) for i in range(3, 9)]
            tm = list(tlm)
        elif m.group(9) is not None:
            dx, dy = float(m.group(9)), float(m.group(10))
            tlm[4] += dx * tlm[0] + dy * tlm[2]
            tlm[5] += dx * tlm[1] + dy * tlm[3]
            tm = list(tlm)
        else:
            tj_body = m.group(11) if m.group(11) is not None else f"<{m.group(12)}>"
            if cur_font is None or cur_font not in font_metas:
                other_lines.append((len(items), m.group(0)))
                continue
            meta = font_metas[cur_font]
            tj_tokens = _tokenize_tj_array(tj_body)
            for kind, val in tj_tokens:
                if kind == "gid":
                    meta.used_gids.add(int(val))

            x = tm[4]
            y = tm[5]
            scale_x = math.hypot(tm[0], tm[1]) or 1.0
            eff_size = cur_size * scale_x

            cur_word_tokens: list[tuple[str, Any]] = []
            cur_word_x = x

            def flush_word() -> None:
                # Trim trailing kerning tokens out so they still advance `x` before space
                nonlocal cur_word_tokens
                if not any(k == "gid" for k, _ in cur_word_tokens):
                    cur_word_tokens = []
                    return
                while cur_word_tokens and cur_word_tokens[-1][0] == "kern":
                    cur_word_tokens.pop()
                decoded = "".join(
                    meta.gid_to_unicode.get(int(v), "")
                    for k, v in cur_word_tokens
                    if k == "gid"
                )
                run_rec = {
                    "font": cur_font,
                    "size": cur_size,
                    "tm": [tm[0], tm[1], tm[2], tm[3], cur_word_x, y],
                    "tokens": list(cur_word_tokens),
                    "decoded": decoded,
                    "start_x": cur_word_x,
                    "end_x": x,
                    "y": y,
                }
                # Merge with previous word if adjacent on same line with no intervening space
                if (
                    items
                    and items[-1]["kind"] == "word"
                    and abs(items[-1]["y"] - y) < max(1.0, eff_size * 0.25)
                    and abs(cur_word_x - items[-1]["end_x"]) < max(2.0, eff_size * 0.45)
                ):
                    items[-1]["runs"].append(run_rec)
                    items[-1]["end_x"] = x
                    items[-1]["decoded"] += decoded
                else:
                    items.append(
                        {
                            "kind": "word",
                            "runs": [run_rec],
                            "start_x": cur_word_x,
                            "end_x": x,
                            "y": y,
                            "decoded": decoded,
                        }
                    )
                cur_word_tokens = []

            for idx, (kind, val) in enumerate(tj_tokens):
                if kind == "gid":
                    gid = int(val)
                    adv_x = meta.widths.get(gid, 0.0) / 1000.0 * eff_size
                    if gid in meta.space_gids:
                        flush_word()
                        items.append(
                            {
                                "kind": "space",
                                "font": cur_font,
                                "size": cur_size,
                                "tm": [tm[0], tm[1], tm[2], tm[3], x, y],
                                "gid": gid,
                            }
                        )
                        x += adv_x
                        cur_word_x = x
                    else:
                        if not cur_word_tokens:
                            cur_word_x = x
                        cur_word_tokens.append(("gid", gid))
                        x += adv_x
                else:
                    tj_num = float(val)
                    dx = -tj_num / 1000.0 * eff_size
                    # Check if next gid is a space_gid (e.g. `95<0b9c>-95<0003>`); if so,
                    # flush word BEFORE applying trailing kerning back to space start
                    next_is_space = (
                        idx + 1 < len(tj_tokens)
                        and tj_tokens[idx + 1][0] == "gid"
                        and int(tj_tokens[idx + 1][1]) in meta.space_gids
                    )
                    if next_is_space:
                        flush_word()
                        x += dx
                        cur_word_x = x
                    else:
                        if not cur_word_tokens:
                            cur_word_x = x
                        cur_word_tokens.append(("kern", tj_num))
                        x += dx
            flush_word()
            tm[4] = x

    tail = bt_body[pos:].strip()
    if tail:
        other_lines.append((len(items), tail))

    # Align word items against expected_words
    word_items = [it for it in items if it["kind"] == "word"]
    word_cursor = word_cursor_start
    if len(word_items) == len(expected_words) - word_cursor_start:
        for it in word_items:
            it["actual_text"] = expected_words[word_cursor]
            word_cursor += 1
    else:
        # Sequential best-effort alignment for wrapped/hyphenated edge cases
        for it in word_items:
            if word_cursor < len(expected_words):
                cand = expected_words[word_cursor]
                # Check if segment decoded text is non-empty prefix/match or both contain Tamil
                dec_clean = unicodedata.normalize("NFC", it["decoded"])
                if dec_clean == cand or (contains_tamil(cand) and len(word_items) <= len(expected_words)):
                    it["actual_text"] = cand
                    word_cursor += 1
                else:
                    it["actual_text"] = dec_clean if contains_tamil(dec_clean) else None
            else:
                it["actual_text"] = None

    # Emit rewritten BT ... ET body
    out_lines: list[str] = ["BT"]
    if invisible:
        out_lines.append("3 Tr")

    other_by_idx: dict[int, list[str]] = {}
    for idx_pos, raw_op in other_lines:
        other_by_idx.setdefault(idx_pos, []).append(raw_op)

    def _stabilize_run_glyphs(run: dict[str, Any]) -> list[tuple[float, int, float]]:
        """
        Return monotonically left-to-right ordered `(draw_x, gid, adv_x)` list for `run`.
        Reorders HarfBuzz pre-base Tamil vowel backjumps (`ெ`/`ே`/`ை`) left-to-right
        while keeping pixel-exact coordinates and keeping zero-width combining marks
        (e.g. `்` pulli) bound to their base consonant so tiny negative kerning on
        following ligatures (`<0b7c>-2<0b9c>21<0bc4>`) never reorders `்` past `டு`.
        """
        t = run["tm"]
        scale_x = math.hypot(t[0], t[1]) or 1.0
        eff_size = run["size"] * scale_x
        meta = font_metas[run["font"]]

        gx = t[4]
        # Each entry: (sort_x, seq_i, actual_draw_x, gid, adv_x)
        placed: list[tuple[float, int, float, int, float]] = []
        has_prebase_backjump = False
        max_x_seen = gx
        last_base_sort_x = gx
        for seq_i, (kind, val) in enumerate(run["tokens"]):
            if kind == "gid":
                gid = int(val)
                adv_x = meta.widths.get(gid, 0.0) / 1000.0 * eff_size
                if adv_x > 0.5:
                    if gx < max_x_seen - eff_size * 0.35:
                        has_prebase_backjump = True
                    sort_x = gx
                    last_base_sort_x = gx
                else:
                    # Keep zero-width combining mark anchored to its base consonant
                    # unless it itself jumped backward past a prior syllable (> 0.35*em).
                    if placed and gx >= max_x_seen - eff_size * 0.35:
                        sort_x = last_base_sort_x
                    else:
                        sort_x = gx
                        if gx < max_x_seen - eff_size * 0.35:
                            has_prebase_backjump = True
                placed.append((sort_x, seq_i, gx, gid, adv_x))
                gx += adv_x
                if gx > max_x_seen:
                    max_x_seen = gx
            else:
                gx -= float(val) / 1000.0 * eff_size

        if has_prebase_backjump and placed:
            placed.sort(key=lambda item: (round(item[0], 4), item[1]))
        return [(px, gid, adv_x) for _, _, px, gid, adv_x in placed]

    def _emit_glyph_slice(
        t_base: list[float],
        font_res: str,
        font_sz: float,
        glyphs: list[tuple[float, int, float]],
    ) -> None:
        if not glyphs:
            return
        scale_x = math.hypot(t_base[0], t_base[1]) or 1.0
        eff_size = font_sz * scale_x
        start_x = glyphs[0][0]
        rebuilt: list[tuple[str, Any]] = []
        cx = start_x
        for px, gid, adv_x in glyphs:
            dx = px - cx
            if abs(dx) > 5e-4:
                tj_num = round(-dx * 1000.0 / eff_size, 2)
                if abs(tj_num) >= 0.05:
                    rebuilt.append(("kern", tj_num))
            rebuilt.append(("gid", gid))
            cx = px + adv_x
        out_lines.append(f"{t_base[0]:g} {t_base[1]:g} {t_base[2]:g} {t_base[3]:g} {start_x:.6f} {t_base[5]:.6f} Tm")
        out_lines.append(f"/{font_res} {font_sz:g} Tf")
        out_lines.append(_format_tj_tokens(rebuilt))

    def _is_tamil_consonant_str(s: str) -> bool:
        if not s:
            return False
        if s == "\u0b95\u0bcd\u0bb7":  # க்ஷ
            return True
        return len(s) == 1 and "\u0b95" <= s <= "\u0bb9"

    for idx_pos, it in enumerate(items):
        for raw_op in other_by_idx.get(idx_pos, []):
            out_lines.append(raw_op)
        if it["kind"] == "space":
            t = it["tm"]
            out_lines.append(f"{t[0]:g} {t[1]:g} {t[2]:g} {t[3]:g} {t[4]:.6f} {t[5]:.6f} Tm")
            out_lines.append(f"/{it['font']} {it['size']:g} Tf")
            out_lines.append(f"[<{it['gid']:04x}>]TJ")
        else:
            act = it.get("actual_text") or ""
            for run in it["runs"]:
                meta = font_metas[run["font"]]
                glyphs = _stabilize_run_glyphs(run)
                if not glyphs:
                    continue

                # Wrap ONLY individual pre-base vowel clusters ([ெ/ே/ை] + consonant (+ ா/ௗ))
                # in /ActualText BDC..EMC so MuPDF stext never duplicates trailing GSUB
                # ligature syllables or inserts spurious newlines across multi-syllable words.
                # Non-pre-base glyphs (including GSUB ligatures like ழி, வி, கு, ஸ்ரீ, etc.)
                # rely on the patched /ToUnicode CMap directly.
                i_g = 0
                plain_buf: list[tuple[float, int, float]] = []
                while i_g < len(glyphs):
                    px, gid, adv_x = glyphs[i_g]
                    u0 = meta.gid_to_unicode.get(gid, "")
                    if u0 in ("\u0bc6", "\u0bc7", "\u0bc8") and i_g + 1 < len(glyphs):
                        u1 = meta.gid_to_unicode.get(glyphs[i_g + 1][1], "")
                        if _is_tamil_consonant_str(u1):
                            if plain_buf:
                                _emit_glyph_slice(run["tm"], run["font"], run["size"], plain_buf)
                                plain_buf = []
                            cluster_end = i_g + 2
                            u2 = meta.gid_to_unicode.get(glyphs[i_g + 2][1], "") if i_g + 2 < len(glyphs) else ""
                            if u2 in ("\u0bbe", "\u0bd7"):
                                cluster_end = i_g + 3
                                cluster_text = unicodedata.normalize("NFC", u1 + u0 + u2)
                            else:
                                cluster_text = unicodedata.normalize("NFC", u1 + u0)
                            u16hex = "FEFF" + cluster_text.encode("utf-16-be").hex().upper()
                            out_lines.append(f"/Span << /ActualText <{u16hex}> >> BDC")
                            _emit_glyph_slice(run["tm"], run["font"], run["size"], glyphs[i_g:cluster_end])
                            out_lines.append("EMC")
                            i_g = cluster_end
                            continue
                    # Also handle rare ஶ்ரீ spelling when word used U+0BB6 and font ligature maps U+0BB8
                    if u0 == "\u0bb8\u0bcd\u0bb0\u0bc0" and "\u0bb6\u0bcd\u0bb0\u0bc0" in act:
                        if plain_buf:
                            _emit_glyph_slice(run["tm"], run["font"], run["size"], plain_buf)
                            plain_buf = []
                        u16hex = "FEFF0BB60BCD0BB00BC0"
                        out_lines.append(f"/Span << /ActualText <{u16hex}> >> BDC")
                        _emit_glyph_slice(run["tm"], run["font"], run["size"], [glyphs[i_g]])
                        out_lines.append("EMC")
                        i_g += 1
                        continue

                    plain_buf.append((px, gid, adv_x))
                    i_g += 1

                if plain_buf:
                    _emit_glyph_slice(run["tm"], run["font"], run["size"], plain_buf)

    for raw_op in other_by_idx.get(len(items), []):
        out_lines.append(raw_op)
    out_lines.append("ET")
    return "\n".join(out_lines), word_cursor


def _patch_story_pdf_doc(
    doc: pymupdf.Document,
    text: str,
    *,
    resolved_font: Optional[ResolvedFont] = None,
    invisible: bool = False,
    opacity: float = 1.0,
    angle: float = 0.0,
    pivot: Optional[pymupdf.Point] = None,
) -> None:
    """
    Post-process a Story-generated 1-page PDF in-place:
      1. Collect pre-subset GSUB/cmap/width metadata (before subset_fonts strips GSUB).
      2. Subset embedded fonts first so output stays compact.
      3. Rewrite BT..ET content streams with hmtx/TJ-preserving /ActualText BDC/EMC + optional 3 Tr.
      4. Patch every font's /ToUnicode CMap (<=100-entry beginbfchar blocks) with space <0020>
         and all GSUB ligature GIDs used in the document.
      5. Optionally apply ExtGState opacity and rotation cm around `pivot`.
    """
    page = doc[0]
    pre_metas = _collect_font_stream_meta(doc, page)
    pre_g2u_by_res = {k: dict(v.gid_to_unicode) for k, v in pre_metas.items()}
    pre_space_by_res = {k: set(v.space_gids) for k, v in pre_metas.items()}
    pre_widths_by_res = {k: dict(v.widths) for k, v in pre_metas.items()}

    # Subset fonts BEFORE patching /ToUnicode so ligature entries & space <0020> are never stripped
    try:
        doc.subset_fonts()
    except Exception:
        pass

    page = doc[0]
    font_metas = _collect_font_stream_meta(doc, page)
    # Merge pre-subset GSUB ligatures & space GIDs (subset_fonts strips GSUB from embedded TTFs)
    rf_g2u: dict[int, str] = {}
    rf_space: Optional[int] = None
    rf_widths: dict[int, float] = {}
    if resolved_font and resolved_font.font_bytes:
        try:
            rf_g2u, rf_space, rf_widths = _analyze_ttfont(resolved_font.font_bytes)
        except Exception:
            pass
    for res_name, meta in font_metas.items():
        if res_name in pre_g2u_by_res:
            for gid, u in pre_g2u_by_res[res_name].items():
                meta.gid_to_unicode.setdefault(gid, u)
            meta.space_gids.update(pre_space_by_res.get(res_name, set()))
            for gid, wv in pre_widths_by_res.get(res_name, {}).items():
                meta.widths.setdefault(gid, wv)
        # Also ensure resolved_font's GSUB entries are present on primary Tamil font
        if rf_g2u and (rf_space is None or rf_space in meta.space_gids):
            for gid, u in rf_g2u.items():
                meta.gid_to_unicode.setdefault(gid, u)
            if rf_space is not None:
                meta.space_gids.add(rf_space)
                meta.gid_to_unicode[rf_space] = " "
            for gid, wv in rf_widths.items():
                meta.widths.setdefault(gid, wv)
        for sp_gid in meta.space_gids:
            meta.gid_to_unicode[sp_gid] = " "
    expected_words = [unicodedata.normalize("NFC", w) for w in text.split() if w]
    word_cursor = 0

    for cx in page.get_contents():
        raw_stream = doc.xref_stream(cx).decode("latin1")
        bt_re = re.compile(r"\bBT\b(.*?)\bET\b", re.DOTALL)
        out_chunks: list[str] = []
        last = 0
        for m in bt_re.finditer(raw_stream):
            out_chunks.append(raw_stream[last : m.start()])
            rewritten, word_cursor = _rewrite_bt_et_block(
                m.group(1),
                font_metas,
                expected_words,
                word_cursor,
                invisible=invisible,
            )
            out_chunks.append(rewritten)
            last = m.end()
        out_chunks.append(raw_stream[last:])
        new_stream = "".join(out_chunks)

        # Apply optional opacity & rotation wrapper
        prefixes: list[str] = []
        suffixes: list[str] = []
        if opacity < 0.999:
            gs_xref = doc.get_new_xref()
            op_val = max(0.05, min(1.0, float(opacity)))
            doc.update_object(gs_xref, f"<< /Type /ExtGState /ca {op_val:.3f} /CA {op_val:.3f} >>")
            p_xref = page.xref
            res = doc.xref_get_key(p_xref, "Resources")
            res_xref = int(res[1].split()[0]) if res[0] == "xref" else p_xref
            key_path = "ExtGState" if res[0] == "xref" else "Resources/ExtGState"
            existing_gs = doc.xref_get_key(res_xref, key_path)
            if existing_gs[0] == "dict":
                gs_dict = existing_gs[1].rstrip(" >") + f" /GSWM {gs_xref} 0 R >>"
            else:
                gs_dict = f"<< /GSWM {gs_xref} 0 R >>"
            doc.xref_set_key(res_xref, key_path, gs_dict)
            prefixes.append("/GSWM gs")

        if abs(angle) > 0.01:
            rad = math.radians(float(angle))
            c = math.cos(rad)
            sn = math.sin(rad)
            px = pivot.x if pivot else page.rect.width / 2.0
            # Convert top-down page Y pivot to PDF bottom-up user space
            py = (page.rect.height - pivot.y) if pivot else page.rect.height / 2.0
            e = px - c * px + sn * py
            f = py - sn * px - c * py
            prefixes.append(f"{c:.6f} {sn:.6f} {-sn:.6f} {c:.6f} {e:.4f} {f:.4f} cm")

        if prefixes:
            new_stream = "q\n" + "\n".join(prefixes) + "\n" + new_stream + "\nQ\n"

        doc.update_stream(cx, new_stream.encode("latin1"))

    # Patch /ToUnicode CMap for every font (after subset_fonts)
    for meta in font_metas.values():
        if not meta.tounicode_xref:
            continue
        merged: dict[int, str] = {}
        try:
            orig_txt = doc.xref_stream(meta.tounicode_xref).decode("latin1", errors="ignore")
            merged.update(_parse_existing_tounicode(orig_txt))
        except Exception:
            pass
        # Keep only used GIDs + existing BMP ASCII/Tamil mappings (compact & complete),
        # prioritizing GSUB ligatures and dynamic space GID -> U+0020
        for gid in meta.used_gids:
            if gid in meta.gid_to_unicode:
                merged[gid] = meta.gid_to_unicode[gid]
        for sp_gid in meta.space_gids:
            merged[sp_gid] = " "
        # Also include any Tamil GSUB ligature GIDs present in gid_to_unicode if used or small
        for gid, u in meta.gid_to_unicode.items():
            if gid in meta.used_gids or (len(u) > 1 and any(0x0B80 <= ord(ch) <= 0x0BFF for ch in u)):
                merged[gid] = u
        if merged:
            doc.update_stream(meta.tounicode_xref, _build_tounicode_cmap_bytes(merged))


# ─── Public High-Level Rendering API (for M1 & M2) ───────────────────────────

def _escape_html_text(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("\n", "<br/>")
    )


def render_shaped_tamil_pdf(
    text: str,
    width: float,
    height: float,
    *,
    resolved_font: Optional[ResolvedFont] = None,
    font_family: Optional[str] = None,
    font_size: float = 12.0,
    color_rgb: tuple[float, float, float] = (0.0, 0.0, 0.0),
    align: int = 0,
    bold: bool = False,
    italic: bool = False,
    invisible: bool = False,
    padding_top: float = 0.0,
    single_line: bool = False,
    opacity: float = 1.0,
    angle: float = 0.0,
    pivot: Optional[pymupdf.Point] = None,
) -> tuple[bytes, dict[str, Any]]:
    """
    Render HarfBuzz-shaped Unicode Tamil (or mixed Tamil/Latin) text into an
    in-memory 1-page PDF with patched /ToUnicode CMaps (<=100-entry bfchar blocks)
    and geometry-preserving /ActualText BDC/EMC wrappers.
    Returns `(pdf_bytes, meta_dict)`.
    """
    norm_text = unicodedata.normalize("NFC", (text or "").replace("\u00a0", " "))
    rf = resolved_font or resolve_font_for_text(
        None,
        font_family=font_family,
        bold=bold,
        italic=italic,
        text=norm_text,
    )

    r_i = max(0, min(255, int(round(color_rgb[0] * 255))))
    g_i = max(0, min(255, int(round(color_rgb[1] * 255))))
    b_i = max(0, min(255, int(round(color_rgb[2] * 255))))
    align_css = {0: "left", 1: "center", 2: "right", 3: "justify"}.get(align, "left")

    archive = None
    font_css_decl = ""
    font_fam_css = "'Noto Serif Tamil', sans-serif"
    if rf.font_bytes:
        ext = "otf" if rf.font_ext == "otf" else "ttf"
        fname_key = f"primary_font.{ext}"
        archive = pymupdf.Archive()
        archive.add(rf.font_bytes, fname_key)
        font_css_decl = f"@font-face {{ font-family: 'ChuvadiFont'; src: url('{fname_key}'); }}"
        font_fam_css = "'ChuvadiFont', 'Noto Serif Tamil', sans-serif"
    elif rf.family:
        font_fam_css = f"'{rf.family}', 'Noto Serif Tamil', sans-serif"

    extra_css = "white-space: nowrap;" if single_line else "overflow-wrap: break-word;"
    # Only emit CSS italic when the selected font file isn't already an italic face
    style_css = "font-style: italic;" if (rf.italic and "italic" not in rf.font_name.lower()) else ""
    html_body = _escape_html_text(norm_text)
    html = (
        f"<html><head><style>"
        f"{font_css_decl}"
        f"html, body, p {{ margin: 0; padding: 0; }}"
        f"body {{ padding-top: {padding_top:.2f}pt; font-family: {font_fam_css}; "
        f"font-size: {font_size:.2f}pt; line-height: 1.25; color: #{r_i:02x}{g_i:02x}{b_i:02x}; "
        f"text-align: {align_css}; {style_css} {extra_css} }}"
        f"</style></head><body><p>{html_body}</p></body></html>"
    )

    story = pymupdf.Story(html=html, archive=archive) if archive else pymupdf.Story(html=html)
    w_pt = max(12.0, float(width))
    h_pt = max(12.0, float(height))
    mediabox = pymupdf.Rect(0, 0, w_pt, h_pt)

    out_buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(out_buf)
    dev = writer.begin_page(mediabox)
    more, placed_rect = story.place(mediabox)
    story.draw(dev, pymupdf.Identity)
    writer.end_page()
    writer.close()

    doc = pymupdf.open(stream=out_buf.getvalue(), filetype="pdf")
    try:
        _patch_story_pdf_doc(
            doc,
            norm_text,
            resolved_font=rf,
            invisible=invisible,
            opacity=opacity,
            angle=angle,
            pivot=pivot,
        )
        # Measure actual placed span metrics before returning
        first_origin_y = None
        first_y0 = None
        max_y1 = None
        try:
            td = doc[0].get_text("dict")
            for blk in td.get("blocks", []):
                if blk.get("type") != 0:
                    continue
                for ln in blk.get("lines", []):
                    for sp in ln.get("spans", []):
                        sb = sp.get("bbox", [0, 0, 0, 0])
                        so = sp.get("origin", [0, 0])
                        if first_origin_y is None:
                            first_origin_y = float(so[1])
                            first_y0 = float(sb[1])
                        else:
                            first_y0 = min(first_y0, float(sb[1]))
                        max_y1 = float(sb[3]) if max_y1 is None else max(max_y1, float(sb[3]))
        except Exception:
            pass

        pdf_bytes = doc.tobytes(garbage=3, deflate=True)
        return pdf_bytes, {
            "overflow": bool(more),
            "placed_rect": [round(float(v), 2) for v in placed_rect],
            "first_origin_y": first_origin_y,
            "first_y0": first_y0,
            "max_y1": max_y1,
            "resolved_family": rf.family,
            "resolved_font_name": rf.font_name,
            "tier": rf.tier,
            "source": rf.source,
            "font_fallback_applied": rf.font_fallback_applied,
        }
    finally:
        doc.close()


def measure_shaped_text_width(
    text: str,
    *,
    resolved_font: Optional[ResolvedFont] = None,
    font_family: Optional[str] = None,
    font_size: float = 12.0,
    bold: bool = False,
    italic: bool = False,
) -> float:
    """Measure single-line shaped width in points using Story placement."""
    if not text:
        return 0.0
    norm_text = unicodedata.normalize("NFC", text.replace("\u00a0", " "))
    rf = resolved_font or resolve_font_for_text(
        None, font_family=font_family, bold=bold, italic=italic, text=norm_text
    )
    pdf_bytes, _ = render_shaped_tamil_pdf(
        norm_text,
        max(1200.0, len(norm_text) * font_size * 1.5),
        max(48.0, font_size * 3.0),
        resolved_font=rf,
        font_size=font_size,
        padding_top=max(4.0, font_size * 0.4),
        single_line=True,
    )
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as d:
        max_x1 = 0.0
        for blk in d[0].get_text("dict").get("blocks", []):
            if blk.get("type") == 0:
                max_x1 = max(max_x1, float(blk["bbox"][2]))
        return max_x1


def overlay_shaped_tamil_text(
    page: pymupdf.Page,
    rect: pymupdf.Rect,
    text: str,
    *,
    resolved_font: Optional[ResolvedFont] = None,
    font_xref: Optional[int] = None,
    font_name: Optional[str] = None,
    font_family: Optional[str] = None,
    font_size: float = 12.0,
    color_rgb: tuple[float, float, float] = (0.0, 0.0, 0.0),
    align: int = 0,
    bold: Optional[bool] = None,
    italic: Optional[bool] = None,
    target_baseline_y: Optional[float] = None,
    opacity: float = 1.0,
    angle: float = 0.0,
    pivot: Optional[pymupdf.Point] = None,
    single_line: bool = False,
    center_vertically: bool = False,
) -> dict[str, Any]:
    """
    Render HarfBuzz-shaped Unicode text and overlay it onto `page` at `rect`
    (with optional exact `target_baseline_y`, opacity, and rotation).
    """
    rf = resolved_font or resolve_font_for_text(
        page.parent,
        font_xref=font_xref,
        font_name=font_name,
        font_family=font_family,
        bold=bold,
        italic=italic,
        text=text,
    )
    if center_vertically:
        box_w = max(24.0, float(rect.width))
        box_h = max(24.0, float(rect.height))
        pad_top = max(4.0, (box_h - font_size * 1.2) / 2.0)
    else:
        pad_top = max(6.0, font_size * 0.5)
        box_w = max(24.0, float(rect.width))
        box_h = max(36.0, float(rect.height) + pad_top * 3.0 + font_size * 1.5)

    pdf_bytes, meta = render_shaped_tamil_pdf(
        text,
        box_w,
        box_h,
        resolved_font=rf,
        font_size=font_size,
        color_rgb=color_rgb,
        align=align,
        invisible=False,
        padding_top=pad_top,
        single_line=single_line,
        opacity=opacity,
        angle=angle,
        pivot=pivot,
    )

    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as tmp_doc:
        if abs(angle) > 0.01 or opacity < 0.999:
            # Full-box overlay for rotated watermarks
            page.show_pdf_page(rect, tmp_doc, 0, overlay=True)
        else:
            first_y0 = meta.get("first_y0")
            max_y1 = meta.get("max_y1")
            origin_y = meta.get("first_origin_y")
            if first_y0 is not None and max_y1 is not None and origin_y is not None:
                clip_y0 = max(0.0, min(first_y0 - 1.5, pad_top - 2.0))
                clip_y1 = min(box_h, max(max_y1 + 2.5, clip_y0 + max(rect.height, font_size * 1.35)))
                src_clip = pymupdf.Rect(0.0, clip_y0, box_w, clip_y1)
                if target_baseline_y is not None:
                    dst_y0 = float(target_baseline_y) - (origin_y - clip_y0)
                else:
                    dst_y0 = float(rect.y0) - (first_y0 - clip_y0)
                dst_rect = pymupdf.Rect(
                    float(rect.x0),
                    dst_y0,
                    float(rect.x0) + src_clip.width,
                    dst_y0 + src_clip.height,
                )
                page.show_pdf_page(dst_rect, tmp_doc, 0, clip=src_clip, overlay=True)
            else:
                src_clip = pymupdf.Rect(0.0, pad_top, box_w, min(box_h, pad_top + max(rect.height, font_size * 1.5)))
                dst_rect = pymupdf.Rect(float(rect.x0), float(rect.y0), float(rect.x0) + src_clip.width, float(rect.y0) + src_clip.height)
                page.show_pdf_page(dst_rect, tmp_doc, 0, clip=src_clip, overlay=True)
    return meta


def render_invisible_ocr_text(
    page: pymupdf.Page,
    rect: pymupdf.Rect,
    text: str,
    *,
    font_size: float = 12.0,
    baseline_y: Optional[float] = None,
) -> dict[str, Any]:
    """
    Embed invisible (3 Tr) HarfBuzz-shaped Tamil OCR text over `rect` on `page`.
    """
    rf = resolve_font_for_text(None, font_family="Nirmala UI", text=text)
    pad_top = max(6.0, font_size * 0.5)
    box_w = max(24.0, float(rect.width))
    box_h = max(36.0, float(rect.height) + pad_top * 3.0 + font_size * 1.5)

    pdf_bytes, meta = render_shaped_tamil_pdf(
        text,
        box_w,
        box_h,
        resolved_font=rf,
        font_size=font_size,
        color_rgb=(0.0, 0.0, 0.0),
        align=0,
        invisible=True,
        padding_top=pad_top,
        single_line=True,
    )
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as tmp_doc:
        first_y0 = meta.get("first_y0")
        max_y1 = meta.get("max_y1")
        origin_y = meta.get("first_origin_y")
        if first_y0 is not None and max_y1 is not None and origin_y is not None:
            clip_y0 = max(0.0, first_y0 - 1.5)
            clip_y1 = min(box_h, max_y1 + 2.0)
            src_clip = pymupdf.Rect(0.0, clip_y0, box_w, clip_y1)
            if baseline_y is not None:
                dst_y0 = float(baseline_y) - (origin_y - clip_y0)
            else:
                dst_y0 = float(rect.y0) - (first_y0 - clip_y0)
            dst_rect = pymupdf.Rect(
                float(rect.x0),
                dst_y0,
                float(rect.x0) + src_clip.width,
                dst_y0 + src_clip.height,
            )
            page.show_pdf_page(dst_rect, tmp_doc, 0, clip=src_clip, overlay=True)
        else:
            page.show_pdf_page(rect, tmp_doc, 0, overlay=True)
    return meta
