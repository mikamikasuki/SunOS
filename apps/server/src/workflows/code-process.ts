import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import type { WfGraph } from './types.js';
import { HttpError } from '../http.js';
import { NotDispatchedError } from '../execution-outcome.js';

// The transform interpreter receives JSON only; local mode is an explicit owner-selected capability.
const quickJsModule = createRequire(import.meta.url).resolve('quickjs-emscripten');
const runner = String.raw`
let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { text += chunk; });
process.stdin.on('end', async () => {
  let started = false;
  try {
    const payload = JSON.parse(text);
    let value;
    if (payload.mode === 'local') {
      for (const method of ['log', 'info', 'warn', 'error', 'debug']) console[method] = (...values) => process.stderr.write(values.map(String).join(' ') + String.fromCharCode(10));
      const AsyncFunction = Object.getPrototypeOf(async function() {}).constructor;
      const execute = new AsyncFunction('nodes', 'input', 'require', 'process', payload.code);
      started = true;
      value = await execute(payload.scope, payload.scope.input ?? {}, require, process);
    } else {
      const { getQuickJS, shouldInterruptAfterDeadline } = require(payload.module);
      const quickjs = await getQuickJS();
      const source = 'const nodes = JSON.parse(' + JSON.stringify(JSON.stringify(payload.scope)) + '); const input = nodes.input ?? {}; const console = {log(){},info(){},warn(){},error(){},debug(){}}; const result = (function(){' + String.fromCharCode(10) + payload.code + String.fromCharCode(10) + '})(); if (result && typeof result.then === "function") throw new Error("数据转换需同步返回JSON；异步或本机操作请使用对应步骤或明确选择本机脚本"); JSON.stringify(result)';
      const json = quickjs.evalCode(source, { shouldInterrupt: shouldInterruptAfterDeadline(Date.now() + 2000) });
      value = json === undefined ? null : JSON.parse(json);
    }
    process.stdout.write(JSON.stringify({ ok: true, value: value === undefined ? null : value }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, started, error: String(error && error.message || error) }));
    process.exitCode = 1;
  }
});
`;

/** Generated changes cannot grant local Node capabilities or change already-authorized local code silently. */
export function constrainGeneratedCode(graph: WfGraph, previous?: WfGraph): WfGraph {
  return { ...graph, nodes: graph.nodes.map((node) => {
    if (node.type !== 'code') return node;
    const before = previous?.nodes.find((candidate) => candidate.id === node.id && candidate.type === 'code');
    const unchangedLocal = before?.config?.executionMode === 'local' && before.config.code === node.config?.code;
    return { ...node, config: { ...node.config, executionMode: unchangedLocal ? 'local' : 'transform' } };
  }) };
}

export async function runCode(code: string, scope: Record<string, unknown>, signal: AbortSignal, mode: 'transform' | 'local' = 'transform'): Promise<unknown> {
  if (signal.aborted) throw new NotDispatchedError(signal.reason ?? new HttpError(499, 'CANCELLED', '运行已取消'));
  const env: NodeJS.ProcessEnv = {};
  if (mode === 'local') for (const key of ['PATH', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) if (process.env[key]) env[key] = process.env[key];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=commonjs', '--eval', runner], {
      cwd: mode === 'local' ? process.cwd() : tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
    });
    let stdout = '', stderr = '';
    const abort = () => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else if (child.pid) {
          const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
          killer.once('error', () => child.kill('SIGKILL'));
          killer.once('close', (code) => { if (code) child.kill('SIGKILL'); });
        } else child.kill('SIGKILL');
      } catch {}
    };
    signal.addEventListener('abort', abort, { once: true });
    // The transform keeps its existing 2s transform deadline; extra time only covers process startup and transfer.
    const timer = mode === 'local' ? undefined : setTimeout(abort, 5000);
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.stdin.on('error', () => {});
    child.once('error', (error) => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new NotDispatchedError(error)); });
    child.once('close', (status) => {
      clearTimeout(timer); signal.removeEventListener('abort', abort);
      if (signal.aborted) { reject(signal.reason ?? new HttpError(499, 'CANCELLED', '运行已取消')); return; }
      try {
        const result = JSON.parse(stdout);
        if (mode === 'local' && !result.ok && result.started === false) { reject(new NotDispatchedError(new HttpError(400, 'CODE_ERROR', `脚本尚未开始执行：${result.error}`))); return; }
        if (status !== 0 || !result.ok) throw new Error(result.error ?? stderr ?? '代码进程异常退出');
        resolve(result.value);
      } catch (error) { reject(new HttpError(400, 'CODE_ERROR', `代码执行出错：${stdout ? (error as Error).message : stderr || '执行超时或进程异常退出'}`)); }
    });
    try { child.stdin.end(JSON.stringify({ code, scope, mode, module: quickJsModule })); }
    catch (error) { child.kill('SIGKILL'); clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new NotDispatchedError(error)); }
    if (signal.aborted) abort();
  });
}
