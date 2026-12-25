'use client';
import { useSyncExternalStore } from 'react';

const query = '(max-width: 860px)';
const subscribe = (notify: () => void) => { const m = window.matchMedia(query); m.addEventListener('change', notify); return () => m.removeEventListener('change', notify); };

/** True at phone width, the same breakpoint as mobile.css. False while prerendering. */
export const useIsMobile = () => useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
