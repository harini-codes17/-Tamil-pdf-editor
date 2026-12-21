# -*- coding: utf-8 -*-
"""
Unified PDF-to-Tamil Layout Analyzer & Template-Preserving Exporters (`layout_analyzer.py`).

Produces the `TamilDocumentAnalysis` Intermediate Representation (IR) across:
  - Embedded Unicode Tamil / multilingual PDFs,
  - Legacy 8-bit Tamil font PDFs (`Bamini`, `TSCII`, `TAB`, `TAM`, `Vanavil`/`Anjal`/`Mylai`),
  - Visual / scanned image-only & hybrid PDFs via in-process `visual_ocr.py`,
  - Client-supplied `word_boxes_json`.

Exports lossless UTF-8 (no BOM) NFC plain text (`.txt`) and template-preserving
`.docx` documents via `BookBuilder`.
"""

from __future__ import annotations

import base64
import io
import os
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Literal, Optional

import pymupdf

from .converter import (
    PDF_MAGIC,
    TAMIL_CODEPOINT_RE,
    TamilConversionError,
    _build_page_font_lookup,
    _cluster_spans_to_visual_lines,
    _extract_styled_table,
    _get_max_pages,
    _infer_line_alignment,
    _inspect_pdf_tamil_state,
    _parse_page_range_indices,
    _parse_word_boxes_payload,
    _reconstruct_lines_from_word_boxes,
    _repair_tamil_type0_cmaps,
    normalize_tamil_text,
)
from .doc_builder import BLACK, FONT_NAME, MUTED, BookBuilder
from .tamil_dataset import lookup_tamil_entry, resolve_tamil_sequence, segment_tamil_graphemes
from .visual_ocr import analyze_page_visual

try:
    from docx.enum.text import WD_ALIGN_PARAGRAPH
except Exception:  # pragma: no cover
    WD_ALIGN_PARAGRAPH = None

MarkingKind = Literal["region", "table", "line", "word", "character"]
MarkingSource = Literal["unicode_text", "legacy_decoded", "visual_ocr", "word_boxes"]

_PUA_OR_REPL_RE = re.compile(r"[\uE000-\uF8FF\uFFFD]")
_ALIGN_MAP = {
    "left": WD_ALIGN_PARAGRAPH.LEFT if WD_ALIGN_PARAGRAPH else 0,
    "center": WD_ALIGN_PARAGRAPH.CENTER if WD_ALIGN_PARAGRAPH else 1,
    "right": WD_ALIGN_PARAGRAPH.RIGHT if WD_ALIGN_PARAGRAPH else 2,
}


def _clamp_bbox(bbox: list[float] | tuple[float, ...], width_pt: float, height_pt: float) -> list[float]:
    w = max(1.0, float(width_pt))
    h = max(1.0, float(height_pt))
    x0 = max(0.0, min(w - 0.5, float(bbox[0])))
    y0 = max(0.0, min(h - 0.5, float(bbox[1])))
    x1 = max(x0 + 0.5, min(w, float(bbox[2])))
    y1 = max(y0 + 0.5, min(h, float(bbox[3])))
    return [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]


def _bbox_iou(a: list[float], b: list[float]) -> float:
    ix0 = max(a[0], b[0])
    iy0 = max(a[1], b[1])
    ix1 = min(a[2], b[2])
    iy1 = min(a[3], b[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = (ix1 - ix0) * (iy1 - iy0)
    area_a = max(1e-3, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1e-3, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / min(area_a, area_b)


@dataclass
class MarkingBox:
    id: str
    kind: MarkingKind
    text: str
    bbox: list[float]
    confidence: float
    source: MarkingSource
    category: Optional[str] = None
    fontName: Optional[str] = None
    fontSize: Optional[float] = None
    align: Optional[str] = None
    rows: Optional[list[list[str]]] = None
    runs: Optional[list[dict[str, Any]]] = None
    col_segments: Optional[list[dict[str, Any]]] = None

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {
            "id": self.id,
            "kind": self.kind,
            "text": self.text,
            "bbox": list(self.bbox),
            "confidence": round(float(self.confidence), 4),
            "source": self.source,
        }
        if self.category is not None:
            d["category"] = self.category
        if self.fontName is not None:
            d["fontName"] = self.fontName
        if self.fontSize is not None:
            d["fontSize"] = round(float(self.fontSize), 2)
        if self.align is not None:
            d["align"] = self.align
        if self.rows is not None and self.kind == "table":
            d["rows"] = self.rows
        return d


@dataclass
class AnalyzedPage:
    page_num: int
    width_pt: float
    height_pt: float
    mode_used: str
    regions: list[MarkingBox] = field(default_factory=list)
    lines: list[MarkingBox] = field(default_factory=list)
    words: list[MarkingBox] = field(default_factory=list)
    characters: list[MarkingBox] = field(default_factory=list)
    plain_text: str = ""
    page_image_png: Optional[bytes] = None
    left_margin_pt: float = 48.0
    right_margin_pt: float = 48.0
    top_margin_pt: float = 48.0
    bottom_margin_pt: float = 48.0
    images: list[dict[str, Any]] = field(default_factory=list)
    tables_rich: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(
        self,
        *,
        include_characters: bool = True,
        include_page_image: bool = True,
    ) -> dict[str, Any]:
        d: dict[str, Any] = {
            "pageNum": self.page_num,
            "widthPt": round(float(self.width_pt), 2),
            "heightPt": round(float(self.height_pt), 2),
            "modeUsed": self.mode_used,
            "plainText": self.plain_text,
            "regions": [r.to_dict() for r in self.regions],
            "lines": [l.to_dict() for l in self.lines],
            "words": [w.to_dict() for w in self.words],
            "characters": [c.to_dict() for c in self.characters] if include_characters else [],
        }
        if include_page_image and self.page_image_png is not None:
            d["pageImageBase64"] = base64.b64encode(self.page_image_png).decode("ascii")
        else:
            d["pageImageBase64"] = None
        return d


@dataclass
class TamilDocumentAnalysis:
    filename: str
    page_count: int
    assessment: str
    mode_used: str
    pages: list[AnalyzedPage]
    converted_text: str
    stats: dict[str, Any]

    def to_dict(
        self,
        *,
        include_characters: bool = True,
        include_page_images: bool = True,
    ) -> dict[str, Any]:
        return {
            "filename": self.filename,
            "pageCount": self.page_count,
            "assessment": self.assessment,
            "modeUsed": self.mode_used,
            "convertedText": self.converted_text,
            "stats": dict(self.stats),
            "pages": [
                p.to_dict(
                    include_characters=include_characters,
                    include_page_image=include_page_images,
                )
                for p in self.pages
            ],
        }


def _align_enum_to_str(val: Any) -> str:
    if WD_ALIGN_PARAGRAPH is not None:
        if val == WD_ALIGN_PARAGRAPH.CENTER:
            return "center"
        if val == WD_ALIGN_PARAGRAPH.RIGHT:
            return "right"
    if val == 1:
        return "center"
    if val == 2:
        return "right"
    return "left"


def _emit_words_and_chars_for_line(
    *,
    page_num: int,
    line_text: str,
    line_bbox: list[float],
    source: MarkingSource,
    font_name: Optional[str],
    font_size: float,
    width_pt: float,
    height_pt: float,
    word_counter: list[int],
    char_counter: list[int],
    rawdict_chars: Optional[list[dict[str, Any]]] = None,
) -> tuple[list[MarkingBox], list[MarkingBox]]:
    """Build MarkingBox entries for words and Tamil grapheme/character units on a text line."""
    words_out: list[MarkingBox] = []
    chars_out: list[MarkingBox] = []
    lx0, ly0, lx1, ly1 = line_bbox
    line_w = max(1.0, lx1 - lx0)
    tokens = [t for t in line_text.split() if t]
    if not tokens:
        return words_out, chars_out

    total_len = sum(max(1, len(segment_tamil_graphemes(t))) for t in tokens) + max(0, len(tokens) - 1)
    cursor = 0

    for tok_idx, tok in enumerate(tokens):
        graphemes = segment_tamil_graphemes(tok) or list(tok)
        g_len = max(1, len(graphemes))
        wx0 = lx0 + (cursor / max(1, total_len)) * line_w
        wx1 = lx0 + ((cursor + g_len) / max(1, total_len)) * line_w
        wb = _clamp_bbox([wx0, ly0, wx1, ly1], width_pt, height_pt)

        # Refine word box from rawdict chars when available & un-decoded
        if rawdict_chars and source == "unicode_text":
            matched_boxes = [
                rc["bbox"]
                for rc in rawdict_chars
                if rc.get("bbox") and rc["bbox"][0] >= wx0 - 10.0 and rc["bbox"][2] <= wx1 + 10.0
            ]
            if matched_boxes:
                rx0 = min(b[0] for b in matched_boxes)
                ry0 = min(b[1] for b in matched_boxes)
                rx1 = max(b[2] for b in matched_boxes)
                ry1 = max(b[3] for b in matched_boxes)
                if rx1 > rx0 and ry1 > ry0:
                    wb = _clamp_bbox([rx0, ry0, rx1, ry1], width_pt, height_pt)

        word_counter[0] += 1
        words_out.append(
            MarkingBox(
                id=f"p{page_num}_w{word_counter[0]}",
                kind="word",
                text=unicodedata.normalize("NFC", tok),
                bbox=wb,
                confidence=0.99 if source != "visual_ocr" else 0.95,
                source=source,
                fontName=font_name,
                fontSize=font_size,
            )
        )

        w_span = max(0.5, wb[2] - wb[0])
        for gi, gr in enumerate(graphemes):
            cx0 = wb[0] + (gi / g_len) * w_span
            cx1 = wb[0] + ((gi + 1) / g_len) * w_span
            cb = _clamp_bbox([cx0, wb[1], cx1, wb[3]], width_pt, height_pt)
            entry = lookup_tamil_entry(gr)
            char_counter[0] += 1
            chars_out.append(
                MarkingBox(
                    id=f"p{page_num}_c{char_counter[0]}",
                    kind="character",
                    text=unicodedata.normalize("NFC", gr),
                    bbox=cb,
                    confidence=0.99,
                    source=source,
                    category=entry.category if entry else "symbol",
                    fontName=font_name,
                    fontSize=font_size,
                )
            )
        cursor += g_len + 1

    return words_out, chars_out


def _extract_text_page_markings(
    doc: pymupdf.Document,
    page: pymupdf.Page,
    *,
    page_num: int,
    decode_legacy_fonts: bool,
    clean_ocr_artifacts: bool,
) -> dict[str, Any]:
    """Extract regions, tables, lines, words, characters, and rich runs from PDF text layer."""
    width_pt = float(page.rect.width)
    height_pt = float(page.rect.height)
    font_lookup = _build_page_font_lookup(doc, page)
    td = page.get_text("dict")
    raw_td = page.get_text("rawdict")

    raw_blocks = td.get("blocks", [])
    content_rects = [pymupdf.Rect(b["bbox"]) for b in raw_blocks if b.get("bbox")]
    if content_rects:
        min_x0 = min(r.x0 for r in content_rects)
        max_x1 = max(r.x1 for r in content_rects)
        min_y0 = min(r.y0 for r in content_rects)
        max_y1 = max(r.y1 for r in content_rects)
        lm = max(24.0, min(96.0, min_x0))
        rm = max(24.0, min(96.0, width_pt - max_x1))
        tm = max(24.0, min(96.0, min_y0))
        bm = max(24.0, min(96.0, height_pt - max_y1))
    else:
        lm = rm = tm = bm = 48.0

    all_page_spans: list[dict[str, Any]] = []
    for b in raw_blocks:
        if b.get("type") == 0:
            for ln in b.get("lines", []):
                for sp in ln.get("spans", []):
                    if sp.get("text"):
                        all_page_spans.append(sp)

    # Collect rawdict chars per line-y band for refined word box alignment
    rawdict_chars: list[dict[str, Any]] = []
    for b in raw_td.get("blocks", []):
        if b.get("type") == 0:
            for ln in b.get("lines", []):
                for sp in ln.get("spans", []):
                    for ch in sp.get("chars", []):
                        if ch.get("c") and not ch["c"].isspace():
                            rawdict_chars.append(ch)

    table_bboxes: list[pymupdf.Rect] = []
    table_elements: list[tuple[str, tuple[float, float], Any]] = []
    try:
        tabs = page.find_tables()
        for t in tabs.tables:
            rows = t.extract()
            if not rows or not any(any(c for c in r) for r in rows):
                continue
            tb = pymupdf.Rect(t.bbox)
            table_bboxes.append(tb)
            table_elements.append(("table", (round(tb.y0, 1), tb.x0), t))
    except Exception:
        pass

    elements: list[tuple[str, tuple[float, float], Any]] = list(table_elements)
    for b in raw_blocks:
        btype = b.get("type")
        if btype == 0:
            br = pymupdf.Rect(b["bbox"])
            if any((br & tb).get_area() > 0.25 * max(1.0, br.get_area()) for tb in table_bboxes):
                continue
            elements.append(("text", (round(br.y0, 1), br.x0), b))
        elif btype == 1 and b.get("image"):
            br = pymupdf.Rect(b["bbox"])
            elements.append(("image", (round(br.y0, 1), br.x0), b))

    elements.sort(key=lambda el: el[1])

    regions_out: list[MarkingBox] = []
    lines_out: list[MarkingBox] = []
    words_out: list[MarkingBox] = []
    chars_out: list[MarkingBox] = []
    images_out: list[dict[str, Any]] = []
    tables_rich_out: list[dict[str, Any]] = []

    word_counter = [0]
    char_counter = [0]
    line_counter = 0
    reg_counter = 0
    doubled_total = 0
    visual_total = 0
    legacy_fonts_used: set[str] = set()
    families_used: set[str] = set()
    has_unrecognized_no_tounicode = False

    _BASE14_FAMS = ("helvetica", "times new roman", "times", "courier new", "courier", "helv", "tiro", "cour")
    # Check if page uses non-Base14 fonts lacking /ToUnicode that won't be legacy-decoded
    for finfo in font_lookup.values():
        fam_low = (finfo.get("family") or "").lower()
        bf_low = (finfo.get("basefont") or "").lower()
        is_base14 = any(b in fam_low or b in bf_low for b in _BASE14_FAMS)
        if not finfo["has_tounicode"] and not is_base14 and (not decode_legacy_fonts or not finfo["legacy_enc"]):
            has_unrecognized_no_tounicode = True
            break

    for kind, _, payload in elements:
        if kind == "table":
            rows_cells, col_widths, d_cnt, v_cnt, fams, leg = _extract_styled_table(
                payload,
                all_page_spans,
                font_lookup,
                decode_legacy=decode_legacy_fonts,
                clean_ocr_artifacts=clean_ocr_artifacts,
            )
            doubled_total += d_cnt
            visual_total += v_cnt
            families_used.update(fams)
            legacy_fonts_used.update(leg)
            if not rows_cells:
                continue
            tb = _clamp_bbox(list(payload.bbox), width_pt, height_pt)
            reg_counter += 1
            src: MarkingSource = "legacy_decoded" if leg else "unicode_text"
            plain_rows = [
                [
                    " ".join("".join(r["text"] for r in ln).strip() for ln in cell_lines).strip()
                    for cell_lines in row
                ]
                for row in rows_cells
            ]
            table_text = "\n".join(" | ".join(c for c in row if c) for row in plain_rows if any(row))
            regions_out.append(
                MarkingBox(
                    id=f"p{page_num}_r{reg_counter}",
                    kind="table",
                    text=unicodedata.normalize("NFC", table_text),
                    bbox=tb,
                    confidence=0.98,
                    source=src,
                    rows=plain_rows,
                )
            )
            tables_rich_out.append(
                {
                    "bbox": tb,
                    "rows_cells": rows_cells,
                    "col_widths": col_widths,
                }
            )
            # Emit line/word markings for each table row
            nrows = max(1, len(plain_rows))
            row_h = max(8.0, (tb[3] - tb[1]) / nrows)
            for ri, row in enumerate(plain_rows):
                row_txt = "  ".join(c for c in row if c).strip()
                if not row_txt:
                    continue
                ry0 = tb[1] + ri * row_h
                ry1 = min(tb[3], ry0 + row_h)
                lb = _clamp_bbox([tb[0], ry0, tb[2], ry1], width_pt, height_pt)
                line_counter += 1
                col_segs = []
                ncols = max(1, len(row))
                col_w = (tb[2] - tb[0]) / ncols
                for ci, c_txt in enumerate(row):
                    if c_txt.strip():
                        col_segs.append({"x0": round(tb[0] + ci * col_w, 2), "text": c_txt.strip()})
                lines_out.append(
                    MarkingBox(
                        id=f"p{page_num}_l{line_counter}",
                        kind="line",
                        text=unicodedata.normalize("NFC", row_txt),
                        bbox=lb,
                        confidence=0.98,
                        source=src,
                        fontName=FONT_NAME,
                        fontSize=9.5,
                        align="left",
                        col_segments=col_segs,
                    )
                )
                w_boxes, c_boxes = _emit_words_and_chars_for_line(
                    page_num=page_num,
                    line_text=row_txt,
                    line_bbox=lb,
                    source=src,
                    font_name=FONT_NAME,
                    font_size=9.5,
                    width_pt=width_pt,
                    height_pt=height_pt,
                    word_counter=word_counter,
                    char_counter=char_counter,
                )
                words_out.extend(w_boxes)
                chars_out.extend(c_boxes)

        elif kind == "text":
            block_spans = [
                sp
                for ln in payload.get("lines", [])
                for sp in ln.get("spans", [])
                if sp.get("text")
            ]
            if not block_spans:
                continue
            vis_lines, d_cnt, v_cnt, fams, leg = _cluster_spans_to_visual_lines(
                block_spans,
                font_lookup,
                decode_legacy=decode_legacy_fonts,
                clean_ocr_artifacts=clean_ocr_artifacts,
            )
            doubled_total += d_cnt
            visual_total += v_cnt
            families_used.update(fams)
            legacy_fonts_used.update(leg)
            if not vis_lines:
                continue

            src = "legacy_decoded" if leg else "unicode_text"
            br = _clamp_bbox(list(payload["bbox"]), width_pt, height_pt)
            reg_counter += 1
            block_line_texts: list[str] = []
            first_align = "left"
            block_font = None
            block_size = 10.5

            # Compute per-line y-bounds from block spans
            for li, ln_obj in enumerate(vis_lines):
                runs = ln_obj["runs"]
                ln_txt = unicodedata.normalize("NFC", "".join(r["text"] for r in runs).strip())
                if not ln_txt:
                    continue
                block_line_texts.append(ln_txt)
                max_sz = max((float(r.get("size_pt", 10.5)) for r in runs), default=10.5)
                primary_font = next((r.get("font_name") for r in runs if r.get("text", "").strip()), FONT_NAME)
                if li == 0:
                    block_font = primary_font
                    block_size = max_sz

                ly1 = min(height_pt, float(ln_obj["y_base"]) + max(2.0, max_sz * 0.25))
                ly0 = max(0.0, ly1 - max(8.0, max_sz * 1.15))
                lb = _clamp_bbox([ln_obj["x0"], ly0, ln_obj["x1"], ly1], width_pt, height_pt)
                align_str = _align_enum_to_str(
                    _infer_line_alignment(ln_obj["x0"], ln_obj["x1"], width_pt, lm, rm)
                )
                if li == 0:
                    first_align = align_str
                line_counter += 1
                ln_col_segs = ln_obj.get("col_segments") or [
                    {"x0": round(lb[0], 2), "x1": round(lb[2], 2), "text": ln_txt}
                ]
                lines_out.append(
                    MarkingBox(
                        id=f"p{page_num}_l{line_counter}",
                        kind="line",
                        text=ln_txt,
                        bbox=lb,
                        confidence=0.99,
                        source=src,
                        fontName=primary_font,
                        fontSize=max_sz,
                        align=align_str,
                        runs=runs,
                        col_segments=ln_col_segs,
                    )
                )
                band_chars = [
                    ch
                    for ch in rawdict_chars
                    if ch.get("bbox") and ch["bbox"][1] >= ly0 - 4.0 and ch["bbox"][3] <= ly1 + 4.0
                ]
                if len(ln_col_segs) >= 2:
                    for seg_item in ln_col_segs:
                        seg_box = _clamp_bbox(
                            [seg_item["x0"], ly0, seg_item.get("x1", lb[2]), ly1],
                            width_pt,
                            height_pt,
                        )
                        seg_chars = [
                            ch
                            for ch in band_chars
                            if ch["bbox"][0] >= seg_box[0] - 6.0 and ch["bbox"][2] <= seg_box[2] + 6.0
                        ]
                        w_b, c_b = _emit_words_and_chars_for_line(
                            page_num=page_num,
                            line_text=seg_item["text"],
                            line_bbox=seg_box,
                            source=src,
                            font_name=primary_font,
                            font_size=max_sz,
                            width_pt=width_pt,
                            height_pt=height_pt,
                            word_counter=word_counter,
                            char_counter=char_counter,
                            rawdict_chars=seg_chars,
                        )
                        words_out.extend(w_b)
                        chars_out.extend(c_b)
                else:
                    w_boxes, c_boxes = _emit_words_and_chars_for_line(
                        page_num=page_num,
                        line_text=ln_txt,
                        line_bbox=lb,
                        source=src,
                        font_name=primary_font,
                        font_size=max_sz,
                        width_pt=width_pt,
                        height_pt=height_pt,
                        word_counter=word_counter,
                        char_counter=char_counter,
                        rawdict_chars=band_chars,
                    )
                    words_out.extend(w_boxes)
                    chars_out.extend(c_boxes)

            if block_line_texts:
                regions_out.append(
                    MarkingBox(
                        id=f"p{page_num}_r{reg_counter}",
                        kind="region",
                        text="\n".join(block_line_texts),
                        bbox=br,
                        confidence=0.99,
                        source=src,
                        fontName=block_font,
                        fontSize=block_size,
                        align=first_align,
                    )
                )

        elif kind == "image":
            try:
                bb = _clamp_bbox(list(payload["bbox"]), width_pt, height_pt)
                images_out.append({"bbox": bb, "image": payload["image"]})
            except Exception:
                pass

    plain_text = unicodedata.normalize("NFC", "\n".join(l.text for l in lines_out))
    return {
        "width_pt": width_pt,
        "height_pt": height_pt,
        "lm": lm,
        "rm": rm,
        "tm": tm,
        "bm": bm,
        "raw_spans_count": len(all_page_spans),
        "has_unrecognized_no_tounicode": has_unrecognized_no_tounicode,
        "regions": regions_out,
        "lines": lines_out,
        "words": words_out,
        "characters": chars_out,
        "images": images_out,
        "tables_rich": tables_rich_out,
        "plain_text": plain_text,
        "doubled_cleaned": doubled_total,
        "visual_warnings": visual_total,
        "families_used": families_used,
        "legacy_fonts_used": legacy_fonts_used,
    }


def _visual_dict_to_markings(
    vis: dict[str, Any],
    *,
    page_num: int,
) -> tuple[list[MarkingBox], list[MarkingBox], list[MarkingBox], list[MarkingBox], float, float, float, float]:
    w_pt = float(vis["width_pt"])
    h_pt = float(vis["height_pt"])

    regions: list[MarkingBox] = []
    for r in vis.get("regions", []):
        regions.append(
            MarkingBox(
                id=str(r["id"]),
                kind="table" if r.get("kind") == "table" else "region",
                text=unicodedata.normalize("NFC", str(r.get("text", ""))),
                bbox=_clamp_bbox(r["bbox"], w_pt, h_pt),
                confidence=float(r.get("confidence", 0.9)),
                source="visual_ocr",
                fontName=FONT_NAME,
                align=r.get("align", "left"),
                rows=r.get("rows"),
            )
        )

    lines: list[MarkingBox] = []
    for l in vis.get("lines", []):
        f_sz = float(l.get("fontSize") or max(8.0, min(36.0, (l["bbox"][3] - l["bbox"][1]) * 0.78)))
        lines.append(
            MarkingBox(
                id=str(l["id"]),
                kind="line",
                text=unicodedata.normalize("NFC", str(l.get("text", ""))),
                bbox=_clamp_bbox(l["bbox"], w_pt, h_pt),
                confidence=float(l.get("confidence", 0.9)),
                source="visual_ocr",
                fontName=FONT_NAME,
                fontSize=f_sz,
                align=l.get("align", "left"),
                col_segments=l.get("col_segments"),
                runs=[
                    {
                        "text": unicodedata.normalize("NFC", str(l.get("text", ""))),
                        "font_name": FONT_NAME,
                        "size_pt": f_sz,
                        "bold": False,
                        "italic": False,
                        "color": BLACK,
                    }
                ],
            )
        )

    words: list[MarkingBox] = []
    for w in vis.get("words", []):
        words.append(
            MarkingBox(
                id=str(w["id"]),
                kind="word",
                text=unicodedata.normalize("NFC", str(w.get("text", ""))),
                bbox=_clamp_bbox(w["bbox"], w_pt, h_pt),
                confidence=float(w.get("confidence", 0.9)),
                source="visual_ocr",
                fontName=FONT_NAME,
            )
        )

    chars: list[MarkingBox] = []
    for c in vis.get("characters", []):
        chars.append(
            MarkingBox(
                id=str(c["id"]),
                kind="character",
                text=unicodedata.normalize("NFC", str(c.get("text", ""))),
                bbox=_clamp_bbox(c["bbox"], w_pt, h_pt),
                confidence=float(c.get("confidence", 0.9)),
                source="visual_ocr",
                category=c.get("category"),
                fontName=FONT_NAME,
            )
        )

    if lines:
        lm = max(24.0, min(96.0, min(l.bbox[0] for l in lines)))
        rm = max(24.0, min(96.0, w_pt - max(l.bbox[2] for l in lines)))
        tm = max(24.0, min(96.0, min(l.bbox[1] for l in lines)))
        bm = max(24.0, min(96.0, h_pt - max(l.bbox[3] for l in lines)))
    else:
        lm = rm = tm = bm = 48.0

    return regions, lines, words, chars, lm, rm, tm, bm


def analyze_tamil_pdf(
    pdf_bytes: bytes,
    *,
    filename: str = "document.pdf",
    password: Optional[str] = None,
    page_range: Optional[str] = None,
    analysis_mode: str = "auto",
    decode_legacy_fonts: bool = True,
    clean_ocr_artifacts: bool = True,
    word_boxes_json: Any = None,
    include_page_images: bool = False,
    preview_dpi: int = 150,
    ocr_dpi: int = 200,
) -> TamilDocumentAnalysis:
    """
    Analyze a Tamil PDF (embedded Unicode, legacy 8-bit fonts, scanned visual images,
    or hybrid pages) into the unified `TamilDocumentAnalysis` IR.
    """
    if not pdf_bytes:
        raise TamilConversionError(400, "EMPTY_FILE", f"'{filename}' is empty.")
    if PDF_MAGIC not in pdf_bytes[:1024]:
        raise TamilConversionError(
            415,
            "INVALID_PDF_SIGNATURE",
            "Unsupported or invalid PDF file (missing %PDF- header).",
        )

    eff_mode = (analysis_mode or "auto").strip().lower()
    if eff_mode not in ("auto", "text", "visual"):
        raise TamilConversionError(
            400,
            "INVALID_REQUEST_PARAMS",
            f"Unsupported analysis_mode '{analysis_mode}'. Use 'auto', 'text', or 'visual'.",
        )

    if int(ocr_dpi) < 72 or int(ocr_dpi) > 300:
        raise TamilConversionError(
            400,
            "INVALID_REQUEST_PARAMS",
            f"dpi must be between 72 and 300 (got {ocr_dpi}).",
        )
    if int(preview_dpi) < 72 or int(preview_dpi) > 300:
        raise TamilConversionError(
            400,
            "INVALID_REQUEST_PARAMS",
            f"preview_dpi must be between 72 and 300 (got {preview_dpi}).",
        )

    try:
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except Exception:
        raise TamilConversionError(
            422,
            "CORRUPT_PDF",
            "Could not open PDF file. It may be corrupted or not a valid PDF.",
        )

    try:
        if doc.needs_pass:
            if not password:
                raise TamilConversionError(
                    401,
                    "PASSWORD_REQUIRED",
                    "PASSWORD_REQUIRED",
                    headers={"X-PDF-Encrypted": "true"},
                )
            if not doc.authenticate(password):
                raise TamilConversionError(
                    401,
                    "PASSWORD_INCORRECT",
                    "PASSWORD_INCORRECT",
                    headers={"X-PDF-Encrypted": "true"},
                )

        max_pages = _get_max_pages()
        if doc.page_count > max_pages:
            raise TamilConversionError(
                400,
                "PAGE_LIMIT_EXCEEDED",
                f"Document exceeds maximum allowed page count ({max_pages}).",
            )

        page_indices = _parse_page_range_indices(page_range, doc.page_count)
        if clean_ocr_artifacts and eff_mode != "visual":
            _repair_tamil_type0_cmaps(doc, page_indices)
            doc = pymupdf.open(stream=doc.tobytes(), filetype="pdf")

        word_boxes_map = _parse_word_boxes_payload(word_boxes_json)
        inspection = _inspect_pdf_tamil_state(doc, pdf_bytes, page_indices)
        assessment = inspection["assessment"]

        analyzed_pages: list[AnalyzedPage] = []
        doubled_total = 0
        visual_warnings_total = 0
        legacy_fonts_all: set[str] = set()
        families_all: set[str] = set()
        page_modes: set[str] = set()

        eff_preview_dpi = min(int(preview_dpi), 110) if len(page_indices) > 10 else int(preview_dpi)
        max_preview_pages = 20

        for pos, idx in enumerate(page_indices):
            page = doc[idx]
            page_num = idx + 1
            width_pt = float(page.rect.width)
            height_pt = float(page.rect.height)

            page_img_png: Optional[bytes] = None
            if include_page_images and pos < max_preview_pages:
                pix = page.get_pixmap(dpi=eff_preview_dpi, alpha=False)
                page_img_png = pix.tobytes("png")

            wb_entry = word_boxes_map.get(str(page_num))
            text_info: Optional[dict[str, Any]] = None
            if eff_mode != "visual":
                text_info = _extract_text_page_markings(
                    doc,
                    page,
                    page_num=page_num,
                    decode_legacy_fonts=decode_legacy_fonts,
                    clean_ocr_artifacts=clean_ocr_artifacts,
                )

            # Check explicit client word_boxes_json when text layer is absent/non-Tamil
            has_text_tamil = bool(text_info and TAMIL_CODEPOINT_RE.search(text_info["plain_text"]))
            if wb_entry and wb_entry.get("words") and eff_mode != "visual" and not has_text_tamil:
                wb_lines_txt = _reconstruct_lines_from_word_boxes(wb_entry)
                regions_wb: list[MarkingBox] = []
                lines_wb: list[MarkingBox] = []
                words_wb: list[MarkingBox] = []
                chars_wb: list[MarkingBox] = []
                wc, cc = [0], [0]
                for li, ln_raw in enumerate(wb_lines_txt, start=1):
                    norm_ln, d_cnt, v_cnt = normalize_tamil_text(ln_raw, clean_ocr_artifacts=clean_ocr_artifacts)
                    doubled_total += d_cnt
                    visual_warnings_total += v_cnt
                    if not norm_ln.strip():
                        continue
                    lb = _clamp_bbox([48.0, 48.0 + (li - 1) * 20.0, width_pt - 48.0, 66.0 + (li - 1) * 20.0], width_pt, height_pt)
                    lines_wb.append(
                        MarkingBox(
                            id=f"p{page_num}_l{li}",
                            kind="line",
                            text=norm_ln,
                            bbox=lb,
                            confidence=0.95,
                            source="word_boxes",
                            fontName=FONT_NAME,
                            fontSize=11.0,
                            align="left",
                            runs=[{"text": norm_ln, "font_name": FONT_NAME, "size_pt": 11.0, "bold": False, "italic": False, "color": BLACK}],
                        )
                    )
                    w_b, c_b = _emit_words_and_chars_for_line(
                        page_num=page_num,
                        line_text=norm_ln,
                        line_bbox=lb,
                        source="word_boxes",
                        font_name=FONT_NAME,
                        font_size=11.0,
                        width_pt=width_pt,
                        height_pt=height_pt,
                        word_counter=wc,
                        char_counter=cc,
                    )
                    words_wb.extend(w_b)
                    chars_wb.extend(c_b)
                if lines_wb:
                    regions_wb.append(
                        MarkingBox(
                            id=f"p{page_num}_r1",
                            kind="region",
                            text="\n".join(l.text for l in lines_wb),
                            bbox=_clamp_bbox([48.0, 48.0, width_pt - 48.0, lines_wb[-1].bbox[3]], width_pt, height_pt),
                            confidence=0.95,
                            source="word_boxes",
                            fontName=FONT_NAME,
                            align="left",
                        )
                    )
                page_modes.add("word_boxes")
                analyzed_pages.append(
                    AnalyzedPage(
                        page_num=page_num,
                        width_pt=width_pt,
                        height_pt=height_pt,
                        mode_used="word_boxes",
                        regions=regions_wb,
                        lines=lines_wb,
                        words=words_wb,
                        characters=chars_wb,
                        plain_text=unicodedata.normalize("NFC", "\n".join(l.text for l in lines_wb)),
                        page_image_png=page_img_png,
                    )
                )
                continue

            # Determine whether visual OCR should run on this page (including hybrid trigger)
            run_visual = eff_mode == "visual"
            is_hybrid_candidate = False
            if eff_mode == "auto" and text_info is not None:
                raw_txt = text_info["plain_text"]
                stripped_len = len(re.sub(r"\s+", "", raw_txt))
                has_meaningful = stripped_len > 0
                has_garbled_pua = bool(_PUA_OR_REPL_RE.search(raw_txt))
                has_images_or_drawings = bool(page.get_images(full=True)) or len(page.get_drawings()) >= 8

                if not has_meaningful:
                    run_visual = True
                elif text_info["has_unrecognized_no_tounicode"] and (not has_text_tamil or has_garbled_pua):
                    run_visual = True
                elif not has_text_tamil and stripped_len <= 40 and has_images_or_drawings:
                    run_visual = True
                    is_hybrid_candidate = True

            if run_visual:
                vis_res = analyze_page_visual(page, page_num=page_num, dpi=int(ocr_dpi))
                v_regs, v_lines, v_words, v_chars, v_lm, v_rm, v_tm, v_bm = _visual_dict_to_markings(
                    vis_res, page_num=page_num
                )

                # Hybrid merge: preserve crisp digital text spans (e.g. English header/page#)
                # on their bboxes and merge non-overlapping visual OCR Tamil lines/regions.
                if (
                    is_hybrid_candidate
                    and text_info is not None
                    and text_info["lines"]
                    and not vis_res.get("is_blank")
                    and len(v_chars) > 0
                ):
                    kept_text_lines = list(text_info["lines"])
                    kept_v_lines = [
                        vl
                        for vl in v_lines
                        if all(_bbox_iou(vl.bbox, tl.bbox) < 0.35 for tl in kept_text_lines)
                    ]
                    if kept_v_lines:
                        merged_lines = sorted(
                            kept_text_lines + kept_v_lines,
                            key=lambda l: (round(l.bbox[1], 1), l.bbox[0]),
                        )
                        kept_v_regs = [
                            vr
                            for vr in v_regs
                            if all(_bbox_iou(vr.bbox, tl.bbox) < 0.35 for tl in kept_text_lines)
                        ]
                        merged_regs = sorted(
                            list(text_info["regions"]) + kept_v_regs,
                            key=lambda r: (round(r.bbox[1], 1), r.bbox[0]),
                        )
                        kept_v_words = [
                            vw
                            for vw in v_words
                            if all(_bbox_iou(vw.bbox, tl.bbox) < 0.35 for tl in kept_text_lines)
                        ]
                        merged_words = sorted(
                            list(text_info["words"]) + kept_v_words,
                            key=lambda w: (round(w.bbox[1], 1), w.bbox[0]),
                        )
                        kept_v_chars = [
                            vc
                            for vc in v_chars
                            if all(_bbox_iou(vc.bbox, tl.bbox) < 0.35 for tl in kept_text_lines)
                        ]
                        merged_chars = sorted(
                            list(text_info["characters"]) + kept_v_chars,
                            key=lambda c: (round(c.bbox[1], 1), c.bbox[0]),
                        )
                        page_modes.add("hybrid")
                        analyzed_pages.append(
                            AnalyzedPage(
                                page_num=page_num,
                                width_pt=width_pt,
                                height_pt=height_pt,
                                mode_used="hybrid",
                                regions=merged_regs,
                                lines=merged_lines,
                                words=merged_words,
                                characters=merged_chars,
                                plain_text=unicodedata.normalize("NFC", "\n".join(l.text for l in merged_lines)),
                                page_image_png=page_img_png,
                                left_margin_pt=min(v_lm, text_info["lm"]),
                                right_margin_pt=min(v_rm, text_info["rm"]),
                                top_margin_pt=min(v_tm, text_info["tm"]),
                                bottom_margin_pt=min(v_bm, text_info["bm"]),
                            )
                        )
                        continue

                # If visual OCR found content (or mode=="visual")
                if not vis_res.get("is_blank") and len(v_chars) > 0:
                    page_modes.add("visual_ocr")
                    families_all.add(FONT_NAME)
                    analyzed_pages.append(
                        AnalyzedPage(
                            page_num=page_num,
                            width_pt=width_pt,
                            height_pt=height_pt,
                            mode_used="visual_ocr",
                            regions=v_regs,
                            lines=v_lines,
                            words=v_words,
                            characters=v_chars,
                            plain_text=vis_res["plain_text"],
                            page_image_png=page_img_png,
                            left_margin_pt=v_lm,
                            right_margin_pt=v_rm,
                            top_margin_pt=v_tm,
                            bottom_margin_pt=v_bm,
                        )
                    )
                    continue

                # If visual OCR returned blank AND text_info had sparse non-Tamil text (in auto mode)
                if eff_mode == "auto" and text_info is not None and text_info["lines"]:
                    pass  # fall through to text_info branch below
                else:
                    page_modes.add("blank")
                    analyzed_pages.append(
                        AnalyzedPage(
                            page_num=page_num,
                            width_pt=width_pt,
                            height_pt=height_pt,
                            mode_used="blank",
                            page_image_png=page_img_png,
                        )
                    )
                    continue

            assert text_info is not None
            doubled_total += text_info["doubled_cleaned"]
            visual_warnings_total += text_info["visual_warnings"]
            families_all.update(text_info["families_used"])
            legacy_fonts_all.update(text_info["legacy_fonts_used"])

            if not text_info["lines"] and not text_info["images"] and not text_info["tables_rich"]:
                p_mode = "blank"
            elif text_info["legacy_fonts_used"]:
                p_mode = "legacy_decoded"
            else:
                p_mode = "unicode_text"
            page_modes.add(p_mode)

            analyzed_pages.append(
                AnalyzedPage(
                    page_num=page_num,
                    width_pt=width_pt,
                    height_pt=height_pt,
                    mode_used=p_mode,
                    regions=text_info["regions"],
                    lines=text_info["lines"],
                    words=text_info["words"],
                    characters=text_info["characters"],
                    plain_text=text_info["plain_text"],
                    page_image_png=page_img_png,
                    left_margin_pt=text_info["lm"],
                    right_margin_pt=text_info["rm"],
                    top_margin_pt=text_info["tm"],
                    bottom_margin_pt=text_info["bm"],
                    images=text_info["images"],
                    tables_rich=text_info["tables_rich"],
                )
            )

        non_blank_modes = page_modes - {"blank"}
        if not non_blank_modes:
            overall_mode = "blank"
        elif len(non_blank_modes) == 1:
            overall_mode = next(iter(non_blank_modes))
        elif "visual_ocr" in non_blank_modes or "hybrid" in non_blank_modes:
            overall_mode = "hybrid"
        else:
            overall_mode = "legacy_decoded" if "legacy_decoded" in non_blank_modes else "unicode_text"

        converted_text = export_analysis_to_txt_from_pages(analyzed_pages)
        tamil_chars_out = len(TAMIL_CODEPOINT_RE.findall(converted_text))

        stats = {
            "filename": filename,
            "assessment": assessment,
            "mode_used": overall_mode,
            "pages_analyzed": len(analyzed_pages),
            "total_pages": doc.page_count,
            "tamil_char_count": tamil_chars_out,
            "region_count": sum(len(p.regions) for p in analyzed_pages),
            "line_count": sum(len(p.lines) for p in analyzed_pages),
            "word_count": sum(len(p.words) for p in analyzed_pages),
            "character_count": sum(len(p.characters) for p in analyzed_pages),
            "doubled_vowels_cleaned": doubled_total,
            "visual_order_warnings": visual_warnings_total,
            "font_families_preserved": sorted(families_all),
            "legacy_fonts_decoded": sorted(legacy_fonts_all),
        }

        return TamilDocumentAnalysis(
            filename=filename,
            page_count=doc.page_count,
            assessment=assessment,
            mode_used=overall_mode,
            pages=analyzed_pages,
            converted_text=converted_text,
            stats=stats,
        )
    finally:
        doc.close()


def _render_page_txt_preserving_layout(page: AnalyzedPage) -> str:
    """
    Format one `AnalyzedPage` into plain UTF-8 NFC text while preserving:
      - horizontal left indentation (`x0 - left_margin`),
      - shared-line column/table gaps (`>= 2` spaces proportional to x-gaps),
      - vertical paragraph/region spacing (proportional blank lines).
    """
    if not page.lines:
        return ""

    left_ref = min(l.bbox[0] for l in page.lines)
    heights = [max(8.0, l.bbox[3] - l.bbox[1]) for l in page.lines]
    heights.sort()
    med_lh = heights[len(heights) // 2] if heights else 14.0

    # Estimate horizontal character pitch from word boxes
    pitches: list[float] = []
    for w in page.words:
        g_cnt = max(1, len(segment_tamil_graphemes(w.text)))
        pitches.append((w.bbox[2] - w.bbox[0]) / g_cnt)
    pitches.sort()
    char_w = max(4.5, min(14.0, pitches[len(pitches) // 2] if pitches else med_lh * 0.55))

    # Group lines sharing the same visual baseline (multi-column text blocks on same y)
    sorted_lines = sorted(page.lines, key=lambda l: (round(0.5 * (l.bbox[1] + l.bbox[3]), 1), l.bbox[0]))
    visual_rows: list[list[MarkingBox]] = []
    for ln in sorted_lines:
        if not visual_rows:
            visual_rows.append([ln])
            continue
        prev = visual_rows[-1][0]
        prev_cy = 0.5 * (prev.bbox[1] + prev.bbox[3])
        cur_cy = 0.5 * (ln.bbox[1] + ln.bbox[3])
        ov_y = min(prev.bbox[3], ln.bbox[3]) - max(prev.bbox[1], ln.bbox[1])
        min_h = min(prev.bbox[3] - prev.bbox[1], ln.bbox[3] - ln.bbox[1])
        if ov_y >= 0.40 * max(4.0, min_h) or abs(cur_cy - prev_cy) <= 0.42 * med_lh:
            visual_rows[-1].append(ln)
        else:
            visual_rows.append([ln])

    out_lines: list[str] = []
    prev_row_y1: Optional[float] = None

    for row in visual_rows:
        row.sort(key=lambda l: l.bbox[0])
        row_y0 = min(l.bbox[1] for l in row)
        row_y1 = max(l.bbox[3] for l in row)

        if prev_row_y1 is not None:
            vgap = row_y0 - prev_row_y1
            if vgap > med_lh * 0.85:
                n_blanks = max(1, min(3, int(round(vgap / max(10.0, med_lh * 1.35)))))
                out_lines.extend([""] * n_blanks)

        # Flatten any internal col_segments on each line box into (x0, x1, text) segments
        segs: list[tuple[float, float, str]] = []
        for l in row:
            c_segs = l.col_segments or []
            if len(c_segs) >= 2:
                for si, seg in enumerate(c_segs):
                    sx0 = float(seg["x0"])
                    stxt = str(seg["text"]).strip()
                    if not stxt:
                        continue
                    if "x1" in seg and float(seg["x1"]) > sx0:
                        sx1 = float(seg["x1"])
                    else:
                        est_w = len(segment_tamil_graphemes(stxt)) * char_w
                        sx1 = sx0 + est_w
                    if si + 1 < len(c_segs):
                        sx1 = min(sx1, float(c_segs[si + 1]["x0"]) - char_w)
                    segs.append((sx0, max(sx0 + char_w, sx1), stxt))
            else:
                segs.append((l.bbox[0], l.bbox[2], l.text))

        if not segs:
            continue

        row_buf: list[str] = []
        first_x0 = segs[0][0]
        indent_spaces = max(0, min(60, int(round((first_x0 - left_ref) / char_w))))
        if indent_spaces >= 2:
            row_buf.append(" " * indent_spaces)
        row_buf.append(segs[0][2])
        prev_x1 = segs[0][1]

        for sx0, sx1, stxt in segs[1:]:
            hgap = sx0 - prev_x1
            gap_spaces = max(2, min(40, int(round(max(char_w * 2.0, hgap) / char_w))))
            row_buf.append(" " * gap_spaces)
            row_buf.append(stxt)
            prev_x1 = max(prev_x1, sx1)

        out_lines.append("".join(row_buf).rstrip())
        prev_row_y1 = row_y1

    return unicodedata.normalize("NFC", "\n".join(out_lines)).replace("\ufeff", "")


def export_analysis_to_txt_from_pages(pages: list[AnalyzedPage]) -> str:
    rendered_pages = []
    multi = len(pages) > 1
    for p in pages:
        body = _render_page_txt_preserving_layout(p)
        if multi:
            header = f"--- Page {p.page_num} ---"
            rendered_pages.append(f"{header}\n{body}" if body else header)
        else:
            if body:
                rendered_pages.append(body)
    txt = "\n\n".join(rendered_pages)
    return unicodedata.normalize("NFC", txt).replace("\ufeff", "")


def export_analysis_to_txt(analysis: TamilDocumentAnalysis) -> str:
    """Export `TamilDocumentAnalysis` to UTF-8 (no BOM) NFC plain text preserving spatial layout."""
    return export_analysis_to_txt_from_pages(analysis.pages)


def export_analysis_to_docx(
    analysis: TamilDocumentAnalysis,
    *,
    style_preset: str = "preserve_template",
    include_page_borders: bool = False,
) -> bytes:
    """
    Export `TamilDocumentAnalysis` to a Word `.docx` document.
    Applies `preserve_template` geometry uniformly across embedded Unicode,
    legacy-decoded, AND `visual_ocr` / hybrid pages.
    """
    preset = (style_preset or "preserve_template").strip().lower()
    if preset not in ("preserve_template", "book_qa", "clean_document"):
        raise TamilConversionError(
            400,
            "INVALID_STYLE_PRESET",
            f"Unsupported style_preset '{style_preset}'. Use 'preserve_template', 'book_qa', or 'clean_document'.",
        )

    eff_borders = include_page_borders and (preset != "preserve_template")
    builder = BookBuilder(include_page_borders=eff_borders, style_preset=preset)

    for pos, page in enumerate(analysis.pages):
        if preset == "preserve_template":
            builder.configure_page_section(
                pos,
                width_pt=page.width_pt,
                height_pt=page.height_pt,
                left_margin_pt=page.left_margin_pt,
                right_margin_pt=page.right_margin_pt,
                top_margin_pt=page.top_margin_pt,
                bottom_margin_pt=page.bottom_margin_pt,
            )
        else:
            if pos > 0:
                builder.page_break()
            if preset == "book_qa":
                builder.header_line(analysis.filename, f"Page {page.page_num} / {analysis.page_count}")

        if page.mode_used == "blank" or (not page.lines and not page.tables_rich and not page.images):
            builder.notice_banner(
                f"Diagnostic Notice (Page {page.page_num} — {analysis.assessment})",
                "No recognizable text layer or visual Tamil glyphs detected on this page.",
            )
            if page.page_image_png:
                builder.add_image_bytes(
                    page.page_image_png,
                    width_inches=min(6.0, max(2.0, (page.width_pt - 96.0) / 72.0)),
                    caption=f"Page {page.page_num} rendered preview",
                )
            continue

        # Emit elements in vertical reading order (y0, x0): tables, text lines, embedded images
        elements: list[tuple[str, tuple[float, float], Any]] = []
        table_rects: list[list[float]] = []

        # 1. Rich tables from text layer
        for tr in page.tables_rich:
            tb = tr["bbox"]
            table_rects.append(tb)
            elements.append(("rich_table", (round(tb[1], 1), tb[0]), tr))

        # 2. Visual OCR tables (regions with kind=="table" and rows)
        for reg in page.regions:
            if reg.kind == "table" and reg.rows:
                if any(_bbox_iou(reg.bbox, tr_b) > 0.35 for tr_b in table_rects):
                    continue
                table_rects.append(reg.bbox)
                elements.append(("visual_table", (round(reg.bbox[1], 1), reg.bbox[0]), reg))

        # 3. Non-table lines
        for ln in page.lines:
            if any(_bbox_iou(ln.bbox, tb) > 0.35 for tb in table_rects):
                continue
            elements.append(("line", (round(ln.bbox[1], 1), ln.bbox[0]), ln))

        # 4. Embedded raster images (for text-mode pages)
        for im in page.images:
            elements.append(("image", (round(im["bbox"][1], 1), im["bbox"][0]), im))

        elements.sort(key=lambda el: el[1])
        printable_max_in = max(2.0, (page.width_pt - page.left_margin_pt - page.right_margin_pt) / 72.0)
        prev_y1 = page.top_margin_pt

        for kind, _, payload in elements:
            if kind == "rich_table":
                builder.add_styled_table(
                    payload["rows_cells"],
                    col_widths_pt=payload.get("col_widths") or None,
                )
                prev_y1 = payload["bbox"][3]
            elif kind == "visual_table":
                builder.add_table(payload.rows, font_name=FONT_NAME)
                prev_y1 = payload.bbox[3]
            elif kind == "image":
                try:
                    bb = payload["bbox"]
                    bw_in = max(0.4, min(printable_max_in, (bb[2] - bb[0]) / 72.0))
                    img_cx = 0.5 * (bb[0] + bb[2])
                    img_align = (
                        WD_ALIGN_PARAGRAPH.CENTER
                        if WD_ALIGN_PARAGRAPH is not None and abs(img_cx - page.width_pt / 2.0) <= 32.0
                        else (WD_ALIGN_PARAGRAPH.LEFT if WD_ALIGN_PARAGRAPH is not None else 0)
                    )
                    builder.add_image_bytes(
                        payload["image"],
                        width_inches=bw_in,
                        align=img_align,
                        max_width_inches=printable_max_in,
                    )
                    prev_y1 = bb[3]
                except Exception:
                    pass
            elif kind == "line":
                ln_box: MarkingBox = payload
                vgap = max(0.0, ln_box.bbox[1] - prev_y1)
                space_before = min(28.0, vgap * 0.65) if vgap > 6.0 else 0.0
                align_val = _ALIGN_MAP.get(ln_box.align or "left", _ALIGN_MAP["left"])
                indent_pt = 0.0
                if (ln_box.align or "left") == "left":
                    raw_ind = ln_box.bbox[0] - page.left_margin_pt
                    if raw_ind > 8.0:
                        indent_pt = raw_ind

                runs = ln_box.runs
                if not runs:
                    est_sz = ln_box.fontSize or max(8.0, min(36.0, (ln_box.bbox[3] - ln_box.bbox[1]) * 0.78))
                    runs = [
                        {
                            "text": ln_box.text,
                            "font_name": ln_box.fontName or FONT_NAME,
                            "size_pt": est_sz,
                            "bold": est_sz >= 14.0,
                            "italic": False,
                            "color": BLACK,
                        }
                    ]
                if preset == "preserve_template":
                    c_segs = ln_box.col_segments or []
                    if len(c_segs) >= 2:
                        from docx.enum.text import WD_TAB_ALIGNMENT
                        from docx.shared import Pt

                        base_run = runs[0] if runs else {}
                        tab_runs: list[dict[str, Any]] = []
                        for si, seg in enumerate(c_segs):
                            stxt = str(seg.get("text") or "").strip()
                            if not stxt:
                                continue
                            tab_runs.append({
                                "text": (("\t" if si > 0 and tab_runs else "") + stxt),
                                "font_name": base_run.get("font_name") or ln_box.fontName or FONT_NAME,
                                "size_pt": float(base_run.get("size_pt") or ln_box.fontSize or 10.5),
                                "bold": bool(base_run.get("bold", False)),
                                "italic": bool(base_run.get("italic", False)),
                                "color": base_run.get("color", BLACK),
                            })
                        p = builder.add_multi_run_paragraph(
                            tab_runs or runs,
                            align=align_val,
                            space_before_pt=space_before,
                            space_after_pt=2.0,
                            left_indent_pt=indent_pt,
                        )
                        for seg in c_segs[1:]:
                            tab_x = max(18.0, float(seg["x0"]) - page.left_margin_pt)
                            p.paragraph_format.tab_stops.add_tab_stop(Pt(tab_x), WD_TAB_ALIGNMENT.LEFT)
                    else:
                        builder.add_multi_run_paragraph(
                            runs,
                            align=align_val,
                            space_before_pt=space_before,
                            space_after_pt=2.0,
                            left_indent_pt=indent_pt,
                        )
                else:
                    # Clean / Book Q&A preset using shared run text
                    max_sz = max((float(r.get("size_pt", 10.5)) for r in runs), default=10.5)
                    if max_sz >= 14.5 and len(ln_box.text) < 120:
                        builder.heading(ln_box.text, level=1)
                    elif max_sz >= 12.2 and len(ln_box.text) < 120:
                        builder.subheading(ln_box.text, indent_cm=0.0)
                    else:
                        builder.add_multi_run_paragraph(
                            runs,
                            align=align_val,
                            space_before_pt=space_before,
                            space_after_pt=3.0,
                            left_indent_pt=indent_pt,
                        )
                prev_y1 = ln_box.bbox[3]

    return builder.to_bytes()


__all__ = [
    "AnalyzedPage",
    "MarkingBox",
    "MarkingKind",
    "MarkingSource",
    "TamilDocumentAnalysis",
    "analyze_tamil_pdf",
    "export_analysis_to_docx",
    "export_analysis_to_txt",
]
