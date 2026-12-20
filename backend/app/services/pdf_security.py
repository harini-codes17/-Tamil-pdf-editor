import re
from typing import Optional
import pymupdf

from ..security import AppError, hex_to_rgb_float
from .pdf_core import open_pdf_checked


def _luhn_valid(digits: str) -> bool:
    if len(digits) < 13 or len(digits) > 19 or not digits.isdigit():
        return False
    total = 0
    alt = False
    for ch in reversed(digits):
        n = int(ch)
        if alt:
            n *= 2
            if n > 9:
                n -= 9
        total += n
        alt = not alt
    return total % 10 == 0


PII_PATTERNS: dict[str, tuple[str, re.Pattern]] = {
    "email": ("Email address", re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b")),
    "phone": ("Phone number", re.compile(r"(?<!\w)(?:\+?\d{1,3}[\s.\-]?)?(?:\(?\d{3}\)?[\s.\-]?)\d{3}[\s.\-]?\d{4}(?!\w)")),
    "ssn": ("SSN / National ID", re.compile(r"\b\d{3}-\d{2}-\d{4}\b")),
    "credit_card": ("Credit card", re.compile(r"\b(?:\d[ \-]?){13,19}\b")),
    "iban": ("IBAN", re.compile(r"\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b")),
    "ip": ("IP address", re.compile(r"\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b")),
    "dob": (
        "Date of birth",
        re.compile(
            r"\b(?:0?[1-9]|1[0-2])[\/\-](?:0?[1-9]|[12]\d|3[01])[\/\-](?:19|20)\d{2}\b|\b(?:19|20)\d{2}[\/\-](?:0?[1-9]|1[0-2])[\/\-](?:0?[1-9]|[12]\d|3[01])\b"
        ),
    ),
    "zip": ("ZIP / Postal code", re.compile(r"\b\d{5}(?:-\d{4})?\b")),
}


def protect_pdf(
    pdf_bytes: bytes,
    user_password: str,
    owner_password: Optional[str] = None,
    allow_print: bool = True,
    allow_copy: bool = False,
    allow_modify: bool = False,
    allow_annotate: bool = False,
    password: Optional[str] = None,
) -> bytes:
    if not user_password and not owner_password:
        raise AppError(400, "PASSWORD_REQUIRED", "Please provide at least a user or owner password.")
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        perm = 0
        if allow_print:
            perm |= pymupdf.PDF_PERM_PRINT | pymupdf.PDF_PERM_PRINT_HQ
        if allow_copy:
            perm |= pymupdf.PDF_PERM_COPY
        if allow_modify:
            perm |= pymupdf.PDF_PERM_MODIFY
        if allow_annotate:
            perm |= pymupdf.PDF_PERM_ANNOTATE
        return doc.tobytes(
            encryption=pymupdf.PDF_ENCRYPT_AES_256,
            user_pw=user_password or "",
            owner_pw=owner_password or user_password,
            permissions=perm,
            garbage=3,
            deflate=True,
        )
    finally:
        doc.close()


def unlock_pdf(pdf_bytes: bytes, password: str) -> bytes:
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        return doc.tobytes(
            encryption=pymupdf.PDF_ENCRYPT_NONE,
            garbage=3,
            deflate=True,
        )
    finally:
        doc.close()


def scan_for_redaction(
    pdf_bytes: bytes,
    categories: list[str],
    keywords: Optional[list[str]] = None,
    password: Optional[str] = None,
) -> dict:
    doc = open_pdf_checked(pdf_bytes, password)
    matches = []
    ocr_pages_missing_text = []
    try:
        selected = [c.lower() for c in (categories or []) if c.lower() in PII_PATTERNS]
        kw_list = [k.strip() for k in (keywords or []) if k and k.strip()]

        for idx in range(doc.page_count):
            page = doc[idx]
            full_text = page.get_text("text") or ""
            if not full_text.strip() and len(page.get_images(full=False)) > 0:
                ocr_pages_missing_text.append(idx + 1)
                continue

            seen_keys = set()
            for cat in selected:
                label, pat = PII_PATTERNS[cat]
                for m in pat.finditer(full_text):
                    val = m.group(0).strip()
                    if cat == "credit_card":
                        digits = re.sub(r"\D", "", val)
                        if not _luhn_valid(digits):
                            continue
                    rects = page.search_for(val)
                    for r in rects:
                        key = (idx + 1, cat, round(r.x0, 1), round(r.y0, 1), round(r.x1, 1), round(r.y1, 1))
                        if key in seen_keys:
                            continue
                        seen_keys.add(key)
                        matches.append({
                            "id": f"r_{idx+1}_{len(matches)}",
                            "page": idx + 1,
                            "category": cat,
                            "category_label": label,
                            "text": val,
                            "rect": [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)],
                            "selected": True,
                        })

            for kw in kw_list:
                rects = page.search_for(kw)
                for r in rects:
                    exact = page.get_textbox(r).strip() or kw
                    key = (idx + 1, "keyword", round(r.x0, 1), round(r.y0, 1), round(r.x1, 1), round(r.y1, 1))
                    if key in seen_keys:
                        continue
                    seen_keys.add(key)
                    matches.append({
                        "id": f"r_{idx+1}_{len(matches)}",
                        "page": idx + 1,
                        "category": "keyword",
                        "category_label": f"Keyword: {kw}",
                        "text": exact,
                        "rect": [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)],
                        "selected": True,
                    })

        return {
            "total_matches": len(matches),
            "matches": matches,
            "image_only_pages": ocr_pages_missing_text,
            "warning": (
                f"{len(ocr_pages_missing_text)} scanned image-only page(s) have no text layer and cannot be auto-scanned until OCR is run."
                if ocr_pages_missing_text
                else None
            ),
        }
    finally:
        doc.close()


def apply_redactions(
    pdf_bytes: bytes,
    items: list[dict],
    fill_color: str = "#000000",
    overlay_text: str = "",
    scrub_metadata: bool = True,
    password: Optional[str] = None,
) -> tuple[bytes, dict]:
    fill_rgb = hex_to_rgb_float(fill_color, (0.0, 0.0, 0.0))
    lum = 0.299 * fill_rgb[0] + 0.587 * fill_rgb[1] + 0.114 * fill_rgb[2]
    text_rgb = (1.0, 1.0, 1.0) if lum < 0.5 else (0.0, 0.0, 0.0)

    doc = open_pdf_checked(pdf_bytes, password)
    applied = 0
    pages_touched = set()
    try:
        for it in items:
            if not isinstance(it, dict):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Each redaction item must be an object.")
            raw_p = it.get("page", 1)
            if isinstance(raw_p, bool):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Redaction item page must be an integer.")
            try:
                p_num = int(raw_p)
            except (TypeError, ValueError):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Redaction item page must be an integer.")
            rv = it.get("rect")
            if p_num < 1 or p_num > doc.page_count or not isinstance(rv, list) or len(rv) != 4:
                continue
            try:
                coords = [float(v) for v in rv]
            except (TypeError, ValueError):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Redaction rect must contain 4 numeric coordinates.")
            page = doc[p_num - 1]
            r = pymupdf.Rect(*coords)
            lbl = it.get("overlay_text") if it.get("overlay_text") is not None else overlay_text
            page.add_redact_annot(
                r,
                text=(lbl or None),
                fontsize=max(6.0, min(14.0, r.height * 0.65)),
                fill=fill_rgb,
                text_color=text_rgb,
                cross_out=False,
            )
            applied += 1
            pages_touched.add(p_num)

        for p_num in pages_touched:
            doc[p_num - 1].apply_redactions(
                images=pymupdf.PDF_REDACT_IMAGE_REMOVE,
                graphics=pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_TOUCHED,
            )

        if scrub_metadata:
            doc.set_metadata({})
            try:
                doc.del_xml_metadata()
            except Exception:
                pass
        out_bytes = doc.tobytes(garbage=4, deflate=True, clean=True)
        return out_bytes, {
            "redactions_applied": applied,
            "pages_affected": sorted(pages_touched),
            "metadata_scrubbed": scrub_metadata,
        }
    finally:
        doc.close()
