// App-wide context: theme, server meta (last import etc.), toasts.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';
import { api } from '../api/client';
import type { Meta, ThemeSetting } from '../api/types';

// ---------- theme ----------
const THEME_KEY = 'mc-theme';

function systemDark() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function applyTheme(t: ThemeSetting) {
  const dark = t === 'dark' || (t === 'system' && systemDark());
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

interface ThemeCtx {
  theme: ThemeSetting;
  resolved: 'light' | 'dark';
  setTheme: (t: ThemeSetting) => void;
}
const ThemeContext = createContext<ThemeCtx>(null as never);
export const useTheme = () => useContext(ThemeContext);

function readCachedTheme(): ThemeSetting {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === 'light' || t === 'dark' || t === 'system') return t;
  } catch {
    /* ignore */
  }
  return 'system';
}

// ---------- toasts ----------
export type ToastKind = 'success' | 'error' | 'info';
interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  body?: string;
}
interface ToastCtx {
  toast: (kind: ToastKind, title: string, body?: string) => void;
}
const ToastContext = createContext<ToastCtx>(null as never);
export const useToast = () => useContext(ToastContext).toast;

// ---------- meta ----------
interface MetaCtx {
  meta: Meta | undefined;
  metaError: Error | undefined;
  reloadMeta: () => Promise<void>;
  /** Bumped after an import / extract / player change so pages can refetch. */
  revision: number;
  bump: () => void;
}
const MetaContext = createContext<MetaCtx>(null as never);
export const useMeta = () => useContext(MetaContext);

export function AppProviders({ children }: { children: ReactNode }) {
  // theme
  const [theme, setThemeState] = useState<ThemeSetting>(readCachedTheme);
  const [resolved, setResolved] = useState<'light' | 'dark'>(
    () => (document.documentElement.dataset.theme as 'light' | 'dark') || 'light',
  );
  useEffect(() => {
    applyTheme(theme);
    setResolved(document.documentElement.dataset.theme as 'light' | 'dark');
    if (theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => {
      applyTheme('system');
      setResolved(document.documentElement.dataset.theme as 'light' | 'dark');
    };
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [theme]);

  // toasts
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const toast = useCallback(
    (kind: ToastKind, title: string, body?: string) => {
      const id = nextId.current++;
      setToasts((ts) => [...ts.slice(-4), { id, kind, title, body }]);
      setTimeout(() => dismiss(id), kind === 'error' ? 8000 : 4500);
    },
    [dismiss],
  );

  const setTheme = useCallback(
    (t: ThemeSetting) => {
      setThemeState(t);
      try {
        localStorage.setItem(THEME_KEY, t);
      } catch {
        /* ignore */
      }
      api.updateSettings({ theme: t }).catch((e: Error) => toast('error', 'Could not save theme', e.message));
    },
    [toast],
  );

  // load the server's theme once (the cached one is applied already, so no flash)
  useEffect(() => {
    api
      .settings()
      .then((s) => {
        if (s.theme && s.theme !== readCachedTheme()) {
          setThemeState(s.theme);
          try {
            localStorage.setItem(THEME_KEY, s.theme);
          } catch {
            /* ignore */
          }
        }
      })
      .catch(() => undefined);
  }, []);

  // meta
  const [meta, setMeta] = useState<Meta>();
  const [metaError, setMetaError] = useState<Error>();
  const [revision, setRevision] = useState(0);
  const reloadMeta = useCallback(async () => {
    try {
      setMeta(await api.meta());
      setMetaError(undefined);
    } catch (e) {
      setMetaError(e as Error);
    }
  }, []);
  useEffect(() => {
    void reloadMeta();
  }, [reloadMeta]);
  const bump = useCallback(() => {
    setRevision((r) => r + 1);
    void reloadMeta();
  }, [reloadMeta]);

  const themeValue = useMemo(() => ({ theme, resolved, setTheme }), [theme, resolved, setTheme]);
  const metaValue = useMemo(
    () => ({ meta, metaError, reloadMeta, revision, bump }),
    [meta, metaError, reloadMeta, revision, bump],
  );
  const toastValue = useMemo(() => ({ toast }), [toast]);

  return (
    <ThemeContext.Provider value={themeValue}>
      <ToastContext.Provider value={toastValue}>
        <MetaContext.Provider value={metaValue}>
          {children}
          <div className="toasts" role="status" aria-live="polite">
            {toasts.map((t) => (
              <div key={t.id} className={`toast toast-${t.kind}`}>
                <span className="toast-icon">
                  {t.kind === 'success' ? <CheckCircle2 size={18} /> : t.kind === 'error' ? <AlertTriangle size={18} /> : <Info size={18} />}
                </span>
                <div className="toast-text">
                  <div className="toast-title">{t.title}</div>
                  {t.body && <div className="toast-body">{t.body}</div>}
                </div>
                <button className="icon-btn sm" onClick={() => dismiss(t.id)} aria-label="Dismiss">
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        </MetaContext.Provider>
      </ToastContext.Provider>
    </ThemeContext.Provider>
  );
}

/** Shared import action used by the Dashboard, top bar and Settings. */
export function useImport() {
  const toast = useToast();
  const { bump } = useMeta();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async (path?: string, file?: File) => {
      setBusy(true);
      try {
        const r = file ? await api.uploadSave(file) : await api.importSave(path);
        toast(
          'success',
          `Imported ${r.character}`,
          `${r.summary.bank_items} bank items · ${Math.round(r.summary.bank_value).toLocaleString()} gp bank value` +
            (r.notes?.length ? ` · ${r.notes.length} note${r.notes.length > 1 ? 's' : ''}` : ''),
        );
        bump();
        return r;
      } catch (e) {
        toast('error', 'Import failed', (e as Error).message);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast, bump],
  );
  return { run, busy };
}
