import type { NextConfig } from 'next';
const config: NextConfig = {
  poweredByHeader: false,
  // The floating dev badge sits on the phone tab bar.
  devIndicators: false,
  // AI requests (map generation, research, lessons) routinely take longer than the 30 s default.
  experimental: { proxyTimeout: 600_000 },
  // The sandbox (scripts/sandbox.ts) points a second web server at a throwaway API and keeps its build output apart.
  distDir: process.env.SUNOS_WEB_DIST || '.next',
  async rewrites() { return [{ source: '/api/:path*', destination: `${(process.env.SUNOS_API_ORIGIN || 'http://127.0.0.1:4311').replace(/\/$/, '')}/api/:path*` }]; },
  async headers() { return [{ source: '/:path*', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'no-referrer' }, { key: 'Content-Security-Policy', value: "frame-ancestors 'self' tauri://localhost http://tauri.localhost https://tauri.localhost http://127.0.0.1:4320" }] }]; }
};
export default config;
