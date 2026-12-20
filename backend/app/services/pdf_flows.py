import io
import zipfile
from typing import Optional

from .pdf_convert import convert_to_pdfa_2b
from .pdf_enhance import (
    apply_header_footer_bates,
    apply_watermark,
    compress_pdf,
    flatten_pdf,
    update_metadata,
)
from .pdf_ocr import make_pdf_searchable
from .pdf_security import apply_redactions, scan_for_redaction


def execute_flow_on_pdf(
    pdf_bytes: bytes,
    filename: str,
    steps: list[dict],
    password: Optional[str] = None,
) -> tuple[bytes, list[dict]]:
    """
    Execute a Chuvadi Flow pipeline of enabled steps sequentially.
    Supported steps:
      compress, flatten, watermark, stamp, ocr, redact, header_footer, metadata, pdfa
    """
    current = pdf_bytes
    report = []
    for step in steps:
        if not step.get("enabled", True):
            report.append({"step": step.get("type"), "status": "skipped", "reason": "disabled"})
            continue
        stype = str(step.get("type", "")).lower()
        cfg = step.get("config") or {}
        try:
            if stype == "compress":
                current, meta = compress_pdf(current, preset=cfg.get("preset", "balanced"), password=password)
                report.append({"step": "compress", "status": "ok", "details": meta})
            elif stype == "flatten":
                current, meta = flatten_pdf(
                    current, mode=cfg.get("mode", "annotations"), dpi=int(cfg.get("dpi", 150)), password=password
                )
                report.append({"step": "flatten", "status": "ok", "details": meta})
            elif stype == "watermark":
                current = apply_watermark(
                    current,
                    text=cfg.get("text", "CONFIDENTIAL"),
                    opacity=float(cfg.get("opacity", 0.25)),
                    angle=float(cfg.get("angle", -45)),
                    font_size=float(cfg.get("font_size", 48)),
                    color=cfg.get("color", "#0D1B3E"),
                    position=cfg.get("position", "center"),
                    tile=bool(cfg.get("tile", False)),
                    page_range=cfg.get("page_range"),
                    password=password,
                )
                report.append({"step": "watermark", "status": "ok"})
            elif stype == "stamp":
                current = apply_watermark(
                    current,
                    text=cfg.get("text", "APPROVED"),
                    opacity=float(cfg.get("opacity", 0.7)),
                    angle=0.0,
                    font_size=float(cfg.get("font_size", 24)),
                    color=cfg.get("color", "#DC2626"),
                    position=cfg.get("position", "top"),
                    tile=False,
                    page_range=cfg.get("page_range"),
                    password=password,
                )
                report.append({"step": "stamp", "status": "ok"})
            elif stype == "ocr":
                boxes = cfg.get("word_boxes_by_page")
                if not boxes:
                    report.append(
                        {"step": "ocr", "status": "skipped", "reason": "OCR_CLIENT_BOXES_REQUIRED"}
                    )
                else:
                    current, meta = make_pdf_searchable(
                        current,
                        mode="word_boxes",
                        lang=cfg.get("lang", "eng"),
                        word_boxes_by_page=boxes,
                        skip_text_pages=bool(cfg.get("skip_text_pages", True)),
                        password=password,
                    )
                    report.append({"step": "ocr", "status": "ok", "details": meta})
            elif stype == "redact":
                scan = scan_for_redaction(
                    current,
                    categories=cfg.get("categories", ["email", "phone", "ssn", "credit_card"]),
                    keywords=cfg.get("keywords", []),
                    password=password,
                )
                if scan["matches"]:
                    current, meta = apply_redactions(
                        current,
                        scan["matches"],
                        fill_color=cfg.get("fill_color", "#000000"),
                        overlay_text=cfg.get("overlay_text", "REDACTED"),
                        scrub_metadata=bool(cfg.get("scrub_metadata", True)),
                        password=password,
                    )
                    report.append({"step": "redact", "status": "ok", "details": meta})
                else:
                    report.append({"step": "redact", "status": "ok", "details": {"redactions_applied": 0}})
            elif stype == "header_footer":
                current = apply_header_footer_bates(
                    current,
                    header_left=cfg.get("header_left", ""),
                    header_center=cfg.get("header_center", ""),
                    header_right=cfg.get("header_right", ""),
                    footer_left=cfg.get("footer_left", ""),
                    footer_center=cfg.get("footer_center", "Page {page} of {total}"),
                    footer_right=cfg.get("footer_right", ""),
                    bates_enabled=bool(cfg.get("bates_enabled", False)),
                    bates_prefix=cfg.get("bates_prefix", "DOC-"),
                    bates_suffix=cfg.get("bates_suffix", ""),
                    bates_start=int(cfg.get("bates_start", 1)),
                    bates_digits=int(cfg.get("bates_digits", 6)),
                    password=password,
                )
                report.append({"step": "header_footer", "status": "ok"})
            elif stype == "metadata":
                current = update_metadata(
                    current,
                    title=cfg.get("title"),
                    author=cfg.get("author"),
                    subject=cfg.get("subject"),
                    keywords=cfg.get("keywords"),
                    clear_all=bool(cfg.get("clear_all", False)),
                    password=password,
                )
                report.append({"step": "metadata", "status": "ok"})
            elif stype == "pdfa":
                current, meta = convert_to_pdfa_2b(current, password=password)
                report.append({"step": "pdfa", "status": "ok", "details": meta})
            else:
                report.append({"step": stype, "status": "error", "error": f"Unknown flow step type: {stype}"})
        except Exception as exc:
            err_msg = getattr(exc, "message", None) or getattr(exc, "detail", None) or str(exc)
            report.append({"step": stype, "status": "error", "error": str(err_msg)[:180]})
    return current, report


def run_flow_batch(
    files: list[tuple[bytes, str]],
    steps: list[dict],
) -> tuple[bytes, str, str, list[dict]]:
    all_reports = []
    if len(files) == 1:
        out_b, rep = execute_flow_on_pdf(files[0][0], files[0][1], steps)
        all_reports.append({"file": files[0][1], "steps": rep})
        out_name = files[0][1].rsplit(".", 1)[0] + "_flow.pdf"
        return out_b, "application/pdf", out_name, all_reports
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for idx, (data, name) in enumerate(files, 1):
            out_b, rep = execute_flow_on_pdf(data, name, steps)
            all_reports.append({"file": name, "steps": rep})
            safe = name.rsplit(".", 1)[0] + "_flow.pdf"
            zf.writestr(f"{idx:02d}_{safe}", out_b)
    return buf.getvalue(), "application/zip", "chuvadi_flow_outputs.zip", all_reports
