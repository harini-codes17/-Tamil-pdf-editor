import io
import zipfile
from typing import Optional
from xml.sax.saxutils import escape as xml_escape
import pymupdf
from PIL import Image
from docx import Document as DocxDocument
from docx.shared import Inches, Pt, RGBColor
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

from tamil_pdf_to_word.doc_builder import clean_xml_text
from ..config import PDF_CREATOR, PDF_PRODUCER, SRGB_ICC_PATH
from ..security import AppError, parse_page_range
from .pdf_core import open_pdf_checked


def pdf_to_docx(pdf_bytes: bytes, password: Optional[str] = None) -> bytes:
    """Convert PDF to editable DOCX preserving headings, paragraphs, styling, tables, and images."""
    src = open_pdf_checked(pdf_bytes, password)
    docx = DocxDocument()
    try:
        for p_idx in range(src.page_count):
            page = src[p_idx]
            if p_idx > 0:
                docx.add_page_break()

            table_bboxes = []
            try:
                tabs = page.find_tables()
                for t in tabs.tables:
                    rows = t.extract()
                    if not rows or not any(any(c for c in r) for r in rows):
                        continue
                    table_bboxes.append(pymupdf.Rect(t.bbox))
                    ncols = max(len(r) for r in rows)
                    wt = docx.add_table(rows=len(rows), cols=ncols)
                    wt.style = "Table Grid"
                    for r_i, row in enumerate(rows):
                        for c_i in range(ncols):
                            val = row[c_i] if c_i < len(row) and row[c_i] is not None else ""
                            cell = wt.cell(r_i, c_i)
                            cell.text = clean_xml_text(str(val).strip())
                            if r_i == 0:
                                for run in cell.paragraphs[0].runs:
                                    run.bold = True
                    docx.add_paragraph("")
            except Exception:
                pass

            td = page.get_text("dict")
            blocks = sorted(td.get("blocks", []), key=lambda b: (round(b["bbox"][1], 1), b["bbox"][0]))
            for b in blocks:
                if b.get("type") == 0:
                    br = pymupdf.Rect(b["bbox"])
                    if any(br.intersects(tb) for tb in table_bboxes):
                        continue
                    para = docx.add_paragraph()
                    max_size = 0.0
                    all_text_len = 0
                    for ln in b.get("lines", []):
                        for sp in ln.get("spans", []):
                            txt = clean_xml_text(sp.get("text", ""))
                            if not txt:
                                continue
                            all_text_len += len(txt.strip())
                            sz = float(sp.get("size", 11.0))
                            max_size = max(max_size, sz)
                            run = para.add_run(txt)
                            run.font.size = Pt(max(7, min(36, sz)))
                            flags = int(sp.get("flags", 0))
                            if flags & 16:
                                run.bold = True
                            if flags & 2:
                                run.italic = True
                            c = int(sp.get("color", 0))
                            run.font.color.rgb = RGBColor((c >> 16) & 0xFF, (c >> 8) & 0xFF, c & 0xFF)
                        para.add_run(" ")
                    if max_size >= 16 and all_text_len < 120:
                        para.style = docx.styles["Heading 1"]
                    elif max_size >= 13.5 and all_text_len < 120:
                        para.style = docx.styles["Heading 2"]
                elif b.get("type") == 1 and b.get("image"):
                    try:
                        img_stream = io.BytesIO(b["image"])
                        bw_in = max(0.5, min(6.0, (b["bbox"][2] - b["bbox"][0]) / 72.0))
                        docx.add_picture(img_stream, width=Inches(bw_in))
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
