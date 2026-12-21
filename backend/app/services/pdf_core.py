from typing import Optional
import pymupdf
from ..config import MAX_PAGES
from ..security import AppError
from .tamil_legacy_encoding import (
    decode_legacy_tamil,
    detect_legacy_encoding,
    reorder_visual_tamil_and_normalize,
)
from .tamil_pdf_fonts import clean_font_family, is_font_tamil_capable


def open_pdf_checked(pdf_bytes: bytes, password: Optional[str] = None) -> pymupdf.Document:
    try:
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except Exception:
        raise AppError(
            422,
            "CORRUPT_PDF",
            "Could not open PDF file. It may be corrupted or not a valid PDF.",
        )
    if doc.needs_pass:
        if not password:
            doc.close()
            raise AppError(
                401,
                "PASSWORD_REQUIRED",
                "PASSWORD_REQUIRED",
                headers={"X-PDF-Encrypted": "true"},
            )
        if not doc.authenticate(password):
            doc.close()
            raise AppError(
                401,
                "PASSWORD_INCORRECT",
                "PASSWORD_INCORRECT",
                headers={"X-PDF-Encrypted": "true"},
            )
    if doc.page_count < 1:
        doc.close()
        raise AppError(422, "CORRUPT_PDF", "PDF contains no readable pages.")
    if doc.page_count > MAX_PAGES:
        doc.close()
        raise AppError(
            400,
            "PAGE_LIMIT_EXCEEDED",
            f"Document exceeds maximum allowed page count ({MAX_PAGES}).",
        )
    return doc


def extract_toc_tree(doc: pymupdf.Document) -> list[dict]:
    toc = doc.get_toc(simple=True) or []
    return [
        {"level": int(item[0]), "title": str(item[1]), "page": int(item[2])}
        for item in toc
    ]


def _inspect_page_fonts(doc: pymupdf.Document, page: pymupdf.Page) -> list[dict]:
    fonts_out: list[dict] = []
    seen_xrefs: set[int] = set()
    try:
        raw_fonts = page.get_fonts(full=True) or []
    except Exception:
        raw_fonts = []
    for f in raw_fonts:
        xref = int(f[0] or 0)
        ext = str(f[1] or "")
        raw_basefont = str(f[3] or f[4] or "").strip()
        res_name = str(f[4] or "").strip()
        if xref and xref in seen_xrefs:
            continue
        if xref:
            seen_xrefs.add(xref)
        clean_bf = raw_basefont.split("+", 1)[1] if "+" in raw_basefont else raw_basefont
        family, _, _ = clean_font_family(clean_bf)
        legacy_enc = detect_legacy_encoding(clean_bf)
        has_tu = False
        embedded = bool(ext)
        if xref > 0:
            try:
                has_tu = doc.xref_get_key(xref, "ToUnicode")[0] != "null"
            except Exception:
                has_tu = False
        is_legacy = legacy_enc is not None and not has_tu
        tamil_cap = False if is_legacy else is_font_tamil_capable(doc, xref, clean_bf)
        fonts_out.append({
            "xref": xref,
            "name": res_name,
            "basefont": clean_bf,
            "family": family,
            "ext": ext,
            "embedded": embedded,
            "has_tounicode": has_tu,
            "is_tamil_capable": tamil_cap,
            "is_legacy_tamil": is_legacy,
            "encoding_type": legacy_enc if is_legacy else "unicode",
        })
    return fonts_out


def extract_page_details(doc: pymupdf.Document, include_text_blocks: bool = False) -> list[dict]:
    pages = []
    for idx in range(doc.page_count):
        page = doc[idx]
        rect = page.rect
        page_fonts = _inspect_page_fonts(doc, page)
        info = {
            "index": idx,
            "page_num": idx + 1,
            "width": round(rect.width, 2),
            "height": round(rect.height, 2),
            "rotation": page.rotation,
            "has_text": bool(page.get_text("text").strip()),
            "image_count": len(page.get_images(full=False)),
            "fonts": page_fonts,
        }
        if include_text_blocks:
            font_by_key: dict[str, dict] = {}
            for pf in page_fonts:
                for k in (pf["basefont"], pf["name"], pf["family"]):
                    if k:
                        font_by_key.setdefault(k.lower(), pf)

            blocks = []
            try:
                td = page.get_text("dict")
                block_idx = 0
                for b in td.get("blocks", []):
                    if b.get("type") != 0:
                        continue

                    # Collect all raw spans with baseline y and x0 for visual line clustering
                    raw_spans: list[dict] = []
                    for ln in b.get("lines", []):
                        for sp in ln.get("spans", []):
                            t = sp.get("text", "")
                            if not t:
                                continue
                            sb = sp.get("bbox", [0, 0, 0, 0])
                            so = sp.get("origin", [sb[0], sb[3]])
                            raw_spans.append({
                                "sp": sp,
                                "text": t,
                                "y_base": float(so[1]) if len(so) >= 2 else float(sb[3]),
                                "x0": float(sb[0]),
                                "size": float(sp.get("size", 11.0)),
                            })
                    if not raw_spans:
                        continue

                    # Cluster into visual lines by baseline y, then sort each line left-to-right
                    raw_spans.sort(key=lambda item: (round(item["y_base"], 1), item["x0"]))
                    vis_lines: list[list[dict]] = []
                    for item in raw_spans:
                        if not vis_lines:
                            vis_lines.append([item])
                            continue
                        prev_y = vis_lines[-1][0]["y_base"]
                        tol = max(2.5, vis_lines[-1][0]["size"] * 0.45)
                        if abs(item["y_base"] - prev_y) <= tol:
                            vis_lines[-1].append(item)
                        else:
                            vis_lines.append([item])

                    lines_text = []
                    decoded_lines_text = []
                    block_spans = []
                    font_name = "Helvetica"
                    font_size = 11.0
                    color_int = 0
                    first_set = False

                    for line_idx, vline in enumerate(vis_lines):
                        vline.sort(key=lambda item: item["x0"])
                        spans_text = []
                        decoded_spans_text = []
                        for span_idx, item in enumerate(vline):
                            sp = item["sp"]
                            t = item["text"]
                            spans_text.append(t)

                            sp_font_raw = str(sp.get("font") or "Helvetica")
                            sp_clean_name = sp_font_raw.split("+", 1)[1] if "+" in sp_font_raw else sp_font_raw
                            sp_fam, name_bold, name_italic = clean_font_family(sp_clean_name)
                            flags = int(sp.get("flags", 0))
                            sp_bold = bool(flags & 16) or name_bold
                            sp_italic = bool(flags & 2) or name_italic
                            sp_size = round(float(sp.get("size", 11.0)), 1)
                            sp_color_int = int(sp.get("color", 0))

                            if not first_set and sp_font_raw:
                                font_name = sp_font_raw
                                font_size = sp_size
                                color_int = sp_color_int
                                first_set = True

                            matched_pf = (
                                font_by_key.get(sp_clean_name.lower())
                                or font_by_key.get(sp_fam.lower())
                            )
                            font_xref = matched_pf["xref"] if matched_pf else None
                            basefont = matched_pf["basefont"] if matched_pf else sp_font_raw
                            enc_type = matched_pf["encoding_type"] if matched_pf else "unicode"
                            if enc_type == "unicode":
                                det_enc = detect_legacy_encoding(sp_clean_name, t)
                                if det_enc and not (matched_pf and matched_pf.get("has_tounicode")):
                                    enc_type = det_enc

                            if enc_type.startswith("legacy_"):
                                dec_t = decode_legacy_tamil(t, enc_type)
                            else:
                                dec_t = reorder_visual_tamil_and_normalize(t)
                            decoded_spans_text.append(dec_t)

                            sb = [round(float(v), 2) for v in sp.get("bbox", [0, 0, 0, 0])]
                            so = [round(float(v), 2) for v in sp.get("origin", [sb[0], sb[3]])]
                            block_spans.append({
                                "span_id": f"p{idx + 1}_b{block_idx}_l{line_idx}_s{span_idx}",
                                "bbox": sb,
                                "origin": so,
                                "text": t,
                                "decoded_text": dec_t,
                                "font": sp_clean_name or sp_font_raw,
                                "basefont": basefont,
                                "font_family": sp_fam,
                                "font_xref": font_xref,
                                "size": sp_size,
                                "color": f"#{sp_color_int:06x}",
                                "bold": sp_bold,
                                "italic": sp_italic,
                                "flags": flags,
                                "line_index": line_idx,
                                "encoding_type": enc_type,
                            })
                        if spans_text:
                            lines_text.append("".join(spans_text))
                            decoded_lines_text.append("".join(decoded_spans_text))

                    full = "\n".join(lines_text).strip()
                    if not full:
                        continue
                    decoded_full = "\n".join(decoded_lines_text).strip()
                    bbox = [round(float(v), 2) for v in b.get("bbox", [0, 0, 0, 0])]
                    color_hex = f"#{color_int:06x}"
                    blocks.append({
                        "bbox": bbox,
                        "text": full,
                        "decoded_text": decoded_full,
                        "font": font_name,
                        "size": font_size,
                        "color": color_hex,
                        "spans": block_spans,
                    })
                    block_idx += 1
            except Exception:
                pass
            info["text_blocks"] = blocks
        pages.append(info)
    return pages


def extract_annotations_and_forms(doc: pymupdf.Document) -> tuple[list[dict], list[dict], list[dict]]:
    annotations = []
    form_fields = []
    links = []
    for idx in range(doc.page_count):
        page = doc[idx]
        try:
            for annot in (page.annots() or []):
                atype = annot.type[1] if annot.type else "Unknown"
                info = annot.info or {}
                r = annot.rect
                colors = annot.colors or {}
                stroke = colors.get("stroke")
                color_hex = None
                if stroke and len(stroke) == 3:
                    color_hex = "#{:02x}{:02x}{:02x}".format(
                        int(stroke[0] * 255), int(stroke[1] * 255), int(stroke[2] * 255)
                    )
                annotations.append({
                    "page": idx + 1,
                    "type": atype,
                    "rect": [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)],
                    "contents": info.get("content", "") or "",
                    "author": info.get("title", "") or "",
                    "color": color_hex,
                })
        except Exception:
            pass
        try:
            for w in (page.widgets() or []):
                r = w.rect
                form_fields.append({
                    "page": idx + 1,
                    "name": w.field_name or "",
                    "type": w.field_type_string or "Text",
                    "value": w.field_value if w.field_value is not None else "",
                    "rect": [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)],
                    "options": list(w.choice_values) if w.choice_values else [],
                    "read_only": bool(w.field_flags & pymupdf.PDF_FIELD_IS_READ_ONLY),
                })
        except Exception:
            pass
        try:
            for lk in page.get_links():
                fr = lk.get("from")
                if not fr:
                    continue
                links.append({
                    "page": idx + 1,
                    "rect": [round(fr.x0, 2), round(fr.y0, 2), round(fr.x1, 2), round(fr.y1, 2)],
                    "kind": "uri" if lk.get("uri") else ("goto" if "page" in lk else "other"),
                    "uri": lk.get("uri"),
                    "target_page": int(lk["page"]) + 1 if "page" in lk and lk["page"] is not None else None,
                })
        except Exception:
            pass
    return annotations, form_fields, links


def inspect_document(
    pdf_bytes: bytes,
    filename: str,
    password: Optional[str] = None,
    include_text_blocks: bool = True,
) -> dict:
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        meta = doc.metadata or {}
        annotations, form_fields, links = extract_annotations_and_forms(doc)
        pages = extract_page_details(doc, include_text_blocks=include_text_blocks)
        bookmarks = extract_toc_tree(doc)
        return {
            "filename": filename,
            "size": len(pdf_bytes),
            "page_count": doc.page_count,
            "encrypted": bool(doc.is_encrypted),
            "metadata": {
                "title": meta.get("title") or "",
                "author": meta.get("author") or "",
                "subject": meta.get("subject") or "",
                "keywords": meta.get("keywords") or "",
                "creator": meta.get("creator") or "",
                "producer": meta.get("producer") or "",
                "creationDate": meta.get("creationDate") or "",
                "modDate": meta.get("modDate") or "",
            },
            "pages": pages,
            "bookmarks": bookmarks,
            "annotations": annotations,
            "form_fields": form_fields,
            "links": links,
            "is_scanned_candidate": all((not p["has_text"] and p["image_count"] > 0) for p in pages) if pages else False,
        }
    finally:
        doc.close()


def render_page_png(
    pdf_bytes: bytes,
    page_num: int,
    dpi: int = 144,
    password: Optional[str] = None,
) -> bytes:
    dpi = max(36, min(300, dpi))
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        if page_num < 1 or page_num > doc.page_count:
            raise AppError(404, "PAGE_OUT_OF_BOUNDS", f"Page {page_num} out of bounds.")
        page = doc[page_num - 1]
        pix = page.get_pixmap(dpi=dpi, alpha=False)
        return pix.tobytes("png")
    finally:
        doc.close()


def search_document(
    pdf_bytes: bytes,
    query: str,
    match_case: bool = False,
    password: Optional[str] = None,
) -> list[dict]:
    if not query or not query.strip():
        return []
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        flags = pymupdf.TEXT_PRESERVE_WHITESPACE
        results = []
        q_cmp = query if match_case else query.lower()
        for idx in range(doc.page_count):
            page = doc[idx]
            rects = page.search_for(query, flags=flags)
            for r in rects:
                snippet = (
                    page.get_textbox(
                        pymupdf.Rect(max(0, r.x0 - 40), max(0, r.y0 - 8), r.x1 + 80, r.y1 + 8)
                    )
                    .replace("\n", " ")
                    .strip()
                )
                if match_case and q_cmp not in snippet:
                    exact = page.get_textbox(r).strip()
                    if query not in exact:
                        continue
                results.append({
                    "id": f"p{idx+1}_{len(results)}",
                    "page": idx + 1,
                    "rect": [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)],
                    "snippet": snippet[:180] or query,
                    "matched_text": page.get_textbox(r).strip() or query,
                })
        return results
    finally:
        doc.close()
