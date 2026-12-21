import type {
  AgentInfo,
  ApprovalInfo,
  AuditEvent,
  AuthSession,
  AuthUser,
  BookmarkItem,
  ConvertDualJsonResponse,
  DagPlanResult,
  DocumentInfo,
  DualExportJsonResponse,
  EditorOp,
  EvidenceRecord,
  FindingRecord,
  PairedDocxInfo,
  ProcessingJobRecord,
  ProjectPermission,
  ProjectRecord,
  ReportRecord,
  TamilAnalysisMode,
  TamilAnalysisResponse,
  TamilConversionStats,
  TamilDatasetSummary,
  TamilStylePreset,
  TamilValidationReport,
  TaskRecord,
  TaskStatus,
} from '../types';
import { loadAuthSession } from './storage';

const ORIGIN_PREFIX = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
const API_BASE = `${ORIGIN_PREFIX}/api/v1`;

export class ApiError extends Error {
  status: number;
  detail: string;
  code?: string;
  details?: any;

  constructor(status: number, detail: string, code?: string, details?: any) {
    super(detail);
    this.status = status;
    this.detail = detail;
    this.code = code;
    this.details = details;
  }
}

function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = loadAuthSession()?.token;
  return token ? { ...extra, Authorization: `Bearer ${token}` } : { ...extra };
}

async function handleResponse(res: Response): Promise<Response> {
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let code: string | undefined;
    let details: any;
    try {
      const data = await res.json();
      message = data?.error?.message || data?.detail || message;
      code = data?.error?.code;
      details = data?.error?.details;
    } catch {
      try {
        const txt = await res.text();
        if (txt) message = txt;
      } catch {
        // ignore
      }
    }
    throw new ApiError(res.status, message, code, details);
  }
  return res;
}

export function extractFilename(res: Response, fallback: string): string {
  const cd = res.headers.get('Content-Disposition') || '';
  const utf8Match = cd.match(/filename\*\s*=\s*UTF-8''([^;\s]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      // fall through to ascii filename
    }
  }
  const m = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
  return m?.[1] ? m[1] : fallback;
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const clean = base64.includes(',') ? base64.split(',')[1] : base64;
  const binary = atob(clean);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = getAuthHeaders((init.headers as Record<string, string>) || {});
  const res = await handleResponse(await fetch(`${API_BASE}${path}`, { ...init, headers }));
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  // ── Health & Catalog ────────────────────────────────────────────────────────
  async health() {
    return requestJson<any>('/health');
  },

  async listTools() {
    return requestJson<{ count: number; categories: any[]; tools: any[] }>('/tools');
  },

  // ── Authentication ──────────────────────────────────────────────────────────
  async register(payload: {
    email: string;
    name: string;
    password: string;
    preferredLanguage: string;
  }): Promise<AuthSession> {
    return requestJson<AuthSession>('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async login(payload: { email: string; password: string }): Promise<AuthSession> {
    return requestJson<AuthSession>('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async refreshAuth(): Promise<AuthSession> {
    return requestJson<AuthSession>('/auth/refresh', { method: 'POST' });
  },

  async logoutAuth(): Promise<void> {
    await requestJson<void>('/auth/logout', { method: 'POST' });
  },

  async getMe(): Promise<{ user: AuthUser }> {
    return requestJson<{ user: AuthUser }>('/auth/me');
  },

  // ── Document Sessions & Multi-Tab Editor ────────────────────────────────────
  async uploadDocument(file: File, password?: string): Promise<DocumentInfo> {
    const fd = new FormData();
    fd.append('file', file);
    if (password) fd.append('password', password);
    fd.append('include_text_blocks', 'true');
    const res = await handleResponse(
      await fetch(`${API_BASE}/documents/upload`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: fd,
      })
    );
    return res.json();
  },

  documentFileUrl(docId: string, version = 0) {
    return `${API_BASE}/documents/${docId}/file?v=${version}`;
  },

  pageRenderUrl(docId: string, pageNum: number, dpi = 120, version = 0) {
    return `${API_BASE}/documents/${docId}/page/${pageNum}/render?dpi=${dpi}&v=${version}`;
  },

  async searchDocument(docId: string, q: string, matchCase = false) {
    return requestJson<any>(
      `/documents/${docId}/search?q=${encodeURIComponent(q)}&match_case=${matchCase}`
    );
  },

  async deleteDocument(docId: string) {
    await fetch(`${API_BASE}/documents/${docId}`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
    });
  },

  async commitEditor(
    docId: string,
    payload: {
      operations: EditorOp[];
      bookmarks?: BookmarkItem[];
      metadata?: Record<string, string>;
      download?: boolean;
      save_in_place?: boolean;
      output_filename?: string;
      auto_convert_word?: boolean;
    }
  ) {
    const res = await handleResponse(
      await fetch(`${API_BASE}/editor/${encodeURIComponent(docId)}/commit`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      })
    );
    if (payload.download) {
      const blob = await res.blob();
      return {
        blob,
        filename: extractFilename(res, payload.output_filename || 'chuvadi-edited.pdf'),
        headers: res.headers,
      };
    }
    return {
      info: (await res.json()) as DocumentInfo & { commit_stats?: any; paired_docx?: PairedDocxInfo },
    };
  },

  async downloadPairedWord(docId: string, fallbackFilename = 'document_edited.docx') {
    const res = await handleResponse(
      await fetch(`${API_BASE}/editor/${encodeURIComponent(docId)}/word`, {
        method: 'GET',
        headers: getAuthHeaders(),
      })
    );
    const blob = await res.blob();
    return {
      blob,
      filename: extractFilename(res, fallbackFilename),
      headers: res.headers,
    };
  },

  async exportDual(
    docId: string,
    payload: {
      operations: EditorOp[];
      bookmarks?: BookmarkItem[];
      metadata?: Record<string, string>;
      save_in_place?: boolean;
      output_filename?: string;
      format?: 'zip' | 'json';
      style_preset?: string;
    }
  ): Promise<{
    blob?: Blob;
    filename?: string;
    headers?: Headers;
    json?: DualExportJsonResponse;
    pdfBlob?: Blob;
    docxBlob?: Blob;
  }> {
    const fmt = payload.format ?? 'zip';
    const res = await handleResponse(
      await fetch(`${API_BASE}/editor/${encodeURIComponent(docId)}/export-dual`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ...payload, format: fmt }),
      })
    );
    const ct = res.headers.get('Content-Type') || '';
    if (fmt === 'json' || ct.includes('application/json')) {
      const json = (await res.json()) as DualExportJsonResponse;
      return {
        json,
        pdfBlob: base64ToBlob(json.pdfBase64, 'application/pdf'),
        docxBlob: base64ToBlob(
          json.docxBase64,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ),
        headers: res.headers,
      };
    }
    const blob = await res.blob();
    const baseName = (payload.output_filename || 'chuvadi-edited').replace(/\.pdf$/i, '');
    return {
      blob,
      filename: extractFilename(res, `${baseName}_dual.zip`),
      headers: res.headers,
    };
  },

  async filterImage(file: File, preset: string, rotate: number, crop?: number[]) {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('preset', preset);
    fd.append('rotate', String(rotate));
    if (crop) fd.append('crop_json', JSON.stringify(crop));
    const res = await handleResponse(
      await fetch(`${API_BASE}/editor/image-filter`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: fd,
      })
    );
    return res.blob();
  },

  async postFormBlob(endpoint: string, fd: FormData, fallbackFilename: string) {
    const res = await handleResponse(
      await fetch(`${API_BASE}${endpoint}`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: fd,
      })
    );
    const blob = await res.blob();
    return {
      blob,
      filename: extractFilename(res, fallbackFilename),
      headers: res.headers,
    };
  },

  async postFormJson<T = any>(endpoint: string, fd: FormData): Promise<T> {
    const res = await handleResponse(
      await fetch(`${API_BASE}${endpoint}`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: fd,
      })
    );
    return res.json();
  },

  // ── Tamil Studio (Dataset, Analyzer, Exporter, Validator & PDF-to-Word) ────
  async getTamilDataset(includeEntries = false): Promise<TamilDatasetSummary> {
    const qs = includeEntries ? '?include_entries=true' : '';
    return requestJson<TamilDatasetSummary>(`/tamil/dataset${qs}`);
  },

  async analyzeTamilPdf(
    file: File,
    options: {
      password?: string;
      pageRange?: string;
      analysisMode?: TamilAnalysisMode;
      decodeLegacyFonts?: boolean;
      cleanOcrArtifacts?: boolean;
      includeCharacters?: boolean;
      includePageImages?: boolean;
      dpi?: number;
    } = {}
  ): Promise<TamilAnalysisResponse> {
    const fd = new FormData();
    fd.append('file', file);
    if (options.password) fd.append('password', options.password);
    if (options.pageRange) fd.append('page_range', options.pageRange);
    if (options.analysisMode) fd.append('analysis_mode', options.analysisMode);
    if (options.decodeLegacyFonts !== undefined) {
      fd.append('decode_legacy_fonts', String(options.decodeLegacyFonts));
    }
    if (options.cleanOcrArtifacts !== undefined) {
      fd.append('clean_ocr_artifacts', String(options.cleanOcrArtifacts));
    }
    if (options.includeCharacters !== undefined) {
      fd.append('include_characters', String(options.includeCharacters));
    }
    if (options.includePageImages !== undefined) {
      fd.append('include_page_images', String(options.includePageImages));
    }
    if (options.dpi !== undefined) {
      fd.append('dpi', String(options.dpi));
    }
    return this.postFormJson<TamilAnalysisResponse>('/tamil/analyze', fd);
  },

  async exportTamilTxt(
    file: File,
    options: {
      password?: string;
      pageRange?: string;
      analysisMode?: TamilAnalysisMode;
      decodeLegacyFonts?: boolean;
      cleanOcrArtifacts?: boolean;
    } = {}
  ): Promise<{ blob: Blob; filename: string; stats: TamilConversionStats | null }> {
    const fd = new FormData();
    fd.append('file', file);
    if (options.password) fd.append('password', options.password);
    if (options.pageRange) fd.append('page_range', options.pageRange);
    if (options.analysisMode) fd.append('analysis_mode', options.analysisMode);
    if (options.decodeLegacyFonts !== undefined) {
      fd.append('decode_legacy_fonts', String(options.decodeLegacyFonts));
    }
    if (options.cleanOcrArtifacts !== undefined) {
      fd.append('clean_ocr_artifacts', String(options.cleanOcrArtifacts));
    }
    const baseName = file.name.replace(/\.pdf$/i, '') || 'tamil_document';
    const res = await this.postFormBlob('/tamil/export/txt', fd, `${baseName}_tamil.txt`);
    let stats: TamilConversionStats | null = null;
    try {
      const raw = res.headers.get('X-Tamil-Conversion-Stats');
      if (raw) stats = JSON.parse(raw);
    } catch {
      stats = null;
    }
    return { blob: res.blob, filename: res.filename, stats };
  },

  async exportTamilDocx(
    file: File,
    options: {
      password?: string;
      pageRange?: string;
      analysisMode?: TamilAnalysisMode;
      stylePreset?: TamilStylePreset;
      includePageBorders?: boolean;
      decodeLegacyFonts?: boolean;
      cleanOcrArtifacts?: boolean;
    } = {}
  ): Promise<{ blob: Blob; filename: string; stats: TamilConversionStats | null }> {
    const fd = new FormData();
    fd.append('file', file);
    if (options.password) fd.append('password', options.password);
    if (options.pageRange) fd.append('page_range', options.pageRange);
    if (options.analysisMode) fd.append('analysis_mode', options.analysisMode);
    if (options.stylePreset) fd.append('style_preset', options.stylePreset);
    if (options.includePageBorders !== undefined) {
      fd.append('include_page_borders', String(options.includePageBorders));
    }
    if (options.decodeLegacyFonts !== undefined) {
      fd.append('decode_legacy_fonts', String(options.decodeLegacyFonts));
    }
    if (options.cleanOcrArtifacts !== undefined) {
      fd.append('clean_ocr_artifacts', String(options.cleanOcrArtifacts));
    }
    const baseName = file.name.replace(/\.pdf$/i, '') || 'tamil_document';
    const res = await this.postFormBlob('/tamil/export/docx', fd, `${baseName}_tamil.docx`);
    let stats: TamilConversionStats | null = null;
    try {
      const raw = res.headers.get('X-Tamil-Conversion-Stats');
      if (raw) stats = JSON.parse(raw);
    } catch {
      stats = null;
    }
    return { blob: res.blob, filename: res.filename, stats };
  },

  async validateTamilPdf(file: File, password?: string): Promise<TamilValidationReport> {
    const fd = new FormData();
    fd.append('file', file);
    if (password) fd.append('password', password);
    return this.postFormJson<TamilValidationReport>('/tamil/validate', fd);
  },

  async convertTamilPdfToWord(
    file: File,
    options: {
      password?: string;
      pageRange?: string;
      stylePreset?: 'preserve_template' | 'book_qa' | 'clean_document';
      includePageBorders?: boolean;
      cleanOcrArtifacts?: boolean;
      strictUnicode?: boolean;
      decodeLegacyFonts?: boolean;
      wordBoxesJson?: string;
    } = {}
  ): Promise<{ blob: Blob; filename: string; stats: TamilConversionStats | null }> {
    const fd = new FormData();
    fd.append('file', file);
    if (options.password) fd.append('password', options.password);
    if (options.pageRange) fd.append('page_range', options.pageRange);
    if (options.stylePreset) fd.append('style_preset', options.stylePreset);
    if (options.includePageBorders !== undefined) {
      fd.append('include_page_borders', String(options.includePageBorders));
    }
    if (options.cleanOcrArtifacts !== undefined) {
      fd.append('clean_ocr_artifacts', String(options.cleanOcrArtifacts));
    }
    if (options.strictUnicode !== undefined) {
      fd.append('strict_unicode', String(options.strictUnicode));
    }
    if (options.decodeLegacyFonts !== undefined) {
      fd.append('decode_legacy_fonts', String(options.decodeLegacyFonts));
    }
    if (options.wordBoxesJson) fd.append('word_boxes_json', options.wordBoxesJson);

    const baseName = file.name.replace(/\.pdf$/i, '') || 'tamil_document';
    const res = await this.postFormBlob('/tamil-pdf-to-word/convert', fd, `${baseName}_tamil.docx`);
    let stats: TamilConversionStats | null = null;
    try {
      const raw = res.headers.get('X-Tamil-Conversion-Stats');
      if (raw) stats = JSON.parse(raw);
    } catch {
      stats = null;
    }
    return { blob: res.blob, filename: res.filename, stats };
  },

  async convertTamilPdfDual(
    fileOrFormData: File | FormData,
    options: {
      password?: string;
      pageRange?: string;
      stylePreset?: 'preserve_template' | 'book_qa' | 'clean_document';
      includePageBorders?: boolean;
      cleanOcrArtifacts?: boolean;
      decodeLegacyFonts?: boolean;
      wordBoxesJson?: string;
      outputFormat?: 'json' | 'zip';
    } = {}
  ): Promise<{
    outputFormat: 'json' | 'zip';
    pdfBlob?: Blob;
    docxBlob?: Blob;
    zipBlob?: Blob;
    pdfFilename?: string;
    docxFilename?: string;
    zipFilename?: string;
    pdfSizeBytes?: number;
    docxSizeBytes?: number;
    stats: TamilConversionStats | null;
    raw?: ConvertDualJsonResponse;
  }> {
    let fd: FormData;
    let fallbackBase = 'tamil_document';
    let fmt: 'json' | 'zip' = options.outputFormat ?? 'json';

    if (fileOrFormData instanceof FormData) {
      fd = fileOrFormData;
      const fmtVal = fd.get('output_format');
      if (fmtVal === 'zip' || fmtVal === 'json') fmt = fmtVal;
      else fd.set('output_format', fmt);
      const f = fd.get('file');
      if (f instanceof File && f.name) fallbackBase = f.name.replace(/\.pdf$/i, '') || fallbackBase;
    } else {
      fd = new FormData();
      fd.append('file', fileOrFormData);
      fallbackBase = fileOrFormData.name.replace(/\.pdf$/i, '') || fallbackBase;
      if (options.password) fd.append('password', options.password);
      if (options.pageRange) fd.append('page_range', options.pageRange);
      fd.append('style_preset', options.stylePreset ?? 'preserve_template');
      fd.append(
        'include_page_borders',
        String(options.includePageBorders ?? (options.stylePreset === 'book_qa'))
      );
      fd.append('clean_ocr_artifacts', String(options.cleanOcrArtifacts ?? true));
      fd.append('decode_legacy_fonts', String(options.decodeLegacyFonts ?? true));
      if (options.wordBoxesJson) fd.append('word_boxes_json', options.wordBoxesJson);
      fd.append('output_format', fmt);
    }

    const res = await handleResponse(
      await fetch(`${API_BASE}/tamil-pdf-to-word/convert-dual`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: fd,
      })
    );

    const ct = res.headers.get('Content-Type') || '';
    if (fmt === 'zip' && !ct.includes('application/json')) {
      const zipBlob = await res.blob();
      let stats: TamilConversionStats | null = null;
      try {
        const raw = res.headers.get('X-Tamil-Conversion-Stats');
        if (raw) stats = JSON.parse(raw);
      } catch {
        stats = null;
      }
      return {
        outputFormat: 'zip',
        zipBlob,
        zipFilename: extractFilename(res, `${fallbackBase}_dual.zip`),
        stats,
      };
    }

    const data = (await res.json()) as ConvertDualJsonResponse;
    const pdfBlob = base64ToBlob(data.pdfBase64, 'application/pdf');
    const docxBlob = base64ToBlob(
      data.docxBase64,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    return {
      outputFormat: 'json',
      pdfBlob,
      docxBlob,
      pdfFilename: data.pdfFilename || `${fallbackBase}_editable.pdf`,
      docxFilename: data.docxFilename || `${fallbackBase}_tamil.docx`,
      pdfSizeBytes: data.pdfSizeBytes ?? pdfBlob.size,
      docxSizeBytes: data.docxSizeBytes ?? docxBlob.size,
      stats: (data.stats as TamilConversionStats) ?? null,
      raw: data,
    };
  },

  // ── Async Jobs & Retention ──────────────────────────────────────────────────
  async listJobs(): Promise<{ count: number; jobs: ProcessingJobRecord[] }> {
    return requestJson<{ count: number; jobs: ProcessingJobRecord[] }>('/jobs');
  },

  async createJob(fd: FormData): Promise<{ job: ProcessingJobRecord }> {
    const res = await handleResponse(
      await fetch(`${API_BASE}/jobs`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: fd,
      })
    );
    return res.json();
  },

  async getJob(jobId: string): Promise<{ job: ProcessingJobRecord }> {
    return requestJson<{ job: ProcessingJobRecord }>(`/jobs/${encodeURIComponent(jobId)}`);
  },

  async downloadJobOutput(jobId: string, fallbackFilename: string) {
    const res = await handleResponse(
      await fetch(`${API_BASE}/jobs/${encodeURIComponent(jobId)}/download`, {
        headers: getAuthHeaders(),
      })
    );
    const blob = await res.blob();
    return { blob, filename: extractFilename(res, fallbackFilename) };
  },

  async deleteJob(jobId: string): Promise<void> {
    await requestJson<void>(`/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
  },

  // ── Orchestrator (Agents, DAG Planner, Tasks, Approvals) ────────────────────
  async listAgents(): Promise<{ count: number; agents: AgentInfo[] }> {
    return requestJson<{ count: number; agents: AgentInfo[] }>('/agents');
  },

  async updateAgent(
    slug: string,
    payload: { enabled?: boolean; maxConcurrency?: number }
  ): Promise<{ agent: AgentInfo }> {
    return requestJson<{ agent: AgentInfo }>(`/agents/${encodeURIComponent(slug)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async planDagTasks(
    tasks: Array<{
      id: string;
      title: string;
      requiredCapabilities: string[];
      dependsOn: string[];
    }>
  ): Promise<DagPlanResult> {
    return requestJson<DagPlanResult>('/tasks/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tasks }),
    });
  },

  async listTasks(projectId?: string): Promise<{ count: number; tasks: TaskRecord[] }> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return requestJson<{ count: number; tasks: TaskRecord[] }>(`/tasks${qs}`);
  },

  async createTask(payload: {
    projectId: string;
    title: string;
    agentSlug?: string;
    requiredCapabilities?: string[];
    dependsOn?: string[];
    maxAttempts?: number;
  }): Promise<{ task: TaskRecord }> {
    return requestJson<{ task: TaskRecord }>('/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async transitionTask(
    taskId: string,
    payload: {
      status: TaskStatus;
      outputSummary?: string;
      error?: string;
      findings?: Array<{ classification?: string; sourceRef?: string }>;
    }
  ): Promise<{ task: TaskRecord }> {
    return requestJson<{ task: TaskRecord }>(`/tasks/${encodeURIComponent(taskId)}/transition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async cancelTask(taskId: string): Promise<{ task: TaskRecord }> {
    return requestJson<{ task: TaskRecord }>(`/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: 'POST',
    });
  },

  async listApprovals(projectId?: string): Promise<{ count: number; approvals: ApprovalInfo[] }> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return requestJson<{ count: number; approvals: ApprovalInfo[] }>(`/approvals${qs}`);
  },

  async createApproval(payload: {
    projectId: string;
    gateCode: string;
    actionDescription: string;
    reason: string;
    riskLevel: 'low' | 'medium' | 'high' | 'critical';
    requestedBy: string;
  }): Promise<{ approval: ApprovalInfo }> {
    return requestJson<{ approval: ApprovalInfo }>('/approvals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async decideApproval(
    approvalId: string,
    payload: { decision: 'approved' | 'rejected'; decidedBy: string; note?: string }
  ): Promise<{ approval: ApprovalInfo }> {
    return requestJson<{ approval: ApprovalInfo }>(`/approvals/${encodeURIComponent(approvalId)}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  // ── Analysis Engine (Projects, Permissions, Evidence, Findings, Reports, Audit) ──
  async listProjects(): Promise<{ count: number; projects: ProjectRecord[] }> {
    return requestJson<{ count: number; projects: ProjectRecord[] }>('/projects');
  },

  async getProject(projectId: string): Promise<{
    project: ProjectRecord;
    permissions: ProjectPermission[];
    permissionApproved: boolean;
  }> {
    return requestJson(`/projects/${encodeURIComponent(projectId)}`);
  },

  async createProject(payload: {
    name: string;
    targetUrl: string;
    scopeSummary: string;
    objectives?: string;
    createdBy?: string;
  }): Promise<{ project: ProjectRecord }> {
    return requestJson<{ project: ProjectRecord }>('/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async updateProject(
    projectId: string,
    payload: { name?: string; scopeSummary?: string; objectives?: string; status?: ProjectRecord['status'] }
  ): Promise<{ project: ProjectRecord }> {
    return requestJson<{ project: ProjectRecord }>(`/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async archiveProject(projectId: string): Promise<{ project: ProjectRecord }> {
    return requestJson<{ project: ProjectRecord }>(`/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    });
  },

  async submitPermission(
    projectId: string,
    payload: {
      ownershipType: 'self_owned' | 'written_authorization';
      declarationText: string;
      evidenceReference?: string;
      allowedMethods?: Array<'passive_docs' | 'manual_upload' | 'authorized_browser'>;
    }
  ): Promise<{ permission: ProjectPermission }> {
    return requestJson<{ permission: ProjectPermission }>(
      `/projects/${encodeURIComponent(projectId)}/permissions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    );
  },

  async decidePermission(
    projectId: string,
    permId: string,
    payload: { decision: 'approved' | 'rejected'; reviewedBy: string }
  ): Promise<{ permission: ProjectPermission }> {
    return requestJson<{ permission: ProjectPermission }>(
      `/projects/${encodeURIComponent(projectId)}/permissions/${encodeURIComponent(permId)}/decision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    );
  },

  async listEvidence(projectId?: string): Promise<{ count: number; evidence: EvidenceRecord[] }> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return requestJson<{ count: number; evidence: EvidenceRecord[] }>(`/evidence${qs}`);
  },

  async createEvidence(payload: {
    projectId: string;
    title: string;
    category: EvidenceRecord['category'];
    sourceRef: string;
    contentSummary?: string;
    submittedBy?: string;
  }): Promise<{ evidence: EvidenceRecord }> {
    return requestJson<{ evidence: EvidenceRecord }>('/evidence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async listFindings(projectId?: string): Promise<{ count: number; findings: FindingRecord[] }> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return requestJson<{ count: number; findings: FindingRecord[] }>(`/findings${qs}`);
  },

  async createFinding(payload: {
    projectId: string;
    evidenceId?: string | null;
    category: string;
    title: string;
    description: string;
    sourceRef: string;
    classification: 'Observed' | 'Inferred' | 'Unknown';
    confidence?: 'low' | 'medium' | 'high';
    agentId?: string | null;
  }): Promise<{ finding: FindingRecord }> {
    return requestJson<{ finding: FindingRecord }>('/findings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async updateFinding(
    findingId: string,
    payload: {
      classification?: FindingRecord['classification'];
      confidence?: FindingRecord['confidence'];
      verifiedBy?: string;
    }
  ): Promise<{ finding: FindingRecord }> {
    return requestJson<{ finding: FindingRecord }>(`/findings/${encodeURIComponent(findingId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async listReports(projectId?: string): Promise<{ count: number; reports: ReportRecord[] }> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return requestJson<{ count: number; reports: ReportRecord[] }>(`/reports${qs}`);
  },

  async generateReport(payload: {
    projectId: string;
    title?: string;
    reportType?: string;
    format?: 'markdown' | 'json';
    generatedBy?: string;
  }): Promise<{ report: ReportRecord }> {
    return requestJson<{ report: ReportRecord }>('/reports/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async listAuditEvents(): Promise<{ count: number; events: AuditEvent[] }> {
    return requestJson<{ count: number; events: AuditEvent[] }>('/audit-events');
  },
};
