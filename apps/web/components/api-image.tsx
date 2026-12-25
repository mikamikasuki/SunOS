'use client';
import { useEffect, useState, type ImgHTMLAttributes } from 'react';
import { isDesktopWorkspace, workspaceFetch } from '@/lib/desktop-fetch';

/** API images use the same configured desktop connection and credential vault as JSON requests. */
export function ApiImage({ src, alt, ...props }: ImgHTMLAttributes<HTMLImageElement> & { src: string }) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setUrl(undefined); setFailed(false);
    if (!isDesktopWorkspace()) { setUrl(src); return; }
    const controller = new AbortController(); let objectUrl: string | null = null;
    void workspaceFetch(src, { signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (!controller.signal.aborted) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl); }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [src]);
  return <img {...props} src={url} alt={failed ? (alt || '图片暂不可用') : alt} />;
}
