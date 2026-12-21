import { createHash, randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { ObsStreamStatus } from '@bcdh/shared';

/**
 * OBS 自带的 obs-websocket（v5 协议，OBS 28 起内置）：开始/停止推流、查推流状态。
 * 每次操作单独连一次，用完就断。只连直播机本机的 127.0.0.1，端口不对外开放；
 * 外网操作通过 Tailscale 进管理后台或 ops/live.sh obs（见 docs/OPERATIONS.md）。
 */
export interface ObsOptions {
  url: string;
  password?: string;
  timeoutMs?: number;
}

/** obs-websocket 的 RequestStatus 码：已经在推 / 本来就没在推 */
const OUTPUT_RUNNING = 500;
const OUTPUT_NOT_RUNNING = 501;
/** 关闭码：密码错误、协议版本不支持 */
const CLOSE_REASONS: Record<number, string> = {
  4009: 'OBS WebSocket 密码错误（检查 OBS_WS_PASSWORD）',
  4010: 'OBS WebSocket 协议版本不支持（需要 OBS 28 以上）',
};

export class ObsError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

interface RequestResult {
  ok: boolean;
  code: number;
  comment?: string;
  data: Record<string, unknown>;
}

const sha256Base64 = (text: string) => createHash('sha256').update(text).digest('base64');

/** 按 obs-websocket v5 的规则算鉴权串 */
export function obsAuth(password: string, salt: string, challenge: string): string {
  return sha256Base64(sha256Base64(password + salt) + challenge);
}

/** 连上 OBS、鉴权，依次发出请求，返回每个请求的结果 */
async function call(opts: ObsOptions, requests: { type: string; data?: Record<string, unknown> }[]): Promise<RequestResult[]> {
  const timeoutMs = opts.timeoutMs ?? 5_000;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(opts.url, { handshakeTimeout: timeoutMs });
    const results: RequestResult[] = [];
    const ids = requests.map(() => randomUUID());
    let settled = false;
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.removeAllListeners('close');
      ws.close();
      if (err) reject(err);
      else resolve(results);
    };
    const timer = setTimeout(() => finish(new ObsError(`OBS 无响应（${timeoutMs / 1000} 秒超时）`)), timeoutMs);
    const send = (op: number, d: unknown) => ws.send(JSON.stringify({ op, d }));

    ws.on('error', (err: NodeJS.ErrnoException) => {
      finish(new ObsError(err.code === 'ECONNREFUSED' ? 'OBS 没开，或没有启用 WebSocket 服务器（工具 → WebSocket 服务器设置）' : err.message));
    });
    ws.on('close', (code: number, reason: Buffer) => {
      finish(new ObsError(CLOSE_REASONS[code] ?? `OBS 断开连接（${code}${reason.length ? ` ${reason.toString()}` : ''}）`, code));
    });
    ws.on('message', (raw) => {
      let msg: { op: number; d: Record<string, any> };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.op === 0) {
        const auth = msg.d.authentication as { challenge: string; salt: string } | undefined;
        if (auth && !opts.password) {
          finish(new ObsError('OBS 开启了 WebSocket 身份验证，但没配置 OBS_WS_PASSWORD'));
          return;
        }
        send(1, {
          rpcVersion: 1,
          eventSubscriptions: 0,
          ...(auth ? { authentication: obsAuth(opts.password!, auth.salt, auth.challenge) } : {}),
        });
      } else if (msg.op === 2) {
        requests.forEach((r, i) => send(6, { requestType: r.type, requestId: ids[i], requestData: r.data }));
        if (!requests.length) finish(null);
      } else if (msg.op === 7) {
        const index = ids.indexOf(msg.d.requestId);
        if (index < 0) return;
        const status = msg.d.requestStatus as { result: boolean; code: number; comment?: string };
        results[index] = { ok: status.result, code: status.code, comment: status.comment, data: msg.d.responseData ?? {} };
        if (results.filter(Boolean).length === requests.length) finish(null);
      }
    });
  });
}

async function request(opts: ObsOptions, type: string, data?: Record<string, unknown>): Promise<RequestResult> {
  const [result] = await call(opts, [{ type, data }]);
  return result!;
}

/** 查推流状态；连不上 OBS 时 reachable=false，不抛错 */
export async function getStreamStatus(opts: ObsOptions): Promise<ObsStreamStatus> {
  try {
    const r = await request(opts, 'GetStreamStatus');
    if (!r.ok) throw new ObsError(r.comment ?? `GetStreamStatus 失败（${r.code}）`, r.code);
    const streaming = Boolean(r.data.outputActive);
    const reconnecting = Boolean(r.data.outputReconnecting);
    const durationMs = Number(r.data.outputDuration ?? 0);
    return {
      reachable: true,
      streaming,
      reconnecting,
      pushing: streaming && !reconnecting && durationMs > 0,
      bytes: Number(r.data.outputBytes ?? 0),
      durationMs,
      skippedFrames: Number(r.data.outputSkippedFrames ?? 0),
      totalFrames: Number(r.data.outputTotalFrames ?? 0),
    };
  } catch (err) {
    return {
      reachable: false, streaming: false, reconnecting: false, pushing: false,
      bytes: 0, durationMs: 0, skippedFrames: 0, totalFrames: 0, error: (err as Error).message,
    };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 推流不成功时的提示：OBS 会一直自己重连，B 站那边弄好后不用再点开始 */
export const PUSH_FAILED_HINT =
  'OBS 推流没推出去（连上 B 站推流服务器后被断开，正在自动重连）。多半是 B 站还没点「开始直播」，或推流码变了：' +
  '在 B 站直播中心开播；推流码变了就用屏幕共享在 OBS「设置 → 直播」里更新。OBS 会继续自动重连，弄好后几秒内自己推上去';

/**
 * 开始/停止推流，并等真正生效。
 * 开始：要连续两次查询都在推、字节数在涨才算成功。12-11 B 站没开播时，OBS 连上就被断开、不停重连，
 * outputActive 一直是 true，以前据此报了「推流中」。
 * 已经是目标状态时直接返回，不算错。
 */
export async function setStreaming(opts: ObsOptions, on: boolean, waitMs = 20_000): Promise<ObsStreamStatus> {
  const r = await request(opts, on ? 'StartStream' : 'StopStream');
  if (!r.ok && r.code !== (on ? OUTPUT_RUNNING : OUTPUT_NOT_RUNNING)) {
    throw new ObsError(r.comment ?? `${on ? '开始' : '停止'}推流失败（${r.code}）`, r.code);
  }
  const deadline = Date.now() + waitMs;
  let status = await getStreamStatus(opts);
  let prev: ObsStreamStatus | null = null;
  const done = (s: ObsStreamStatus, before: ObsStreamStatus | null) =>
    on ? Boolean(before?.pushing && s.pushing && s.bytes > before.bytes) : !s.streaming;
  while (status.reachable && !done(status, prev) && Date.now() < deadline) {
    await sleep(1_500);
    prev = status;
    status = await getStreamStatus(opts);
  }
  if (!status.reachable) throw new ObsError(status.error ?? '查询推流状态失败');
  if (!done(status, prev)) {
    if (!on) throw new ObsError(`已让 OBS 停止推流，但 ${waitMs / 1000} 秒后仍在推`);
    throw new ObsError(status.streaming ? PUSH_FAILED_HINT : 'OBS 推流开了又停了：看 OBS 有没有弹出错误提示（用屏幕共享）');
  }
  return status;
}

/** 一句话描述推流状态（命令行和后台共用） */
export function describeStream(s: ObsStreamStatus): string {
  if (!s.reachable) return `连不上 OBS：${s.error ?? '未知原因'}`;
  if (!s.streaming) return 'OBS 未推流';
  if (!s.pushing) return 'OBS 推流开着，但还没推出去（正在连接或断线重连；B 站没开播、推流码不对时会一直这样）';
  const dropped = s.totalFrames ? `，丢帧 ${((s.skippedFrames / s.totalFrames) * 100).toFixed(2)}%` : '';
  return `OBS 推流中，已推 ${formatDuration(s.durationMs)}${dropped}`;
}

export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} 小时 ${m} 分` : `${m} 分 ${s % 60} 秒`;
}
