import type { ToolId } from '../types';

export interface ToolMeta {
  id: ToolId;
  title: string;
  desc: string;
  category: 'organize' | 'convert' | 'optimize' | 'security' | 'markup' | 'advanced' | 'tamil';
  badge?: string;
}

export const TOOL_CATALOG: ToolMeta[] = [
  // Tamil Studio
  {
    id: 'tamil_pdf_to_word',
    title: 'Tamil PDF to Word (.docx)',
    desc: 'Native in-process Tamil PDF-to-DOCX engine with Nirmala UI complex-script styling & OCR artifact cleanup.',
    category: 'tamil',
    badge: 'Tamil',
  },
  {
    id: 'tamil_validate',
    title: 'Tamil Unicode Validator',
    desc: 'Inspect /ToUnicode CMaps, Tamil Unicode codepoints (U+0B80–0BFF), and legacy glyph fonts.',
    category: 'tamil',
    badge: 'Tamil',
  },
  // Organize
  { id: 'merge', title: 'Merge PDFs', desc: 'Combine multiple PDF documents in custom order.', category: 'organize' },
  { id: 'split', title: 'Split PDF', desc: 'Split by page ranges, every page, or max file size.', category: 'organize' },
  { id: 'split_middle', title: 'Split Down the Middle', desc: 'Cut dual-page book spreads into single pages (LTR/RTL).', category: 'organize', badge: 'Studio' },
  { id: 'organize', title: 'Organize Pages', desc: 'Reorder, rotate, duplicate, delete, or insert blank pages.', category: 'organize' },
  { id: 'create_images', title: 'Scan / Images to PDF', desc: 'Convert photos with crop & 7 filter presets into PDF.', category: 'organize' },
  // Convert
  { id: 'to_docx', title: 'PDF to Word', desc: 'Export editable .docx with headings, tables, and images.', category: 'convert' },
  { id: 'to_xlsx', title: 'PDF to Excel', desc: 'Extract Tables Only or Full Page layout to .xlsx.', category: 'convert' },
  { id: 'to_images', title: 'PDF to Images', desc: 'Render pages as PNG, JPEG, or WebP with DPI & quality.', category: 'convert' },
  { id: 'extract_images', title: 'Extract Images', desc: 'Pull embedded images from the PDF as a ZIP archive.', category: 'convert' },
  { id: 'to_pdfa', title: 'Convert to PDF/A-2b', desc: 'Create archival copy with sRGB ICC & XMP pdfaid.', category: 'convert', badge: 'Archival' },
  // Optimize
  { id: 'compress', title: 'Compress PDF', desc: 'Smallest, Balanced, High Quality, or Keep Original.', category: 'optimize' },
  { id: 'flatten', title: 'Flatten PDF', desc: 'Bake annotations/forms or rasterize pages permanently.', category: 'optimize' },
  // Security & Redaction
  { id: 'redact', title: 'Auto-Redact & Scrub', desc: 'Detect 8 PII categories + keywords + manual redaction.', category: 'security', badge: 'Forensic' },
  { id: 'protect', title: 'Protect PDF', desc: 'Encrypt with AES-256 password & permission controls.', category: 'security' },
  { id: 'unlock', title: 'Remove Password', desc: 'Unlock an encrypted PDF to an unprotected copy.', category: 'security' },
  // Markup & Metadata
  { id: 'watermark', title: 'Watermark', desc: 'Add vector text or image watermarks (single or tiled).', category: 'markup' },
  { id: 'header_footer', title: 'Header, Footer & Bates', desc: 'Page numbers, headers, footers, and Bates stamps.', category: 'markup' },
  { id: 'metadata', title: 'Metadata Editor', desc: 'Edit or strip Title, Author, Subject, and Keywords.', category: 'markup' },
  // Advanced
  { id: 'find_replace', title: 'Find & Replace', desc: 'Search, review matches, and replace or delete text.', category: 'advanced' },
  { id: 'compare', title: 'Compare PDFs', desc: 'Side-by-side & Overlay visual + token-level text diff.', category: 'advanced' },
  { id: 'ocr', title: 'Make Searchable (OCR)', desc: 'Embed invisible selectable text layer from word boxes.', category: 'advanced' },
];

export const TOOL_CATEGORIES = [
  { id: 'all', label: 'All Tools' },
  { id: 'tamil', label: 'Tamil Studio' },
  { id: 'organize', label: 'Organize' },
  { id: 'convert', label: 'Convert & Export' },
  { id: 'optimize', label: 'Optimize' },
  { id: 'security', label: 'Security & Redaction' },
  { id: 'markup', label: 'Markup & Metadata' },
  { id: 'advanced', label: 'Compare, Search & OCR' },
] as const;

export const PII_CATEGORIES = [
  { id: 'email', label: 'Email address' },
  { id: 'phone', label: 'Phone number' },
  { id: 'ssn', label: 'SSN / National ID' },
  { id: 'credit_card', label: 'Credit card (Luhn)' },
  { id: 'iban', label: 'IBAN' },
  { id: 'ip', label: 'IP address' },
  { id: 'dob', label: 'Date of birth' },
  { id: 'zip', label: 'ZIP / Postal code' },
] as const;

export const STAMP_PRESETS = [
  { text: 'APPROVED', color: '#059669' },
  { text: 'CONFIDENTIAL', color: '#dc2626' },
  { text: 'DRAFT', color: '#d97706' },
  { text: 'REJECTED', color: '#b91c1c' },
  { text: 'SAMPLE', color: '#4f46e5' },
  { text: 'FINAL', color: '#0d1b3e' },
  { text: 'PAID', color: '#15803d' },
  { text: 'VOID', color: '#64748b' },
] as const;

export const IMAGE_FILTERS = [
  { id: 'original', label: 'Original' },
  { id: 'document', label: 'Document' },
  { id: 'enhance', label: 'Enhance' },
  { id: 'bw', label: 'B&W' },
  { id: 'photo', label: 'Photo' },
  { id: 'sepia', label: 'Sepia' },
  { id: 'vivid', label: 'Vivid' },
] as const;
