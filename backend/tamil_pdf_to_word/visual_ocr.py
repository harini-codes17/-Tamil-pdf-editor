# -*- coding: utf-8 -*-
"""
Pure in-process visual Tamil glyph & layout recognizer (`visual_ocr.py`).

Uses PyMuPDF (`pymupdf.Story` HarfBuzz shaper & grayscale Pixmap renderer),
PIL, NumPy, SciPy (`scipy.ndimage`), and scikit-image (`skimage.filters`).
NEVER imports `cv2` and NEVER invokes external OCR/PDF CLI binaries.
"""

from __future__ import annotations

import io
import math
import threading
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

import numpy as np
import pymupdf
from PIL import Image
from scipy.ndimage import distance_transform_edt, find_objects, label
from skimage.filters import threshold_otsu, threshold_sauvola

from .tamil_dataset import (
    PULLI,
    TAMIL_AYTHAM,
    TAMIL_CONSONANTS,
    TAMIL_GRANTHA_BASES,
    TAMIL_MEI,
    TAMIL_NUMERALS,
    TAMIL_STANDARD_247,
    TAMIL_UYIR,
    TAMIL_VOWEL_SIGNS,
    lookup_tamil_entry,
    resolve_tamil_sequence,
)

_NORM_SIZE = 28
_PAD_INNER = 24  # 24x24 inside 28x28 (2px border) for aspect-preserved mask

_FONT_ASSETS_DIR = (
    Path(__file__).resolve().parents[2]
    / "packages"
    / "pdf-engine-adapters"
    / "assets"
    / "fonts"
)
_NIRMALA_TTC = Path(r"C:\Windows\Fonts\Nirmala.ttc")

_GRANTHA_EXTRA_SYLLABLES: tuple[str, ...] = (
    "ஜ்",
    "ஷ்",
    "ஸ்",
    "ஹ்",
    "ஶ்",
    "க்ஷ்",
    "ஜி",
    "ஜீ",
    "ஜு",
    "ஜூ",
    "ஷி",
    "ஷீ",
    "ஸி",
    "ஸீ",
    "ஹி",
    "ஹீ",
    "க்ஷி",
    "க்ஷீ",
)

_LATIN_FALLBACK_CHARS: tuple[str, ...] = tuple("0123456789.,:-()?!%/")

# Multi-part glyphs that commonly consist of 2-3 close components
_MULTI_CC_GLYPHS: frozenset[str] = frozenset(
    {"இ", "ஈ", "ஊ", "ஔ", "ஃ", "ணு", "தி", "தீ", "ஸ்ரீ", "ஶ்ரீ", "க்ஷ"}
)

# Standalone modifiers extracted cleanly from shaped syllables (no dotted circle ◌)
_MODIFIER_EXTRACTION_SPECS: tuple[tuple[str, str, str], ...] = (
    ("\u0bc6", "டெ", "first"),   # ெ
    ("\u0bc7", "டே", "first"),   # ே
    ("\u0bc8", "டை", "first"),   # ை
    ("\u0bbe", "டா", "last"),    # ா
    ("\u0bd7", "டௌ", "last"),    # ௗ
)

_SINGLE_GLYPH_VOWEL_KEYS = ("அ", "இ", "ஈ", "உ", "ஊ")


def _resize_mask(mask_bool: np.ndarray, out_w: int, out_h: int) -> np.ndarray:
    im = Image.fromarray((mask_bool.astype(np.uint8)) * 255)
    res = im.resize((max(1, out_w), max(1, out_h)), Image.Resampling.BILINEAR)
    arr = np.asarray(res, dtype=np.float32) / 255.0
    return arr


def _count_holes(mask_bool: np.ndarray) -> int:
    """Count enclosed background holes via 4-connected background labeling on 1px padded mask."""
    padded = np.pad(mask_bool, pad_width=1, mode="constant", constant_values=False)
    bg = ~padded
    _, n_bg = label(bg)
    return max(0, int(n_bg) - 1)


@dataclass(frozen=True)
class GlyphFeature:
    direct_vec: np.ndarray      # 784-dim L2-normalized direct 28x28
    padded_vec: np.ndarray      # 784-dim L2-normalized aspect-preserved 28x28
    padded_bin: np.ndarray      # (28, 28) bool
    edt_padded: np.ndarray      # (28, 28) float32 distance to foreground
    h_proj: np.ndarray          # 28-dim L2-normalized row profile
    v_proj: np.ndarray          # 28-dim L2-normalized col profile
    quad_vec: np.ndarray        # 16-dim L2-normalized 4x4 spatial grid
    aspect: float               # w / h
    log_aspect: float           # log((w + 1) / (h + 1))
    density: float              # foreground fill ratio in bbox
    holes: int                  # enclosed hole count
    w_px: int
    h_px: int


def _extract_glyph_feature(crop_bool: np.ndarray) -> Optional[GlyphFeature]:
    ys, xs = np.where(crop_bool)
    if ys.size == 0:
        return None
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    tight = crop_bool[y0:y1, x0:x1]
    h, w = tight.shape
    if h <= 0 or w <= 0:
        return None

    direct = _resize_mask(tight, _NORM_SIZE, _NORM_SIZE)
    direct_flat = direct.ravel()
    d_norm = float(np.linalg.norm(direct_flat))
    direct_vec = direct_flat / (d_norm + 1e-6)

    # Aspect-preserved placement into 28x28 (24x24 inner box)
    scale = min(_PAD_INNER / max(1, w), _PAD_INNER / max(1, h))
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    scaled = _resize_mask(tight, nw, nh)
    padded_f = np.zeros((_NORM_SIZE, _NORM_SIZE), dtype=np.float32)
    oy = (_NORM_SIZE - nh) // 2
    ox = (_NORM_SIZE - nw) // 2
    padded_f[oy : oy + nh, ox : ox + nw] = scaled

    padded_flat = padded_f.ravel()
    p_norm = float(np.linalg.norm(padded_flat))
    padded_vec = padded_flat / (p_norm + 1e-6)

    padded_bin = padded_f >= 0.32
    if not padded_bin.any():
        padded_bin = padded_f > 0.0
    edt_padded = distance_transform_edt(~padded_bin).astype(np.float32)

    hp = direct.mean(axis=1)
    vp = direct.mean(axis=0)
    h_proj = hp / (float(np.linalg.norm(hp)) + 1e-6)
    v_proj = vp / (float(np.linalg.norm(vp)) + 1e-6)

    quad = direct.reshape(4, 7, 4, 7).mean(axis=(1, 3)).ravel()
    q_norm = float(np.linalg.norm(quad))
    quad_vec = quad / (q_norm + 1e-6)

    aspect = float(w) / float(h)
    log_aspect = math.log((w + 1.0) / (h + 1.0))
    density = float(tight.mean())
    holes = _count_holes(tight)

    return GlyphFeature(
        direct_vec=direct_vec.astype(np.float32),
        padded_vec=padded_vec.astype(np.float32),
        padded_bin=padded_bin,
        edt_padded=edt_padded,
        h_proj=h_proj.astype(np.float32),
        v_proj=v_proj.astype(np.float32),
        quad_vec=quad_vec.astype(np.float32),
        aspect=aspect,
        log_aspect=log_aspect,
        density=density,
        holes=holes,
        w_px=w,
        h_px=h,
    )


@dataclass(frozen=True)
class TemplateEntry:
    symbol: str
    font_label: str
    is_multi_glyph: bool
    is_tamil: bool
    is_digit_or_punct: bool
    feature: GlyphFeature


@dataclass(frozen=True)
class _FontSource:
    label: str
    family: str
    font_bytes: Optional[bytes]
    ext: str
    css_bold: bool
    is_tamil: bool


def _load_available_font_sources() -> list[_FontSource]:
    sources: list[_FontSource] = []

    # 1. Windows Nirmala.ttc (Regular & Bold)
    if _NIRMALA_TTC.exists():
        try:
            from fontTools.ttLib import TTCollection

            ttc = TTCollection(str(_NIRMALA_TTC))
            for idx, label_name, bold in (
                (0, "NirmalaUI-Regular", False),
                (1, "NirmalaUI-Bold", True),
            ):
                if idx < len(ttc.fonts):
                    buf = io.BytesIO()
                    ttc.fonts[idx].save(buf)
                    sources.append(
                        _FontSource(
                            label=label_name,
                            family="Nirmala UI",
                            font_bytes=buf.getvalue(),
                            ext="ttf",
                            css_bold=False,
                            is_tamil=True,
                        )
                    )
        except Exception:
            pass

    # 2. MuPDF built-in Noto Serif Tamil (Regular & Bold)
    sources.append(
        _FontSource(
            label="NotoSerifTamil-Regular",
            family="Noto Serif Tamil",
            font_bytes=None,
            ext="builtin",
            css_bold=False,
            is_tamil=True,
        )
    )
    sources.append(
        _FontSource(
            label="NotoSerifTamil-Bold",
            family="Noto Serif Tamil",
            font_bytes=None,
            ext="builtin",
            css_bold=True,
            is_tamil=True,
        )
    )

    # 3. Repo-bundled NotoSansTamil-Regular & Bold
    for fname, label_name in (
        ("NotoSansTamil-Regular.ttf", "NotoSansTamil-Regular"),
        ("NotoSansTamil-Bold.ttf", "NotoSansTamil-Bold"),
    ):
        fp = _FONT_ASSETS_DIR / fname
        if fp.exists():
            try:
                sources.append(
                    _FontSource(
                        label=label_name,
                        family="Noto Sans Tamil",
                        font_bytes=fp.read_bytes(),
                        ext="ttf",
                        css_bold=False,
                        is_tamil=True,
                    )
                )
            except Exception:
                pass

    # 4. Bundled NotoSans-Regular for Latin digits / punctuation
    ns_reg = _FONT_ASSETS_DIR / "NotoSans-Regular.ttf"
    if ns_reg.exists():
        try:
            sources.append(
                _FontSource(
                    label="NotoSans-Regular",
                    family="Noto Sans",
                    font_bytes=ns_reg.read_bytes(),
                    ext="ttf",
                    css_bold=False,
                    is_tamil=False,
                )
            )
        except Exception:
            pass

    return sources


def _render_grid_symbols(
    src: _FontSource,
    symbols: list[str],
    *,
    font_size_pt: float = 28.0,
    dpi: int = 144,
    cols: int = 20,
    cell_w_pt: float = 110.0,
    cell_h_pt: float = 92.0,
) -> tuple[np.ndarray, int, float, float, float]:
    """Render all `symbols` via HarfBuzz-enabled `pymupdf.Story` on a clean grid."""
    archive = pymupdf.Archive() if src.font_bytes else None
    font_css = ""
    if src.font_bytes and archive is not None:
        fkey = f"tmpl.{src.ext}"
        archive.add(src.font_bytes, fkey)
        font_css = f"@font-face {{ font-family: 'TmplFont'; src: url('{fkey}'); }}"
        fam_css = "'TmplFont', 'Noto Serif Tamil', sans-serif"
    else:
        fam_css = f"'{src.family}', 'Noto Serif Tamil', sans-serif"

    bw = "font-weight: bold;" if src.css_bold else ""
    divs: list[str] = []
    for idx, sym in enumerate(symbols):
        r, c = divmod(idx, cols)
        esc = (
            sym.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
        )
        divs.append(
            f"<div style='position:absolute;left:{c * cell_w_pt}pt;top:{r * cell_h_pt}pt;"
            f"width:{cell_w_pt}pt;height:{cell_h_pt}pt;text-align:center;"
            f"line-height:{cell_h_pt}pt;'>{esc}</div>"
        )
    rows = max(1, (len(symbols) + cols - 1) // cols)
    html = (
        f"<html><head><style>{font_css}"
        f"body{{font-family:{fam_css};font-size:{font_size_pt}pt;{bw}margin:0;position:relative;color:#000;}}"
        f"</style></head><body>{''.join(divs)}</body></html>"
    )
    story = pymupdf.Story(html=html, archive=archive) if archive else pymupdf.Story(html=html)
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    rect = pymupdf.Rect(0, 0, cols * cell_w_pt, rows * cell_h_pt)
    dev = writer.begin_page(rect)
    story.place(rect)
    story.draw(dev, pymupdf.Identity)
    writer.end_page()
    writer.close()

    doc = pymupdf.open(stream=buf.getvalue(), filetype="pdf")
    try:
        pix = doc[0].get_pixmap(colorspace=pymupdf.csGRAY, dpi=dpi, alpha=False)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
        return arr < 170, cols, cell_w_pt * dpi / 72.0, cell_h_pt * dpi / 72.0, dpi / 72.0
    finally:
        doc.close()


class TamilVisualTemplateBank:
    """
    Thread-safe lazy singleton storing HarfBuzz-shaped normalized glyph templates
    across all available Tamil & fallback Latin fonts.
    """

    _instance: Optional["TamilVisualTemplateBank"] = None
    _lock = threading.Lock()

    def __init__(self) -> None:
        self.templates: list[TemplateEntry] = []
        self.font_labels: list[str] = []
        self.covered_symbols: set[str] = set()
        self._build()

        # Vectorized arrays for fast O(N) pre-scoring
        self._direct_mat = np.stack([t.feature.direct_vec for t in self.templates], axis=0)
        self._padded_mat = np.stack([t.feature.padded_vec for t in self.templates], axis=0)
        self._hproj_mat = np.stack([t.feature.h_proj for t in self.templates], axis=0)
        self._vproj_mat = np.stack([t.feature.v_proj for t in self.templates], axis=0)
        self._quad_mat = np.stack([t.feature.quad_vec for t in self.templates], axis=0)
        self._log_aspects = np.array([t.feature.log_aspect for t in self.templates], dtype=np.float32)
        self._holes = np.array([t.feature.holes for t in self.templates], dtype=np.int32)
        self._is_multi = np.array([t.is_multi_glyph for t in self.templates], dtype=bool)
        self._is_tamil = np.array([t.is_tamil for t in self.templates], dtype=bool)

    @classmethod
    def instance(cls) -> "TamilVisualTemplateBank":
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None:
                    cls._instance = cls()
        return cls._instance

    def _build(self) -> None:
        sources = _load_available_font_sources()
        single_uyirmei = {
            unicodedata.normalize("NFC", f"{c}{TAMIL_VOWEL_SIGNS[v]}")
            for c in TAMIL_CONSONANTS
            for v in _SINGLE_GLYPH_VOWEL_KEYS
        }
        multi_uyirmei_set = set(TAMIL_STANDARD_247) - (
            set(TAMIL_UYIR) | {TAMIL_AYTHAM} | set(TAMIL_MEI) | single_uyirmei
        )

        tamil_symbols: list[str] = []
        seen: set[str] = set()
        for s in (
            list(TAMIL_STANDARD_247)
            + list(TAMIL_GRANTHA_BASES)
            + list(_GRANTHA_EXTRA_SYLLABLES)
            + list(TAMIL_NUMERALS)
        ):
            sn = unicodedata.normalize("NFC", s)
            if sn not in seen:
                seen.add(sn)
                tamil_symbols.append(sn)

        modifier_probes = [spec[1] for spec in _MODIFIER_EXTRACTION_SPECS]
        # Also include 'தி' and 'தீ' for optional detached ி/ீ extraction
        upper_sign_probes = ["தி", "தீ"]

        for src in sources:
            self.font_labels.append(src.label)
            if src.is_tamil:
                batch_syms = tamil_symbols + modifier_probes + upper_sign_probes + list(_LATIN_FALLBACK_CHARS)
            else:
                batch_syms = list(_LATIN_FALLBACK_CHARS)

            grid_bin, cols, cw_px, ch_px, _ = _render_grid_symbols(src, batch_syms)
            gh, gw = grid_bin.shape

            def _cell_crop(idx: int) -> np.ndarray:
                r, c = divmod(idx, cols)
                y0 = max(0, int(round(r * ch_px)) + 2)
                y1 = min(gh, int(round((r + 1) * ch_px)) - 2)
                x0 = max(0, int(round(c * cw_px)) + 2)
                x1 = min(gw, int(round((c + 1) * cw_px)) - 2)
                return grid_bin[y0:y1, x0:x1]

            if src.is_tamil:
                for idx, sym in enumerate(tamil_symbols):
                    cell = _cell_crop(idx)
                    feat = _extract_glyph_feature(cell)
                    if feat is None:
                        continue
                    is_multi = sym in multi_uyirmei_set
                    self.templates.append(
                        TemplateEntry(
                            symbol=sym,
                            font_label=src.label,
                            is_multi_glyph=is_multi,
                            is_tamil=True,
                            is_digit_or_punct=False,
                            feature=feat,
                        )
                    )
                    self.covered_symbols.add(sym)

                # Cleanly extract standalone vowel signs (ெ, ே, ை, ா, ௗ) without dotted circle
                base_idx = len(tamil_symbols)
                for m_off, (sign_char, _, side) in enumerate(_MODIFIER_EXTRACTION_SPECS):
                    cell = _cell_crop(base_idx + m_off)
                    lbl, n_cc = label(cell, structure=np.ones((3, 3), dtype=int))
                    if n_cc < 2:
                        continue
                    objs = find_objects(lbl)
                    ccs = []
                    for cid, sl in enumerate(objs, start=1):
                        if sl is None:
                            continue
                        comp = lbl[sl] == cid
                        if int(comp.sum()) < 8:
                            continue
                        ccs.append((int(sl[1].start), sl, cid))
                    ccs.sort(key=lambda item: item[0])
                    if len(ccs) >= 2:
                        pick = ccs[0] if side == "first" else ccs[-1]
                        sl, cid = pick[1], pick[2]
                        feat = _extract_glyph_feature(lbl[sl] == cid)
                        if feat is not None:
                            self.templates.append(
                                TemplateEntry(
                                    symbol=sign_char,
                                    font_label=src.label,
                                    is_multi_glyph=False,
                                    is_tamil=True,
                                    is_digit_or_punct=False,
                                    feature=feat,
                                )
                            )
                            self.covered_symbols.add(sign_char)

                # Extract standalone ி / ீ if font separates upper mark in தி / தீ
                u_base = base_idx + len(_MODIFIER_EXTRACTION_SPECS)
                for u_off, sign_char in enumerate(("\u0bbf", "\u0bc0")):
                    cell = _cell_crop(u_base + u_off)
                    lbl, n_cc = label(cell, structure=np.ones((3, 3), dtype=int))
                    if n_cc == 2:
                        objs = find_objects(lbl)
                        ccs = []
                        for cid, sl in enumerate(objs, start=1):
                            if sl is None:
                                continue
                            comp = lbl[sl] == cid
                            if int(comp.sum()) >= 6:
                                ccs.append((int(sl[0].start), sl, cid))
                        ccs.sort(key=lambda item: item[0])
                        if len(ccs) == 2:
                            sl, cid = ccs[0][1], ccs[0][2]
                            feat = _extract_glyph_feature(lbl[sl] == cid)
                            if feat is not None:
                                self.templates.append(
                                    TemplateEntry(
                                        symbol=sign_char,
                                        font_label=src.label,
                                        is_multi_glyph=False,
                                        is_tamil=True,
                                        is_digit_or_punct=False,
                                        feature=feat,
                                    )
                                )
                                self.covered_symbols.add(sign_char)

                latin_offset = u_base + len(upper_sign_probes)
            else:
                latin_offset = 0

            # Latin digits & punctuation (prefer NotoSans-Regular & Nirmala Regular)
            if not src.is_tamil or "Regular" in src.label:
                for l_off, ch in enumerate(_LATIN_FALLBACK_CHARS):
                    cell = _cell_crop(latin_offset + l_off)
                    feat = _extract_glyph_feature(cell)
                    if feat is None:
                        continue
                    self.templates.append(
                        TemplateEntry(
                            symbol=ch,
                            font_label=src.label,
                            is_multi_glyph=False,
                            is_tamil=False,
                            is_digit_or_punct=True,
                            feature=feat,
                        )
                    )
                    self.covered_symbols.add(ch)

    def match_feature(
        self,
        feat: GlyphFeature,
        *,
        allow_multi_glyph: bool = False,
        prefer_tamil: bool = True,
        top_k: int = 16,
    ) -> tuple[str, float]:
        """Match a candidate GlyphFeature against all templates and return `(symbol, confidence)`."""
        sym, conf, _, _ = self.match_feature_top2(
            feat,
            allow_multi_glyph=allow_multi_glyph,
            prefer_tamil=prefer_tamil,
            top_k=top_k,
        )
        return sym, conf

    def match_feature_top2(
        self,
        feat: GlyphFeature,
        *,
        allow_multi_glyph: bool = False,
        prefer_tamil: bool = True,
        top_k: int = 16,
    ) -> tuple[str, float, str, float]:
        """Match a candidate GlyphFeature and return `(best_sym, best_score, alt_sym, alt_score)`."""
        sim_direct = self._direct_mat @ feat.direct_vec
        sim_padded = self._padded_mat @ feat.padded_vec
        sim_h = self._hproj_mat @ feat.h_proj
        sim_v = self._vproj_mat @ feat.v_proj
        sim_q = self._quad_mat @ feat.quad_vec

        aspect_diff = np.abs(self._log_aspects - feat.log_aspect)
        aspect_pen = np.minimum(0.45, aspect_diff * 0.30)
        hole_diff = np.abs(self._holes - feat.holes)
        hole_pen = np.minimum(0.24, hole_diff * 0.08)

        pre_score = (
            0.34 * sim_padded
            + 0.28 * sim_direct
            + 0.14 * sim_h
            + 0.14 * sim_v
            + 0.10 * sim_q
            - aspect_pen
            - hole_pen
        )

        if not allow_multi_glyph:
            pre_score = np.where(self._is_multi, -1.0, pre_score)

        # Shortlist top K indices
        k = min(top_k, len(pre_score))
        cand_idxs = np.argpartition(pre_score, -k)[-k:]
        cand_idxs = cand_idxs[np.argsort(pre_score[cand_idxs])[::-1]]

        best_by_sym: dict[str, float] = {}
        cand_bin = feat.padded_bin
        cand_edt = feat.edt_padded

        for idx in cand_idxs:
            base_s = float(pre_score[idx])
            if base_s <= -0.5:
                continue
            tmpl = self.templates[int(idx)]
            t_bin = tmpl.feature.padded_bin
            t_edt = tmpl.feature.edt_padded

            # Bidirectional Chamfer distance in 28x28 space
            d1 = float(t_edt[cand_bin].mean()) if cand_bin.any() else 5.0
            d2 = float(cand_edt[t_bin].mean()) if t_bin.any() else 5.0
            chamfer = 0.5 * (d1 + d2)
            chamfer_sim = math.exp(-chamfer * 0.68)

            # Slight bias toward Tamil templates when candidate appears in a Tamil page/word
            tamil_bonus = 0.012 if (prefer_tamil and tmpl.is_tamil) else 0.0
            # Canonical preference for ஸ்ரீ over ஶ்ரீ when glyphs are identical
            canon_bonus = 0.004 if tmpl.symbol == "ஸ்ரீ" else 0.0
            score = 0.58 * max(0.0, base_s) + 0.42 * chamfer_sim + tamil_bonus + canon_bonus
            prev = best_by_sym.get(tmpl.symbol, -1.0)
            if score > prev:
                best_by_sym[tmpl.symbol] = score

        if not best_by_sym:
            return "?", 0.0, "?", 0.0

        ranked = sorted(best_by_sym.items(), key=lambda kv: kv[1], reverse=True)
        best_sym, best_score = ranked[0]
        alt_sym, alt_score = ranked[1] if len(ranked) > 1 else (best_sym, 0.0)
        return (
            best_sym,
            max(0.0, min(0.999, best_score)),
            alt_sym,
            max(0.0, min(0.999, alt_score)),
        )


def get_template_bank() -> TamilVisualTemplateBank:
    return TamilVisualTemplateBank.instance()


# ─── Page Image Binarization, Component Filtering & Layout Grouping ──────────

def _binarize_page_gray(gray: np.ndarray) -> tuple[np.ndarray, float]:
    """
    Robustly binarize a grayscale rendered PDF page without false-triggering
    on uniform light-gray backgrounds (e.g., `make_image_pdf()`).
    Returns `(binary_fg_mask, ink_ratio)`.
    """
    if gray.size == 0:
        return np.zeros((0, 0), dtype=bool), 0.0

    bg_val = float(np.percentile(gray, 95))
    fg_val = float(gray.min())
    if bg_val - fg_val < 24.0:
        return np.zeros_like(gray, dtype=bool), 0.0

    try:
        t_otsu = float(threshold_otsu(gray))
    except Exception:
        t_otsu = (bg_val + fg_val) * 0.5

    thresh = min(t_otsu, bg_val - 24.0)
    binary = gray < thresh

    # Handle uneven illumination if background varies strongly
    bg_spread = float(np.percentile(gray, 92) - np.percentile(gray, 55))
    if bg_spread > 28.0:
        try:
            win = max(21, (min(gray.shape) // 16) | 1)
            win = min(win, 61)
            t_sauv = threshold_sauvola(gray, window_size=win, k=0.22)
            sauv_bin = gray < np.minimum(t_sauv, bg_val - 18.0)
            if 0.0005 <= float(sauv_bin.mean()) <= 0.45:
                binary = binary | sauv_bin
        except Exception:
            pass

    ink_ratio = float(binary.mean())
    fg_pixels = int(binary.sum())
    if fg_pixels < 60 or ink_ratio < 0.000015 or ink_ratio > 0.90:
        return np.zeros_like(gray, dtype=bool), ink_ratio
    return binary, ink_ratio


@dataclass
class _Comp:
    x0: int
    y0: int
    x1: int
    y1: int
    area: int
    mask: np.ndarray
    protected: bool = False

    @property
    def w(self) -> int:
        return self.x1 - self.x0

    @property
    def h(self) -> int:
        return self.y1 - self.y0

    @property
    def cx(self) -> float:
        return 0.5 * (self.x0 + self.x1)

    @property
    def cy(self) -> float:
        return 0.5 * (self.y0 + self.y1)


def _merge_comps(comps: list[_Comp]) -> _Comp:
    x0 = min(c.x0 for c in comps)
    y0 = min(c.y0 for c in comps)
    x1 = max(c.x1 for c in comps)
    y1 = max(c.y1 for c in comps)
    canvas = np.zeros((y1 - y0, x1 - x0), dtype=bool)
    area = 0
    for c in comps:
        canvas[c.y0 - y0 : c.y1 - y0, c.x0 - x0 : c.x1 - x0] |= c.mask
        area += c.area
    return _Comp(x0=x0, y0=y0, x1=x1, y1=y1, area=int(canvas.sum()), mask=canvas, protected=True)


def _extract_components_and_rules(
    binary: np.ndarray, dpi: int
) -> tuple[list[_Comp], list[tuple[int, int, int, int]], list[tuple[int, int, int, int]]]:
    page_h, page_w = binary.shape
    scale = dpi / 200.0
    lbl, n_cc = label(binary, structure=np.ones((3, 3), dtype=int))
    if n_cc == 0:
        return [], [], []

    objs = find_objects(lbl)
    max_rule_thick = max(5, int(round(6 * scale)))
    comps: list[_Comp] = []
    h_rules: list[tuple[int, int, int, int]] = []
    v_rules: list[tuple[int, int, int, int]] = []

    def _decompose_table_frame(frame_mask: np.ndarray, fx0: int, fy0: int) -> None:
        """Extract h/v ruling lines from a connected table/box grid and keep any non-line blobs."""
        fh, fw = frame_mask.shape
        row_counts = frame_mask.sum(axis=1)
        col_counts = frame_mask.sum(axis=0)
        h_mask_rows = row_counts >= max(20, int(round(fw * 0.55)))
        v_mask_cols = col_counts >= max(20, int(round(fh * 0.45)))

        # Group contiguous true rows into h_rules and cols into v_rules
        in_run = False
        r_start = 0
        for ry in range(fh):
            if h_mask_rows[ry] and not in_run:
                in_run = True
                r_start = ry
            elif not h_mask_rows[ry] and in_run:
                in_run = False
                if ry - r_start <= max_rule_thick * 2:
                    h_rules.append((fx0, fy0 + r_start, fx0 + fw, fy0 + ry))
        if in_run and fh - r_start <= max_rule_thick * 2:
            h_rules.append((fx0, fy0 + r_start, fx0 + fw, fy0 + fh))

        in_run = False
        c_start = 0
        for cx in range(fw):
            if v_mask_cols[cx] and not in_run:
                in_run = True
                c_start = cx
            elif not v_mask_cols[cx] and in_run:
                in_run = False
                if cx - c_start <= max_rule_thick * 2:
                    v_rules.append((fx0 + c_start, fy0, fx0 + cx, fy0 + fh))
        if in_run and fw - c_start <= max_rule_thick * 2:
            v_rules.append((fx0 + c_start, fy0, fx0 + fw, fy0 + fh))

        # Erase ruling lines and re-extract any remaining real glyph blobs inside
        cleaned = frame_mask.copy()
        cleaned[h_mask_rows, :] = False
        cleaned[:, v_mask_cols] = False
        if cleaned.any():
            slbl, sn = label(cleaned, structure=np.ones((3, 3), dtype=int))
            for sid, ssl in enumerate(find_objects(slbl), start=1):
                if ssl is None:
                    continue
                sm = slbl[ssl] == sid
                sarea = int(sm.sum())
                if sarea >= 4:
                    comps.append(
                        _Comp(
                            x0=fx0 + int(ssl[1].start),
                            y0=fy0 + int(ssl[0].start),
                            x1=fx0 + int(ssl[1].stop),
                            y1=fy0 + int(ssl[0].stop),
                            area=sarea,
                            mask=sm,
                        )
                    )

    for cid, sl in enumerate(objs, start=1):
        if sl is None:
            continue
        y0, y1 = int(sl[0].start), int(sl[0].stop)
        x0, x1 = int(sl[1].start), int(sl[1].stop)
        w = x1 - x0
        h = y1 - y0
        sub_mask = lbl[sl] == cid
        area = int(sub_mask.sum())
        if area < 2:
            continue

        fill = area / max(1, w * h)
        # Full-span or table horizontal ruling lines
        if (w > 0.75 * page_w and h <= max_rule_thick) or (
            w > 0.16 * page_w and h <= max_rule_thick and fill > 0.55 and (w / max(1, h)) >= 12.0
        ):
            h_rules.append((x0, y0, x1, y1))
            continue
        # Full-span or table vertical ruling lines
        if (h > 0.75 * page_h and w <= max_rule_thick) or (
            h > 0.10 * page_h and w <= max_rule_thick and fill > 0.55 and (h / max(1, w)) >= 10.0
        ):
            v_rules.append((x0, y0, x1, y1))
            continue
        # Connected rectangular table / border grid frame (large box, low fill)
        if w > max(120 * scale, 0.20 * page_w) and h > max(60 * scale, 0.06 * page_h) and fill < 0.20:
            _decompose_table_frame(sub_mask, x0, y0)
            continue

        comps.append(_Comp(x0=x0, y0=y0, x1=x1, y1=y1, area=area, mask=sub_mask))

    return comps, h_rules, v_rules


def _protect_pulli_aytham_and_prune(comps: list[_Comp], dpi: int) -> list[_Comp]:
    """
    Protect upper-zone pulli dots (`்`), inner `ஈ` dots, and 3-dot triangular
    Aytham (`ஃ`) clusters BEFORE speck pruning; prune only isolated noise specks.
    """
    if not comps:
        return []
    scale = dpi / 200.0
    body_min_area = max(16, int(round(18 * scale * scale)))
    body_min_h = max(7, int(round(8 * scale)))

    bodies = [c for c in comps if c.area >= body_min_area and c.h >= body_min_h]
    med_h = float(np.median([b.h for b in bodies])) if bodies else max(16.0, 20.0 * scale)

    small_dot_max_dim = max(12, int(round(med_h * 0.72)))
    small_dot_max_area = max(64, int(round(0.36 * med_h * med_h)))

    small_dots: list[int] = []
    for idx, c in enumerate(comps):
        if c.area >= body_min_area and c.h >= body_min_h:
            c.protected = True
            continue
        if c.area < 3:
            continue
        # 1. Check proximity to any body (pulli above consonant, inner ஈ dots, detached ி/ீ)
        for b in bodies:
            horiz_pad = max(6.0, 0.32 * b.h)
            if (b.x0 - horiz_pad) <= c.cx <= (b.x1 + horiz_pad):
                if (b.y0 - 0.95 * b.h) <= c.cy <= (b.y1 + 0.15 * b.h):
                    c.protected = True
                    break
        if not c.protected and c.w <= small_dot_max_dim and c.h <= small_dot_max_dim and c.area <= small_dot_max_area:
            small_dots.append(idx)

    # 2. Protect 3-dot triangular Aytham (ஃ) clusters
    max_tri_dist = max(14.0, med_h * 1.15)
    for i_pos, idx_a in enumerate(small_dots):
        ca = comps[idx_a]
        neighbors = [idx_a]
        for idx_b in small_dots:
            if idx_b == idx_a:
                continue
            cb = comps[idx_b]
            if math.hypot(ca.cx - cb.cx, ca.cy - cb.cy) <= max_tri_dist:
                neighbors.append(idx_b)
        if len(neighbors) >= 3:
            xs = [comps[n].x0 for n in neighbors] + [comps[n].x1 for n in neighbors]
            ys = [comps[n].y0 for n in neighbors] + [comps[n].y1 for n in neighbors]
            cw = max(xs) - min(xs)
            ch = max(ys) - min(ys)
            if cw <= med_h * 1.5 and ch <= med_h * 1.4:
                for n in neighbors:
                    comps[n].protected = True

    # 3. Also protect valid punctuation (.,:-) sitting near baseline of a body
    for c in comps:
        if c.protected or c.area < 4:
            continue
        for b in bodies:
            if abs(c.cy - b.cy) <= 0.65 * b.h and min(abs(c.x0 - b.x1), abs(b.x0 - c.x1)) <= 1.2 * b.h:
                c.protected = True
                break

    min_isolated_area = max(4, int(round(4 * scale * scale)))
    return [c for c in comps if c.protected or c.area >= min_isolated_area]


def _premerge_aytham_clusters(comps: list[_Comp], dpi: int) -> list[_Comp]:
    """
    Pre-merge 3-dot triangular Aytham (`ஃ`) clusters BEFORE line clustering so
    a 14pt `NotoSansTamil` top dot (`h >= body_min_h`) never gets separated onto
    an upper line above the baseline.
    """
    if len(comps) < 3:
        return comps
    scale = dpi / 200.0
    large_bodies = [c for c in comps if c.h >= max(12, int(round(14 * scale)))]
    ref_h = float(np.median([c.h for c in large_bodies])) if large_bodies else max(18.0, 22.0 * scale)
    dot_max_dim = max(10.0, ref_h * 0.78)
    dot_max_area = max(60.0, 0.42 * ref_h * ref_h)

    cand_idxs = [
        i
        for i, c in enumerate(comps)
        if c.w <= dot_max_dim
        and c.h <= dot_max_dim
        and c.area <= dot_max_area
        and 0.55 <= (c.w / max(1, c.h)) <= 1.85
    ]
    if len(cand_idxs) < 3:
        return comps

    used: set[int] = set()
    merged_aythams: list[_Comp] = []

    for i_idx in cand_idxs:
        if i_idx in used:
            continue
        ci = comps[i_idx]
        # Find nearby similar-sized dots
        nearby = [i_idx]
        for j_idx in cand_idxs:
            if j_idx == i_idx or j_idx in used:
                continue
            cj = comps[j_idx]
            size_ratio = max(ci.h, cj.h) / max(1, min(ci.h, cj.h))
            if size_ratio <= 1.45 and math.hypot(ci.cx - cj.cx, ci.cy - cj.cy) <= ref_h * 1.45:
                nearby.append(j_idx)
        if len(nearby) < 3:
            continue
        nearby.sort(key=lambda k: math.hypot(comps[k].cx - ci.cx, comps[k].cy - ci.cy))
        tri = nearby[:3]
        c_sub = sorted([comps[k] for k in tri], key=lambda c: c.cy)
        top_c = c_sub[0]
        bot_a, bot_b = sorted(c_sub[1:], key=lambda c: c.cx)
        is_tri = (
            top_c.cy <= min(bot_a.cy, bot_b.cy) - 0.35 * top_c.h
            and abs(bot_a.cy - bot_b.cy) <= 0.45 * max(bot_a.h, bot_b.h)
            and (bot_b.x0 - bot_a.x1) <= 1.0 * max(bot_a.w, bot_b.w)
            and abs(top_c.cx - 0.5 * (bot_a.cx + bot_b.cx)) <= 0.65 * max(top_c.w, 6)
        )
        if not is_tri:
            continue
        m = _merge_comps(c_sub)
        if m.w <= ref_h * 1.85 and m.h <= ref_h * 1.85:
            used.update(tri)
            merged_aythams.append(m)

    if not merged_aythams:
        return comps
    out = [c for i, c in enumerate(comps) if i not in used]
    out.extend(merged_aythams)
    return out


def _cluster_lines(comps: list[_Comp], dpi: int) -> list[tuple[list[_Comp], float]]:
    if not comps:
        return []
    comps = _premerge_aytham_clusters(comps, dpi)
    scale = dpi / 200.0
    body_min_h = max(7, int(round(8 * scale)))
    bodies = [c for c in comps if c.h >= body_min_h]
    smalls = [c for c in comps if c.h < body_min_h]

    if not bodies:
        bodies = list(comps)
        smalls = []

    bodies.sort(key=lambda c: c.cy)
    raw_lines: list[list[_Comp]] = []
    for c in bodies:
        if not raw_lines:
            raw_lines.append([c])
            continue
        cur = raw_lines[-1]
        cur_y0 = float(np.median([x.y0 for x in cur]))
        cur_y1 = float(np.median([x.y1 for x in cur]))
        cur_h = max(8.0, cur_y1 - cur_y0)
        cur_cy = 0.5 * (cur_y0 + cur_y1)
        overlap_y = min(cur_y1, c.y1) - max(cur_y0, c.y0)
        if overlap_y >= 0.22 * min(cur_h, c.h) or abs(c.cy - cur_cy) <= 0.52 * cur_h:
            cur.append(c)
        else:
            raw_lines.append([c])

    # Compute line metrics and attach small marks (pulli, inner ஈ dots, punctuation, ஃ dots)
    line_records: list[dict[str, Any]] = []
    for grp in raw_lines:
        med_y0 = float(np.median([x.y0 for x in grp]))
        med_y1 = float(np.median([x.y1 for x in grp]))
        med_h = max(10.0, float(np.median([x.h for x in grp])))
        line_records.append({"comps": grp, "y0": med_y0, "y1": med_y1, "h": med_h})

    for s in smalls:
        best_li = None
        best_dist = 1e9
        for li, lr in enumerate(line_records):
            lh = lr["h"]
            if (lr["y0"] - 0.78 * lh) <= s.cy <= (lr["y1"] + 0.35 * lh):
                dist = abs(s.cy - 0.5 * (lr["y0"] + lr["y1"]))
                if dist < best_dist:
                    best_dist = dist
                    best_li = li
        if best_li is not None:
            line_records[best_li]["comps"].append(s)
        else:
            line_records.append({"comps": [s], "y0": float(s.y0), "y1": float(s.y1), "h": max(10.0, float(s.h))})

    line_records.sort(key=lambda lr: lr["y0"])

    # Merge detached upper-diacritic / ி / pulli lines sitting directly above a full-height line
    merged_records: list[dict[str, Any]] = []
    idx_lr = 0
    while idx_lr < len(line_records):
        cur_lr = line_records[idx_lr]
        if idx_lr + 1 < len(line_records):
            nxt_lr = line_records[idx_lr + 1]
            v_gap = nxt_lr["y0"] - cur_lr["y1"]
            if (
                cur_lr["h"] <= 0.74 * nxt_lr["h"]
                and v_gap <= 0.48 * nxt_lr["h"]
                and any(
                    (c.x0 >= min(nc.x0 for nc in nxt_lr["comps"]) - nxt_lr["h"])
                    and (c.x1 <= max(nc.x1 for nc in nxt_lr["comps"]) + nxt_lr["h"])
                    for c in cur_lr["comps"]
                )
            ):
                nxt_lr["comps"].extend(cur_lr["comps"])
                nxt_lr["y0"] = min(nxt_lr["y0"], cur_lr["y0"])
                idx_lr += 1
                continue
        merged_records.append(cur_lr)
        idx_lr += 1

    return [(lr["comps"], lr["h"]) for lr in merged_records]


def _group_line_components(
    comps: list[_Comp],
    line_h: float,
    bank: TamilVisualTemplateBank,
) -> list[tuple[_Comp, str, float, str, float]]:
    """
    Group sub-components on a line (3-dot ஃ, detached pulli / ஈ dots / ி loops,
    tight multi-part glyphs such as ஊ/ஔ) and apply gated horizontal splitting
    ONLY when merged confidence is below threshold.
    Returns list of `(comp, symbol, confidence, alt_symbol, alt_confidence)` sorted left-to-right.
    """
    if not comps:
        return []

    comps = sorted(comps, key=lambda c: (c.x0, c.y0))
    n = len(comps)
    used = [False] * n
    merged_list: list[_Comp] = []

    # 1. Detect 3-dot triangular Aytham (ஃ) clusters first
    dot_max_dim = max(8.0, line_h * 0.72)
    dot_max_area = max(48.0, 0.36 * line_h * line_h)
    small_indices = [
        i
        for i, c in enumerate(comps)
        if c.w <= dot_max_dim and c.h <= dot_max_dim and c.area <= dot_max_area and 0.5 <= (c.w / max(1, c.h)) <= 2.0
    ]
    for i_idx in small_indices:
        if used[i_idx]:
            continue
        ci = comps[i_idx]
        cluster = [i_idx]
        for j_idx in small_indices:
            if j_idx == i_idx or used[j_idx]:
                continue
            cj = comps[j_idx]
            if math.hypot(ci.cx - cj.cx, ci.cy - cj.cy) <= line_h * 1.45:
                cluster.append(j_idx)
        if len(cluster) >= 3:
            # Take the 3 closest dots of similar size to ci
            cluster.sort(key=lambda idx_k: math.hypot(comps[idx_k].cx - ci.cx, comps[idx_k].cy - ci.cy))
            tri = cluster[:3]
            c_sub = sorted([comps[k] for k in tri], key=lambda c: c.cy)
            # Triangular check: top dot sits above two lower dots horizontally flanking it
            top_c, bot_a, bot_b = c_sub[0], c_sub[1], c_sub[2]
            is_tri = (
                top_c.cy < min(bot_a.cy, bot_b.cy)
                and abs(bot_a.cy - bot_b.cy) <= line_h * 0.45
                and min(bot_a.cx, bot_b.cx) - 4.0 <= top_c.cx <= max(bot_a.cx, bot_b.cx) + 4.0
            )
            if not is_tri:
                continue
            m = _merge_comps(c_sub)
            if m.w <= line_h * 1.75 and m.h <= line_h * 1.75:
                feat = _extract_glyph_feature(m.mask)
                if feat is not None:
                    sym, conf = bank.match_feature(feat)
                    if sym == TAMIL_AYTHAM or conf >= 0.55:
                        for k in tri:
                            used[k] = True
                        merged_list.append(m)

    # 2. Merge vertically-overlapping upper/inner sub-components (pulli ், ஈ dots, detached ி/ீ)
    rem = [comps[i] for i in range(n) if not used[i]]
    # Separate primary bodies from small upper/inner pieces
    primaries = [c for c in rem if c.h >= max(6.0, line_h * 0.42)]
    secondaries = [c for c in rem if c.h < max(6.0, line_h * 0.42)]

    # Sort primaries by x0
    primaries.sort(key=lambda c: c.x0)
    buckets: list[list[_Comp]] = [[p] for p in primaries]
    unattached: list[_Comp] = []

    for s in secondaries:
        best_bi = None
        best_score = -1e9
        for bi, b_list in enumerate(buckets):
            pb = b_list[0]
            ov_x = min(pb.x1, s.x1) - max(pb.x0, s.x0)
            pad_x = max(3.0, 0.16 * line_h)
            if ov_x >= 0.20 * min(pb.w, s.w) or (pb.x0 - pad_x <= s.cx <= pb.x1 + pad_x):
                dist_x = abs(s.cx - pb.cx)
                score = ov_x - dist_x * 0.4
                if score > best_score:
                    best_score = score
                    best_bi = bi
        if best_bi is not None:
            buckets[best_bi].append(s)
        else:
            unattached.append(s)

    for b_list in buckets:
        merged_list.append(_merge_comps(b_list) if len(b_list) > 1 else b_list[0])
    merged_list.extend(unattached)
    merged_list.sort(key=lambda c: c.x0)

    # 3. Merge tightly-coupled horizontal multi-part glyphs (e.g., ஊ, ஔ, ணு, ஸ்ரீ, ஈ, ஃ)
    grouped: list[_Comp] = []
    i = 0
    while i < len(merged_list):
        cur = merged_list[i]
        if i + 1 < len(merged_list):
            nxt = merged_list[i + 1]
            gap = nxt.x0 - cur.x1
            comb_w = max(cur.x1, nxt.x1) - min(cur.x0, nxt.x0)
            if gap <= max(3.0, 0.18 * line_h) and comb_w <= 2.15 * line_h:
                f_cur = _extract_glyph_feature(cur.mask)
                f_nxt = _extract_glyph_feature(nxt.mask)
                comb = _merge_comps([cur, nxt])
                f_comb = _extract_glyph_feature(comb.mask)
                if f_cur is not None and f_nxt is not None and f_comb is not None:
                    s_cur, c_cur = bank.match_feature(f_cur)
                    s_nxt, c_nxt = bank.match_feature(f_nxt)
                    s_comb, c_comb = bank.match_feature(f_comb)
                    is_small_piece = (
                        cur.w < 0.35 * line_h and cur.h < 0.55 * line_h
                    ) or (nxt.w < 0.35 * line_h and nxt.h < 0.55 * line_h)
                    should_merge = (
                        (s_comb in _MULTI_CC_GLYPHS and c_comb >= max(c_cur, c_nxt) - 0.02 and c_comb >= 0.65)
                        or (is_small_piece and c_comb >= min(c_cur, c_nxt) + 0.03)
                        or (c_comb > max(c_cur, c_nxt) + 0.055 and c_comb >= 0.72)
                    )
                    if should_merge:
                        grouped.append(comb)
                        i += 2
                        continue
        grouped.append(cur)
        i += 1

    # 4. Match & gated horizontal splitting ONLY when merged confidence is below threshold
    final_items: list[tuple[_Comp, str, float, str, float]] = []
    for comp in grouped:
        feat = _extract_glyph_feature(comp.mask)
        if feat is None:
            continue
        sym, conf, alt_sym, alt_conf = bank.match_feature_top2(feat, allow_multi_glyph=False)

        # Gate horizontal splitting on low merged confidence AND genuinely wide component
        if conf < 0.73 and comp.w > max(line_h * 1.45, comp.h * 1.72):
            m_sym, m_conf, m_alt, m_alt_c = bank.match_feature_top2(feat, allow_multi_glyph=True)
            col_proj = comp.mask.sum(axis=0)
            w = comp.w
            lo = max(2, int(round(0.24 * w)))
            hi = min(w - 2, int(round(0.76 * w)))
            if hi > lo:
                valley_rel = int(np.argmin(col_proj[lo:hi]))
                split_x = lo + valley_rel
                valley_ink = int(col_proj[split_x])
                if valley_ink <= max(2, int(round(0.18 * comp.h))):
                    left_mask = comp.mask[:, :split_x]
                    right_mask = comp.mask[:, split_x:]
                    fl = _extract_glyph_feature(left_mask)
                    fr = _extract_glyph_feature(right_mask)
                    if fl is not None and fr is not None:
                        sl, cl, asl, acl = bank.match_feature_top2(fl)
                        sr, cr, asr, acr = bank.match_feature_top2(fr)
                        split_avg = 0.5 * (cl + cr)
                        if min(cl, cr) >= 0.62 and split_avg > max(conf, m_conf) + 0.05:
                            lys, lxs = np.where(left_mask)
                            rys, rxs = np.where(right_mask)
                            c_left = _Comp(
                                x0=comp.x0 + int(lxs.min()),
                                y0=comp.y0 + int(lys.min()),
                                x1=comp.x0 + int(lxs.max()) + 1,
                                y1=comp.y0 + int(lys.max()) + 1,
                                area=int(left_mask.sum()),
                                mask=left_mask[int(lys.min()) : int(lys.max()) + 1, int(lxs.min()) : int(lxs.max()) + 1],
                            )
                            c_right = _Comp(
                                x0=comp.x0 + split_x + int(rxs.min()),
                                y0=comp.y0 + int(rys.min()),
                                x1=comp.x0 + split_x + int(rxs.max()) + 1,
                                y1=comp.y0 + int(rys.max()) + 1,
                                area=int(right_mask.sum()),
                                mask=right_mask[int(rys.min()) : int(rys.max()) + 1, int(rxs.min()) : int(rxs.max()) + 1],
                            )
                            final_items.append((c_left, sl, cl, asl, acl))
                            final_items.append((c_right, sr, cr, asr, acr))
                            continue

            if m_conf > conf + 0.04 and m_conf >= 0.72:
                sym, conf, alt_sym, alt_conf = m_sym, m_conf, m_alt, m_alt_c

        final_items.append((comp, sym, conf, alt_sym, alt_conf))

    final_items.sort(key=lambda item: item[0].x0)
    return final_items


_KA_VS_ONE = frozenset({"க", "௧"})
_E_VS_SEVEN = frozenset({"எ", "௭"})
_TAMIL_LETTER_SIGNS = frozenset(
    list(TAMIL_STANDARD_247) + ["ஜ", "ஷ", "ஸ", "ஹ", "ஶ", "க்ஷ", "ஸ்ரீ", "ஶ்ரீ", "\u0bc6", "\u0bc7", "\u0bc8", "\u0bbe", "\u0bd7", "\u0bbf", "\u0bc0", PULLI]
)
_NUMERIC_TOKENS = frozenset(list(TAMIL_NUMERALS) + list("0123456789"))
_PREBASE_SIGNS_SET = frozenset({"\u0bc6", "\u0bc7", "\u0bc8"})
_TAMIL_CONS_UNITS = frozenset(list(TAMIL_CONSONANTS) + ["ஜ", "ஷ", "ஸ", "ஹ", "ஶ", "க்ஷ"])


def _resolve_visual_word_tokens(tokens: list[str]) -> str:
    """
    Re-order strict visual-order pre-base signs (`ெ`, `ே`, `ை`) onto their
    right-hand consonant BEFORE calling `resolve_tamil_sequence`, so sequences
    like `['த', 'ை', 'ல', 'ப்', 'பு']` resolve to `'தலைப்பு'` (NOT `'தைலப்பு'`)
    and `['ஒ', 'ள', 'ை', 'வ', 'ய', 'ா', 'ர்']` resolves to `'ஔவையார்'`.
    """
    if not tokens:
        return ""
    reordered: list[str] = []
    i = 0
    n = len(tokens)
    while i < n:
        tok = tokens[i]
        if tok in _PREBASE_SIGNS_SET and i + 1 < n and tokens[i + 1] in _TAMIL_CONS_UNITS:
            cons = tokens[i + 1]
            if tok == "\u0bc6" and i + 2 < n:
                nxt = tokens[i + 2]
                if nxt == "\u0bbe":
                    reordered.append(f"{cons}\u0bca")
                    i += 3
                    continue
                if nxt == "\u0bd7":
                    reordered.append(f"{cons}\u0bcc")
                    i += 3
                    continue
                if nxt == "ள":
                    if i + 3 < n and tokens[i + 3] in ("\u0bbf", "\u0bc0", "\u0bc1", "\u0bc2", "\u0bc6", "\u0bc7", "\u0bc8", "\u0bbe", "\u0bca", "\u0bcb", "\u0bcc", PULLI):
                        reordered.append(f"{cons}\u0bc6")
                        i += 2
                        continue
                    reordered.append(f"{cons}\u0bcc")
                    i += 3
                    continue
            elif tok == "\u0bc7" and i + 2 < n and tokens[i + 2] == "\u0bbe":
                reordered.append(f"{cons}\u0bcb")
                i += 3
                continue
            reordered.append(f"{cons}{tok}")
            i += 2
            continue
        reordered.append(tok)
        i += 1
    return resolve_tamil_sequence(reordered)


def _disambiguate_line_words(
    word_groups: list[list[tuple[_Comp, str, float, str, float]]]
) -> list[list[tuple[_Comp, str, float]]]:
    """
    Resolve near-tie confusable glyphs (`க` vs `௧`, `எ` vs `௭`) using
    intra-word Tamil-letter context and line-level numeral vs Tamil-letter context.
    """
    ambig_set = _KA_VS_ONE | _E_VS_SEVEN
    word_is_num_ctx: list[bool] = []
    for w_items in word_groups:
        has_tamil_non_ambig = any(
            sym in _TAMIL_LETTER_SIGNS and sym not in ambig_set for _, sym, _, _, _ in w_items
        )
        has_num = any(sym in _NUMERIC_TOKENS and sym not in ambig_set for _, sym, _, _, _ in w_items)
        word_is_num_ctx.append(has_num and not has_tamil_non_ambig)

    out: list[list[tuple[_Comp, str, float]]] = []
    for wi, w_items in enumerate(word_groups):
        has_tamil_in_word = any(
            sym in _TAMIL_LETTER_SIGNS and sym not in ambig_set for _, sym, _, _, _ in w_items
        )
        has_num_in_word = any(
            sym in _NUMERIC_TOKENS and sym not in ambig_set for _, sym, _, _, _ in w_items
        )
        prev_num = wi > 0 and word_is_num_ctx[wi - 1]
        next_num = wi + 1 < len(word_groups) and word_is_num_ctx[wi + 1]
        prev_tam = wi > 0 and not word_is_num_ctx[wi - 1] and any(
            s in _TAMIL_LETTER_SIGNS for _, s, _, _, _ in word_groups[wi - 1]
        )
        next_tam = wi + 1 < len(word_groups) and not word_is_num_ctx[wi + 1] and any(
            s in _TAMIL_LETTER_SIGNS for _, s, _, _, _ in word_groups[wi + 1]
        )

        resolved_items: list[tuple[_Comp, str, float]] = []
        for comp, sym, conf, alt_sym, alt_conf in w_items:
            chosen_sym, chosen_conf = sym, conf
            for pair, letter_ch, num_ch in ((_KA_VS_ONE, "க", "௧"), (_E_VS_SEVEN, "எ", "௭")):
                if sym in pair and alt_sym in pair and abs(conf - alt_conf) <= 0.08:
                    if has_tamil_in_word:
                        chosen_sym = letter_ch
                        chosen_conf = conf if sym == letter_ch else alt_conf
                    elif has_num_in_word:
                        chosen_sym = num_ch
                        chosen_conf = conf if sym == num_ch else alt_conf
                    elif len(w_items) == 1:
                        if prev_num or next_num:
                            chosen_sym = num_ch
                            chosen_conf = conf if sym == num_ch else alt_conf
                        elif prev_tam or next_tam:
                            chosen_sym = letter_ch
                            chosen_conf = conf if sym == letter_ch else alt_conf
                    break
            resolved_items.append((comp, chosen_sym, chosen_conf))
        out.append(resolved_items)
    return out


def _infer_visual_alignment(
    x0: float,
    x1: float,
    page_w: float,
    left_margin: float,
    right_margin: float,
) -> str:
    printable_w = max(72.0, page_w - left_margin - right_margin)
    line_w = max(0.0, x1 - x0)
    if line_w < printable_w * 0.76:
        line_cx = 0.5 * (x0 + x1)
        page_cx = 0.5 * page_w
        if abs(line_cx - page_cx) <= 24.0 and (x0 - left_margin) > 20.0:
            return "center"
        if abs((page_w - right_margin) - x1) <= 20.0 and (x0 - left_margin) > printable_w * 0.35:
            return "right"
    return "left"


def _detect_columns_and_regions(
    line_dicts: list[dict[str, Any]],
    h_rules_pt: list[list[float]],
    v_rules_pt: list[list[float]],
    page_w_pt: float,
) -> list[dict[str, Any]]:
    """
    Group lines into reading-order regions and detect table / multi-column regions
    either from ruling lines or from aligned x0 column clusters on shared baselines.
    """
    if not line_dicts:
        return []

    heights = [max(6.0, ln["bbox"][3] - ln["bbox"][1]) for ln in line_dicts]
    med_lh = float(np.median(heights)) if heights else 14.0

    # Check if words on shared visual lines form aligned columns (2+ columns on 2+ lines)
    regions: list[dict[str, Any]] = []
    cur_group: list[dict[str, Any]] = []

    def _flush_group(grp: list[dict[str, Any]]) -> None:
        if not grp:
            return
        x0 = min(l["bbox"][0] for l in grp)
        y0 = min(l["bbox"][1] for l in grp)
        x1 = max(l["bbox"][2] for l in grp)
        y1 = max(l["bbox"][3] for l in grp)
        avg_conf = sum(l["confidence"] for l in grp) / max(1, len(grp))
        align = grp[0].get("align", "left")
        reg_idx = len(regions) + 1

        # Check ruling-line enclosed table FIRST (lines must lie inside the table's H/V rule span)
        col_rows: list[list[str]] = []
        is_multi_col = False
        if h_rules_pt and v_rules_pt and len(grp) >= 2:
            rel_v_rules = [
                vr
                for vr in v_rules_pt
                if vr[0] >= x0 - 160 and vr[2] <= x1 + 160 and vr[1] <= y0 + 18 and vr[3] >= y1 - 18
            ]
            rel_h_rules = [
                hr
                for hr in h_rules_pt
                if hr[0] <= x1 + 160 and hr[2] >= x0 - 160 and hr[1] >= y0 - 20 and hr[3] <= y1 + 20
            ]
            if len(rel_h_rules) >= 2 and len(rel_v_rules) >= 2:
                rel_v = sorted(set(round(0.5 * (vr[0] + vr[2]), 1) for vr in rel_v_rules))
                col_bounds: list[float] = []
                for vx in rel_v:
                    if not col_bounds or vx - col_bounds[-1] > 8.0:
                        col_bounds.append(vx)
                if len(col_bounds) >= 3:
                    is_multi_col = True
                    ncols = len(col_bounds) - 1
                    for l in grp:
                        row = [""] * ncols
                        for seg in l.get("col_segments", []):
                            sx = seg["x0"]
                            ci = ncols - 1
                            for idx_b in range(ncols):
                                if sx < col_bounds[idx_b + 1]:
                                    ci = idx_b
                                    break
                            row[ci] = (row[ci] + " " + seg["text"]).strip() if row[ci] else seg["text"]
                        col_rows.append(row)

        # Fallback: detect borderless multi-column grid via aligned x0 column clusters
        if not is_multi_col and len(grp) >= 2:
            seg_counts = [len(l.get("col_segments", [])) for l in grp]
            if sum(1 for c in seg_counts if c >= 2) >= 2:
                all_x0s = sorted(
                    seg["x0"]
                    for l in grp
                    for seg in l.get("col_segments", [])
                )
                col_anchors: list[float] = []
                for sx in all_x0s:
                    if not col_anchors or abs(sx - col_anchors[-1]) > max(36.0, med_lh * 2.5):
                        col_anchors.append(sx)
                if 2 <= len(col_anchors) <= 6:
                    cand_rows: list[list[str]] = []
                    for l in grp:
                        row = [""] * len(col_anchors)
                        for seg in l.get("col_segments", []):
                            ci = min(
                                range(len(col_anchors)),
                                key=lambda idx_c: abs(seg["x0"] - col_anchors[idx_c]),
                            )
                            row[ci] = (row[ci] + " " + seg["text"]).strip() if row[ci] else seg["text"]
                        cand_rows.append(row)
                    # Prune completely empty columns and confirm >=2 rows have >=2 populated cells
                    non_empty_cols = [ci for ci in range(len(col_anchors)) if any(r[ci] for r in cand_rows)]
                    if len(non_empty_cols) >= 2:
                        pruned_rows = [[r[ci] for ci in non_empty_cols] for r in cand_rows]
                        if sum(1 for r in pruned_rows if sum(1 for c in r if c) >= 2) >= 2:
                            is_multi_col = True
                            col_rows = pruned_rows

        kind = "table" if is_multi_col else "region"
        reg_id = f"r_{reg_idx}"
        for l in grp:
            l["region_id"] = reg_id

        reg_obj: dict[str, Any] = {
            "id": reg_id,
            "kind": kind,
            "text": "\n".join(l["text"] for l in grp),
            "bbox": [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)],
            "confidence": round(avg_conf, 4),
            "source": "visual_ocr",
            "align": align,
        }
        if is_multi_col and col_rows:
            reg_obj["rows"] = col_rows
        regions.append(reg_obj)

    for ln in line_dicts:
        if not cur_group:
            cur_group.append(ln)
            continue
        prev = cur_group[-1]
        vgap = ln["bbox"][1] - prev["bbox"][3]
        prev_segs = len(prev.get("col_segments", []))
        cur_segs = len(ln.get("col_segments", []))
        same_table_mode = (prev_segs >= 2) == (cur_segs >= 2)
        same_align = prev.get("align", "left") == ln.get("align", "left")
        if vgap <= max(12.0, med_lh * 1.45) and same_align and (same_table_mode or vgap <= med_lh * 0.8):
            cur_group.append(ln)
        else:
            _flush_group(cur_group)
            cur_group = [ln]
    _flush_group(cur_group)
    return regions


def analyze_page_visual(
    page: pymupdf.Page,
    *,
    page_num: int,
    dpi: int = 200,
) -> dict[str, Any]:
    """
    Pure in-process visual Tamil OCR and layout analysis for one PDF page.
    Returns structured markings (regions, lines, words, characters) in PDF point
    coordinates (`[x0, y0, x1, y1]`, top-left origin) and NFC Unicode Tamil text.
    """
    eff_dpi = max(72, min(300, int(dpi)))
    px_to_pt = 72.0 / float(eff_dpi)
    width_pt = float(page.rect.width)
    height_pt = float(page.rect.height)

    pix = page.get_pixmap(colorspace=pymupdf.csGRAY, dpi=eff_dpi, alpha=False)
    gray = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
    binary, ink_ratio = _binarize_page_gray(gray)

    if binary.size == 0 or not binary.any():
        return {
            "page_num": page_num,
            "width_pt": width_pt,
            "height_pt": height_pt,
            "dpi": eff_dpi,
            "ink_ratio": round(ink_ratio, 6),
            "is_blank": True,
            "regions": [],
            "lines": [],
            "words": [],
            "characters": [],
            "plain_text": "",
            "h_rules": [],
            "v_rules": [],
        }

    comps, h_rules, v_rules = _extract_components_and_rules(binary, eff_dpi)
    comps = _protect_pulli_aytham_and_prune(comps, eff_dpi)
    h_rules_pt = [[round(v * px_to_pt, 2) for v in r] for r in h_rules]
    v_rules_pt = [[round(v * px_to_pt, 2) for v in r] for r in v_rules]

    if not comps:
        return {
            "page_num": page_num,
            "width_pt": width_pt,
            "height_pt": height_pt,
            "dpi": eff_dpi,
            "ink_ratio": round(ink_ratio, 6),
            "is_blank": True,
            "regions": [],
            "lines": [],
            "words": [],
            "characters": [],
            "plain_text": "",
            "h_rules": h_rules_pt,
            "v_rules": v_rules_pt,
        }

    bank = get_template_bank()
    raw_lines = _cluster_lines(comps, eff_dpi)

    # Estimate page margins from glyph extents for alignment inference
    all_x0_pt = min(c.x0 for c in comps) * px_to_pt
    all_x1_pt = max(c.x1 for c in comps) * px_to_pt
    est_lm = max(18.0, min(96.0, all_x0_pt))
    est_rm = max(18.0, min(96.0, width_pt - all_x1_pt))

    lines_out: list[dict[str, Any]] = []
    words_out: list[dict[str, Any]] = []
    chars_out: list[dict[str, Any]] = []

    char_counter = 0
    word_counter = 0
    line_counter = 0

    for line_comps, line_h in raw_lines:
        matched = _group_line_components(line_comps, line_h, bank)
        if not matched:
            continue

        # Adaptive word gap threshold using line base-height + bimodal gap split
        scale_px = eff_dpi / 200.0
        matched_hs = sorted(m[0].h for m in matched if m[0].h >= max(6.0, 0.55 * line_h))
        base_h = (
            float(np.percentile(matched_hs, 40))
            if matched_hs
            else line_h
        )
        base_h = max(0.75 * line_h, min(1.05 * line_h, base_h))
        word_gap_px = max(3.0 * scale_px, 0.44 * base_h)

        # Refine via bimodal gap valley if the line has multiple clear intra vs inter-word gaps
        pos_gaps = sorted(
            float(matched[k][0].x0 - matched[k - 1][0].x1)
            for k in range(1, len(matched))
            if (matched[k][0].x0 - matched[k - 1][0].x1) > 0
            and (matched[k][0].x0 - matched[k - 1][0].x1) <= 1.8 * base_h
        )
        if len(pos_gaps) >= 5:
            best_jump = 0.0
            best_mid = word_gap_px
            for gi in range(len(pos_gaps) - 1):
                g_lo, g_hi = pos_gaps[gi], pos_gaps[gi + 1]
                mid = 0.5 * (g_lo + g_hi)
                if 0.39 * base_h <= mid <= 0.53 * base_h and g_hi >= 1.45 * max(1.0, g_lo):
                    if (g_hi - g_lo) > best_jump:
                        best_jump = g_hi - g_lo
                        best_mid = mid
            if best_jump > 0.0:
                word_gap_px = max(3.0 * scale_px, best_mid)

        # Wide column gap threshold (> 2.35 * line_h) for shared-line tabular/columnar output
        col_gap_px = max(24.0 * scale_px, 2.35 * line_h)

        raw_word_groups: list[list[tuple[_Comp, str, float, str, float]]] = [[matched[0]]]
        word_gaps_before: list[float] = [0.0]
        for item in matched[1:]:
            prev_item = raw_word_groups[-1][-1]
            prev_comp = prev_item[0]
            gap_px = float(item[0].x0 - prev_comp.x1)
            eff_gap_thresh = word_gap_px + (0.14 * base_h if prev_comp.w < 0.42 * base_h else 0.0)
            if gap_px > eff_gap_thresh:
                raw_word_groups.append([item])
                word_gaps_before.append(gap_px)
            else:
                raw_word_groups[-1].append(item)

        word_groups = _disambiguate_line_words(raw_word_groups)

        line_counter += 1
        line_id = f"p{page_num}_l{line_counter}"
        line_words_text: list[str] = []
        line_word_confs: list[float] = []
        col_segments: list[dict[str, Any]] = []
        cur_col_words: list[str] = []
        cur_col_x0_pt = float(word_groups[0][0][0].x0) * px_to_pt

        for w_idx, w_items in enumerate(word_groups):
            if w_idx > 0 and word_gaps_before[w_idx] > col_gap_px and cur_col_words:
                col_segments.append({"x0": round(cur_col_x0_pt, 2), "text": " ".join(cur_col_words)})
                cur_col_words = []
                cur_col_x0_pt = float(w_items[0][0].x0) * px_to_pt

            raw_tokens = [sym for _, sym, _ in w_items]
            resolved_word = _resolve_visual_word_tokens(raw_tokens)
            if not resolved_word.strip():
                continue

            word_counter += 1
            word_id = f"p{page_num}_w{word_counter}"
            wx0 = min(it[0].x0 for it in w_items) * px_to_pt
            wy0 = min(it[0].y0 for it in w_items) * px_to_pt
            wx1 = max(it[0].x1 for it in w_items) * px_to_pt
            wy1 = max(it[0].y1 for it in w_items) * px_to_pt
            wx0 = max(0.0, min(width_pt - 0.5, wx0))
            wy0 = max(0.0, min(height_pt - 0.5, wy0))
            wx1 = max(wx0 + 0.5, min(width_pt, wx1))
            wy1 = max(wy0 + 0.5, min(height_pt, wy1))
            w_conf = sum(it[2] for it in w_items) / max(1, len(w_items))

            words_out.append(
                {
                    "id": word_id,
                    "kind": "word",
                    "text": resolved_word,
                    "bbox": [round(wx0, 2), round(wy0, 2), round(wx1, 2), round(wy1, 2)],
                    "confidence": round(w_conf, 4),
                    "source": "visual_ocr",
                    "line_id": line_id,
                }
            )
            line_words_text.append(resolved_word)
            line_word_confs.append(w_conf)
            cur_col_words.append(resolved_word)

            for c_comp, c_sym, c_conf in w_items:
                char_counter += 1
                cx0 = max(0.0, min(width_pt - 0.5, c_comp.x0 * px_to_pt))
                cy0 = max(0.0, min(height_pt - 0.5, c_comp.y0 * px_to_pt))
                cx1 = max(cx0 + 0.5, min(width_pt, c_comp.x1 * px_to_pt))
                cy1 = max(cy0 + 0.5, min(height_pt, c_comp.y1 * px_to_pt))
                entry = lookup_tamil_entry(c_sym)
                chars_out.append(
                    {
                        "id": f"p{page_num}_c{char_counter}",
                        "kind": "character",
                        "text": unicodedata.normalize("NFC", c_sym),
                        "bbox": [round(cx0, 2), round(cy0, 2), round(cx1, 2), round(cy1, 2)],
                        "confidence": round(c_conf, 4),
                        "source": "visual_ocr",
                        "category": entry.category if entry else "symbol",
                        "word_id": word_id,
                    }
                )

        if cur_col_words:
            col_segments.append({"x0": round(cur_col_x0_pt, 2), "text": " ".join(cur_col_words)})

        if not line_words_text:
            continue

        lx0 = max(0.0, min(c[0].x0 for c in matched) * px_to_pt)
        ly0 = max(0.0, min(c[0].y0 for c in matched) * px_to_pt)
        lx1 = min(width_pt, max(c[0].x1 for c in matched) * px_to_pt)
        ly1 = min(height_pt, max(c[0].y1 for c in matched) * px_to_pt)
        lx1 = max(lx0 + 0.5, lx1)
        ly1 = max(ly0 + 0.5, ly1)
        l_align = _infer_visual_alignment(lx0, lx1, width_pt, est_lm, est_rm)

        lines_out.append(
            {
                "id": line_id,
                "kind": "line",
                "text": unicodedata.normalize("NFC", " ".join(line_words_text)),
                "bbox": [round(lx0, 2), round(ly0, 2), round(lx1, 2), round(ly1, 2)],
                "confidence": round(sum(line_word_confs) / max(1, len(line_word_confs)), 4),
                "source": "visual_ocr",
                "align": l_align,
                "col_segments": col_segments,
                "fontSize": round(max(8.0, min(36.0, (ly1 - ly0) * 0.78)), 2),
            }
        )

    regions_out = _detect_columns_and_regions(lines_out, h_rules_pt, v_rules_pt, width_pt)
    plain_text = unicodedata.normalize("NFC", "\n".join(l["text"] for l in lines_out))

    return {
        "page_num": page_num,
        "width_pt": width_pt,
        "height_pt": height_pt,
        "dpi": eff_dpi,
        "ink_ratio": round(ink_ratio, 6),
        "is_blank": len(chars_out) == 0,
        "regions": regions_out,
        "lines": lines_out,
        "words": words_out,
        "characters": chars_out,
        "plain_text": plain_text,
        "h_rules": h_rules_pt,
        "v_rules": v_rules_pt,
    }


__all__ = [
    "TamilVisualTemplateBank",
    "analyze_page_visual",
    "get_template_bank",
]
