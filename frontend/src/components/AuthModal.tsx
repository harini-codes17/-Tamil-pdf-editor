import React, { useEffect, useState, type FormEvent } from 'react';
import { LogIn, LogOut, RefreshCw, ShieldCheck, UserPlus, X } from 'lucide-react';
import type { AuthSession, ToastMessage } from '../types';
import { api } from '../lib/api';
import { SUPPORTED_LANGUAGES } from '../i18n/translations';
import { ChuvadiLogo } from './ChuvadiLogo';

interface AuthModalProps {
  session: AuthSession | null;
  currentLanguage: string;
  onAuthenticated: (session: AuthSession) => void;
  onLogout: () => void;
  onClose: () => void;
  onToast: (kind: ToastMessage['kind'], text: string) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  session,
  currentLanguage,
  onAuthenticated,
  onLogout,
  onClose,
  onToast,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [preferredLanguage, setPreferredLanguage] = useState(currentLanguage || 'en');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const nextSession =
        mode === 'login'
          ? await api.login({ email, password })
          : await api.register({ name, email, password, preferredLanguage });
      onAuthenticated(nextSession);
      onToast(
        'success',
        mode === 'login'
          ? `Welcome back, ${nextSession.user.name}`
          : `Account created for ${nextSession.user.name}`
      );
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRefresh = async () => {
    setError(null);
    setBusy(true);
    try {
      const nextSession = await api.refreshAuth();
      onAuthenticated(nextSession);
      onToast('success', 'Session token rotated successfully.');
    } catch (err: any) {
      setError(err?.message || 'Could not refresh session.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Chuvadi Studio Account"
    >
      <div
        className="w-full max-w-md rounded-2xl border p-6 shadow-2xl"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2.5">
            <ChuvadiLogo size={32} />
            <div>
              <h3 className="font-bold text-base">Chuvadi Studio Account</h3>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {session ? 'Authenticated workspace session' : 'Sync preferences & RBAC roles'}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:opacity-75" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {session ? (
          <div className="space-y-4">
            <div
              className="rounded-xl border p-4 space-y-2"
              style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}
            >
              <div className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                <ShieldCheck size={13} /> Active Session
              </div>
              <div className="text-lg font-bold">{session.user.name}</div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{session.user.email}</div>
              <div className="grid grid-cols-2 gap-3 pt-3 border-t text-xs" style={{ borderColor: 'var(--border)' }}>
                <div>
                  <span className="block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-subtle)' }}>
                    Role
                  </span>
                  <span className="font-semibold capitalize">{session.user.role}</span>
                </div>
                <div>
                  <span className="block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-subtle)' }}>
                    Language
                  </span>
                  <span className="font-semibold uppercase">{session.user.preferredLanguage}</span>
                </div>
              </div>
            </div>

            {error && (
              <p className="rounded-lg px-3 py-2 text-xs font-medium" style={{ background: 'var(--surface-alt)', color: 'var(--danger)' }}>
                {error}
              </p>
            )}

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleRefresh}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-semibold disabled:opacity-50"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-alt)' }}
              >
                <RefreshCw size={13} /> Rotate Token
              </button>
              <button
                type="button"
                onClick={() => {
                  onLogout();
                  onClose();
                }}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold text-white"
                style={{ background: 'var(--danger)' }}
              >
                <LogOut size={13} /> Sign Out
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex gap-2 p-1 rounded-xl border" style={{ background: 'var(--surface-alt)', borderColor: 'var(--border)' }}>
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition-colors"
                style={{
                  background: mode === 'login' ? 'var(--surface)' : 'transparent',
                  color: mode === 'login' ? 'var(--accent)' : 'var(--text-muted)',
                  boxShadow: mode === 'login' ? 'var(--shadow-sm)' : 'none',
                }}
              >
                <LogIn size={14} /> Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition-colors"
                style={{
                  background: mode === 'register' ? 'var(--surface)' : 'transparent',
                  color: mode === 'register' ? 'var(--accent)' : 'var(--text-muted)',
                  boxShadow: mode === 'register' ? 'var(--shadow-sm)' : 'none',
                }}
              >
                <UserPlus size={14} /> Register
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              {mode === 'register' && (
                <label className="block text-xs">
                  <span className="font-semibold">Full Name</span>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Kavin Arasu"
                    className="mt-1 w-full rounded-xl border px-3 py-2 text-sm outline-none"
                    style={{ background: 'var(--surface-alt)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                  />
                </label>
              )}

              <label className="block text-xs">
                <span className="font-semibold">Email Address</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="mt-1 w-full rounded-xl border px-3 py-2 text-sm outline-none"
                  style={{ background: 'var(--surface-alt)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                />
              </label>

              <label className="block text-xs">
                <span className="font-semibold">
                  Password {mode === 'register' ? '(min 8 chars)' : ''}
                </span>
                <input
                  type="password"
                  required
                  minLength={mode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="mt-1 w-full rounded-xl border px-3 py-2 text-sm outline-none"
                  style={{ background: 'var(--surface-alt)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                />
              </label>

              {mode === 'register' && (
                <label className="block text-xs">
                  <span className="font-semibold">Preferred Language</span>
                  <select
                    value={preferredLanguage}
                    onChange={(e) => setPreferredLanguage(e.target.value)}
                    className="mt-1 w-full rounded-xl border px-3 py-2 text-sm outline-none"
                    style={{ background: 'var(--surface-alt)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                  >
                    {SUPPORTED_LANGUAGES.map((lang) => (
                      <option key={lang.code} value={lang.code}>
                        {lang.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {error && (
                <p className="rounded-xl border px-3 py-2 text-xs font-medium" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50"
                style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                {busy
                  ? mode === 'login'
                    ? 'Signing in…'
                    : 'Creating account…'
                  : mode === 'login'
                    ? 'Sign In'
                    : 'Create Account'}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};
