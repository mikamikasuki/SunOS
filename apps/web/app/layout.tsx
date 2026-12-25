import type { Metadata, Viewport } from 'next';
import '@xyflow/react/dist/style.css';
import './globals.css';
import './themes.css';
import '../features/maps/maps.css';
import '../features/workflows/workflows.css';
import './pages.css';
import './explore.css';
import '../features/health/health.css';
import '../features/invest/invest.css';
import './mobile.css';
import { Shell } from '@/components/shell/shell';
import { themeScript } from '@/lib/theme';

export const metadata: Metadata = {
  title: { default: 'SunOS', template: '%s · SunOS' },
  description: '规划人生、搭建知识、自动化日常的个人操作系统。',
  appleWebApp: { capable: true, title: 'SunOS', statusBarStyle: 'black-translucent' },
};

export const viewport: Viewport = {
  width: 'device-width', initialScale: 1, viewportFit: 'cover', interactiveWidget: 'resizes-content',
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#fbfbfc' }, { media: '(prefers-color-scheme: dark)', color: '#0f0f12' }],
};


export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body><Shell>{children}</Shell></body>
    </html>
  );
}
