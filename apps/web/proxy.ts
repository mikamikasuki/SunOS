import { NextResponse, type NextRequest } from 'next/server';

/** Check the browser's Host before rewrites replace it with the loopback API Host. */
export function proxy(request: NextRequest) {
  const allowed = new Set(['127.0.0.1', 'localhost', '::1']);
  for (const origin of (process.env.SUNOS_ALLOWED_ORIGINS ?? '').split(',')) {
    try { allowed.add(new URL(origin.trim()).hostname.replace(/^\[|\]$/g, '').toLowerCase()); } catch { /* Ignore empty/invalid configuration entries. */ }
  }
  let host = '';
  try {
    const url = new URL(`http://${request.headers.get('host') ?? ''}`);
    if (!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch { /* Respond with the same actionable Host error as the API. */ }
  if (!host || !allowed.has(host)) {
    return NextResponse.json({ error: { code: 'HOST_REJECTED', message: '请求的主机名不被允许；使用本机地址或配置的局域网地址打开 SunOS' } }, { status: 403, headers: { 'cache-control': 'no-store' } });
  }
  return NextResponse.next();
}

export const config = { matcher: '/api/:path*' };
