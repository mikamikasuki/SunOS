'use client';
import { useEffect, useState } from 'react';
import type { SWRConfiguration } from 'swr';
import { api, useApi } from '@/lib/api';

type Page<T> = { items: T[]; nextCursor?: string | null };

/**
 * A list the server sends in pages ({ items, nextCursor }). The first page refreshes as usual; older pages are added
 * by loadMore() and dropped when the path changes. Items keep their order and appear once.
 */
export function usePaged<T extends { id: string }>(path: string | null, config?: SWRConfiguration) {
  const { data, error, mutate, isLoading } = useApi<Page<T>>(path, config);
  const [older, setOlder] = useState<Page<T>[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => { setOlder([]); }, [path]);
  const nextCursor = older.length ? older[older.length - 1].nextCursor ?? null : data?.nextCursor ?? null;
  const items = data ? [...data.items, ...older.flatMap((page) => page.items)].filter((item, index, all) => all.findIndex((x) => x.id === item.id) === index) : undefined;
  const loadMore = async () => {
    if (!path || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api<Page<T>>(`${path}${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(nextCursor)}`);
      setOlder((pages) => [...pages, page]);
    } finally { setLoadingMore(false); }
  };
  return { items, error, mutate, isLoading, nextCursor, loadMore, loadingMore };
}
