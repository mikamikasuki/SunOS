import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// LAN clients need the pairing token; wrong tokens from one address are limited.
let t: TestApp;
const saved = { allow: process.env.SUNOS_ALLOW_LAN, token: process.env.SUNOS_LAN_TOKEN };
beforeAll(async () => {
  process.env.SUNOS_ALLOW_LAN = 'true';
  process.env.SUNOS_LAN_TOKEN = 'test-lan-token-0123456789abcdef';
  t = await setupTestApp();
}, 120_000);
afterAll(async () => {
  for (const [key, value] of [['SUNOS_ALLOW_LAN', saved.allow], ['SUNOS_LAN_TOKEN', saved.token]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await t?.close();
});

describe('LAN access', () => {
  it('accepts the token, and stops answering one address after 20 wrong tokens', async () => {
    const lan = (token: string, address: string) => t.call('GET', '/api/tasks', undefined, { authorization: `Bearer ${token}` }, address);
    expect((await lan('test-lan-token-0123456789abcdef', '192.168.1.20')).status).toBe(200);
    for (let i = 0; i < 20; i++) expect((await lan(`guess-${i}`, '192.168.1.21')).status).toBe(401);
    expect((await lan('test-lan-token-0123456789abcdef', '192.168.1.21')).status).toBe(429);
    // Other devices and requests without a token (a browser's first request) are not affected.
    expect((await lan('test-lan-token-0123456789abcdef', '192.168.1.22')).status).toBe(200);
    expect((await t.call('GET', '/api/tasks', undefined, {}, '192.168.1.23')).status).toBe(401);
  });
});
