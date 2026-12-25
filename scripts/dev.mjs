// Starts the SunOS server and web app together; Ctrl+C stops both.
import { spawn } from 'node:child_process';

const procs = [
  ['server', 'pnpm', ['dev:api']],
  ['web', 'pnpm', ['dev:web']],
].map(([name, cmd, args]) => {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env, detached: process.platform !== 'win32' });
  const prefix = name === 'server' ? '\x1b[35m[server]\x1b[0m ' : '\x1b[36m[web]\x1b[0m    ';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => process.stdout.write(chunk.toString().split('\n').filter(Boolean).map((l) => prefix + l).join('\n') + '\n'));
  }
  child.on('exit', (code) => { console.log(`${prefix}exited with ${code}`); shutdown(code ?? 0); });
  child.on('error', (error) => { console.error(`${prefix}${error.message}`); shutdown(1); });
  return child;
});

let stopping = false;
function signalTree(child, signal) {
  if (!child.pid) return;
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch (error) { if (error.code !== 'ESRCH') console.error(`停止进程树失败：${error.message}`); }
}
function treeAlive(child) {
  if (!child.pid) return false;
  if (process.platform === 'win32') return child.exitCode === null && child.signalCode === null;
  try { process.kill(-child.pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  if (process.platform === 'win32') {
    // The direct pnpm process may exit before its descendants. Ask taskkill to
    // terminate each owned PID's tree immediately, and wait for every helper.
    const attempts = procs.map((child) => {
      if (!child.pid) {
        console.error('Windows 进程树终止失败：未能取得子进程 PID。');
        return Promise.resolve(false);
      }
      return new Promise((resolve) => {
        let helper;
        try {
          helper = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } catch (error) {
          console.error(`Windows 进程树终止失败（PID ${child.pid}）：${error.message}`);
          resolve(false);
          return;
        }
        let spawnFailed = false;
        helper.once('error', (error) => {
          spawnFailed = true;
          console.error(`Windows taskkill 启动失败（PID ${child.pid}）：${error.message}`);
        });
        helper.once('close', (exitCode, signal) => {
          const succeeded = !spawnFailed && exitCode === 0;
          if (!succeeded) {
            console.error(`Windows taskkill 未确认终止进程树（PID ${child.pid}，退出码 ${exitCode ?? '未知'}${signal ? `，信号 ${signal}` : ''}）。`);
          }
          resolve(succeeded);
        });
      });
    });
    Promise.all(attempts).then((results) => {
      // A successful taskkill exit is the available evidence; if the owned
      // process had already exited, descendant liveness cannot be inferred here.
      process.exit(results.every(Boolean) ? code : (code || 1));
    });
    return;
  }
  for (const p of procs) signalTree(p, 'SIGTERM');
  // Let the API persist cancellation and drain requests before escalating the owned process groups.
  const started = Date.now();
  let escalated = false;
  const poll = setInterval(() => {
    const alive = procs.filter(treeAlive);
    if (!alive.length) { clearInterval(poll); process.exit(code); }
    if (!escalated && Date.now() - started >= 30_000) {
      escalated = true;
      for (const p of alive) signalTree(p, 'SIGKILL');
    }
    if (Date.now() - started >= 35_000) {
      console.error('开发服务进程树未能确认全部退出，请检查残留进程。');
      clearInterval(poll);
      process.exit(code || 1);
    }
  }, 100);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
