from typing import Optional
import pymupdf
from ..config import MAX_PAGES
from ..security import AppError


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


def extract_page_details(doc: pymupdf.Document, include_text_blocks: bool = False) -> list[dict]:
    pages = []
    for idx in range(doc.page_count):
        page = doc[idx]
        rect = page.rect
        info = {
            "index": idx,
            "page_num": idx + 1,
            "width": round(rect.width, 2),
            "height": round(rect.height, 2),
            "rotation": page.rotation,
            "has_text": bool(page.get_text("text").strip()),
            "image_count": len(page.get_images(full=False)),
        }
        if include_text_blocks:
            blocks = []
            try:
                td = page.get_text("dict")
                for b in td.get("blocks", []):
                    if b.get("type") != 0:
                        continue
                    lines_text = []
                    font_name = "Helvetica"
                    font_size = 11.0
                    color_int = 0
                    for ln in b.get("lines", []):
                        spans_text = []
                        for sp in ln.get("spans", []):
                            t = sp.get("text", "")
                            if t:
                                spans_text.append(t)
                                if font_name == "Helvetica" and sp.get("font"):
                                    font_name = sp.get("font")
                                    font_size = round(float(sp.get("size", 11.0)), 1)
                                    color_int = int(sp.get("color", 0))
                        if spans_text:
                            lines_text.append("".join(spans_text))
                    full = "\n".join(lines_text).strip()
                    if not full:
                        continue
                    bbox = [round(float(v), 2) for v in b.get("bbox", [0, 0, 0, 0])]
                    color_hex = f"#{color_int:06x}"
                    blocks.append({
                        "bbox": bbox,
                        "text": full,
                        "font": font_name,
                        "size": font_size,
                        "color": color_hex,
                    })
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
