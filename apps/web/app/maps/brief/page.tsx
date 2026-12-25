'use client';
import { Suspense } from 'react';
import { PageLoading } from '@/components/ui/misc';
import { BriefView } from '@/features/brief/brief';

export default function BriefPage() {
  return <Suspense fallback={<PageLoading />}><BriefView /></Suspense>;
}
