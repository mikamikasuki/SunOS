'use client';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Dialog } from './dialog';
import { errorAction, runErrorAction } from '@/lib/error-actions';

type Tone = 'info' | 'success' | 'error';
interface ToastItem { id: number; tone: Tone; message: string; action?: { label: string; onClick: () => void } }
interface ConfirmOptions { title: string; message?: string; confirmLabel?: string; danger?: boolean }
type PendingConfirm = ConfirmOptions & { resolve: (ok: boolean) => void };

interface Ui {
  toast: (message: string, tone?: Tone, action?: ToastItem['action']) => void;
  error: (error: unknown) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

const UiContext = createContext<Ui | null>(null);

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const confirmations = useRef<PendingConfirm[]>([]);
  useEffect(() => () => { for (const item of confirmations.current.splice(0)) item.resolve(false); }, []);

  const toast = useCallback<Ui['toast']>((message, tone = 'info', action) => {
    const id = Date.now() + Math.random();
    setToasts((list) => [...list.slice(-3), { id, tone, message, action }]);
    // A toast with a button (「撤销」, a fix for an error) stays long enough to reach it.
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), tone === 'error' || action ? 8000 : 4000);
  }, []);
  // An error with a known code gets its fix as the toast button (go to model settings, retry…).
  const error = useCallback<Ui['error']>((e) => {
    const action = errorAction((e as { code?: string } | null)?.code);
    toast(e instanceof Error ? e.message : String(e), 'error', action && !action.retry ? { label: action.label, onClick: () => runErrorAction(action) } : undefined);
  }, [toast]);
  const confirm = useCallback<Ui['confirm']>((options) => new Promise((resolve) => {
    const item = { ...options, resolve };
    confirmations.current.push(item);
    if (confirmations.current.length === 1) setPending(item);
  }), []);

  const close = (ok: boolean) => {
    if (confirmations.current[0] !== pending) return;
    confirmations.current.shift()?.resolve(ok);
    setPending(confirmations.current[0] ?? null);
  };

  return (
    <UiContext.Provider value={{ toast, error, confirm }}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            {t.tone === 'error' ? <AlertCircle /> : t.tone === 'success' ? <CheckCircle2 /> : <Info />}
            <span>{t.message}</span>
            {t.action && <button onClick={() => { t.action!.onClick(); setToasts((l) => l.filter((x) => x.id !== t.id)); }}>{t.action.label}</button>}
          </div>
        ))}
      </div>
      <Dialog open={Boolean(pending)} onClose={() => close(false)} title={pending?.title} description={pending?.message} center
        footer={<>
          <button className="btn" onClick={() => close(false)}>取消</button>
          <button className={`btn ${pending?.danger ? 'btn-danger-solid' : 'btn-primary'}`} onClick={() => close(true)} autoFocus>{pending?.confirmLabel ?? '确定'}</button>
        </>} />
    </UiContext.Provider>
  );
}

export function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error('useUi must be used inside UiProvider');
  return ui;
}
