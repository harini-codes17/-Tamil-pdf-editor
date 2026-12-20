import json
from typing import Optional

import anyio
from fastapi import APIRouter, File, Form, Query, UploadFile
from fastapi.responses import Response

from ..security import (
    AppError,
    RequestByteBudget,
    content_disposition_header,
    read_upload_image,
    read_upload_pdf,
    sanitize_filename,
)
from ..services.pdf_compare import compare_pdfs
from ..services.pdf_convert import (
    convert_to_pdfa_2b,
    extract_embedded_images_zip,
    pdf_to_docx,
    pdf_to_images_zip,
    pdf_to_xlsx,
)
from ..services.pdf_core import search_document
from ..services.pdf_enhance import (
    apply_find_replace,
    apply_header_footer_bates,
    apply_watermark,
    compress_pdf,
    flatten_pdf,
    update_metadata,
)
from ..services.pdf_flows import run_flow_batch
from ..services.pdf_ocr import make_pdf_searchable
from ..services.pdf_organize import (
    create_pdf_from_images,
    merge_pdfs,
    organize_pages,
    split_down_the_middle,
    split_pdf,
)
from ..services.pdf_security import apply_redactions, protect_pdf, scan_for_redaction, unlock_pdf

router = APIRouter(prefix="/api/v1/tools", tags=["tools"])

TOOL_CATALOG_DATA = [
    # Organize (5)
    {
        "id": "merge",
        "slug": "merge",
        "name": "Merge PDFs",
        "category": "organize",
        "shortDescription": "Combine multiple PDF documents in custom order.",
        "endpoint": "/api/v1/tools/merge",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 2,
        "maxFiles": 20,
        "implemented": True,
    },
    {
        "id": "split",
        "slug": "split",
        "name": "Split PDF",
        "category": "organize",
        "shortDescription": "Split by page ranges, every page, or max file size.",
        "endpoint": "/api/v1/tools/split",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "split_middle",
        "slug": "split-middle",
        "name": "Split Down the Middle",
        "category": "organize",
        "shortDescription": "Cut dual-page book spreads into single pages (LTR/RTL).",
        "endpoint": "/api/v1/tools/split-middle",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "organize",
        "slug": "organize",
        "name": "Organize Pages",
        "category": "organize",
        "shortDescription": "Reorder, rotate, duplicate, delete, or insert blank pages.",
        "endpoint": "/api/v1/tools/organize",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "create_images",
        "slug": "create-from-images",
        "name": "Scan / Images to PDF",
        "category": "organize",
        "shortDescription": "Convert photos with crop & 7 filter presets into PDF.",
        "endpoint": "/api/v1/tools/create-from-images",
        "acceptedMimeTypes": ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/tiff"],
        "minFiles": 1,
        "maxFiles": 40,
        "implemented": True,
    },
    # Convert (5)
    {
        "id": "to_docx",
        "slug": "to-docx",
        "name": "PDF to Word",
        "category": "convert",
        "shortDescription": "Export editable .docx with headings, tables, and images.",
        "endpoint": "/api/v1/tools/to-docx",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "to_xlsx",
        "slug": "to-xlsx",
        "name": "PDF to Excel",
        "category": "convert",
        "shortDescription": "Extract Tables Only or Full Page layout to .xlsx.",
        "endpoint": "/api/v1/tools/to-xlsx",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "to_images",
        "slug": "to-images",
        "name": "PDF to Images",
        "category": "convert",
        "shortDescription": "Render pages as PNG, JPEG, or WebP with DPI & quality.",
        "endpoint": "/api/v1/tools/to-images",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "extract_images",
        "slug": "extract-images",
        "name": "Extract Images",
        "category": "convert",
        "shortDescription": "Pull embedded images from the PDF as a ZIP archive.",
        "endpoint": "/api/v1/tools/extract-images",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "to_pdfa",
        "slug": "to-pdfa",
        "name": "Convert to PDF/A-2b",
        "category": "convert",
        "shortDescription": "Create archival copy with sRGB ICC & XMP pdfaid.",
        "endpoint": "/api/v1/tools/to-pdfa",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    # Optimize (2)
    {
        "id": "compress",
        "slug": "compress",
        "name": "Compress PDF",
        "category": "optimize",
        "shortDescription": "Smallest, Balanced, High Quality, or Keep Original.",
        "endpoint": "/api/v1/tools/compress",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "flatten",
        "slug": "flatten",
        "name": "Flatten PDF",
        "category": "optimize",
        "shortDescription": "Bake annotations/forms or rasterize pages permanently.",
        "endpoint": "/api/v1/tools/flatten",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    # Security & Redaction (3)
    {
        "id": "redact",
        "slug": "redact",
        "name": "Auto-Redact & Scrub",
        "category": "security",
        "shortDescription": "Detect 8 PII categories + keywords + manual redaction.",
        "endpoint": "/api/v1/tools/redact/apply",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "protect",
        "slug": "protect",
        "name": "Protect PDF",
        "category": "security",
        "shortDescription": "Encrypt with AES-256 password & permission controls.",
        "endpoint": "/api/v1/tools/protect",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "unlock",
        "slug": "unlock",
        "name": "Remove Password",
        "category": "security",
        "shortDescription": "Unlock an encrypted PDF to an unprotected copy.",
        "endpoint": "/api/v1/tools/unlock",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    # Markup & Metadata (3)
    {
        "id": "watermark",
        "slug": "watermark",
        "name": "Watermark",
        "category": "markup",
        "shortDescription": "Add vector text or image watermarks (single or tiled).",
        "endpoint": "/api/v1/tools/watermark",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "header_footer",
        "slug": "header-footer",
        "name": "Header, Footer & Bates",
        "category": "markup",
        "shortDescription": "Page numbers, headers, footers, and Bates stamps.",
        "endpoint": "/api/v1/tools/header-footer",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "metadata",
        "slug": "metadata",
        "name": "Metadata Editor",
        "category": "markup",
        "shortDescription": "Edit or strip Title, Author, Subject, and Keywords.",
        "endpoint": "/api/v1/tools/metadata",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    # Advanced (3)
    {
        "id": "find_replace",
        "slug": "find-replace",
        "name": "Find & Replace",
        "category": "advanced",
        "shortDescription": "Search, review matches, and replace or delete text.",
        "endpoint": "/api/v1/tools/find-replace/apply",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "compare",
        "slug": "compare",
        "name": "Compare PDFs",
        "category": "advanced",
        "shortDescription": "Side-by-side & Overlay visual + token-level text diff.",
        "endpoint": "/api/v1/tools/compare",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 2,
        "maxFiles": 2,
        "implemented": True,
    },
    {
        "id": "ocr",
        "slug": "ocr",
        "name": "Make Searchable (OCR)",
        "category": "advanced",
        "shortDescription": "Embed invisible selectable text layer via client OCR word boxes.",
        "endpoint": "/api/v1/tools/ocr/embed",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    # Tamil Studio (2)
    {
        "id": "tamil_validate",
        "slug": "tamil-validate",
        "name": "Tamil PDF Check",
        "category": "tamil",
        "shortDescription": "Detect whether a Tamil PDF uses extractable Unicode (/ToUnicode) or legacy glyph-only fonts.",
        "endpoint": "/api/v1/tamil/validate",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
    {
        "id": "tamil_pdf_to_word",
        "slug": "tamil-pdf-to-word",
        "name": "Tamil PDF to Word",
        "category": "tamil",
        "shortDescription": "Native Tamil script PDF-to-Word conversion with Nirmala UI styling and Unicode hygiene.",
        "endpoint": "/api/v1/tamil-pdf-to-word/convert",
        "acceptedMimeTypes": ["application/pdf"],
        "minFiles": 1,
        "maxFiles": 1,
        "implemented": True,
    },
]


def _parse_json_list_of_dicts(raw: str, field_name: str) -> list[dict]:
    try:
        parsed = json.loads(raw)
    except Exception:
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"Invalid {field_name} JSON.")
    if not isinstance(parsed, list) or any(not isinstance(item, dict) for item in parsed):
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"{field_name} must be a JSON array of objects.")
    return parsed


def _parse_json_list_of_strings(raw: str, field_name: str) -> list[str]:
    try:
        parsed = json.loads(raw)
    except Exception:
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"Invalid {field_name} JSON.")
    if not isinstance(parsed, list) or any(not isinstance(item, str) for item in parsed):
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"{field_name} must be a JSON array of strings.")
    return parsed


def _file_response(data: bytes, media_type: str, filename: str, extra_headers: Optional[dict] = None) -> Response:
    headers = {
        "Content-Disposition": content_disposition_header(filename, disposition="attachment"),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
    }
    if extra_headers:
        for k, v in extra_headers.items():
            headers[k] = str(v)
    return Response(content=data, media_type=media_type, headers=headers)


@router.get("")
def list_tools(category: Optional[str] = Query(None), q: Optional[str] = Query(None)):
    cat_filter = (category or "").strip().lower()
    q_filter = (q or "").strip().lower()
    filtered = []
    for t in TOOL_CATALOG_DATA:
        if cat_filter and cat_filter != "all" and t["category"].lower() != cat_filter:
            continue
        if q_filter and q_filter not in t["name"].lower() and q_filter not in t["shortDescription"].lower():
            continue
        filtered.append(t)
    categories = list(dict.fromkeys(t["category"] for t in TOOL_CATALOG_DATA))
    return {"count": len(filtered), "categories": categories, "tools": filtered}


@router.get("/{slug}")
def get_tool(slug: str):
    for t in TOOL_CATALOG_DATA:
        if t["slug"] == slug or t["id"] == slug:
            return {"tool": t}
    raise AppError(404, "TOOL_NOT_FOUND", f'Tool "{slug}" was not found.')


# ─── Organization Tools ────────────────────────────────────────────────────────

@router.post("/merge")
async def tool_merge(files: list[UploadFile] = File(...)):
    budget = RequestByteBudget()
    items = []
    for f in files:
        data, name = await read_upload_pdf(f, budget=budget)
        items.append((data, name, None))
    out = await anyio.to_thread.run_sync(lambda: merge_pdfs(items))
    return _file_response(out, "application/pdf", "chuvadi-merged.pdf")


@router.post("/split")
async def tool_split(
    file: UploadFile = File(...),
    mode: str = Form("ranges"),
    ranges: Optional[str] = Form(None),
    max_size_mb: float = Form(5.0),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    out, media, _ = await anyio.to_thread.run_sync(
        lambda: split_pdf(data, mode=mode, ranges=ranges, max_size_mb=max_size_mb, password=password)
    )
    base = name.rsplit(".", 1)[0]
    ext = ".zip" if media == "application/zip" else ".pdf"
    return _file_response(out, media, f"{base}_split{ext}")


@router.post("/split-middle")
async def tool_split_middle(
    file: UploadFile = File(...),
    split_ratio: float = Form(0.5),
    rtl: bool = Form(False),
    page_range: Optional[str] = Form(None),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    out = await anyio.to_thread.run_sync(
        lambda: split_down_the_middle(
            data, split_ratio=split_ratio, rtl=rtl, page_range=page_range, password=password
        )
    )
    return _file_response(out, "application/pdf", sanitize_filename(name.rsplit(".", 1)[0] + "_split_middle.pdf"))


@router.post("/organize")
async def tool_organize(
    file: UploadFile = File(...),
    plan_json: str = Form(...),
    extra_files: list[UploadFile] = File(default=[]),
    password: Optional[str] = Form(None),
):
    budget = RequestByteBudget()
    data, name = await read_upload_pdf(file, budget=budget)
    plan = _parse_json_list_of_dicts(plan_json, "plan_json")
    extras = {}
    for idx, ef in enumerate(extra_files):
        eb, _ = await read_upload_pdf(ef, budget=budget)
        extras[f"extra_{idx}"] = eb
    out = await anyio.to_thread.run_sync(
        lambda: organize_pages(data, plan, extra_pdfs=extras, password=password)
    )
    return _file_response(out, "application/pdf", sanitize_filename(name.rsplit(".", 1)[0] + "_organized.pdf"))


@router.post("/create-from-images")
async def tool_create_from_images(
    files: list[UploadFile] = File(...),
    options_json: Optional[str] = Form(None),
    page_size: str = Form("a4"),
    margin: float = Form(18.0),
):
    budget = RequestByteBudget()
    imgs = []
    for f in files:
        data, name = await read_upload_image(f, budget=budget)
        imgs.append((data, name))
    opts = _parse_json_list_of_dicts(options_json, "options_json") if options_json else None
    out = await anyio.to_thread.run_sync(
        lambda: create_pdf_from_images(imgs, options=opts, page_size=page_size, margin=margin)
    )
    return _file_response(out, "application/pdf", "chuvadi-created.pdf")


# ─── Conversion & Extraction ───────────────────────────────────────────────────

@router.post("/to-docx")
async def tool_to_docx(file: UploadFile = File(...), password: Optional[str] = Form(None)):
    data, name = await read_upload_pdf(file)
    out = await anyio.to_thread.run_sync(lambda: pdf_to_docx(data, password=password))
    return _file_response(
        out,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sanitize_filename(name, ext=".docx"),
    )


@router.post("/to-xlsx")
async def tool_to_xlsx(
    file: UploadFile = File(...),
    mode: str = Form("tables_only"),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    out = await anyio.to_thread.run_sync(lambda: pdf_to_xlsx(data, mode=mode, password=password))
    return _file_response(
        out,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sanitize_filename(name, ext=".xlsx"),
    )


@router.post("/to-images")
async def tool_to_images(
    file: UploadFile = File(...),
    format: str = Form("png"),
    dpi: int = Form(150),
    quality: int = Form(85),
    page_range: Optional[str] = Form(None),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    out = await anyio.to_thread.run_sync(
        lambda: pdf_to_images_zip(
            data, fmt=format, dpi=dpi, quality=quality, page_range=page_range, password=password
        )
    )
    return _file_response(out, "application/zip", sanitize_filename(name.rsplit(".", 1)[0] + f"_{format}.zip"))


@router.post("/extract-images")
async def tool_extract_images(
    file: UploadFile = File(...),
    quality: str = Form("full"),
    max_dim: int = Form(1600),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    out, count = await anyio.to_thread.run_sync(
        lambda: extract_embedded_images_zip(data, quality=quality, max_dim=max_dim, password=password)
    )
    return _file_response(
        out,
        "application/zip",
        sanitize_filename(name.rsplit(".", 1)[0] + "_images.zip"),
        {"X-Image-Count": count},
    )


@router.post("/to-pdfa")
async def tool_to_pdfa(file: UploadFile = File(...), password: Optional[str] = Form(None)):
    data, name = await read_upload_pdf(file)
    out, report = await anyio.to_thread.run_sync(lambda: convert_to_pdfa_2b(data, password=password))
    return _file_response(
        out,
        "application/pdf",
        sanitize_filename(name.rsplit(".", 1)[0] + "_pdfa2b.pdf"),
        {"X-PDFA-Report": json.dumps(report)},
    )


# ─── Optimization, Security, Metadata & Markup ─────────────────────────────────

@router.post("/compress")
async def tool_compress(
    file: UploadFile = File(...),
    preset: str = Form("balanced"),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    out, stats = await anyio.to_thread.run_sync(lambda: compress_pdf(data, preset=preset, password=password))
    return _file_response(
        out,
        "application/pdf",
        sanitize_filename(name.rsplit(".", 1)[0] + "_compressed.pdf"),
        {
            "X-Original-Size": stats["original_size"],
            "X-Compressed-Size": stats["compressed_size"],
            "X-Saved-Percent": stats["saved_percent"],
            "X-Images-Recompressed": stats["images_recompressed"],
        },
    )


@router.post("/flatten")
async def tool_flatten(
    file: UploadFile = File(...),
    mode: str = Form("annotations"),
    dpi: int = Form(150),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    out, stats = await anyio.to_thread.run_sync(
        lambda: flatten_pdf(data, mode=mode, dpi=dpi, password=password)
    )
    return _file_response(
        out,
        "application/pdf",
        sanitize_filename(name.rsplit(".", 1)[0] + "_flattened.pdf"),
        {"X-Flatten-Stats": json.dumps(stats)},
    )


@router.post("/protect")
async def tool_protect(
    file: UploadFile = File(...),
    user_password: str = Form(""),
    owner_password: Optional[str] = Form(None),
    allow_print: bool = Form(True),
    allow_copy: bool = Form(False),
    allow_modify: bool = Form(False),
    allow_annotate: bool = Form(False),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    out = await anyio.to_thread.run_sync(
        lambda: protect_pdf(
            data,
            user_password=user_password,
            owner_password=owner_password,
            allow_print=allow_print,
            allow_copy=allow_copy,
            allow_modify=allow_modify,
            allow_annotate=allow_annotate,
            password=password,
        )
    )
    return _file_response(out, "application/pdf", sanitize_filename(name.rsplit(".", 1)[0] + "_protected.pdf"))


@router.post("/unlock")
async def tool_unlock(file: UploadFile = File(...), password: str = Form(...)):
    data, name = await read_upload_pdf(file)
    out = await anyio.to_thread.run_sync(lambda: unlock_pdf(data, password=password))
    return _file_response(out, "application/pdf", sanitize_filename(name.rsplit(".", 1)[0] + "_unlocked.pdf"))


@router.post("/metadata")
async def tool_metadata(
    file: UploadFile = File(...),
    title: Optional[str] = Form(None),
    author: Optional[str] = Form(None),
    subject: Optional[str] = Form(None),
    keywords: Optional[str] = Form(None),
    creator: Optional[str] = Form(None),
    producer: Optional[str] = Form(None),
    clear_all: bool = Form(False),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    out = await anyio.to_thread.run_sync(
        lambda: update_metadata(
            data,
            title=title,
            author=author,
            subject=subject,
            keywords=keywords,
            creator=creator,
            producer=producer,
            clear_all=clear_all,
            password=password,
        )
    )
    return _file_response(out, "application/pdf", sanitize_filename(name.rsplit(".", 1)[0] + "_metadata.pdf"))


@router.post("/watermark")
async def tool_watermark(
    file: UploadFile = File(...),
    text: str = Form("CONFIDENTIAL"),
    opacity: float = Form(0.25),
    angle: float = Form(-45.0),
    font_size: float = Form(48.0),
    color: str = Form("#0D1B3E"),
    position: str = Form("center"),
    tile: bool = Form(False),
    page_range: Optional[str] = Form(None),
    image_scale: float = Form(0.35),
    image: Optional[UploadFile] = File(None),
    password: Optional[str] = Form(None),
):
    budget = RequestByteBudget()
    data, name = await read_upload_pdf(file, budget=budget)
    img_bytes = None
    if image is not None and image.filename:
        img_bytes, _ = await read_upload_image(image, budget=budget)
    out = await anyio.to_thread.run_sync(
        lambda: apply_watermark(
            data,
            text=text,
            opacity=opacity,
            angle=angle,
            font_size=font_size,
            color=color,
            position=position,
            tile=tile,
            page_range=page_range,
            image_bytes=img_bytes,
            image_scale=image_scale,
            password=password,
        )
    )
    return _file_response(out, "application/pdf", sanitize_filename(name.rsplit(".", 1)[0] + "_watermarked.pdf"))


@router.post("/header-footer")
async def tool_header_footer(
    file: UploadFile = File(...),
    header_left: str = Form(""),
    header_center: str = Form(""),
    header_right: str = Form(""),
    footer_left: str = Form(""),
    footer_center: str = Form(""),
    footer_right: str = Form(""),
    bates_enabled: bool = Form(False),
    bates_prefix: str = Form("DOC-"),
    bates_suffix: str = Form(""),
    bates_start: int = Form(1),
    bates_digits: int = Form(6),
    bates_position: str = Form("footer_right"),
    font_size: float = Form(9.0),
    color: str = Form("#334155"),
    margin: float = Form(28.0),
    page_range: Optional[str] = Form(None),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    out = await anyio.to_thread.run_sync(
        lambda: apply_header_footer_bates(
            data,
            header_left=header_left,
            header_center=header_center,
            header_right=header_right,
            footer_left=footer_left,
            footer_center=footer_center,
            footer_right=footer_right,
            bates_enabled=bates_enabled,
            bates_prefix=bates_prefix,
            bates_suffix=bates_suffix,
            bates_start=bates_start,
            bates_digits=bates_digits,
            bates_position=bates_position,
            font_size=font_size,
            color=color,
            margin=margin,
            page_range=page_range,
            password=password,
        )
    )
    return _file_response(out, "application/pdf", sanitize_filename(name.rsplit(".", 1)[0] + "_numbered.pdf"))


# ─── Auto-Redact, Find & Replace, Compare, OCR, Flows ──────────────────────────

@router.post("/redact/scan")
async def tool_redact_scan(
    file: UploadFile = File(...),
    categories_json: str = Form("[]"),
    keywords_json: str = Form("[]"),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    cats = _parse_json_list_of_strings(categories_json, "categories_json")
    kws = _parse_json_list_of_strings(keywords_json, "keywords_json")
    res = await anyio.to_thread.run_sync(
        lambda: scan_for_redaction(data, categories=cats, keywords=kws, password=password)
    )
    res["filename"] = name
    return res


@router.post("/redact/apply")
async def tool_redact_apply(
    file: UploadFile = File(...),
    items_json: str = Form(...),
    fill_color: str = Form("#000000"),
    overlay_text: str = Form(""),
    scrub_metadata: bool = Form(True),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    items = _parse_json_list_of_dicts(items_json, "items_json")
    out, stats = await anyio.to_thread.run_sync(
        lambda: apply_redactions(
            data,
            items=items,
            fill_color=fill_color,
            overlay_text=overlay_text,
            scrub_metadata=scrub_metadata,
            password=password,
        )
    )
    return _file_response(
        out,
        "application/pdf",
        sanitize_filename(name.rsplit(".", 1)[0] + "_redacted.pdf"),
        {"X-Redact-Stats": json.dumps(stats)},
    )


@router.post("/find-replace/scan")
async def tool_find_replace_scan(
    file: UploadFile = File(...),
    query: str = Form(...),
    match_case: bool = Form(False),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    matches = await anyio.to_thread.run_sync(
        lambda: search_document(data, query, match_case=match_case, password=password)
    )
    return {"filename": name, "query": query, "count": len(matches), "matches": matches}


@router.post("/find-replace/apply")
async def tool_find_replace_apply(
    file: UploadFile = File(...),
    replacements_json: str = Form(...),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    reps = _parse_json_list_of_dicts(replacements_json, "replacements_json")
    out, applied = await anyio.to_thread.run_sync(
        lambda: apply_find_replace(data, replacements=reps, password=password)
    )
    return _file_response(
        out,
        "application/pdf",
        sanitize_filename(name.rsplit(".", 1)[0] + "_replaced.pdf"),
        {"X-Replaced-Count": applied},
    )


@router.post("/compare")
async def tool_compare(
    old_file: UploadFile = File(...),
    new_file: UploadFile = File(...),
    old_password: Optional[str] = Form(None),
    new_password: Optional[str] = Form(None),
    dpi: int = Form(96),
):
    budget = RequestByteBudget()
    old_b, old_name = await read_upload_pdf(old_file, budget=budget)
    new_b, new_name = await read_upload_pdf(new_file, budget=budget)
    res = await anyio.to_thread.run_sync(
        lambda: compare_pdfs(
            old_b,
            new_b,
            old_password=old_password,
            new_password=new_password,
            dpi=max(60, min(150, dpi)),
        )
    )
    res["old_filename"] = old_name
    res["new_filename"] = new_name
    return res


@router.post("/ocr/embed")
async def tool_ocr_embed(
    file: UploadFile = File(...),
    mode: str = Form("auto_tesseract"),
    lang: str = Form("eng"),
    page_range: Optional[str] = Form(None),
    word_boxes_json: Optional[str] = Form(None),
    skip_text_pages: bool = Form(True),
    dpi: int = Form(200),
    password: Optional[str] = Form(None),
):
    data, name = await read_upload_pdf(file)
    try:
        boxes = json.loads(word_boxes_json) if word_boxes_json else None
    except Exception:
        raise AppError(400, "INVALID_REQUEST_PARAMS", "Invalid word_boxes_json format.")
    if boxes is not None and not isinstance(boxes, dict):
        raise AppError(400, "INVALID_REQUEST_PARAMS", "word_boxes_json must be a JSON object mapping page numbers to entries.")
    out, stats = await anyio.to_thread.run_sync(
        lambda: make_pdf_searchable(
            data,
            mode=mode,
            lang=lang,
            page_range=page_range,
            word_boxes_by_page=boxes,
            skip_text_pages=skip_text_pages,
            dpi=dpi,
            password=password,
        )
    )
    return _file_response(
        out,
        "application/pdf",
        sanitize_filename(name.rsplit(".", 1)[0] + "_searchable.pdf"),
        {"X-OCR-Stats": json.dumps(stats)},
    )


@router.post("/flows/run")
async def tool_flows_run(
    files: list[UploadFile] = File(...),
    steps_json: str = Form(...),
):
    if not files:
        raise AppError(400, "MIN_FILES_REQUIRED", "Please upload at least one PDF file.")
    steps = _parse_json_list_of_dicts(steps_json, "steps_json")
    budget = RequestByteBudget()
    items = []
    for f in files:
        data, name = await read_upload_pdf(f, budget=budget)
        items.append((data, name))
    out, media, fname, reports = await anyio.to_thread.run_sync(lambda: run_flow_batch(items, steps))
    return _file_response(
        out,
        media,
        fname,
        {"X-Flow-Report": json.dumps(reports)[:4000]},
    )
