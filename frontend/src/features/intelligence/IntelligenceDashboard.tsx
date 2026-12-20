import React, { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Bot, CheckCircle2, ClipboardList, FileSearch, FileText, FolderPlus,
  GitBranch, LayoutDashboard, Play, Plus, RefreshCw, ShieldAlert, ShieldCheck,
  UserCheck, XCircle,
} from 'lucide-react';
import type {
  AgentInfo, ApprovalInfo, AuditEvent, AuthUser, DagPlanResult, EvidenceRecord,
  FindingRecord, ProjectPermission, ProjectRecord, ReportRecord, TaskRecord,
  TaskStatus, ToastMessage,
} from '../../types';
import { api, downloadBlob } from '../../lib/api';

type IntelTab =
  | 'overview'
  | 'projects'
  | 'evidence'
  | 'findings'
  | 'agents'
  | 'tasks'
  | 'approvals'
  | 'reports'
  | 'audit';

const AUDIT_ROLES = new Set(['analyst', 'reviewer', 'admin']);

export const IntelligenceDashboard: React.FC<{
  currentUser?: AuthUser | null;
  onToast: (kind: ToastMessage['kind'], text: string) => void;
}> = ({ currentUser = null, onToast }) => {
  const canViewAudit = Boolean(currentUser && AUDIT_ROLES.has(currentUser.role));
  const [tab, setTab] = useState<IntelTab>('overview');
  const [loading, setLoading] = useState(false);

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [projectPermissions, setProjectPermissions] = useState<Record<string, ProjectPermission[]>>({});

  const [evidence, setEvidence] = useState<EvidenceRecord[]>([]);
  const [findings, setFindings] = useState<FindingRecord[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalInfo[]>([]);
  const [reports, setReports] = useState<ReportRecord[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);

  // Project creation form
  const [projName, setProjName] = useState('');
  const [projUrl, setProjUrl] = useState('');
  const [projScope, setProjScope] = useState('');
  const [projObjectives, setProjObjectives] = useState('');

  // Permission declaration form
  const [permOwnerType, setPermOwnerType] = useState<'self_owned' | 'written_authorization'>('self_owned');
  const [permText, setPermText] = useState('');
  const [permRef, setPermRef] = useState('');
  const [reviewerName, setReviewerName] = useState('lead-reviewer');

  // Evidence form
  const [evTitle, setEvTitle] = useState('');
  const [evCategory, setEvCategory] = useState<EvidenceRecord['category']>('note');
  const [evSourceRef, setEvSourceRef] = useState('');
  const [evSummary, setEvSummary] = useState('');

  // Finding form
  const [findCategory, setFindCategory] = useState('architecture');
  const [findTitle, setFindTitle] = useState('');
  const [findDesc, setFindDesc] = useState('');
  const [findSourceRef, setFindSourceRef] = useState('');
  const [findClass, setFindClass] = useState<'Observed' | 'Inferred' | 'Unknown'>('Observed');
  const [findConf, setFindConf] = useState<'low' | 'medium' | 'high'>('medium');

  // DAG Planner & Tasks
  const [dagInput, setDagInput] = useState(
    JSON.stringify(
      [
        { id: 't1', title: 'Discover public endpoints', requiredCapabilities: ['recon'], dependsOn: [] },
        { id: 't2', title: 'Analyze API schemas', requiredCapabilities: ['api'], dependsOn: ['t1'] },
        { id: 't3', title: 'Compile technical report', requiredCapabilities: ['docs'], dependsOn: ['t2'] },
      ],
      null,
      2
    )
  );
  const [dagResult, setDagResult] = useState<DagPlanResult | null>(null);
  const [dagPlannedTasks, setDagPlannedTasks] = useState<Array<{ id: string; title: string }>>([]);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskAgent, setTaskAgent] = useState('');
  const [taskSummaryDraft, setTaskSummaryDraft] = useState<Record<string, string>>({});

  // Approval creation form
  const [appGateCode, setAppGateCode] = useState('GATE-ACTIVE-SCAN');
  const [appActionDesc, setAppActionDesc] = useState('');
  const [appReason, setAppReason] = useState('');
  const [appRisk, setAppRisk] = useState<'low' | 'medium' | 'high' | 'critical'>('medium');
  const [appReqBy, setAppReqBy] = useState('planner-agent');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [pRes, eRes, fRes, agRes, tRes, apRes, rRes, auRes] = await Promise.allSettled([
        api.listProjects(),
        api.listEvidence(),
        api.listFindings(),
        api.listAgents(),
        api.listTasks(),
        api.listApprovals(),
        api.listReports(),
        canViewAudit ? api.listAuditEvents() : Promise.resolve({ count: 0, events: [] }),
      ]);

      if (pRes.status === 'fulfilled') {
        const list = pRes.value.projects || [];
        setProjects(list);
        if (!selectedProjectId && list[0]?.id) setSelectedProjectId(list[0].id);
      }
      if (eRes.status === 'fulfilled') setEvidence(eRes.value.evidence || []);
      if (fRes.status === 'fulfilled') setFindings(fRes.value.findings || []);
      if (agRes.status === 'fulfilled') setAgents(agRes.value.agents || []);
      if (tRes.status === 'fulfilled') setTasks(tRes.value.tasks || []);
      if (apRes.status === 'fulfilled') setApprovals(apRes.value.approvals || []);
      if (rRes.status === 'fulfilled') setReports(rRes.value.reports || []);
      if (auRes.status === 'fulfilled') setAuditEvents(auRes.value.events || []);
      else setAuditEvents([]);
    } finally {
      setLoading(false);
    }
  }, [selectedProjectId, canViewAudit]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadProjectPermissions = async (projectId: string) => {
    try {
      const detail = await api.getProject(projectId);
      setProjectPermissions((prev) => ({ ...prev, [projectId]: detail.permissions || [] }));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (selectedProjectId) {
      void loadProjectPermissions(selectedProjectId);
    }
  }, [selectedProjectId]);

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.createProject({
        name: projName,
        targetUrl: projUrl,
        scopeSummary: projScope,
        objectives: projObjectives,
      });
      setProjName('');
      setProjUrl('');
      setProjScope('');
      setProjObjectives('');
      setSelectedProjectId(res.project.id);
      onToast('success', `Draft project "${res.project.name}" created.`);
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not create project.');
    }
  };

  const handleSubmitPermission = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) return onToast('warning', 'Select a project first.');
    try {
      await api.submitPermission(selectedProjectId, {
        ownershipType: permOwnerType,
        declarationText: permText,
        evidenceReference: permRef,
        allowedMethods: ['passive_docs', 'manual_upload'],
      });
      setPermText('');
      setPermRef('');
      onToast('success', 'Authorization declaration submitted.');
      await loadProjectPermissions(selectedProjectId);
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not submit authorization.');
    }
  };

  const handleDecidePermission = async (projectId: string, permId: string, decision: 'approved' | 'rejected') => {
    try {
      await api.decidePermission(projectId, permId, { decision, reviewedBy: reviewerName || 'lead-reviewer' });
      onToast('success', `Permission ${decision}.`);
      await loadProjectPermissions(projectId);
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not decide permission.');
    }
  };

  const handleActivateProject = async (projectId: string, status: ProjectRecord['status']) => {
    try {
      if (status === 'archived') {
        await api.archiveProject(projectId);
      } else {
        await api.updateProject(projectId, { status });
      }
      onToast('success', `Project updated to ${status}.`);
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not update project status.');
    }
  };

  const handleCreateEvidence = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) return onToast('warning', 'Create or select a project first.');
    try {
      await api.createEvidence({
        projectId: selectedProjectId,
        title: evTitle,
        category: evCategory,
        sourceRef: evSourceRef,
        contentSummary: evSummary,
      });
      setEvTitle('');
      setEvSourceRef('');
      setEvSummary('');
      onToast('success', 'Evidence recorded.');
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not record evidence.');
    }
  };

  const handleCreateFinding = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) return onToast('warning', 'Create or select a project first.');
    try {
      await api.createFinding({
        projectId: selectedProjectId,
        category: findCategory,
        title: findTitle,
        description: findDesc,
        sourceRef: findSourceRef,
        classification: findClass,
        confidence: findConf,
      });
      setFindTitle('');
      setFindDesc('');
      setFindSourceRef('');
      onToast('success', 'Finding recorded.');
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not create finding.');
    }
  };

  const handleVerifyFinding = async (findingId: string) => {
    try {
      await api.updateFinding(findingId, {
        classification: 'Verified',
        verifiedBy: reviewerName || 'lead-reviewer',
      });
      onToast('success', 'Finding promoted to Verified.');
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not verify finding.');
    }
  };

  const handleToggleAgent = async (agent: AgentInfo) => {
    try {
      await api.updateAgent(agent.slug, { enabled: !agent.enabled });
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not toggle agent.');
    }
  };

  const handleConcurrencyChange = async (agent: AgentInfo, maxConcurrency: number) => {
    try {
      await api.updateAgent(agent.slug, { maxConcurrency });
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not update agent concurrency.');
    }
  };

  const handlePlanDag = async () => {
    try {
      const parsed = JSON.parse(dagInput);
      const res = await api.planDagTasks(parsed);
      setDagPlannedTasks(Array.isArray(parsed) ? parsed : []);
      setDagResult(res);
      onToast('success', `Computed ${res.waveCount} topological execution wave(s).`);
    } catch (err: any) {
      onToast('error', err?.message || 'DAG planning failed.');
    }
  };

  const handleCreateTask = async (e: FormEvent) => {
    e.preventDefault();
    const pid = selectedProjectId || 'default-project';
    try {
      await api.createTask({
        projectId: pid,
        title: taskTitle,
        agentSlug: taskAgent || undefined,
      });
      setTaskTitle('');
      onToast('success', 'Task created.');
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not create task.');
    }
  };

  const handleTransitionTask = async (task: TaskRecord, nextStatus: TaskStatus) => {
    try {
      if (nextStatus === 'Cancelled') {
        await api.cancelTask(task.id);
      } else {
        await api.transitionTask(task.id, {
          status: nextStatus,
          outputSummary:
            nextStatus === 'Completed'
              ? taskSummaryDraft[task.id]?.trim() || 'Completed analysis output verified.'
              : undefined,
          error: nextStatus === 'Failed' ? 'Operator marked failed' : undefined,
        });
      }
      onToast('success', `Task transitioned to ${nextStatus}.`);
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Task transition blocked.');
    }
  };

  const handleCreateApproval = async (e: FormEvent) => {
    e.preventDefault();
    const pid = selectedProjectId || 'default-project';
    try {
      await api.createApproval({
        projectId: pid,
        gateCode: appGateCode,
        actionDescription: appActionDesc,
        reason: appReason,
        riskLevel: appRisk,
        requestedBy: appReqBy,
      });
      setAppActionDesc('');
      setAppReason('');
      onToast('success', 'Approval gate request queued.');
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Could not queue approval.');
    }
  };

  const handleApprovalDecision = async (id: string, decision: 'approved' | 'rejected') => {
    try {
      await api.decideApproval(id, {
        decision,
        decidedBy: reviewerName || 'lead-reviewer',
      });
      onToast('success', `Approval ${decision}.`);
      await loadAll();
    } catch (err: any) {
      onToast('error', err?.message || 'Approval decision blocked.');
    }
  };

  const handleGenerateReport = async (projectId: string, format: 'markdown' | 'json') => {
    try {
      await api.generateReport({ projectId, format });
      onToast('success', `Generated ${format.toUpperCase()} report.`);
      await loadAll();
      setTab('reports');
    } catch (err: any) {
      onToast('error', err?.message || 'Could not generate report.');
    }
  };

  const navTabs: { id: IntelTab; label: string; icon: React.ReactNode }[] = [
    { id: 'overview', label: 'Overview', icon: <LayoutDashboard size={14} /> },
    { id: 'projects', label: 'Projects', icon: <FolderPlus size={14} /> },
    { id: 'evidence', label: 'Evidence', icon: <FileSearch size={14} /> },
    { id: 'findings', label: 'Findings', icon: <ShieldCheck size={14} /> },
    { id: 'agents', label: 'Agents (12)', icon: <Bot size={14} /> },
    { id: 'tasks', label: 'DAG & Tasks', icon: <GitBranch size={14} /> },
    { id: 'approvals', label: 'Approvals', icon: <UserCheck size={14} /> },
    { id: 'reports', label: 'Reports', icon: <FileText size={14} /> },
    { id: 'audit', label: 'Audit Log', icon: <ClipboardList size={14} /> },
  ];

  const activeProjects = projects.filter((p) => p.status === 'active').length;
  const enabledAgents = agents.filter((a) => a.enabled).length;
  const pendingApprovals = approvals.filter((a) => a.status === 'pending').length;
  const verifiedFindings = findings.filter((f) => f.classification === 'Verified').length;

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold flex items-center gap-2">
            <ShieldCheck size={22} style={{ color: 'var(--accent)' }} /> Document Intelligence &amp; Orchestrator
          </h2>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            Permission-gated analysis projects, evidence, findings verification, 12-agent DAG scheduler, and audit log.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <label className="text-xs flex items-center gap-1.5">
            <span style={{ color: 'var(--text-muted)' }}>Reviewer:</span>
            <input
              value={reviewerName}
              onChange={(e) => setReviewerName(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-xs w-32"
              style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
            />
          </label>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
        </div>
      </div>

      {/* Sub-Navigation Pills */}
      <div className="flex flex-wrap gap-1.5 pb-1">
        {navTabs.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition-colors"
              style={{
                background: active ? 'var(--accent)' : 'var(--surface)',
                color: active ? 'var(--accent-fg)' : 'var(--text-muted)',
                borderColor: active ? 'var(--accent)' : 'var(--border)',
              }}
            >
              {item.icon}
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Overview */}
      {tab === 'overview' && (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: 'Active Projects', value: activeProjects, sub: `${projects.length} total` },
              { label: 'Enabled Agents', value: enabledAgents, sub: `${agents.length} registered` },
              { label: 'Pending Approvals', value: pendingApprovals, sub: `${approvals.length} total gates` },
              { label: 'Verified Findings', value: verifiedFindings, sub: `${findings.length} total findings` },
            ].map((kpi) => (
              <div
                key={kpi.label}
                className="rounded-2xl border p-5"
                style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-sm)' }}
              >
                <p className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>{kpi.label}</p>
                <p className="mt-2 text-3xl font-bold font-mono-num">{kpi.value}</p>
                <p className="mt-1 text-[11px]" style={{ color: 'var(--text-subtle)' }}>{kpi.sub}</p>
              </div>
            ))}
          </div>

          <div
            className="rounded-2xl border p-5 flex items-start gap-3 text-xs"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            <ShieldAlert size={18} className="shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
            <div>
              <p className="font-semibold text-sm" style={{ color: 'var(--text)' }}>
                Governance Guardrails Active
              </p>
              <p className="mt-1 leading-relaxed">
                Projects remain in <strong>draft</strong> until an authorization declaration is approved. Findings must originate as <strong>Observed</strong>, <strong>Inferred</strong>, or <strong>Unknown</strong> and require a named reviewer to promote to <strong>Verified</strong>. Self-approval is blocked on all approval gates.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Projects & Permissions */}
      {tab === 'projects' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateProject}
            className="rounded-2xl border p-5 grid gap-3 sm:grid-cols-2"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <h3 className="sm:col-span-2 font-semibold text-sm">Create Draft Analysis Project</h3>
            <input
              required
              minLength={2}
              aria-label="Project name"
              value={projName}
              onChange={(e) => setProjName(e.target.value)}
              placeholder="Project name"
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <input
              required
              type="url"
              aria-label="Target URL"
              value={projUrl}
              onChange={(e) => setProjUrl(e.target.value)}
              placeholder="https://authorized-target.example"
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <input
              required
              minLength={5}
              aria-label="Scope and authorization summary"
              value={projScope}
              onChange={(e) => setProjScope(e.target.value)}
              placeholder="Scope and authorization summary (min 5 chars)"
              className="sm:col-span-2 rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <input
              aria-label="Objectives"
              value={projObjectives}
              onChange={(e) => setProjObjectives(e.target.value)}
              placeholder="Objectives (optional)"
              className="sm:col-span-2 rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <div>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-xs font-semibold"
                style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                Create Draft Project
              </button>
            </div>
          </form>

          <div className="space-y-4">
            {projects.map((p) => {
              const isSel = selectedProjectId === p.id;
              const perms = projectPermissions[p.id] || [];
              return (
                <div
                  key={p.id}
                  className="rounded-2xl border p-5 space-y-4"
                  style={{
                    background: 'var(--surface)',
                    borderColor: isSel ? 'var(--accent)' : 'var(--border)',
                  }}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setSelectedProjectId(p.id)}
                          className="font-bold text-base hover:underline text-start"
                        >
                          {p.name}
                        </button>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize" style={{ background: 'var(--surface-alt)' }}>
                          {p.status}
                        </span>
                        {p.permissionApproved && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold" style={{ background: 'var(--accent-soft)', color: 'var(--success)' }}>
                            <CheckCircle2 size={12} /> Authorized
                          </span>
                        )}
                      </div>
                      <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>{p.targetUrl}</p>
                      <p className="text-xs mt-1">{p.scopeSummary}</p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {p.status !== 'active' && (
                        <button
                          type="button"
                          onClick={() => void handleActivateProject(p.id, 'active')}
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold"
                          style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
                        >
                          Activate
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleGenerateReport(p.id, 'markdown')}
                        className="px-3 py-1.5 rounded-lg border text-xs font-semibold"
                        style={{ borderColor: 'var(--border-strong)' }}
                      >
                        Report (MD)
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleGenerateReport(p.id, 'json')}
                        className="px-3 py-1.5 rounded-lg border text-xs font-semibold"
                        style={{ borderColor: 'var(--border-strong)' }}
                      >
                        Report (JSON)
                      </button>
                      {p.status !== 'archived' && (
                        <button
                          type="button"
                          onClick={() => void handleActivateProject(p.id, 'archived')}
                          className="px-3 py-1.5 rounded-lg border text-xs font-semibold"
                          style={{ borderColor: 'var(--border)', color: 'var(--danger)' }}
                        >
                          Archive
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Permission Declaration Area for Selected Project */}
                  {isSel && (
                    <div className="pt-3 border-t space-y-3" style={{ borderColor: 'var(--border)' }}>
                      <h4 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                        Authorization Declarations ({perms.length})
                      </h4>
                      {perms.map((pm) => (
                        <div
                          key={pm.id}
                          className="rounded-xl border p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                          style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                        >
                          <div>
                            <span className="font-semibold">{pm.ownershipType}</span> • <span className="capitalize">{pm.status}</span>
                            <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>{pm.declarationText}</p>
                          </div>
                          {pm.status === 'pending' && (
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleDecidePermission(p.id, pm.id, 'approved')}
                                className="px-2.5 py-1 rounded-lg text-white font-semibold"
                                style={{ background: 'var(--success)' }}
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDecidePermission(p.id, pm.id, 'rejected')}
                                className="px-2.5 py-1 rounded-lg text-white font-semibold"
                                style={{ background: 'var(--danger)' }}
                              >
                                Reject
                              </button>
                            </div>
                          )}
                        </div>
                      ))}

                      <form onSubmit={handleSubmitPermission} className="grid sm:grid-cols-3 gap-2 text-xs">
                        <select
                          aria-label="Ownership type"
                          value={permOwnerType}
                          onChange={(e) => setPermOwnerType(e.target.value as any)}
                          className="rounded-lg border px-2.5 py-2"
                          style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                        >
                          <option value="self_owned">self_owned</option>
                          <option value="written_authorization">written_authorization</option>
                        </select>
                        <input
                          required
                          minLength={10}
                          aria-label="Declaration text"
                          value={permText}
                          onChange={(e) => setPermText(e.target.value)}
                          placeholder="Declaration text (min 10 chars)"
                          className="rounded-lg border px-2.5 py-2"
                          style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                        />
                        <div className="flex gap-2">
                          <input
                            aria-label="Evidence reference"
                            value={permRef}
                            onChange={(e) => setPermRef(e.target.value)}
                            placeholder="Evidence ref"
                            className="flex-1 min-w-0 rounded-lg border px-2.5 py-2"
                            style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                          />
                          <button
                            type="submit"
                            className="px-3 py-2 rounded-lg font-semibold shrink-0"
                            style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
                          >
                            Submit
                          </button>
                        </div>
                      </form>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Evidence */}
      {tab === 'evidence' && (
        <div className="space-y-5">
          <form
            onSubmit={handleCreateEvidence}
            className="rounded-2xl border p-5 grid gap-3 sm:grid-cols-2"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <h3 className="sm:col-span-2 font-semibold text-sm">Record Evidence Item</h3>
            <select
              aria-label="Evidence project"
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            >
              <option value="">Select Project…</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <select
              aria-label="Evidence category"
              value={evCategory}
              onChange={(e) => setEvCategory(e.target.value as any)}
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            >
              {(['note', 'pdf', 'markdown', 'image', 'screenshot', 'json', 'openapi'] as const).map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <input
              required
              minLength={2}
              aria-label="Evidence title"
              value={evTitle}
              onChange={(e) => setEvTitle(e.target.value)}
              placeholder="Evidence title"
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <input
              required
              minLength={2}
              aria-label="Evidence source reference"
              value={evSourceRef}
              onChange={(e) => setEvSourceRef(e.target.value)}
              placeholder="Source reference (e.g. docs/openapi.json)"
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <textarea
              rows={2}
              aria-label="Evidence content summary"
              value={evSummary}
              onChange={(e) => setEvSummary(e.target.value)}
              placeholder="Content summary"
              className="sm:col-span-2 rounded-xl border p-3 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <div>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-xs font-semibold"
                style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                Add Evidence
              </button>
            </div>
          </form>

          <div className="space-y-3">
            {evidence.map((ev) => (
              <div key={ev.id} className="rounded-2xl border p-4 text-sm" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{ev.title}</span>
                  <span className="text-[11px] px-2 py-0.5 rounded-full uppercase" style={{ background: 'var(--surface-alt)' }}>{ev.category}</span>
                </div>
                <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>{ev.contentSummary}</p>
                <p className="text-[11px] font-mono mt-2" style={{ color: 'var(--text-subtle)' }}>Source: {ev.sourceRef}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Findings */}
      {tab === 'findings' && (
        <div className="space-y-5">
          <form
            onSubmit={handleCreateFinding}
            className="rounded-2xl border p-5 grid gap-3 sm:grid-cols-2"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <h3 className="sm:col-span-2 font-semibold text-sm">Record Finding (Observed / Inferred / Unknown)</h3>
            <select
              aria-label="Finding project"
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            >
              <option value="">Select Project…</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="Finding classification"
                value={findClass}
                onChange={(e) => setFindClass(e.target.value as any)}
                className="rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              >
                <option value="Observed">Observed</option>
                <option value="Inferred">Inferred</option>
                <option value="Unknown">Unknown</option>
              </select>
              <select
                aria-label="Finding confidence"
                value={findConf}
                onChange={(e) => setFindConf(e.target.value as any)}
                className="rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              >
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </select>
            </div>
            <input
              required
              minLength={2}
              aria-label="Finding category"
              value={findCategory}
              onChange={(e) => setFindCategory(e.target.value)}
              placeholder="Category"
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <input
              required
              minLength={2}
              aria-label="Finding source reference"
              value={findSourceRef}
              onChange={(e) => setFindSourceRef(e.target.value)}
              placeholder="Source ref"
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <input
              required
              minLength={2}
              aria-label="Finding title"
              value={findTitle}
              onChange={(e) => setFindTitle(e.target.value)}
              placeholder="Finding title"
              className="sm:col-span-2 rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <textarea
              required
              minLength={5}
              rows={2}
              aria-label="Finding description"
              value={findDesc}
              onChange={(e) => setFindDesc(e.target.value)}
              placeholder="Description (min 5 chars)"
              className="sm:col-span-2 rounded-xl border p-3 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <div>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-xs font-semibold"
                style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                Record Finding
              </button>
            </div>
          </form>

          <div className="space-y-3">
            {findings.map((f) => (
              <div key={f.id} className="rounded-2xl border p-4 flex flex-wrap items-start justify-between gap-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className="px-2.5 py-0.5 rounded-full text-xs font-semibold"
                      style={{
                        background: 'var(--surface-alt)',
                        color: f.classification === 'Verified' ? 'var(--success)' : 'var(--accent)',
                      }}
                    >
                      {f.classification}
                    </span>
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{f.category} • {f.confidence}</span>
                  </div>
                  <h4 className="font-semibold text-sm">{f.title}</h4>
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{f.description}</p>
                  <p className="text-[11px] font-mono" style={{ color: 'var(--text-subtle)' }}>Source: {f.sourceRef}</p>
                </div>
                {f.classification !== 'Verified' && (
                  <button
                    type="button"
                    onClick={() => void handleVerifyFinding(f.id)}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white shrink-0"
                    style={{ background: 'var(--success)' }}
                  >
                    Verify Finding
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Agents */}
      {tab === 'agents' && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {agents.map((ag) => (
            <div key={ag.slug} className="flex flex-col rounded-2xl border p-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-semibold text-sm">{ag.displayName}</h4>
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                  style={{
                    background: 'var(--surface-alt)',
                    color: ag.enabled ? 'var(--success)' : 'var(--text-subtle)',
                  }}
                >
                  {ag.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>{ag.specialty}</p>
              <p className="mt-2 text-[11px] font-mono truncate" style={{ color: 'var(--text-subtle)' }}>
                Owns: {ag.ownedPaths.join(', ')}
              </p>
              <div className="mt-4 flex items-center justify-between border-t pt-3 text-xs" style={{ borderColor: 'var(--border)' }}>
                <label className="flex items-center gap-1.5">
                  <span>Concurrency:</span>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={ag.maxConcurrency}
                    onChange={(e) => void handleConcurrencyChange(ag, Math.max(1, Math.min(8, Number(e.target.value))))}
                    className="w-12 rounded border px-1.5 py-0.5 text-center"
                    style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void handleToggleAgent(ag)}
                  className="rounded-lg border px-2.5 py-1 font-semibold"
                  style={{ borderColor: 'var(--border-strong)' }}
                >
                  {ag.enabled ? 'Disable' : 'Enable'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* DAG Planner & Tasks */}
      {tab === 'tasks' && (
        <div className="space-y-6">
          <div className="rounded-2xl border p-5 space-y-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold text-sm flex items-center gap-2">
                <GitBranch size={16} style={{ color: 'var(--accent)' }} /> Topological DAG Wave Planner
              </h3>
              <button
                type="button"
                onClick={() => void handlePlanDag()}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold"
                style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                <Play size={13} /> Compute Waves
              </button>
            </div>
            <textarea
              rows={6}
              aria-label="DAG task graph JSON"
              value={dagInput}
              onChange={(e) => setDagInput(e.target.value)}
              className="w-full rounded-xl border p-3 font-mono text-xs"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            {dagResult && (
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
                {dagResult.waves.map((wave, wi) => (
                  <div key={wave.waveIndex ?? wi} className="rounded-xl border p-3 text-xs space-y-1.5" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
                    <div className="font-bold" style={{ color: 'var(--accent)' }}>Wave {(wave.waveIndex ?? wi) + 1}</div>
                    {(wave.taskIds || []).map((taskId, itemIdx) => {
                      const assign = dagResult.assignments?.find((a) => a.taskId === taskId);
                      const planned = dagPlannedTasks.find((t) => t.id === taskId);
                      const title = planned?.title || assign?.title || taskId;
                      const agentName = assign?.selectedAgent || assign?.agentSlug || 'unassigned';
                      return (
                        <div key={taskId ?? itemIdx} className="rounded border p-2" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                          <div className="font-semibold">{title}</div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            ID: {taskId} • Agent: {agentName}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>

          <form
            onSubmit={handleCreateTask}
            className="rounded-2xl border p-5 flex flex-wrap gap-3 items-end"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <label className="flex-1 min-w-[200px] text-xs">
              <span className="font-semibold">New Task Title</span>
              <input
                required
                minLength={2}
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder="Verify OpenAPI headers"
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              />
            </label>
            <label className="w-48 text-xs">
              <span className="font-semibold">Agent (optional)</span>
              <select
                value={taskAgent}
                onChange={(e) => setTaskAgent(e.target.value)}
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
              >
                <option value="">Auto-select</option>
                {agents.map((a) => (
                  <option key={a.slug} value={a.slug}>{a.slug}</option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold"
              style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              <Plus size={14} /> Create Task
            </button>
          </form>

          <div className="space-y-3">
            {tasks.map((tk) => (
              <div key={tk.id} className="rounded-2xl border p-4 space-y-2 text-xs" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-sm">{tk.title}</span>
                    <span className="ms-2 px-2 py-0.5 rounded-full font-semibold" style={{ background: 'var(--surface-alt)', color: 'var(--accent)' }}>
                      {tk.status}
                    </span>
                  </div>
                  <span style={{ color: 'var(--text-muted)' }}>
                    Agent: {tk.agentSlug || 'none'} • Attempt {tk.attemptCount}/{tk.maxAttempts}
                  </span>
                </div>

                {tk.status === 'Running' && (
                  <input
                    aria-label={`Completion output summary for ${tk.title}`}
                    value={taskSummaryDraft[tk.id] || ''}
                    onChange={(e) => setTaskSummaryDraft((p) => ({ ...p, [tk.id]: e.target.value }))}
                    placeholder="Completion output summary (required for Completed)"
                    className="w-full rounded-lg border px-2.5 py-1.5"
                    style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
                  />
                )}

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {tk.status === 'Pending' && (
                    <button onClick={() => void handleTransitionTask(tk, 'Assigned')} className="px-2.5 py-1 rounded border font-semibold" style={{ borderColor: 'var(--border-strong)' }}>Assign</button>
                  )}
                  {(tk.status === 'Assigned' || tk.status === 'Waiting for approval') && (
                    <button onClick={() => void handleTransitionTask(tk, 'Running')} className="px-2.5 py-1 rounded border font-semibold" style={{ borderColor: 'var(--border-strong)' }}>Start Running</button>
                  )}
                  {tk.status === 'Running' && (
                    <>
                      <button onClick={() => void handleTransitionTask(tk, 'Waiting for approval')} className="px-2.5 py-1 rounded border font-semibold" style={{ borderColor: 'var(--border-strong)' }}>Wait Approval</button>
                      <button onClick={() => void handleTransitionTask(tk, 'Completed')} className="px-2.5 py-1 rounded text-white font-semibold" style={{ background: 'var(--success)' }}>Complete</button>
                      <button onClick={() => void handleTransitionTask(tk, 'Failed')} className="px-2.5 py-1 rounded text-white font-semibold" style={{ background: 'var(--danger)' }}>Fail</button>
                    </>
                  )}
                  {tk.status === 'Failed' && (
                    <button onClick={() => void handleTransitionTask(tk, 'Assigned')} className="px-2.5 py-1 rounded border font-semibold" style={{ borderColor: 'var(--border-strong)' }}>Retry (Assign)</button>
                  )}
                  {!['Completed', 'Cancelled'].includes(tk.status) && (
                    <button onClick={() => void handleTransitionTask(tk, 'Cancelled')} className="px-2.5 py-1 rounded border" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>Cancel</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Approvals */}
      {tab === 'approvals' && (
        <div className="space-y-5">
          <form
            onSubmit={handleCreateApproval}
            className="rounded-2xl border p-5 grid gap-3 sm:grid-cols-2"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
          >
            <h3 className="sm:col-span-2 font-semibold text-sm">Request Approval Gate</h3>
            <input
              required
              aria-label="Gate code"
              value={appGateCode}
              onChange={(e) => setAppGateCode(e.target.value)}
              placeholder="Gate code"
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <select
              aria-label="Risk level"
              value={appRisk}
              onChange={(e) => setAppRisk(e.target.value as any)}
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            >
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
              <option value="critical">critical</option>
            </select>
            <input
              required
              minLength={5}
              aria-label="Action description"
              value={appActionDesc}
              onChange={(e) => setAppActionDesc(e.target.value)}
              placeholder="Action description (min 5 chars)"
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <input
              required
              aria-label="Requested by"
              value={appReqBy}
              onChange={(e) => setAppReqBy(e.target.value)}
              placeholder="Requested by"
              className="rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <input
              required
              minLength={5}
              aria-label="Reason or justification"
              value={appReason}
              onChange={(e) => setAppReason(e.target.value)}
              placeholder="Reason / justification (min 5 chars)"
              className="sm:col-span-2 rounded-xl border px-3 py-2 text-sm"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            />
            <div>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-xs font-semibold"
                style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                Create Approval Request
              </button>
            </div>
          </form>

          <div className="space-y-3">
            {approvals.map((ap) => (
              <div key={ap.id} className="rounded-2xl border p-4 space-y-2" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded px-2 py-0.5 font-mono text-xs font-semibold" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                      {ap.gateCode}
                    </span>
                    <h4 className="font-semibold text-sm">{ap.actionDescription}</h4>
                  </div>
                  <span className="rounded-full px-2.5 py-0.5 text-xs capitalize" style={{ background: 'var(--surface-alt)' }}>
                    {ap.status}
                  </span>
                </div>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{ap.reason}</p>
                <p className="text-[11px]" style={{ color: 'var(--text-subtle)' }}>
                  Requested by: {ap.requestedBy} • Risk: {ap.riskLevel}
                  {ap.decidedBy ? ` • Decided by: ${ap.decidedBy}` : ''}
                </p>
                {ap.status === 'pending' && (
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleApprovalDecision(ap.id, 'approved')}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-white"
                      style={{ background: 'var(--success)' }}
                    >
                      <CheckCircle2 size={13} /> Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleApprovalDecision(ap.id, 'rejected')}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-white"
                      style={{ background: 'var(--danger)' }}
                    >
                      <XCircle size={13} /> Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Reports */}
      {tab === 'reports' && (
        <div className="space-y-4">
          {reports.length === 0 ? (
            <div className="rounded-2xl border p-8 text-center text-sm" style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
              No reports generated yet. Open Projects to generate a Markdown or JSON report.
            </div>
          ) : (
            reports.map((r) => (
              <article key={r.id} className="rounded-2xl border p-5 space-y-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-base">{r.title}</h3>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{new Date(r.createdAt).toLocaleString()}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const ext = r.format === 'json' ? 'json' : 'md';
                      downloadBlob(new Blob([r.content], { type: 'text/plain;charset=utf-8' }), `chuvadi-report-${r.id.slice(0, 8)}.${ext}`);
                    }}
                    className="px-3 py-1.5 rounded-lg border text-xs font-semibold"
                    style={{ borderColor: 'var(--border-strong)' }}
                  >
                    Download
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-xl p-4 text-xs" style={{ background: 'var(--surface-alt)', color: 'var(--text)' }}>
                  {r.content}
                </pre>
              </article>
            ))
          )}
        </div>
      )}

      {/* Audit Log */}
      {tab === 'audit' && (
        !canViewAudit ? (
          <div
            className="rounded-2xl border p-5 flex items-start gap-3 text-xs"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            <ShieldAlert size={18} className="shrink-0 mt-0.5" style={{ color: 'var(--warning)' }} />
            <div>
              <p className="font-semibold text-sm" style={{ color: 'var(--text)' }}>
                Role-Restricted Audit Log
              </p>
              <p className="mt-1 leading-relaxed">
                Viewing immutable audit events requires an authenticated session with the <code>analyst</code>, <code>reviewer</code>, or <code>admin</code> role.
                {currentUser ? ` Current signed-in role: "${currentUser.role}".` : ' Sign in with an authorized account to view audit logs.'}
              </p>
            </div>
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
            <table className="w-full text-start text-sm">
              <thead className="border-b text-xs uppercase" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                <tr>
                  <th className="px-4 py-3 text-start">Action</th>
                  <th className="px-4 py-3 text-start">Actor</th>
                  <th className="px-4 py-3 text-start">Outcome</th>
                  <th className="px-4 py-3 text-start">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
                {auditEvents.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center" style={{ color: 'var(--text-muted)' }}>
                      No audit events recorded yet.
                    </td>
                  </tr>
                ) : (
                  auditEvents.map((ev) => (
                    <tr key={ev.id}>
                      <td className="px-4 py-3 font-mono text-xs">{ev.action}</td>
                      <td className="px-4 py-3 text-xs">{ev.actor}</td>
                      <td className="px-4 py-3 text-xs capitalize">{ev.outcome}</td>
                      <td className="px-4 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                        {new Date(ev.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )
      )}
    </div>
  );
};
