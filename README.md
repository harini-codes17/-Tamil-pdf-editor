# Chuvadi Studio

**Chuvadi Studio** *(Chuvadi = சுவடி, classical Tamil manuscript/codex)* is a unified full-stack **Document Intelligence, PDF Studio & Tamil Script Conversion** web application.

## Capabilities

- **Multi-Tab PDF Editor**: View, search, edit text blocks, add text, highlight/underline/squiggly/strikeout markups, sticky notes, freehand pen, shapes, images, digital signatures, stamps, links, AcroForm fields, redactions, page rotation/deletion, and outline bookmarks via PDF.js + PyMuPDF.
- **21 Core PDF Workflows**: Merge, Split, Split Down the Middle (LTR/RTL spreads), Organize Pages, Scan/Images to PDF (7 presets), PDF to Word (`.docx`), PDF to Excel (`.xlsx`), PDF to Images, Extract Images, Convert to PDF/A-2b (`sRGB.icc`), Compress PDF (4 presets), Flatten PDF, Auto-Redact PII (8 detectors + metadata scrub), Protect (AES-256), Unlock, Watermark, Header/Footer/Bates, Metadata Editor, Find & Replace, Visual + Text Compare, and In-Process Searchable OCR (`word_boxes`).
- **Flows (Batch Automation)**: Chain multi-step PDF pipelines, import/export `.chuvadi-flow.json` definitions, and execute across single or batched PDFs.
- **Tamil Studio**:
  - **Native Tamil PDF-to-Word Converter**: In-process PyMuPDF + `python-docx` (`BookBuilder` with `Nirmala UI` complex-script shaping, NFC normalization, OCR artifact cleanup, `book_qa` / `clean_document` presets, and non-Unicode/scanned fallback).
  - **Tamil Unicode & Glyph Validator**: Checks `/ToUnicode` CMaps, Tamil Unicode codepoints (`U+0B80..U+0BFF`), legacy glyph font hints (Bamini/TSCII/TAB/TAM/Vanavil), and readiness recommendations.
- **Async Job Queue**: Persistent SQLite-backed background jobs with auto-polling, TTL retention, and `.pdf` / `.docx` downloads.
- **Document Intelligence & Orchestrator Dashboard**: Permission-gated Projects, Evidence, Findings (`Observed` / `Inferred` / `Unknown` -> `Verified`), 12-agent Registry, DAG Wave Planner & Task state machine, Approvals (with self-approval guard), Markdown/JSON Reports, and immutable Audit Events.
- **Personalization & Accessibility**: 3 theme flavors (`Graphite`, `Matcha`, `Coffee`) x `Light`/`Dark`/`System` modes, and 17 languages including Tamil (`ta`) and full RTL Arabic (`ar`).

## Directory Structure

```text
├── backend/
│   ├── app/                  # FastAPI routers, services, SQLite WAL store, security
│   ├── tamil_pdf_to_word/    # Native in-process Tamil PDF-to-DOCX engine
│   ├── tests/                # Backend pytest suite
│   └── requirements.txt
├── frontend/
│   ├── public/               # Custom Chuvadi Studio SVG favicon
│   ├── src/                  # React 19 + TypeScript + Tailwind 4 SPA
│   └── tests/                # Frontend Vitest suite
├── samples/                  # Reproducible sample English & Tamil PDFs
├── package.json              # Canonical workspace scripts
├── .env.example
└── README.md
```

## Quick Start

### 1. Install Dependencies

```powershell
pip install -r backend/requirements.txt
npm run install:frontend
```

### 2. Generate Sample PDFs (Optional)

```powershell
python samples/generate_samples.py
```

### 3. Run Development Servers

Start the backend (`http://127.0.0.1:8000`) and frontend (`http://localhost:5173`) in separate terminals:

```powershell
npm run dev:backend
npm run dev:frontend
```

### 4. Production Build & Single-Origin Serve

```powershell
npm run typecheck
npm run build
npm run start
```

When `frontend/dist/` is built, FastAPI serves both the API (`/api/v1/*`) and the single-page application from `http://127.0.0.1:8000`.

### 5. Run Tests

```powershell
npm run test:backend
npm run test:frontend
```
