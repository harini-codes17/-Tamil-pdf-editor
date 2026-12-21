# -*- coding: utf-8 -*-
"""Deterministic PyMuPDF generator for sample_english.pdf and sample_tamil.pdf."""

from __future__ import annotations

import io
import sys
from pathlib import Path
import pymupdf

SAMPLES_DIR = Path(__file__).resolve().parent
BACKEND_DIR = SAMPLES_DIR.parent / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.tamil_pdf_fonts import overlay_shaped_tamil_text

NIRMALA_FONT_PATH = Path(r"C:\Windows\Fonts\Nirmala.ttc")


def generate_english_sample() -> Path:
    out_path = SAMPLES_DIR / "sample_english.pdf"
    html = """
    <html>
    <head>
    <style>
      body { font-family: sans-serif; color: #1a1a1a; font-size: 11pt; line-height: 1.45; }
      h1 { color: #0f172a; font-size: 18pt; margin-bottom: 6pt; }
      h2 { color: #1e3a8a; font-size: 13pt; margin-top: 12pt; margin-bottom: 4pt; }
      p { margin: 4pt 0 8pt 0; }
      table { width: 100%; border-collapse: collapse; margin-top: 8pt; }
      th, td { border: 1px solid #94a3b8; padding: 5pt 8pt; text-align: left; font-size: 10pt; }
      th { background-color: #e2e8f0; }
      .page-break { page-break-before: always; }
    </style>
    </head>
    <body>
      <h1>Chuvadi Studio - Sample English Document</h1>
      <p>
        This sample PDF was generated deterministically with PyMuPDF for testing document
        inspection, splitting, compression, redaction scanning, and DOCX/XLSX export.
      </p>
      <h2>1. Document Summary</h2>
      <p>
        Contact: support@chuvadi.example.org | Phone: 555-234-5678 | Reference ID: 123-45-6789.
        All workflows run cleanly in-process with zero external CLI delegation.
      </p>
      <h2>2. Workflow Matrix</h2>
      <table>
        <tr><th>Module</th><th>Format</th><th>Status</th></tr>
        <tr><td>PDF Editor</td><td>PDF</td><td>Ready</td></tr>
        <tr><td>Table Export</td><td>XLSX</td><td>Ready</td></tr>
        <tr><td>Tamil Script Converter</td><td>DOCX</td><td>Ready</td></tr>
      </table>
      <div class="page-break"></div>
      <h2>3. Page Two Verification</h2>
      <p>
        Second page content enables multi-page split, rotate, page numbering, Bates stamping,
        and side-by-side comparison verification across Chuvadi Studio tools.
      </p>
      <ul>
        <li>Unicode text extraction and search indexing</li>
        <li>Lossless and lossy image compression presets</li>
        <li>Archival PDF/A-2b ICC profile embedding</li>
      </ul>
    </body>
    </html>
    """
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    story = pymupdf.Story(html=html)
    mediabox = pymupdf.paper_rect("a4")
    where = mediabox + (48, 52, -48, -52)

    def rectfn(_rect_num: int, _filled: pymupdf.Rect):
        return mediabox, where, None

    story.write(writer, rectfn)
    writer.close()

    doc = pymupdf.open(stream=buf.getvalue(), filetype="pdf")
    try:
        doc.set_metadata({
            "title": "Chuvadi Studio Sample English PDF",
            "author": "Chuvadi Studio",
            "subject": "Sample Document for Chuvadi Studio",
            "creator": "Chuvadi Studio",
            "producer": "Chuvadi Studio PDF Engine",
        })
        doc.subset_fonts()
        doc.save(str(out_path), garbage=3, deflate=True)
    finally:
        doc.close()
    return out_path


def _write_blocks_page(page: pymupdf.Page, font: pymupdf.Font, blocks: list[tuple[str, float, tuple[float, float, float]]]) -> None:
    tw = pymupdf.TextWriter(page.rect)
    y = 60.0
    x_left = 50.0
    x_right = page.rect.width - 50.0
    for text, fontsize, color in blocks:
        lines = text.split("\n")
        est_lines = max(1, sum(max(1, len(ln) // 58 + 1) for ln in lines))
        box_height = est_lines * fontsize * 1.65 + 14.0
        rect = pymupdf.Rect(x_left, y, x_right, min(page.rect.height - 48.0, y + box_height))
        tw.fill_textbox(rect, text, font=font, fontsize=fontsize)
        y = rect.y1 + 8.0
    tw.write_text(page, color=(0.1, 0.1, 0.1))


def generate_tamil_sample() -> Path:
    out_path = SAMPLES_DIR / "sample_tamil.pdf"

    doc = pymupdf.open()
    try:
        mediabox = pymupdf.paper_rect("a4")
        x_left = 50.0
        x_right = mediabox.width - 50.0

        # Page 1 — multi-font HarfBuzz-shaped Tamil sample
        p1 = doc.new_page(width=mediabox.width, height=mediabox.height)
        p1_blocks = [
            ("சுவடி ஸ்டுடியோ — தமிழ் மாதிரி ஆவணம்", "Nirmala UI", 16.0, True, (0.76, 0.09, 0.36)),
            (
                "தமிழ் மொழியின் செழுமையையும் இலக்கண மரபையும் பாதுகாக்கும் வகையில் இந்த மாதிரி PDF ஆவணம் உருவாக்கப்பட்டுள்ளது. இதில் யூனிகோட் எழுத்துகள் மற்றும் /ToUnicode CMap இணைக்கப்பட்டுள்ளன.",
                "Nirmala Text",
                11.0,
                False,
                (0.1, 0.1, 0.1),
            ),
            ("பகுதி 1 : வினா – விடை", "Nirmala UI", 13.0, True, (0.1, 0.1, 0.1)),
            ("1. செம்மொழித் தமிழின் சிறப்புகள் யாவை?", "Nirmala UI", 11.5, True, (0.76, 0.09, 0.36)),
            (
                "விடை: தமிழ் மொழி தொன்மையும் இலக்கிய வளமும் தனித்தியங்கும் ஆற்றலும் கொண்ட உலகின் மூத்த செம்மொழிகளில் ஒன்றாகும்.",
                "Nirmala Text",
                10.5,
                False,
                (0.1, 0.1, 0.1),
            ),
            ("2. திருக்குறளின் பெருமை குறித்து எழுதுக.", "Nirmala UI", 11.5, True, (0.76, 0.09, 0.36)),
            (
                "❖ அறம், பொருள், இன்பம் என்ற முப்பால்களில் 1330 குறட்பாக்களைத் திருவள்ளுவர் அருளியுள்ளார்.",
                "Nirmala Text",
                10.5,
                False,
                (0.1, 0.1, 0.1),
            ),
            (
                "❖ உலகப் பொதுமறை எனப் போற்றப்படும் இந்நூல் அனைத்து மனிதர்களுக்கும் பொருந்தும் அறநெறிகளைக் கூறுகிறது.",
                "Noto Serif Tamil",
                10.5,
                False,
                (0.12, 0.23, 0.54),
            ),
        ]
        y = 56.0
        for text, fam, fsize, is_bold, color in p1_blocks:
            rect = pymupdf.Rect(x_left, y, x_right, min(mediabox.height - 48.0, y + 220.0))
            meta = overlay_shaped_tamil_text(
                p1,
                rect,
                text,
                font_family=fam,
                font_size=fsize,
                color_rgb=color,
                bold=is_bold,
            )
            placed_h = float(meta.get("max_y1") or (fsize * 1.6)) - float(meta.get("first_y0") or 0.0)
            y += max(fsize * 1.7, placed_h + 10.0)

        # Page 2
        p2 = doc.new_page(width=mediabox.width, height=mediabox.height)
        p2_blocks = [
            ("பகுதி 2 : பலவுள் தெரிக", "Nirmala UI", 13.5, True, (0.1, 0.1, 0.1)),
            ("3. தமிழ் எழுத்துகளின் மொத்த எண்ணிக்கை எவ்வளவு?", "Nirmala UI", 11.5, True, (0.76, 0.09, 0.36)),
            ("(அ) 216   (ஆ) 247   (இ) 12   (ஈ) 18", "Nirmala Text", 10.5, False, (0.1, 0.1, 0.1)),
            ("விடை: (ஆ) 247", "Nirmala UI", 10.5, True, (0.1, 0.1, 0.1)),
            (
                "இந்த இரண்டாம் பக்கத்தில் உள்ள தமிழ் உரை Word (.docx) கோப்பாக மாற்றப்படும்போது பல எழுத்துருக்களுடன் தெளிவாக வடிவமைக்கப்படும்.",
                "Noto Serif Tamil",
                10.5,
                False,
                (0.12, 0.23, 0.54),
            ),
        ]
        y = 56.0
        for text, fam, fsize, is_bold, color in p2_blocks:
            rect = pymupdf.Rect(x_left, y, x_right, min(mediabox.height - 48.0, y + 220.0))
            meta = overlay_shaped_tamil_text(
                p2,
                rect,
                text,
                font_family=fam,
                font_size=fsize,
                color_rgb=color,
                bold=is_bold,
            )
            placed_h = float(meta.get("max_y1") or (fsize * 1.6)) - float(meta.get("first_y0") or 0.0)
            y += max(fsize * 1.7, placed_h + 10.0)

        doc.set_metadata({
            "title": "சுவடி ஸ்டுடியோ தமிழ் மாதிரி ஆவணம்",
            "author": "Chuvadi Studio",
            "subject": "Tamil Unicode Sample PDF",
            "creator": "Chuvadi Studio",
            "producer": "Chuvadi Studio PDF Engine",
        })
        doc.save(str(out_path), garbage=3, deflate=True)
    finally:
        doc.close()
    return out_path


def main() -> None:
    eng = generate_english_sample()
    tam = generate_tamil_sample()
    print(f"Generated {eng} ({eng.stat().st_size} bytes)")
    print(f"Generated {tam} ({tam.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
