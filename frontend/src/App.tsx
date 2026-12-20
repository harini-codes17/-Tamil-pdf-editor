import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Home, Clock, Star, Wrench, Workflow, Keyboard, Settings,
  Search, FolderOpen, Sun, Moon, ImagePlus, Layers, Scissors, Minimize2,
  FileText, Menu, X, Trash2, Languages, Briefcase, ShieldCheck, UserCircle2,
  Info, Shield,
} from 'lucide-react';
import type {
  AppSettings, AuthSession, FlowDefinition, NavSection, RecentFileEntry,
  TabSession, ToastMessage, ToolId,
} from './types';
import { api, ApiError } from './lib/api';
import {
  formatBytes, loadAuthSession, loadAuthToken, loadFlows, loadRecents, loadSettings, loadSignatures,
  saveAuthSession, saveFlows, saveRecents, saveSettings, saveSignatures,
} from './lib/storage';
import { TOOL_CATALOG } from './lib/toolCatalog';
import { getLangDir, SUPPORTED_LANGUAGES, t } from './i18n/translations';
import { ChuvadiLogo } from './components/ChuvadiLogo';
import { FileDropzone, PasswordModal, ToastStack } from './components/Common';
import { AuthModal } from './components/AuthModal';
import { AboutView, SecurityView } from './components/InfoModalOrView';
import { ToolsHub } from './features/tools/ToolsHub';
import { ToolWorkspace } from './features/tools/ToolWorkspace';
import { PdfEditorWorkspace } from './features/editor/PdfEditorWorkspace';
import { FlowsManager } from './features/flows/FlowsManager';
import { TamilStudioView, type TamilTab } from './features/tamil/TamilStudioView';
import { JobsView } from './features/jobs/JobsView';
import { IntelligenceDashboard } from './features/intelligence/IntelligenceDashboard';
import { SettingsView, ShortcutsView } from './features/settings/SettingsAndShortcuts';

const VALID_TOOL_IDS = new Set<string>(TOOL_CATALOG.map((item) => item.id));

function parseLocationRoute(): {
  nav: NavSection;
  activeTool: ToolId | null;
  tamilTab: TamilTab;
} {
  if (typeof window === 'undefined') {
    return { nav: 'home', activeTool: null, tamilTab: 'converter' };
  }
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(window.location.search);

  if (path === '/' || path === '') return { nav: 'home', activeTool: null, tamilTab: 'converter' };
  if (path === '/recent') return { nav: 'recent', activeTool: null, tamilTab: 'converter' };
  if (path === '/starred') return { nav: 'starred', activeTool: null, tamilTab: 'converter' };
  if (path === '/tamil') {
    const tabParam = params.get('tab');
    return {
      nav: 'tamil',
      activeTool: null,
      tamilTab: tabParam === 'validator' ? 'validator' : 'converter',
    };
  }
  if (path === '/flows') return { nav: 'flows', activeTool: null, tamilTab: 'converter' };
  if (path === '/jobs') return { nav: 'jobs', activeTool: null, tamilTab: 'converter' };
  if (path === '/intelligence') return { nav: 'intelligence', activeTool: null, tamilTab: 'converter' };
  if (path === '/editor') return { nav: 'editor', activeTool: null, tamilTab: 'converter' };
  if (path === '/shortcuts') return { nav: 'shortcuts', activeTool: null, tamilTab: 'converter' };
  if (path === '/settings') return { nav: 'settings', activeTool: null, tamilTab: 'converter' };
  if (path === '/security') return { nav: 'security', activeTool: null, tamilTab: 'converter' };
  if (path === '/about') return { nav: 'about', activeTool: null, tamilTab: 'converter' };
  if (path === '/tools') return { nav: 'tools', activeTool: null, tamilTab: 'converter' };

  if (path.startsWith('/tools/')) {
    const slug = path.slice('/tools/'.length);
    if (slug === 'tamil_validate') return { nav: 'tamil', activeTool: null, tamilTab: 'validator' };
    if (slug === 'tamil_pdf_to_word') return { nav: 'tamil', activeTool: null, tamilTab: 'converter' };
    if (VALID_TOOL_IDS.has(slug)) {
      return { nav: 'tools', activeTool: slug as ToolId, tamilTab: 'converter' };
    }
    return { nav: 'tools', activeTool: null, tamilTab: 'converter' };
  }

  return { nav: 'home', activeTool: null, tamilTab: 'converter' };
}

function buildRoutePath(nav: NavSection, activeTool: ToolId | null, tamilTab: TamilTab): string {
  if (nav === 'home') return '/';
  if (nav === 'tools') return activeTool ? `/tools/${activeTool}` : '/tools';
  if (nav === 'tamil') return tamilTab === 'validator' ? '/tamil?tab=validator' : '/tamil';
  return `/${nav}`;
}

export default function App() {
  const initialRoute = parseLocationRoute();
  const [nav, setNav] = useState<NavSection>(initialRoute.nav);
  const [activeTool, setActiveTool] = useState<ToolId | null>(initialRoute.activeTool);
  const [tamilTab, setTamilTab] = useState<TamilTab>(initialRoute.tamilTab);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');

  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [recents, setRecents] = useState<RecentFileEntry[]>(() => loadRecents());
  const [flows, setFlows] = useState<FlowDefinition[]>(() => loadFlows());
  const [savedSignatures, setSavedSignatures] = useState<string[]>(() => loadSignatures());
  const [authSession, setAuthSession] = useState<AuthSession | null>(() => loadAuthSession());
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [tabs, setTabs] = useState<TabSession[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [pwdPrompt, setPwdPrompt] = useState<{ file: File; error?: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const pushToast = useCallback((kind: ToastMessage['kind'], text: string) => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { id, kind, text }]);
    const timer = window.setTimeout(() => {
      toastTimersRef.current.delete(id);
      setToasts((prev) => prev.filter((x) => x.id !== id));
    }, 4500);
    toastTimersRef.current.set(id, timer);
  }, []);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const navigateTo = useCallback(
    (nextNav: NavSection, tool: ToolId | null = null, nextTamilTab: TamilTab = 'converter') => {
      setNav(nextNav);
      setActiveTool(tool);
      setTamilTab(nextTamilTab);
      setMobileMenuOpen(false);
      const targetUrl = buildRoutePath(nextNav, tool, nextTamilTab);
      if (typeof window !== 'undefined' && window.location.pathname + window.location.search !== targetUrl) {
        window.history.pushState(null, '', targetUrl);
      }
    },
    []
  );

  // Sync browser back/forward history
  useEffect(() => {
    const onPopState = () => {
      const parsed = parseLocationRoute();
      setNav(parsed.nav);
      setActiveTool(parsed.activeTool);
      setTamilTab(parsed.tamilTab);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Hydrate persisted auth session via /api/v1/auth/me only when a Bearer token is present
  useEffect(() => {
    const token = loadAuthToken();
    const existing = loadAuthSession();
    if (!token || !existing) return;
    api
      .getMe()
      .then((res) => {
        const updated: AuthSession = { ...existing, user: res.user };
        setAuthSession(updated);
        saveAuthSession(updated);
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          setAuthSession(null);
          saveAuthSession(null);
        }
      });
  }, []);

  // Apply theme flavor, light/dark mode, and language RTL dir
  useEffect(() => {
    const resolvedTheme =
      settings.themeMode === 'system'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : settings.themeMode;
    document.documentElement.setAttribute('data-theme', resolvedTheme);
    document.documentElement.setAttribute('data-flavor', settings.themeFlavor);
    document.documentElement.setAttribute('dir', getLangDir(settings.language));
    document.documentElement.setAttribute('lang', settings.language);
    saveSettings(settings);
  }, [settings]);

  // Global shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        fileInputRef.current?.click();
      } else if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        navigateTo('settings');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigateTo]);

  const openPdfFile = async (file: File, password?: string) => {
    try {
      const info = await api.uploadDocument(file, password);
      const tab: TabSession = {
        doc: info,
        ops: [],
        history: [],
        future: [],
        bookmarks: info.bookmarks || [],
        currentPage: 1,
        zoom: 1.1,
        dirty: false,
        version: 1,
      };
      setTabs((prev) => [...prev, tab]);
      setActiveTabId(info.doc_id);
      navigateTo('editor');
      setPwdPrompt(null);

      setRecents((prev) => {
        const existing = prev.find((r) => r.filename === info.filename);
        const next: RecentFileEntry[] = [
          {
            id: existing?.id || `r_${Date.now()}`,
            filename: info.filename,
            size: info.size,
            pageCount: info.page_count,
            lastOpened: Date.now(),
            starred: existing?.starred || false,
          },
          ...prev.filter((r) => r.filename !== info.filename),
        ];
        saveRecents(next);
        return next;
      });
      pushToast('success', `Opened "${info.filename}" (${info.page_count} page${info.page_count === 1 ? '' : 's'}).`);
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 401) {
        setPwdPrompt({
          file,
          error: e.detail === 'PASSWORD_INCORRECT' ? 'Incorrect password. Please try again.' : undefined,
        });
      } else {
        pushToast('error', e.message || 'Could not open PDF.');
      }
    }
  };

  const closeTab = (docId: string) => {
    api.deleteDocument(docId).catch(() => {});
    setTabs((prev) => {
      const next = prev.filter((tb) => tb.doc.doc_id !== docId);
      if (activeTabId === docId) setActiveTabId(next[0]?.doc.doc_id || null);
      if (!next.length && nav === 'editor') navigateTo('home');
      return next;
    });
  };

  const toggleStar = (id: string) => {
    setRecents((prev) => {
      const next = prev.map((r) => (r.id === id ? { ...r, starred: !r.starred } : r));
      saveRecents(next);
      return next;
    });
  };

  const removeRecent = (id: string) => {
    setRecents((prev) => {
      const next = prev.filter((r) => r.id !== id);
      saveRecents(next);
      return next;
    });
  };

  const openTool = (id: ToolId) => {
    if (id === 'tamil_validate') {
      navigateTo('tamil', null, 'validator');
      return;
    }
    if (id === 'tamil_pdf_to_word') {
      navigateTo('tamil', null, 'converter');
      return;
    }
    navigateTo('tools', id);
  };

  const handleAuthenticated = (nextSession: AuthSession) => {
    setAuthSession(nextSession);
    saveAuthSession(nextSession);
  };

  const handleLogout = () => {
    api.logoutAuth().catch(() => {});
    setAuthSession(null);
    saveAuthSession(null);
    pushToast('info', 'Signed out of Chuvadi Studio.');
  };

  const navItems: { id: NavSection; label: string; icon: React.ReactNode }[] = [
    { id: 'home', label: t(settings.language, 'navHome'), icon: <Home size={17} /> },
    { id: 'recent', label: t(settings.language, 'navRecent'), icon: <Clock size={17} /> },
    { id: 'starred', label: t(settings.language, 'navStarred'), icon: <Star size={17} /> },
    { id: 'tools', label: t(settings.language, 'navTools'), icon: <Wrench size={17} /> },
    { id: 'tamil', label: t(settings.language, 'navTamil'), icon: <Languages size={17} /> },
    { id: 'flows', label: t(settings.language, 'navFlows'), icon: <Workflow size={17} /> },
    { id: 'jobs', label: t(settings.language, 'navJobs'), icon: <Briefcase size={17} /> },
    { id: 'intelligence', label: t(settings.language, 'navIntelligence'), icon: <ShieldCheck size={17} /> },
  ];

  // Fullscreen editor layout when active
  if (nav === 'editor' && tabs.length > 0) {
    return (
      <div className="h-screen w-screen flex flex-col overflow-hidden">
        <PdfEditorWorkspace
          tabs={tabs}
          activeTabId={activeTabId}
          settings={settings}
          savedSignatures={savedSignatures}
          onSaveSignature={(url) => {
            const next = [url, ...savedSignatures.filter((s) => s !== url)].slice(0, 12);
            setSavedSignatures(next);
            saveSignatures(next);
          }}
          onDeleteSignature={(idx) => {
            const next = savedSignatures.filter((_, i) => i !== idx);
            setSavedSignatures(next);
            saveSignatures(next);
          }}
          onSelectTab={(id) => setActiveTabId(id)}
          onCloseTab={closeTab}
          onOpenFilePicker={() => fileInputRef.current?.click()}
          onBackHome={() => navigateTo('home')}
          onUpdateTab={(docId, updater) =>
            setTabs((prev) => prev.map((tb) => (tb.doc.doc_id === docId ? updater(tb) : tb)))
          }
          onToast={pushToast}
        />
        <input
          ref={fileInputRef}
          id="editor-pdf-upload"
          name="pdfFile"
          aria-label="Upload PDF file"
          type="file"
          accept=".pdf,application/pdf"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void openPdfFile(f);
            e.target.value = '';
          }}
        />
        {pwdPrompt && (
          <PasswordModal
            filename={pwdPrompt.file.name}
            error={pwdPrompt.error}
            onSubmit={(pwd) => void openPdfFile(pwdPrompt.file, pwd)}
            onCancel={() => setPwdPrompt(null)}
          />
        )}
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  const visibleRecents = recents.filter((r) => {
    if (nav === 'starred' && !r.starred) return false;
    if (!globalSearch.trim()) return true;
    return r.filename.toLowerCase().includes(globalSearch.toLowerCase());
  });

  return (
    <div className="h-screen w-screen flex overflow-hidden">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:start-2 focus:z-50 focus:px-4 focus:py-2 focus:rounded-lg focus:text-sm focus:font-semibold"
        style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
      >
        Skip to main content
      </a>
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}
      {/* Left / Start Navigation Sidebar */}
      <aside
        aria-label="Sidebar"
        className={`${
          mobileMenuOpen ? 'fixed inset-y-0 start-0 z-40 flex' : 'hidden lg:flex'
        } w-64 flex-col border-e shrink-0`}
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between px-4 h-16 border-b" style={{ borderColor: 'var(--border)' }}>
          <button
            type="button"
            onClick={() => navigateTo('home')}
            className="flex items-center gap-2.5 text-start"
          >
            <ChuvadiLogo size={34} />
            <div>
              <div className="font-bold text-sm leading-tight">
                Chuvadi <span style={{ color: 'var(--accent)' }}>Studio</span>
              </div>
              <div className="text-[10px] font-medium" style={{ color: 'var(--text-subtle)' }}>
                சுவடி • PDF &amp; Tamil AI
              </div>
            </div>
          </button>
          <button onClick={() => setMobileMenuOpen(false)} className="lg:hidden p-1" aria-label="Close menu">
            <X size={16} />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Primary navigation">
          {navItems.map((item) => {
            const act = nav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(item.id)}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors text-start"
                style={{
                  background: act ? 'var(--accent-soft)' : 'transparent',
                  color: act ? 'var(--accent)' : 'var(--text-muted)',
                }}
              >
                {item.icon}
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}

          {tabs.length > 0 && (
            <button
              type="button"
              onClick={() => navigateTo('editor')}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-semibold mt-4 border"
              style={{ borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }}
            >
              <span className="flex items-center gap-2 truncate">
                <FileText size={16} /> {t(settings.language, 'activeWorkspace')}
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white/85 text-slate-900 font-bold">
                {tabs.length}
              </span>
            </button>
          )}
        </nav>

        <div className="p-3 border-t space-y-1" style={{ borderColor: 'var(--border)' }}>
          <div className="lg:hidden pb-2">
            <select
              id="mobile-language-select"
              name="mobileLanguage"
              aria-label="Mobile language selector"
              value={settings.language}
              onChange={(e) => setSettings((s) => ({ ...s, language: e.target.value }))}
              className="w-full rounded-xl border px-3 py-2 text-xs font-medium min-h-[40px]"
              style={{ borderColor: 'var(--border)', background: 'var(--surface-alt)', color: 'var(--text)' }}
            >
              {SUPPORTED_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={() => navigateTo('shortcuts')}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium text-start"
            style={{
              background: nav === 'shortcuts' ? 'var(--accent-soft)' : 'transparent',
              color: nav === 'shortcuts' ? 'var(--accent)' : 'var(--text-muted)',
            }}
          >
            <Keyboard size={17} /> {t(settings.language, 'navShortcuts')}
          </button>
          <button
            type="button"
            onClick={() => navigateTo('settings')}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium text-start"
            style={{
              background: nav === 'settings' ? 'var(--accent-soft)' : 'transparent',
              color: nav === 'settings' ? 'var(--accent)' : 'var(--text-muted)',
            }}
          >
            <Settings size={17} /> {t(settings.language, 'navSettings')}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <header
          className="h-16 px-4 sm:px-6 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg border min-h-[40px] min-w-[40px] flex items-center justify-center"
              style={{ borderColor: 'var(--border)' }}
              aria-label="Open menu"
            >
              <Menu size={18} />
            </button>
            <div className="relative flex-1 max-w-md">
              <Search size={15} className="absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--text-subtle)' }} />
              <input
                id="global-search-input"
                name="globalSearch"
                type="text"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder={t(settings.language, 'searchFiles')}
                aria-label={t(settings.language, 'searchFiles')}
                className="w-full rounded-xl border ps-9 pe-3 py-2 text-sm outline-none min-h-[40px]"
                style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)', color: 'var(--text)' }}
              />
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <select
              id="quick-language-select"
              name="quickLanguage"
              aria-label="Quick language selector"
              value={settings.language}
              onChange={(e) => setSettings((s) => ({ ...s, language: e.target.value }))}
              className="hidden md:block rounded-xl border px-2.5 py-2 text-xs font-medium min-h-[40px]"
              style={{ borderColor: 'var(--border)', background: 'var(--surface-alt)', color: 'var(--text)' }}
            >
              {SUPPORTED_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                setSettings((s) => ({
                  ...s,
                  themeMode: s.themeMode === 'dark' ? 'light' : 'dark',
                }))
              }
              className="p-2 rounded-xl border hover:opacity-80 min-h-[40px] min-w-[40px] flex items-center justify-center"
              style={{ borderColor: 'var(--border)', background: 'var(--surface-alt)' }}
              title="Toggle Light/Dark mode"
              aria-label="Toggle Light/Dark mode"
            >
              {settings.themeMode === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              aria-label={authSession ? authSession.user.name : t(settings.language, 'signIn')}
              title={authSession ? authSession.user.name : t(settings.language, 'signIn')}
              className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold hover:opacity-85 min-h-[40px] min-w-[40px]"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-alt)' }}
            >
              <UserCircle2 size={15} />
              <span className="hidden sm:inline">
                {authSession ? authSession.user.name : t(settings.language, 'signIn')}
              </span>
            </button>
            <button
              type="button"
              onClick={() => openTool('create_images')}
              className="hidden sm:flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold hover:opacity-85 min-h-[40px]"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-alt)' }}
            >
              <ImagePlus size={15} /> {t(settings.language, 'createPdf')}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold shadow-xs hover:opacity-90 min-h-[40px]"
              style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              <FolderOpen size={15} /> {t(settings.language, 'openPdf')}
            </button>
          </div>
        </header>

        <main id="main-content" className="flex-1 overflow-y-auto p-5 sm:p-8 flex flex-col">
          <div className="flex-1">
            {nav === 'home' && (
              <div className="max-w-6xl mx-auto space-y-8">
                {/* Branded Hero Dropzone */}
                <div
                  className="rounded-2xl border p-6 sm:p-7 space-y-5"
                  style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-sm)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <span
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider"
                        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        Chuvadi Studio • சுவடி ஸ்டுடியோ
                      </span>
                      <h1 className="text-2xl sm:text-3xl font-extrabold mt-2 tracking-tight">
                        Document Intelligence, PDF Studio &amp; Tamil Script Conversion
                      </h1>
                      <p className="text-xs sm:text-sm mt-1" style={{ color: 'var(--text-muted)' }}>
                        Edit multi-tab PDFs, run 21 native tools, convert Tamil PDFs to formatted Word (.docx), and orchestrate verified analysis workflows.
                      </p>
                    </div>
                  </div>

                  <FileDropzone
                    label={t(settings.language, 'dropHint')}
                    sublabel="View, edit text, annotate, sign, redact, fill forms, search & export"
                    onFiles={(fs) => void openPdfFile(fs[0])}
                  />
                </div>

                {/* Quick Actions */}
                <section className="space-y-3">
                  <h2 className="text-sm font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    {t(settings.language, 'quickActions')}
                  </h2>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                      { icon: <Languages size={18} />, label: t(settings.language, 'convertTamilPdf'), onClick: () => openTool('tamil_pdf_to_word') },
                      { icon: <Layers size={18} />, label: 'Merge PDFs', onClick: () => openTool('merge') },
                      { icon: <Scissors size={18} />, label: 'Split PDF', onClick: () => openTool('split') },
                      { icon: <Minimize2 size={18} />, label: 'Compress PDF', onClick: () => openTool('compress') },
                    ].map((qa) => (
                      <button
                        key={qa.label}
                        type="button"
                        onClick={qa.onClick}
                        className="flex items-center gap-3 p-4 rounded-2xl border text-start font-semibold text-sm transition-all hover:-translate-y-0.5"
                        style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-sm)' }}
                      >
                        <span className="p-2 rounded-xl shrink-0" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                          {qa.icon}
                        </span>
                        <span className="truncate">{qa.label}</span>
                      </button>
                    ))}
                  </div>
                </section>

                {/* Tools Overview */}
                <section className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-lg font-bold">{t(settings.language, 'allTools')}</h2>
                    <button
                      type="button"
                      onClick={() => navigateTo('tools')}
                      className="text-xs font-semibold"
                      style={{ color: 'var(--accent)' }}
                    >
                      View All →
                    </button>
                  </div>
                  <ToolsHub search={globalSearch} onSelectTool={openTool} />
                </section>
              </div>
            )}

            {(nav === 'recent' || nav === 'starred') && (
              <div className="max-w-5xl mx-auto space-y-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-2xl font-bold">
                    {nav === 'starred' ? t(settings.language, 'navStarred') : t(settings.language, 'recentFiles')}
                  </h2>
                  {nav === 'recent' && recents.length > 0 && (
                    <button
                      type="button"
                      onClick={() => { setRecents([]); saveRecents([]); }}
                      className="text-xs font-medium hover:opacity-80"
                      style={{ color: 'var(--danger)' }}
                    >
                      Clear All
                    </button>
                  )}
                </div>
                {visibleRecents.length === 0 ? (
                  <div className="rounded-2xl border p-12 text-center text-sm" style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                    {nav === 'starred' ? t(settings.language, 'noStarred') : t(settings.language, 'noRecent')}
                  </div>
                ) : (
                  <div className="rounded-2xl border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                    <table className="w-full text-sm">
                      <thead className="text-xs uppercase border-b" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                        <tr>
                          <th className="text-start px-4 py-3">Name</th>
                          <th className="text-start px-4 py-3 hidden sm:table-cell">Pages</th>
                          <th className="text-start px-4 py-3 hidden sm:table-cell">Size</th>
                          <th className="text-start px-4 py-3 hidden md:table-cell">Modified</th>
                          <th className="text-end px-4 py-3">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
                        {visibleRecents.map((r) => (
                          <tr key={r.id}>
                            <td className="px-4 py-3 font-medium truncate max-w-[260px]">{r.filename}</td>
                            <td className="px-4 py-3 font-mono-num hidden sm:table-cell">{r.pageCount}</td>
                            <td className="px-4 py-3 font-mono-num hidden sm:table-cell">{formatBytes(r.size)}</td>
                            <td className="px-4 py-3 text-xs hidden md:table-cell" style={{ color: 'var(--text-muted)' }}>{new Date(r.lastOpened).toLocaleString()}</td>
                            <td className="px-4 py-3 text-end">
                              <button onClick={() => toggleStar(r.id)} className="p-1.5" title="Star" aria-label="Star document">
                                <Star size={14} fill={r.starred ? '#f59e0b' : 'none'} color={r.starred ? '#f59e0b' : 'currentColor'} />
                              </button>
                              <button onClick={() => removeRecent(r.id)} className="p-1.5" style={{ color: 'var(--danger)' }} title="Remove" aria-label="Remove from recent">
                                <Trash2 size={14} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {nav === 'tools' && (
              <div className="max-w-6xl mx-auto space-y-5">
                {activeTool ? (
                  <ToolWorkspace toolId={activeTool} onBack={() => navigateTo('tools')} onToast={pushToast} />
                ) : (
                  <>
                    <div>
                      <h2 className="text-2xl font-bold">{t(settings.language, 'allTools')}</h2>
                      <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                        All 21 Chuvadi Studio PDF processing workflows plus Tamil Studio validator and converter.
                      </p>
                    </div>
                    <ToolsHub search={globalSearch} onSelectTool={openTool} />
                  </>
                )}
              </div>
            )}

            {nav === 'tamil' && <TamilStudioView initialTab={tamilTab} onToast={pushToast} />}

            {nav === 'flows' && (
              <FlowsManager
                flows={flows}
                onSaveFlows={(next) => { setFlows(next); saveFlows(next); }}
                onToast={pushToast}
              />
            )}

            {nav === 'jobs' && <JobsView onToast={pushToast} />}

            {nav === 'intelligence' && (
              <IntelligenceDashboard currentUser={authSession?.user ?? null} onToast={pushToast} />
            )}

            {nav === 'shortcuts' && <ShortcutsView />}
            {nav === 'settings' && <SettingsView settings={settings} onChange={setSettings} />}
            {nav === 'security' && <SecurityView />}
            {nav === 'about' && <AboutView />}
          </div>

          {/* Unified Footer */}
          <footer
            className="mt-10 pt-4 border-t flex flex-wrap items-center justify-between gap-3 text-xs"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            <span>Chuvadi Studio — Document Intelligence, PDF Studio &amp; Tamil Script Conversion</span>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => navigateTo('security')}
                className="flex items-center gap-1 hover:underline"
                style={{ color: nav === 'security' ? 'var(--accent)' : 'var(--text-muted)' }}
              >
                <Shield size={13} /> {t(settings.language, 'navSecurity')}
              </button>
              <button
                type="button"
                onClick={() => navigateTo('about')}
                className="flex items-center gap-1 hover:underline"
                style={{ color: nav === 'about' ? 'var(--accent)' : 'var(--text-muted)' }}
              >
                <Info size={13} /> {t(settings.language, 'navAbout')}
              </button>
            </div>
          </footer>
        </main>
      </div>

      <input
        ref={fileInputRef}
        id="main-pdf-upload"
        name="pdfFile"
        aria-label="Upload PDF file"
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void openPdfFile(f);
          e.target.value = '';
        }}
      />
      {pwdPrompt && (
        <PasswordModal
          filename={pwdPrompt.file.name}
          error={pwdPrompt.error}
          onSubmit={(pwd) => void openPdfFile(pwdPrompt.file, pwd)}
          onCancel={() => setPwdPrompt(null)}
        />
      )}
      {authModalOpen && (
        <AuthModal
          session={authSession}
          currentLanguage={settings.language}
          onAuthenticated={handleAuthenticated}
          onLogout={handleLogout}
          onClose={() => setAuthModalOpen(false)}
          onToast={pushToast}
        />
      )}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
