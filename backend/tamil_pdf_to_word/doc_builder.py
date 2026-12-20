# -*- coding: utf-8 -*-
"""Reusable Word document builder for Tamil Q&A and structured document pages."""

import io
import re
from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor

MAGENTA = RGBColor(0xC2, 0x18, 0x5B)
BLACK = RGBColor(0x1A, 0x1A, 0x1A)
MUTED = RGBColor(0x47, 0x55, 0x69)
ACCENT_BLUE = RGBColor(0x1E, 0x3A, 0x8A)
FONT_NAME = "Nirmala UI"

_XML_ILLEGAL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def clean_xml_text(text: str | None) -> str:
    """Strip XML-illegal ASCII control characters before passing text to python-docx."""
    if not text:
        return ""
    return _XML_ILLEGAL_RE.sub("", str(text))


def set_run_font(run, size_pt=10.5, bold=False, italic=False, color=BLACK, font_name=FONT_NAME):
    run.font.name = font_name
    run.font.size = Pt(size_pt)
    run.bold = bold
    run.italic = italic
    run.font.color.rgb = color
    rPr = run._element.get_or_add_rPr()
    rFonts = rPr.find(qn("w:rFonts"))
    if rFonts is None:
        rFonts = OxmlElement("w:rFonts")
        rPr.insert(0, rFonts)
    rFonts.set(qn("w:ascii"), font_name)
    rFonts.set(qn("w:hAnsi"), font_name)
    rFonts.set(qn("w:cs"), font_name)


def add_bottom_border(paragraph, color_hex="1A1A1A", sz="6", val="single"):
    pPr = paragraph._p.get_or_add_pPr()
    pBdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), val)
    bottom.set(qn("w:sz"), sz)
    bottom.set(qn("w:space"), "4")
    bottom.set(qn("w:color"), color_hex)
    pBdr.append(bottom)
    pPr.append(pBdr)


def add_top_bottom_border(paragraph, color_hex="1A1A1A", sz="8", val="single"):
    pPr = paragraph._p.get_or_add_pPr()
    pBdr = OxmlElement("w:pBdr")
    for side in ("top", "bottom"):
        el = OxmlElement(f"w:{side}")
        el.set(qn("w:val"), val)
        el.set(qn("w:sz"), sz)
        el.set(qn("w:space"), "4")
        el.set(qn("w:color"), color_hex)
        pBdr.append(el)
    pPr.append(pBdr)


def add_box_border(paragraph, color_hex="1A1A1A", sz="8"):
    pPr = paragraph._p.get_or_add_pPr()
    pBdr = OxmlElement("w:pBdr")
    for side in ("top", "left", "bottom", "right"):
        el = OxmlElement(f"w:{side}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), sz)
        el.set(qn("w:space"), "4")
        el.set(qn("w:color"), color_hex)
        pBdr.append(el)
    pPr.append(pBdr)


def set_page_border(section, color_hex="C81D77"):
    sectPr = section._sectPr
    pgBorders = OxmlElement("w:pgBorders")
    pgBorders.set(qn("w:offsetFrom"), "text")
    for side in ("top", "left", "bottom", "right"):
        border = OxmlElement(f"w:{side}")
        border.set(qn("w:val"), "double")
        border.set(qn("w:sz"), "12")
        border.set(qn("w:space"), "14")
        border.set(qn("w:color"), color_hex)
        pgBorders.append(border)
    sectPr.append(pgBorders)


def create_base_document(include_page_borders: bool = True) -> Document:
    doc = Document()
    section = doc.sections[0]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.0)
    section.bottom_margin = Cm(2.0)
    section.left_margin = Cm(2.2)
    section.right_margin = Cm(2.2)
    if include_page_borders:
        set_page_border(section)

    normal = doc.styles["Normal"]
    normal.font.name = FONT_NAME
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = BLACK
    rPr = normal._element.get_or_add_rPr()
    rFonts = rPr.find(qn("w:rFonts"))
    if rFonts is None:
        rFonts = OxmlElement("w:rFonts")
        rPr.insert(0, rFonts)
    rFonts.set(qn("w:ascii"), FONT_NAME)
    rFonts.set(qn("w:hAnsi"), FONT_NAME)
    rFonts.set(qn("w:cs"), FONT_NAME)
    return doc


class BookBuilder:
    def __init__(self, include_page_borders: bool = True):
        self.doc = create_base_document(include_page_borders=include_page_borders)

    def page_break(self):
        self.doc.add_page_break()

    def header_line(self, left_text, right_text):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(6)
        p.paragraph_format.tab_stops.add_tab_stop(Cm(16.5), WD_ALIGN_PARAGRAPH.RIGHT)
        r1 = p.add_run(clean_xml_text(left_text))
        set_run_font(r1, size_pt=10, bold=False, color=BLACK)
        r2 = p.add_run("\t" + clean_xml_text(right_text))
        set_run_font(r2, size_pt=10, bold=False, color=BLACK)
        add_bottom_border(p, color_hex="1A1A1A", sz="6")

    def unit_banner(self, pill_text, unit_label, topic_title, is_mcq=False):
        p_pill = self.doc.add_paragraph()
        p_pill.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p_pill.paragraph_format.space_before = Pt(2)
        p_pill.paragraph_format.space_after = Pt(4)
        r_pill = p_pill.add_run(f"  [ {clean_xml_text(pill_text)} ]  ")
        set_run_font(r_pill, size_pt=12, bold=True, color=BLACK)

        p_unit = self.doc.add_paragraph()
        p_unit.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p_unit.paragraph_format.space_before = Pt(2)
        p_unit.paragraph_format.space_after = Pt(4)
        r_unit = p_unit.add_run(clean_xml_text(unit_label))
        set_run_font(r_unit, size_pt=13, bold=True, italic=True, color=BLACK)

        p_topic = self.doc.add_paragraph()
        p_topic.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p_topic.paragraph_format.space_before = Pt(2)
        p_topic.paragraph_format.space_after = Pt(8)
        r_topic = p_topic.add_run(clean_xml_text(topic_title))
        set_run_font(
            r_topic,
            size_pt=15 if is_mcq else 14,
            bold=True,
            color=MAGENTA if is_mcq else BLACK,
        )
        add_top_bottom_border(
            p_topic, color_hex="1A1A1A", sz="10", val="double" if is_mcq else "single"
        )

    def heading(self, text, level=1, color=BLACK):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(8 if level == 1 else 5)
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.keep_with_next = True
        r = p.add_run(clean_xml_text(text))
        set_run_font(r, size_pt=14 if level == 1 else 12, bold=True, color=color)
        if level == 1:
            add_bottom_border(p, color_hex="CBD5E1", sz="6")
        return p

    def notice_banner(self, title: str, message: str):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(4)
        p.paragraph_format.space_after = Pt(6)
        p.paragraph_format.left_indent = Cm(0.3)
        p.paragraph_format.right_indent = Cm(0.3)
        r1 = p.add_run(clean_xml_text(title) + "\n")
        set_run_font(r1, size_pt=10.5, bold=True, color=MAGENTA)
        r2 = p.add_run(clean_xml_text(message))
        set_run_font(r2, size_pt=9.5, bold=False, color=MUTED)
        add_box_border(p, color_hex="C2185B", sz="8")
        return p

    def question(self, num_str, text, exam_tag=None):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(6)
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.left_indent = Cm(0.8)
        p.paragraph_format.first_line_indent = Cm(-0.8)
        p.paragraph_format.keep_with_next = True
        r_num = p.add_run(f"{clean_xml_text(num_str)}\t")
        set_run_font(r_num, size_pt=10.5, bold=True, color=MAGENTA)
        r_txt = p.add_run(clean_xml_text(text))
        set_run_font(r_txt, size_pt=10.5, bold=True, color=MAGENTA)
        if exam_tag:
            r_tag = p.add_run(f"   {clean_xml_text(exam_tag)}")
            set_run_font(r_tag, size_pt=9.5, bold=True, color=MAGENTA)

    def or_divider(self):
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(2)
        p.paragraph_format.keep_with_next = True
        r = p.add_run("(அ)")
        set_run_font(r, size_pt=10.5, bold=True, color=MAGENTA)

    def subheading(self, text, indent_cm=0.8):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(4)
        p.paragraph_format.space_after = Pt(2)
        p.paragraph_format.left_indent = Cm(indent_cm)
        p.paragraph_format.keep_with_next = True
        r = p.add_run(clean_xml_text(text))
        set_run_font(r, size_pt=10.5, bold=True, color=BLACK)

    def answer(self, text, indent_cm=0.8):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(1)
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.left_indent = Cm(indent_cm)
        p.paragraph_format.line_spacing = 1.15
        r = p.add_run(clean_xml_text(text))
        set_run_font(r, size_pt=10.5, bold=False, color=BLACK)

    def paragraph(self, text, size_pt=10.5, bold=False, italic=False, color=BLACK, indent_cm=0.0):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(4)
        if indent_cm:
            p.paragraph_format.left_indent = Cm(indent_cm)
        p.paragraph_format.line_spacing = 1.15
        r = p.add_run(clean_xml_text(text))
        set_run_font(r, size_pt=size_pt, bold=bold, italic=italic, color=color)
        return p

    def bold_prefix_answer(self, prefix, text, indent_cm=0.8):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(1)
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.left_indent = Cm(indent_cm)
        p.paragraph_format.line_spacing = 1.15
        r1 = p.add_run(clean_xml_text(prefix))
        set_run_font(r1, size_pt=10.5, bold=True, color=BLACK)
        r2 = p.add_run(clean_xml_text(text))
        set_run_font(r2, size_pt=10.5, bold=False, color=BLACK)

    def bullet(self, text, marker="❖", indent_cm=1.3):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(1)
        p.paragraph_format.space_after = Pt(2)
        p.paragraph_format.left_indent = Cm(indent_cm)
        p.paragraph_format.first_line_indent = Cm(-0.5)
        p.paragraph_format.line_spacing = 1.15
        r1 = p.add_run(f"{clean_xml_text(marker)}\t")
        set_run_font(r1, size_pt=10, bold=False, color=BLACK)
        r2 = p.add_run(clean_xml_text(text))
        set_run_font(r2, size_pt=10.5, bold=False, color=BLACK)

    def centered_bold(self, text):
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(4)
        r = p.add_run(clean_xml_text(text))
        set_run_font(r, size_pt=10.5, bold=True, color=BLACK)

    def centered_text(self, text, size_pt=10.5, bold=False, color=BLACK):
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(1)
        p.paragraph_format.space_after = Pt(2)
        r = p.add_run(clean_xml_text(text))
        set_run_font(r, size_pt=size_pt, bold=bold, color=color)

    def sqp_part_header(self, left_text, right_text=""):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(4)
        p.paragraph_format.space_after = Pt(2)
        p.paragraph_format.tab_stops.add_tab_stop(Cm(16.5), WD_ALIGN_PARAGRAPH.RIGHT)
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER if not right_text else WD_ALIGN_PARAGRAPH.LEFT
        if right_text:
            r0 = p.add_run("                                        " + clean_xml_text(left_text))
            set_run_font(r0, size_pt=11, bold=True, color=MAGENTA)
            r1 = p.add_run("\t" + clean_xml_text(right_text))
            set_run_font(r1, size_pt=10.5, bold=True, color=MAGENTA)
        else:
            r0 = p.add_run(clean_xml_text(left_text))
            set_run_font(r0, size_pt=11, bold=True, color=MAGENTA)

    def sqp_question(self, num_str, text, marks=None):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(4)
        p.paragraph_format.space_after = Pt(2)
        p.paragraph_format.left_indent = Cm(0.8)
        p.paragraph_format.first_line_indent = Cm(-0.8)
        p.paragraph_format.tab_stops.add_tab_stop(Cm(16.5), WD_ALIGN_PARAGRAPH.RIGHT)
        p.paragraph_format.keep_with_next = True
        r_num = p.add_run(f"{clean_xml_text(num_str)}\t")
        set_run_font(r_num, size_pt=10.5, bold=True, color=MAGENTA)
        r_txt = p.add_run(clean_xml_text(text))
        set_run_font(r_txt, size_pt=10.5, bold=True, color=MAGENTA)
        if marks:
            r_m = p.add_run(f"\t{clean_xml_text(marks)}")
            set_run_font(r_m, size_pt=10, bold=True, color=MAGENTA)

    def two_col_list(self, left_items, right_items, indent_cm=0.8):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(1)
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.left_indent = Cm(indent_cm)
        p.paragraph_format.tab_stops.add_tab_stop(Cm(8.5), WD_ALIGN_PARAGRAPH.LEFT)
        rows = max(len(left_items), len(right_items))
        for i in range(rows):
            l_txt = clean_xml_text(left_items[i]) if i < len(left_items) else ""
            r_txt = clean_xml_text(right_items[i]) if i < len(right_items) else ""
            line = f"{l_txt}\t{r_txt}" if r_txt else l_txt
            if i < rows - 1:
                line += "\n"
            r = p.add_run(line)
            set_run_font(r, size_pt=10.5, bold=False, color=BLACK)

    def mcq(self, num_str, question_text, options_lines, answer_text):
        self.question(num_str, question_text)
        for line in options_lines:
            p = self.doc.add_paragraph()
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(1)
            p.paragraph_format.left_indent = Cm(0.8)
            r = p.add_run(clean_xml_text(line))
            set_run_font(r, size_pt=10.5, bold=False, color=BLACK)
        p_ans = self.doc.add_paragraph()
        p_ans.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        p_ans.paragraph_format.space_before = Pt(0)
        p_ans.paragraph_format.space_after = Pt(3)
        r_ans = p_ans.add_run(clean_xml_text(answer_text))
        set_run_font(r_ans, size_pt=10, bold=True, color=BLACK)

    def add_table(self, rows: list[list[str]]):
        if not rows:
            return
        ncols = max((len(r) for r in rows), default=1)
        if ncols < 1:
            return
        wt = self.doc.add_table(rows=len(rows), cols=ncols)
        wt.alignment = WD_TABLE_ALIGNMENT.CENTER
        wt.style = "Table Grid"
        for r_i, row in enumerate(rows):
            for c_i in range(ncols):
                val = clean_xml_text(row[c_i] if c_i < len(row) and row[c_i] is not None else "").strip()
                cell = wt.cell(r_i, c_i)
                cell.text = ""
                p = cell.paragraphs[0]
                run = p.add_run(val)
                set_run_font(run, size_pt=9.5, bold=(r_i == 0), color=BLACK)
        self.doc.add_paragraph("")

    def add_image_bytes(self, image_bytes: bytes, width_inches: float = 5.8, caption: str | None = None):
        stream = io.BytesIO(image_bytes)
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(4)
        p.paragraph_format.space_after = Pt(2)
        run = p.add_run()
        run.add_picture(stream, width=Inches(max(0.5, min(6.2, width_inches))))
        if caption:
            cp = self.doc.add_paragraph()
            cp.alignment = WD_ALIGN_PARAGRAPH.CENTER
            cp.paragraph_format.space_after = Pt(4)
            cr = cp.add_run(clean_xml_text(caption))
            set_run_font(cr, size_pt=9.0, italic=True, color=MUTED)

    def save(self, path_or_stream):
        self.doc.save(path_or_stream)

    def to_bytes(self) -> bytes:
        buf = io.BytesIO()
        self.doc.save(buf)
        return buf.getvalue()
