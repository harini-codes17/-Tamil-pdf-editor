export type ThemeFlavor = 'graphite' | 'matcha' | 'coffee';
export type ThemeMode = 'light' | 'dark' | 'system';

export type NavSection =
  | 'home'
  | 'recent'
  | 'starred'
  | 'tools'
  | 'tamil'
  | 'flows'
  | 'jobs'
  | 'intelligence'
  | 'editor'
  | 'shortcuts'
  | 'settings'
  | 'security'
  | 'about';

export type ToolId =
  | 'merge'
  | 'split'
  | 'split_middle'
  | 'organize'
  | 'create_images'
  | 'compress'
  | 'flatten'
  | 'to_docx'
  | 'to_xlsx'
  | 'to_images'
  | 'extract_images'
  | 'to_pdfa'
  | 'protect'
  | 'unlock'
  | 'redact'
  | 'find_replace'
  | 'compare'
  | 'watermark'
  | 'header_footer'
  | 'metadata'
  | 'ocr'
  | 'tamil_validate'
  | 'tamil_pdf_to_word';

export type UserRole = 'guest' | 'user' | 'pro' | 'analyst' | 'reviewer' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  preferredLanguage: string;
  createdAt?: string;
}

export interface AuthSession {
  token: string;
  expiresAt?: string;
  user: AuthUser;
}

export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'expired' | 'deleted';

export interface ProcessingJobRecord {
  id: string;
  operation: string;
  status: JobStatus;
  originalFilename: string;
  outputFilename: string;
  contentType?: string;
  outputSizeBytes: number | null;
  errorMessage: string | null;
  stats?: Record<string, any> | null;
  statsJson?: string | Record<string, any> | null;
  expiresAt: string;
  createdAt: string;
  completedAt: string | null;
}

export interface TamilValidationReport {
  filename: string;
  sizeBytes: number;
  report: {
    assessment: 'unicode_ready' | 'glyph_warning' | 'ocr_recommended' | 'no_text_detected';
    hasToUnicodeCMap: boolean;
    hasTamilUnicodeCodepoints: boolean;
    tamilCharCount?: number;
    pageCount?: number;
    legacyTamilFontHint: string | null;
    fontNamesDetected: string[];
    sampleTextPreview?: string;
    recommendation: string;
  };
}

export interface TamilConversionStats {
  filename?: string;
  style_preset?: string;
  mode_used?: string;
  assessment?: string;
  pages_converted?: number;
  total_pages?: number;
  tamil_char_count?: number;
  has_tounicode_cmap?: boolean;
  legacy_tamil_font_hint?: string | null;
  paragraphs_written?: number;
  tables_written?: number;
  images_embedded?: number;
  doubled_vowels_cleaned?: number;
  visual_order_warnings?: number;
  output_bytes?: number;
  legacy_fonts_decoded?: number;
  font_fallback_applied?: boolean;
  fonts_preserved?: string[];
  spans_upgraded?: number;
}

export type TamilTab = 'converter' | 'validator';
export type TamilAnalysisMode = 'auto' | 'text' | 'visual';
export type TamilStylePreset = 'preserve_template' | 'book_qa' | 'clean_document';
export type TamilMarkingKind = 'region' | 'table' | 'line' | 'word' | 'character';
export type TamilMarkingSource = 'unicode_text' | 'legacy_decoded' | 'visual_ocr' | 'word_boxes';

export interface TamilMarkingBox {
  id: string;
  kind: TamilMarkingKind;
  text: string;
  bbox: [number, number, number, number];
  confidence: number;
  source: TamilMarkingSource;
  category?: string | null;
  fontName?: string | null;
  fontSize?: number | null;
  align?: 'left' | 'center' | 'right' | 'justify' | null;
}

export interface TamilAnalysisPage {
  pageNum: number;
  widthPt: number;
  heightPt: number;
  modeUsed: string;
  regions: TamilMarkingBox[];
  lines: TamilMarkingBox[];
  words: TamilMarkingBox[];
  characters: TamilMarkingBox[];
  plainText: string;
  pageImageBase64?: string | null;
}

export interface TamilAnalysisResponse {
  filename: string;
  sizeBytes: number;
  pageCount: number;
  modeUsed: string;
  assessment: string;
  convertedText: string;
  stats: TamilConversionStats | Record<string, any>;
  pages: TamilAnalysisPage[];
}

export interface TamilDatasetEntry {
  char: string;
  codepoints: number[];
  category: string;
  base_consonant: string | null;
  vowel: string | null;
  vowel_sign: string | null;
  transliteration: string;
  visual_parts: string[];
}

export interface TamilDatasetSummary {
  standard247Count: number;
  uyirCount: number;
  aythamCount: number;
  meiCount: number;
  uyirmeiCount: number;
  granthaCount: number;
  numeralCount: number;
  symbolCount: number;
  totalIndexedCount?: number;
  totalEntries?: number;
  categoryCounts?: Record<string, number>;
  uyir?: string[];
  aytham?: string;
  consonants?: string[];
  mei?: string[];
  uyirmei?: string[];
  granthaBases?: string[];
  granthaAll?: string[];
  numerals?: string[];
  symbols?: string[];
  vowelSigns?: Record<string, string>;
  entries?: TamilDatasetEntry[];
  [key: string]: any;
}

export interface ProjectRecord {
  id: string;
  name: string;
  targetUrl: string;
  scopeSummary: string;
  objectives?: string;
  status: 'draft' | 'active' | 'paused' | 'completed' | 'archived';
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
  permissionApproved?: boolean;
  evidenceCount?: number;
  findingCount?: number;
}

export interface ProjectPermission {
  id: string;
  projectId: string;
  ownershipType: 'self_owned' | 'written_authorization';
  declarationText: string;
  evidenceReference: string;
  allowedMethods: string[];
  status: 'pending' | 'approved' | 'rejected' | 'revoked';
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface EvidenceRecord {
  id: string;
  projectId: string;
  title: string;
  category: 'markdown' | 'pdf' | 'image' | 'screenshot' | 'json' | 'openapi' | 'note';
  sourceRef: string;
  contentSummary: string;
  submittedBy: string;
  observedAt: string;
  version: number;
}

export type FindingClassification = 'Observed' | 'Inferred' | 'Unknown' | 'Verified';

export interface FindingRecord {
  id: string;
  projectId: string;
  evidenceId?: string | null;
  category: string;
  title: string;
  description: string;
  sourceRef: string;
  classification: FindingClassification;
  confidence: 'low' | 'medium' | 'high';
  agentId?: string | null;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  createdAt?: string;
}

export interface AgentInfo {
  slug: string;
  displayName: string;
  specialty: string;
  capabilities: string[];
  ownedPaths: string[];
  maxConcurrency: number;
  enabled: boolean;
}

export type TaskStatus =
  | 'Pending'
  | 'Assigned'
  | 'Running'
  | 'Waiting for approval'
  | 'Completed'
  | 'Failed'
  | 'Cancelled';

export interface TaskRecord {
  id: string;
  projectId: string;
  title: string;
  agentSlug: string | null;
  dependsOn: string[];
  status: TaskStatus;
  attemptCount: number;
  maxAttempts: number;
  correlationId?: string;
  outputSummary: string | null;
  lastError?: string | null;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DagPlanWave {
  waveIndex: number;
  taskIds: string[];
}

export interface DagPlanAssignment {
  taskId: string;
  title?: string;
  selectedAgent?: string | null;
  agentSlug?: string | null;
  waveIndex?: number;
}

export interface DagPlanResult {
  waveCount: number;
  waves: DagPlanWave[];
  assignments: DagPlanAssignment[];
}

export interface ApprovalInfo {
  id: string;
  projectId: string;
  gateCode: string;
  actionDescription: string;
  reason: string;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  affectedResources?: string[];
  requestedBy: string;
  status: 'pending' | 'approved' | 'rejected';
  decidedBy: string | null;
  decisionNote?: string | null;
  createdAt?: string;
  decidedAt?: string | null;
}

export interface ReportRecord {
  id: string;
  projectId: string;
  title: string;
  reportType?: string;
  format?: 'markdown' | 'json';
  content: string;
  generatedBy?: string;
  createdAt: string;
}

export interface AuditEvent {
  id: string;
  projectId?: string | null;
  actor: string;
  action: string;
  targetType?: string;
  targetId?: string;
  outcome: string;
  createdAt: string;
}

export interface PageFontInfo {
  xref: number;
  name: string;
  basefont: string;
  family: string;
  ext: string;
  embedded: boolean;
  has_tounicode: boolean;
  is_tamil_capable: boolean;
  is_legacy_tamil: boolean;
  encoding_type: string;
}

export interface TextSpan {
  span_id: string;
  bbox: [number, number, number, number];
  origin: [number, number];
  text: string;
  decoded_text?: string;
  font: string;
  basefont?: string;
  font_family?: string;
  font_xref?: number | null;
  size: number;
  color: string;
  bold?: boolean;
  italic?: boolean;
  flags?: number;
  line_index?: number;
  encoding_type?: string;
}

export interface TextBlock {
  bbox: [number, number, number, number];
  text: string;
  decoded_text?: string;
  font: string;
  size: number;
  color: string;
  spans?: TextSpan[];
}

export interface PageInfo {
  index: number;
  page_num: number;
  width: number;
  height: number;
  rotation: number;
  has_text: boolean;
  image_count: number;
  text_blocks?: TextBlock[];
  fonts?: PageFontInfo[];
}

export interface PairedDocxInfo {
  available: boolean;
  filename: string;
  size_bytes: number;
  download_url: string;
  stats?: TamilConversionStats | Record<string, any> | null;
}

export interface DualExportJsonResponse {
  doc_id: string;
  pdfFilename: string;
  docxFilename: string;
  pdfSizeBytes: number;
  docxSizeBytes: number;
  pdfBase64: string;
  docxBase64: string;
  pdfDownloadUrl?: string;
  docxDownloadUrl?: string;
  commitStats?: Record<string, any>;
  conversionStats?: TamilConversionStats | Record<string, any>;
}

export interface ConvertDualJsonResponse {
  pdfFilename: string;
  docxFilename: string;
  pdfSizeBytes: number;
  docxSizeBytes: number;
  pdfBase64: string;
  docxBase64: string;
  stats?: TamilConversionStats | Record<string, any>;
}

export interface BookmarkItem {
  level: number;
  title: string;
  page: number;
}

export interface AnnotationItem {
  page: number;
  type: string;
  rect: [number, number, number, number];
  contents: string;
  author: string;
  color?: string | null;
}

export interface FormFieldItem {
  page: number;
  name: string;
  type: string;
  value: string | boolean;
  rect: [number, number, number, number];
  options: string[];
  read_only: boolean;
}

export interface LinkItem {
  page: number;
  rect: [number, number, number, number];
  kind: 'uri' | 'goto' | 'other';
  uri?: string | null;
  target_page?: number | null;
}

export interface DocumentMetadata {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  creationDate?: string;
  modDate?: string;
}

export interface DocumentInfo {
  doc_id: string;
  filename: string;
  size: number;
  page_count: number;
  encrypted: boolean;
  metadata: DocumentMetadata;
  pages: PageInfo[];
  bookmarks: BookmarkItem[];
  annotations: AnnotationItem[];
  form_fields: FormFieldItem[];
  links: LinkItem[];
  is_scanned_candidate: boolean;
  paired_docx?: PairedDocxInfo;
}

export type EditorTool =
  | 'select'
  | 'edit_text'
  | 'add_text'
  | 'write_tamil'
  | 'highlight'
  | 'underline'
  | 'squiggly'
  | 'strikeout'
  | 'sticky_note'
  | 'pen'
  | 'highlighter_draw'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'eraser'
  | 'image'
  | 'signature'
  | 'stamp'
  | 'link'
  | 'form_text'
  | 'form_checkbox'
  | 'form_radio'
  | 'form_dropdown'
  | 'form_signature'
  | 'redact';

export interface EditorSpanEdit {
  span_id?: string;
  rect: [number, number, number, number];
  text: string;
  font?: string;
  fontFamily?: string;
  fontXref?: number | null;
  fontSize?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  fill?: string | null;
}

export interface EditorOp {
  id: string;
  type:
    | 'text_add'
    | 'text_replace'
    | 'draw_path'
    | 'shape'
    | 'markup'
    | 'sticky_note'
    | 'image'
    | 'signature'
    | 'stamp'
    | 'link'
    | 'form_field'
    | 'redact_box'
    | 'page_rotate'
    | 'page_delete';
  page: number;
  span_id?: string;
  rect?: [number, number, number, number];
  text?: string;
  font?: string;
  fontFamily?: string;
  fontXref?: number | null;
  fontSize?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right' | 'justify';
  preserve_other_spans?: boolean;
  fill?: string | null;
  spans?: EditorSpanEdit[];
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  [key: string]: any;
}

export interface TabSession {
  doc: DocumentInfo;
  ops: EditorOp[];
  history: EditorOp[][];
  future: EditorOp[][];
  bookmarks: BookmarkItem[];
  currentPage: number;
  zoom: number;
  dirty: boolean;
  version: number;
}

export interface RecentFileEntry {
  id: string;
  filename: string;
  size: number;
  pageCount: number;
  lastOpened: number;
  starred: boolean;
}

export interface FlowStep {
  id: string;
  type: 'compress' | 'flatten' | 'watermark' | 'stamp' | 'ocr' | 'redact' | 'header_footer' | 'metadata' | 'pdfa';
  enabled: boolean;
  config: Record<string, any>;
}

export interface FlowDefinition {
  id: string;
  name: string;
  description: string;
  steps: FlowStep[];
  updatedAt: number;
}

export interface AppSettings {
  themeMode: ThemeMode;
  themeFlavor: ThemeFlavor;
  language: string;
  showGrid: boolean;
  showHoverBounds: boolean;
  showToolLabels: boolean;
  liveReflow: boolean;
  autoHideTopBar: boolean;
  renderDpi: number;
  defaultTapAction: 'ask' | 'editor' | 'viewer';
}

export interface ToastMessage {
  id: string;
  kind: 'info' | 'success' | 'warning' | 'error';
  text: string;
}
