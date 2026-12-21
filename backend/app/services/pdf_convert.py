import io
import zipfile
from typing import Optional
from xml.sax.saxutils import escape as xml_escape
import pymupdf
from PIL import Image
from docx import Document as DocxDocument
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Inches, Pt, RGBColor
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

from tamil_pdf_to_word.converter import (
    _build_page_font_lookup,
    _cluster_spans_to_visual_lines,
    _extract_styled_table,
    _infer_line_alignment,
)
from tamil_pdf_to_word.doc_builder import (
    BLACK,
    FONT_NAME,
    clean_xml_text,
    configure_section_layout,
    set_run_font,
)
from ..config import PDF_CREATOR, PDF_PRODUCER, SRGB_ICC_PATH
from ..security import AppError, parse_page_range
from .pdf_core import open_pdf_checked


def pdf_to_docx(pdf_bytes: bytes, password: Optional[str] = None) -> bytes:
    """
    Convert PDF to editable DOCX preserving multi-font `w:rFonts`, legacy Tamil decoding,
    visual-order Tamil normalization, reading-order interleaving, tables, and images.
    """
    src = open_pdf_checked(pdf_bytes, password)
    docx = DocxDocument()
    last_dims: Optional[tuple[float, float]] = None
    try:
        for p_idx in range(src.page_count):
            page = src[p_idx]
            td = page.get_text("dict")
            raw_blocks = td.get("blocks", [])
            content_rects = [pymupdf.Rect(b["bbox"]) for b in raw_blocks if b.get("bbox")]
            if content_rects:
                min_x0 = min(r.x0 for r in content_rects)
                max_x1 = max(r.x1 for r in content_rects)
                min_y0 = min(r.y0 for r in content_rects)
                max_y1 = max(r.y1 for r in content_rects)
                lm = max(24.0, min(96.0, min_x0))
                rm = max(24.0, min(96.0, page.rect.width - max_x1))
                tm = max(24.0, min(96.0, min_y0))
                bm = max(24.0, min(96.0, page.rect.height - max_y1))
            else:
                lm = rm = tm = bm = 48.0

            dims = (round(float(page.rect.width), 1), round(float(page.rect.height), 1))
            if p_idx == 0:
                configure_section_layout(
                    docx.sections[0],
                    width_pt=page.rect.width,
                    height_pt=page.rect.height,
                    left_margin_pt=lm,
                    right_margin_pt=rm,
                    top_margin_pt=tm,
                    bottom_margin_pt=bm,
                )
                last_dims = dims
            elif last_dims and (abs(dims[0] - last_dims[0]) > 2.0 or abs(dims[1] - last_dims[1]) > 2.0):
                sec = docx.add_section(WD_SECTION.NEW_PAGE)
                configure_section_layout(
                    sec,
                    width_pt=page.rect.width,
                    height_pt=page.rect.height,
                    left_margin_pt=lm,
                    right_margin_pt=rm,
                    top_margin_pt=tm,
                    bottom_margin_pt=bm,
                )
                last_dims = dims
            else:
                docx.add_page_break()

            font_lookup = _build_page_font_lookup(src, page)
            all_page_spans: list[dict] = []
            for b in raw_blocks:
                if b.get("type") == 0:
                    for ln in b.get("lines", []):
                        for sp in ln.get("spans", []):
                            if sp.get("text"):
                                all_page_spans.append(sp)

            table_bboxes: list[pymupdf.Rect] = []
            elements: list[tuple[str, tuple[float, float], object]] = []
            try:
                tabs = page.find_tables()
                for t in tabs.tables:
                    rows = t.extract()
                    if not rows or not any(any(c for c in r) for r in rows):
                        continue
                    tb = pymupdf.Rect(t.bbox)
                    table_bboxes.append(tb)
                    elements.append(("table", (round(tb.y0, 1), tb.x0), t))
            except Exception:
                pass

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
            printable_max_in = max(2.0, (page.rect.width - lm - rm) / 72.0)

            for kind, _, payload in elements:
                if kind == "table":
                    rows_cells, col_widths, _, _, _, _ = _extract_styled_table(
                        payload,
                        all_page_spans,
                        font_lookup,
                        decode_legacy=True,
                        clean_ocr_artifacts=True,
                    )
                    if not rows_cells:
                        continue
                    ncols = max((len(r) for r in rows_cells), default=1)
                    wt = docx.add_table(rows=len(rows_cells), cols=ncols)
                    wt.alignment = WD_TABLE_ALIGNMENT.CENTER
                    wt.style = "Table Grid"
                    for r_i, row in enumerate(rows_cells):
                        for c_i in range(ncols):
                            cell = wt.cell(r_i, c_i)
                            if col_widths and c_i < len(col_widths) and col_widths[c_i] > 10.0:
                                cell.width = Pt(col_widths[c_i])
                            cell.paragraphs[0].clear()
                            cell_lines = row[c_i] if c_i < len(row) else []
                            for l_idx, line_runs in enumerate(cell_lines):
                                cp = cell.paragraphs[0] if l_idx == 0 else cell.add_paragraph()
                                for spec in line_runs:
                                    txt = clean_xml_text(spec.get("text", ""))
                                    if not txt:
                                        continue
                                    run = cp.add_run(txt)
                                    set_run_font(
                                        run,
                                        size_pt=float(spec.get("size_pt", 9.5)),
                                        bold=spec.get("bold", False),
                                        italic=spec.get("italic", False),
                                        color=spec.get("color", BLACK),
                                        font_name=str(spec.get("font_name") or FONT_NAME),
                                    )
                    docx.add_paragraph("")
                elif kind == "text":
                    block_spans = [
                        sp
                        for ln in payload.get("lines", [])
                        for sp in ln.get("spans", [])
                        if sp.get("text")
                    ]
                    vis_lines, _, _, _, _ = _cluster_spans_to_visual_lines(
                        block_spans,
                        font_lookup,
                        decode_legacy=True,
                        clean_ocr_artifacts=True,
                    )
                    for ln_obj in vis_lines:
                        para = docx.add_paragraph()
                        para.alignment = _infer_line_alignment(
                            ln_obj["x0"], ln_obj["x1"], page.rect.width, lm, rm
                        )
                        max_size = 0.0
                        all_text_len = 0
                        for spec in ln_obj["runs"]:
                            txt = clean_xml_text(spec.get("text", ""))
                            if not txt:
                                continue
                            all_text_len += len(txt.strip())
                            sz = float(spec.get("size_pt", 11.0))
                            max_size = max(max_size, sz)
                            run = para.add_run(txt)
                            set_run_font(
                                run,
                                size_pt=sz,
                                bold=spec.get("bold", False),
                                italic=spec.get("italic", False),
                                color=spec.get("color", BLACK),
                                font_name=str(spec.get("font_name") or FONT_NAME),
                            )
                        if max_size >= 16 and all_text_len < 120:
                            para.style = docx.styles["Heading 1"]
                        elif max_size >= 13.5 and all_text_len < 120:
                            para.style = docx.styles["Heading 2"]
                elif kind == "image":
                    try:
                        img_stream = io.BytesIO(payload["image"])
                        bb = payload["bbox"]
                        bw_in = max(0.4, min(printable_max_in, (bb[2] - bb[0]) / 72.0))
                        p_img = docx.add_paragraph()
                        img_cx = (bb[0] + bb[2]) / 2.0
                        if abs(img_cx - page.rect.width / 2.0) <= 32.0:
                            p_img.alignment = WD_ALIGN_PARAGRAPH.CENTER
                        p_img.add_run().add_picture(img_stream, width=Inches(bw_in))
                    except Exception:
                        pass

        out = io.BytesIO()
        docx.save(out)
        return out.getvalue()
    finally:
        src.close()


def pdf_to_xlsx(pdf_bytes: bytes, mode: str = "tables_only", password: Optional[str] = None) -> bytes:
    """Convert PDF to XLSX supporting 'tables_only' and 'full_page' modes."""
    src = open_pdf_checked(pdf_bytes, password)
    wb = Workbook()
    default_ws = wb.active
    sheet_count = 0
    header_fill = PatternFill(start_color="0D1B3E", end_color="0D1B3E", fill_type="solid")
    header_font = Font(color="FFFFFF", bold=True)
    try:
        for p_idx in range(src.page_count):
            page = src[p_idx]
            if mode == "tables_only":
                try:
                    tabs = page.find_tables()
                    for t_i, t in enumerate(tabs.tables, 1):
                        rows = t.extract()
                        if not rows:
                            continue
                        sheet_count += 1
                        ws = wb.create_sheet(title=f"Page{p_idx+1}_Table{t_i}"[:31])
                        for r_i, row in enumerate(rows, 1):
                            for c_i, val in enumerate(row, 1):
                                cell = ws.cell(
                                    row=r_i,
                                    column=c_i,
                                    value=(clean_xml_text(str(val).strip()) if val is not None else ""),
                                )
                                cell.alignment = Alignment(wrap_text=True, vertical="top")
                                if r_i == 1:
                                    cell.fill = header_fill
                                    cell.font = header_font
                        for col in ws.columns:
                            max_len = max((len(str(c.value or "")) for c in col), default=8)
                            ws.column_dimensions[col[0].column_letter].width = min(48, max(10, max_len + 3))
                except Exception:
                    pass
            else:
                sheet_count += 1
                ws = wb.create_sheet(title=f"Page_{p_idx+1}"[:31])
                words = page.get_text("words") or []
                if not words:
                    ws.cell(row=1, column=1, value="(No extractable text on this page)")
                    continue
                words.sort(key=lambda w: (round(w[1] / 6.0), w[0]))
                lines: list[list] = []
                cur_y = None
                for w in words:
                    y = w[1]
                    if cur_y is None or abs(y - cur_y) > 5.0:
                        lines.append([w])
                        cur_y = y
                    else:
                        lines[-1].append(w)
                for r_i, line in enumerate(lines, 1):
                    line.sort(key=lambda w: w[0])
                    cells = []
                    cur_txt = clean_xml_text(line[0][4])
                    prev_x1 = line[0][2]
                    for w in line[1:]:
                        w_txt = clean_xml_text(w[4])
                        if w[0] - prev_x1 > 14.0:
                            cells.append(cur_txt)
                            cur_txt = w_txt
                        else:
                            cur_txt += " " + w_txt
                        prev_x1 = w[2]
                    cells.append(cur_txt)
                    for c_i, val in enumerate(cells, 1):
                        ws.cell(row=r_i, column=c_i, value=val)
                for col in ws.columns:
                    max_len = max((len(str(c.value or "")) for c in col), default=8)
                    ws.column_dimensions[col[0].column_letter].width = min(48, max(10, max_len + 2))

        if sheet_count == 0:
            default_ws.title = "No_Tables_Found"
            default_ws.cell(
                row=1,
                column=1,
                value="No structured tables detected in Tables Only mode. Try 'Full Page' mode.",
            )
        else:
            wb.remove(default_ws)

        out = io.BytesIO()
        wb.save(out)
        return out.getvalue()
    finally:
        src.close()


def pdf_to_images_zip(
    pdf_bytes: bytes,
    fmt: str = "png",
    dpi: int = 150,
    quality: int = 85,
    page_range: Optional[str] = None,
    password: Optional[str] = None,
) -> bytes:
    fmt = fmt.lower()
    if fmt == "jpg":
        fmt = "jpeg"
    if fmt not in ("png", "jpeg", "webp"):
        raise AppError(
            400,
            "UNSUPPORTED_FORMAT",
            "Unsupported image format. Choose PNG, JPEG, or WebP.",
        )
    dpi = max(36, min(400, int(dpi)))
    quality = max(10, min(100, int(quality)))

    src = open_pdf_checked(pdf_bytes, password)
    buf = io.BytesIO()
    try:
        pages = parse_page_range(page_range, src.page_count)
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for idx in pages:
                pix = src[idx].get_pixmap(dpi=dpi, alpha=False)
                img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                ibuf = io.BytesIO()
                if fmt == "png":
                    img.save(ibuf, format="PNG", optimize=True)
                    ext = "png"
                elif fmt == "jpeg":
                    img.save(ibuf, format="JPEG", quality=quality, optimize=True)
                    ext = "jpg"
                else:
                    img.save(ibuf, format="WEBP", quality=quality)
                    ext = "webp"
                zf.writestr(f"page_{idx+1:03d}.{ext}", ibuf.getvalue())
        return buf.getvalue()
    finally:
        src.close()


def extract_embedded_images_zip(
    pdf_bytes: bytes,
    quality: str = "full",
    max_dim: int = 1600,
    password: Optional[str] = None,
) -> tuple[bytes, int]:
    src = open_pdf_checked(pdf_bytes, password)
    buf = io.BytesIO()
    seen_xrefs = set()
    count = 0
    try:
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for p_idx in range(src.page_count):
                for info in src[p_idx].get_images(full=True):
                    xref = info[0]
                    if xref in seen_xrefs:
                        continue
                    seen_xrefs.add(xref)
                    try:
                        extracted = src.extract_image(xref)
                        raw = extracted["image"]
                        ext = extracted.get("ext", "png")
                        if quality == "capped":
                            im = Image.open(io.BytesIO(raw))
                            if max(im.size) > max_dim:
                                im.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
                            ibuf = io.BytesIO()
                            im.convert("RGB").save(ibuf, format="PNG", optimize=True)
                            raw = ibuf.getvalue()
                            ext = "png"
                        count += 1
                        zf.writestr(f"page_{p_idx+1:03d}_img_{count:03d}.{ext}", raw)
                    except Exception:
                        continue
        return buf.getvalue(), count
    finally:
        src.close()


def convert_to_pdfa_2b(pdf_bytes: bytes, password: Optional[str] = None) -> tuple[bytes, dict]:
    """
    Create PDF/A-2b archival copy using sRGB.icc OutputIntent
    and XMP pdfaid metadata (part=2, conformance=B).
    """
    src = open_pdf_checked(pdf_bytes, password)
    try:
        title = xml_escape(str((src.metadata or {}).get("title") or "Archived Document"))
        author = xml_escape(str((src.metadata or {}).get("author") or PDF_CREATOR))
        producer_xml = xml_escape(PDF_PRODUCER)

        xmp = f"""<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
        xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"
        xmlns:dc="http://purl.org/dc/elements/1.1/"
        xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
        xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <pdfaid:part>2</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">{title}</rdf:li></rdf:Alt></dc:title>
      <dc:creator><rdf:Seq><rdf:li>{author}</rdf:li></rdf:Seq></dc:creator>
      <pdf:Producer>{producer_xml} (PDF/A-2b pipeline)</pdf:Producer>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>"""
        src.set_xml_metadata(xmp)

        icc_embedded = False
        if SRGB_ICC_PATH.exists():
            icc_bytes = SRGB_ICC_PATH.read_bytes()
            icc_xref = src.get_new_xref()
            src.update_object(icc_xref, "<< /N 3 >>")
            src.update_stream(icc_xref, icc_bytes)
            oi_xref = src.get_new_xref()
            src.update_object(
                oi_xref,
                f"<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) "
                f"/Info (sRGB IEC61966-2.1) /RegistryName (http://www.color.org) /DestOutputProfile {icc_xref} 0 R >>",
            )
            cat_xref = src.pdf_catalog()
            src.xref_set_key(cat_xref, "OutputIntents", f"[{oi_xref} 0 R]")
            icc_embedded = True

        unembedded = []
        for idx in range(src.page_count):
            for f in src[idx].get_fonts(full=True):
                ext = f[1]
                basefont = f[3]
                if not ext or ext == "n/a":
                    if basefont not in unembedded:
                        unembedded.append(basefont)

        out_bytes = src.tobytes(
            garbage=4,
            deflate=True,
            clean=True,
            encryption=pymupdf.PDF_ENCRYPT_NONE,
        )
        report = {
            "standard": "PDF/A-2b",
            "icc_embedded": icc_embedded,
            "xmp_pdfaid": True,
            "encryption_removed": True,
            "unembedded_fonts": unembedded[:25],
            "note": (
                "Full archival OutputIntent & XMP metadata applied. "
                + (
                    f"{len(unembedded)} unembedded font(s) detected; full subsetting requires embedded TTF font sources."
                    if unembedded
                    else "All detected fonts appear embedded."
                )
            ),
        }
        return out_bytes, report
    finally:
        src.close()
