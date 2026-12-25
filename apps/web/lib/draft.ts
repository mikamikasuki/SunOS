'use client';
import { useEffect, useRef } from 'react';

/**
 * Unsent text kept on this device, so a reload or leaving the page does not lose what was typed. Storage can be
 * unavailable (private windows, blocked site data); every access is guarded and the page works without it.
 */
const prefix = 'sunos:draft:';

export function readDraft<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(prefix + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch { return null; }
}

export function writeDraft(key: string, value: unknown) {
  try {
    if (value === null) window.localStorage.removeItem(prefix + key);
    else window.localStorage.setItem(prefix + key, JSON.stringify(value));
  } catch { /* Storage unavailable: the draft just is not kept. */ }
}

/** Saves `value` as the draft for `key` a moment after it stops changing; an empty value clears the draft. */
export function useDraftSaver(key: string, value: unknown, empty: boolean) {
  const first = useRef(true);
  useEffect(() => {
    // The first render shows what was restored (or nothing); do not overwrite a stored draft with the empty start.
    if (first.current) { first.current = false; return; }
    const timer = setTimeout(() => writeDraft(key, empty ? null : value), 400);
    return () => clearTimeout(timer);
  }, [key, value, empty]);
}
