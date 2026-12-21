import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Logger } from './logger';

/**
 * 卡死看门狗。
 *
 * 12-08 19:11 一条弹幕让一个正则陷入指数级回溯，主线程整整 11 分钟出不来：画面、语音、回复、健康检查全停，
 * 进程却还「活着」，launchd 不会重启，连 SIGTERM 都处理不了，只能手动强杀。
 *
 * 做法：主线程每 0.5 秒往共享内存里写一次心跳；另开一个 worker 线程盯着，心跳停了超过 timeoutMs：
 * 1. 记下卡住多久、卡住前最后在处理什么（主线程随手写的「面包屑」，比如最后一条弹幕）
 * 2. 用 macOS 的 sample 抓一份原生调用栈（能看出是卡在正则、GC 还是普通 JS）
 * 3. 试着通过调试协议抓 JS 调用栈（普通死循环能抓到；卡在正则里时抓不到，有 sample 兜底）
 * 4. 写进 data/logs/hang-last.json，然后 SIGKILL 自己，launchd（KeepAlive）十秒内拉起来
 * 下次启动时 consumeHangReport 读出来，跟着「上次没有正常退出」的告警一起推送。
 */

const HEARTBEAT_MS = 500;
const CHECK_MS = 2_000;
const CRUMB_BYTES = 600;
/** 只在卡死时临时打开的调试端口，进程几秒后就会被强杀 */
const INSPECT_PORT = 9339;

export interface HangReport {
  at: string;
  blockedSec: number;
  lastActivity: string;
  jsStack?: string[];
  sampleFile?: string;
  sampleTop?: string[];
  error?: string;
}

let crumbs: Uint8Array | null = null;
const encoder = new TextEncoder();

/** 主线程随手记一下正在处理什么，卡死时能知道是哪一步、哪条弹幕；没开看门狗时什么都不做 */
export function markActivity(label: string): void {
  if (!crumbs) return;
  const bytes = encoder.encode(`${new Date().toISOString()} ${label}`.slice(0, 200));
  const n = Math.min(bytes.length, CRUMB_BYTES - 4);
  crumbs.set(bytes.subarray(0, n), 4);
  new DataView(crumbs.buffer).setUint32(0, n);
}

const WORKER_SOURCE = `
const { workerData } = require('node:worker_threads');
const { writeFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { beat, crumbs, timeoutMs, reportFile, sampleFile, port } = workerData;
const beatView = new Int32Array(beat);
const crumbView = new Uint8Array(crumbs);
const now = () => Math.floor(Date.now() / 1000) % 1e9;
const lastActivity = () => {
  const n = new DataView(crumbs).getUint32(0);
  return new TextDecoder().decode(crumbView.slice(4, 4 + n));
};
const write = (r) => { try { writeFileSync(reportFile, JSON.stringify(r, null, 1)); } catch {} };
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, j) => setTimeout(() => j(new Error('timeout')), ms))]);

async function jsStack() {
  process.kill(process.pid, 'SIGUSR1');
  await new Promise((r) => setTimeout(r, 500));
  const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const ws = new WebSocket(list[0].webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws')); });
  return await new Promise((resolve) => {
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Debugger.paused') resolve(m.params.callFrames.slice(0, 12).map((f) => (f.functionName || '(anonymous)') + ' ' + f.url.replace(/^file:\\/\\//, '') + ':' + (f.location.lineNumber + 1)));
    };
    ws.send(JSON.stringify({ id: 1, method: 'Debugger.enable' }));
    ws.send(JSON.stringify({ id: 2, method: 'Debugger.pause' }));
  });
}

let fired = false;
setInterval(async () => {
  const blockedSec = now() - Atomics.load(beatView, 0);
  if (fired || blockedSec * 1000 < timeoutMs) return;
  fired = true;
  // 不管下面抓诊断顺不顺利，最多 15 秒后一定强杀
  setTimeout(() => process.kill(process.pid, 'SIGKILL'), 15000);
  const report = { at: new Date().toISOString(), blockedSec, lastActivity: lastActivity() };
  write(report);
  if (process.platform === 'darwin') {
    try {
      spawnSync('/usr/bin/sample', [String(process.pid), '2', '-file', sampleFile], { timeout: 8000, stdio: 'ignore' });
      report.sampleFile = sampleFile;
      const text = require('node:fs').readFileSync(sampleFile, 'utf8');
      report.sampleTop = [...new Set((text.match(/(?:Builtins_|v8::internal::)[A-Za-z_:]+/g) || []))].slice(0, 8);
    } catch (e) { report.error = 'sample: ' + e.message; }
    write(report);
  }
  try {
    report.jsStack = await withTimeout(jsStack(), 4000);
  } catch (e) { report.error = (report.error ? report.error + '; ' : '') + 'jsStack: ' + e.message; }
  write(report);
  process.kill(process.pid, 'SIGKILL');
}, ${CHECK_MS});
`;

export interface HangWatchdog {
  stop(): void;
}

export function startHangWatchdog(opts: { logDir: string; timeoutMs: number; logger: Logger }): HangWatchdog {
  // SIGUSR1 打开调试端口时用这个端口（只在卡死时才会打开），不占默认的 9229
  process.debugPort = INSPECT_PORT;
  const beat = new SharedArrayBuffer(4);
  const beatView = new Int32Array(beat);
  const crumbBuf = new SharedArrayBuffer(CRUMB_BYTES);
  crumbs = new Uint8Array(crumbBuf);
  const tick = () => Atomics.store(beatView, 0, Math.floor(Date.now() / 1000) % 1e9);
  tick();
  const timer = setInterval(tick, HEARTBEAT_MS);
  timer.unref();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: {
      beat,
      crumbs: crumbBuf,
      timeoutMs: opts.timeoutMs,
      reportFile: join(opts.logDir, 'hang-last.json'),
      sampleFile: join(opts.logDir, `hang-${stamp}-sample.txt`),
      port: INSPECT_PORT,
    },
  });
  worker.unref();
  worker.on('error', (err) => opts.logger.warn({ err }, '卡死看门狗线程出错，看门狗已失效'));
  opts.logger.info({ timeoutMs: opts.timeoutMs }, '卡死看门狗已启动');
  return {
    stop() {
      clearInterval(timer);
      void worker.terminate();
      crumbs = null;
    },
  };
}

/** 启动时读出上次的卡死报告（读完改名存档，只报一次）；没有就返回 null */
export function consumeHangReport(logDir: string): HangReport | null {
  const file = join(logDir, 'hang-last.json');
  try {
    const report = JSON.parse(readFileSync(file, 'utf8')) as HangReport;
    renameSync(file, join(logDir, `hang-${report.at.replace(/[:.]/g, '-')}.json`));
    return report;
  } catch {
    return null;
  }
}

/** 告警里的一句话：卡在哪 */
export function describeHang(r: HangReport): string {
  const where = r.jsStack?.find((f) => f.includes('/src/')) ?? r.jsStack?.[0];
  const native = r.sampleTop?.some((f) => /RegExp|Irregexp/i.test(f)) ? '卡在正则匹配里' : r.sampleTop?.length ? `原生栈：${r.sampleTop.slice(0, 2).join(' / ')}` : '';
  return [`卡死 ${r.blockedSec} 秒后被看门狗强杀重启`, native, where ? `JS 位置：${where}` : '', r.lastActivity ? `卡住前在处理：${r.lastActivity.slice(25, 160)}` : '']
    .filter(Boolean)
    .join('；');
}
