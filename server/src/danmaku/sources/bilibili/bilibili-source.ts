import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { BilibiliConfig } from '../../../config';
import type { LiveLog } from '../../../core/live-log';
import type { Logger } from '../../../core/logger';
import { SlidingWindowLimiter } from '../../../core/rate-limiter';
import { sleep, toBeijing } from '../../../core/time';
import type { DanmakuSource, LiveStatusSink, ViewerActivity, ViewerActivitySink, ViewerEvent, ViewerEventSink } from '../../types';
import { BiliDanmakuSocket, type BiliCommand } from './danmaku-socket';
import { BiliApiError, BiliOpenApi, fetchRoomLiveState } from './open-api';

const APP_HEARTBEAT_INTERVAL_MS = 20_000;
/** 偶发的网络错误或网关报错先重试；平台 60 秒收不到心跳才断开，重试总时长要留在这之内 */
const HEARTBEAT_RETRIES = 2;
const HEARTBEAT_RETRY_MS = 3_000;
const MAX_BACKOFF_MS = 60_000;
/** 7001 请求冷却期 / 7002 房间重复游戏：旧场次要等心跳超时（约 60 秒）才释放，快速重试只会继续撞冷却 */
const BUSY_CODES = new Set([7001, 7002]);
const BUSY_MIN_BACKOFF_MS = 15_000;
/** 上一场刚结束，平台要结算约 10 秒才能开下一场，等够了再连 */
const RESTART_COOLDOWN_MS = 12_000;
/** 长连满 7 天后平台不再推消息，连接却看起来正常；每天凌晨观众最少时主动重连一次 */
const REFRESH_HOUR = 4;
const REFRESH_MIN_AGE_MS = 12 * 60 * 60_000;
/**
 * 定时查房间是否在播，纠正漏掉的开播/下播通知（12-06 被切断后，凌晨重连就当成了在播）。
 * 公开接口有缓存，刚开播/下播时可能读到旧状态：连续两次读到同一状态、且最近没收到平台通知才上报
 */
const LIVE_PROBE_INTERVAL_MS = 2 * 60_000;
const LIVE_PROBE_CONFIRM_MS = 30_000;
const NOTICE_GRACE_MS = 5 * 60_000;

/** 开放平台礼物 price 单位为 1/1000 元 */
const GIFT_PRICE_UNIT = 1000;
const GUARD_NAMES: Record<number, string> = { 1: '总督', 2: '提督', 3: '舰长' };

type CommandMapper = (data: Record<string, unknown>) => ViewerEvent | null;

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);
const secToMs = (v: unknown) => {
  const n = num(v);
  return n > 1_000_000_000 ? (n > 1_000_000_000_000 ? n : n * 1000) : undefined;
};

const COMMAND_MAPPERS: Record<string, CommandMapper> = {
  LIVE_OPEN_PLATFORM_DM: (d) => ({
    id: str(d.msg_id) || `dm:${str(d.open_id)}:${num(d.timestamp)}`,
    kind: 'danmaku',
    user: { id: str(d.open_id), name: str(d.uname) },
    text: str(d.msg),
    valueCny: 0,
    at: Date.now(),
    platformAt: secToMs(d.timestamp),
  }),
  LIVE_OPEN_PLATFORM_SEND_GIFT: (d) => {
    const count = num(d.gift_num);
    const valueCny = d.paid ? (num(d.price) * count) / GIFT_PRICE_UNIT : 0;
    return {
      id: str(d.msg_id) || `gift:${str(d.open_id)}:${num(d.timestamp)}`,
      kind: 'gift',
      user: { id: str(d.open_id), name: str(d.uname) },
      text: `送出 ${str(d.gift_name)} ×${count}`,
      valueCny,
      at: Date.now(),
      platformAt: secToMs(d.timestamp),
    };
  },
  /** 上舰（开通大航海）当成礼物处理：插队、感谢 */
  LIVE_OPEN_PLATFORM_GUARD: (d) => {
    const user = (d.user_info ?? {}) as Record<string, unknown>;
    const unit = str(d.guard_unit) || '月';
    // 单位不是「月」时（如「*3天」）忽略数量，以单位为准
    const duration = unit === '月' ? `${num(d.guard_num) || 1} 个月` : unit.replace(/^\*/, '');
    return {
      id: str(d.msg_id) || `guard:${str(user.open_id)}:${num(d.timestamp)}`,
      kind: 'gift',
      user: { id: str(user.open_id), name: str(user.uname) },
      text: `开通了大航海「${GUARD_NAMES[num(d.guard_level)] ?? '舰长'}」${duration}`,
      valueCny: num(d.price) / GIFT_PRICE_UNIT,
      at: Date.now(),
      platformAt: secToMs(d.timestamp),
    };
  },
  LIVE_OPEN_PLATFORM_SUPER_CHAT: (d) => ({
    id: str(d.message_id) || `sc:${str(d.open_id)}:${num(d.start_time)}`,
    kind: 'superchat',
    user: { id: str(d.open_id), name: str(d.uname) },
    text: str(d.message),
    valueCny: num(d.rmb),
    at: Date.now(),
    platformAt: secToMs(d.start_time),
  }),
};

const ACTIVITY_MAPPERS: Record<string, (data: Record<string, unknown>) => ViewerActivity> = {
  LIVE_OPEN_PLATFORM_LIKE: (d) => ({
    kind: 'like',
    user: { id: str(d.open_id), name: str(d.uname) },
    text: str(d.like_text),
    at: Date.now(),
    platformAt: secToMs(d.timestamp),
  }),
  LIVE_OPEN_PLATFORM_ENTER_ROOM: (d) => ({
    kind: 'enter',
    user: { id: str(d.open_id), name: str(d.uname) },
    at: Date.now(),
    platformAt: secToMs(d.timestamp),
  }),
  LIVE_OPEN_PLATFORM_LIVE_ROOM_ENTER: (d) => ({
    kind: 'enter',
    user: { id: str(d.open_id), name: str(d.uname) },
    at: Date.now(),
    platformAt: secToMs(d.timestamp),
  }),
};

/**
 * B 站直播开放平台弹幕源：
 * 开启场次 → 建立长连 → 每 20 秒项目心跳；任一环节失败按指数退避重来
 */
export class BilibiliSource implements DanmakuSource {
  readonly name = 'bilibili';
  private readonly api: BiliOpenApi;
  private readonly socket = new BiliDanmakuSocket();
  private running = false;
  private connected = false;
  private gameId: string | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private wakeUp: (() => void) | null = null;
  private connectCount = 0;
  private connectedAt = 0;
  private readonly unknownCmdLimiter = new SlidingWindowLimiter(10, 60_000);
  private liveStatusSink: LiveStatusSink | null = null;
  private roomId: number | null = null;
  private probeTimer: NodeJS.Timeout | null = null;
  private probing = false;
  private lastProbeLive: boolean | null = null;
  private lastNoticeAt = 0;
  private readonly probeErrorLimiter = new SlidingWindowLimiter(1, 30 * 60_000);

  constructor(
    config: BilibiliConfig,
    private readonly logger: Logger,
    private readonly liveLog?: LiveLog,
    /** 记录当前场次 gameId 的文件；进程被强杀没来得及 end 时，下次启动据此先结束旧场次 */
    private readonly gameStateFile?: string,
  ) {
    this.api = new BiliOpenApi(config);
  }

  async start(sink: ViewerEventSink, onActivity?: ViewerActivitySink, onLiveStatus?: LiveStatusSink): Promise<void> {
    this.running = true;
    this.liveStatusSink = onLiveStatus ?? null;
    this.socket.on('command', (cmd) => this.dispatch(cmd, sink, onActivity));
    this.socket.on('close', (reason) => this.reconnect(`弹幕长连断开 ${reason}`));
    this.probeTimer = setInterval(() => void this.probeLive(), LIVE_PROBE_INTERVAL_MS);
    void this.runLoop();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.probeTimer) clearInterval(this.probeTimer);
    this.probeTimer = null;
    this.wakeUp?.();
    await this.teardown();
  }

  isConnected(): boolean {
    return this.connected;
  }

  private async runLoop(): Promise<void> {
    let backoff = 2_000;
    await this.endStaleSession();
    while (this.running) {
      try {
        await this.connectOnce();
        // 连上平台不代表在播：查一下房间状态，过一会儿再查一次确认
        void this.probeLive();
        setTimeout(() => void this.probeLive(), LIVE_PROBE_CONFIRM_MS);
        backoff = 2_000;
        await new Promise<void>((resolve) => (this.wakeUp = resolve));
        if (this.running) await sleep(RESTART_COOLDOWN_MS);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof BiliApiError && BUSY_CODES.has(err.code)) backoff = Math.max(backoff, BUSY_MIN_BACKOFF_MS);
        this.logger.error({ err }, `B 站弹幕连接失败，${backoff / 1000}s 后重试`);
        this.liveLog?.record('source_status', {
          source: this.name,
          status: 'connect_failed',
          backoffMs: backoff,
          error: message,
        });
        await this.teardown();
        await sleep(backoff);
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      }
    }
  }

  private async connectOnce(): Promise<void> {
    const session = await this.api.start();
    this.gameId = session.gameId;
    this.roomId = session.roomId;
    this.saveGameState(session.gameId);
    this.logger.info({ roomId: session.roomId, anchor: session.anchorName }, 'B 站互动玩法场次已开启');
    this.liveLog?.record('source_status', {
      source: this.name,
      status: 'session_started',
      roomId: session.roomId,
      anchor: session.anchorName,
      gameId: session.gameId,
    });

    const url = session.wssLinks[0];
    if (!url) throw new Error('开放平台未返回长连地址');
    await this.socket.connect(url, session.authBody);
    this.connected = true;
    this.connectedAt = Date.now();
    this.connectCount += 1;
    this.logger.info('B 站弹幕长连已建立');
    this.liveLog?.record('source_status', {
      source: this.name,
      status: 'connected',
      connectCount: this.connectCount,
      roomId: session.roomId,
    });

    let beating = false;
    this.heartbeatTimer = setInterval(() => {
      const gameId = this.gameId;
      if (!gameId || beating) return;
      if (this.isRefreshDue()) return this.reconnect('每日定期重连');
      beating = true;
      this.heartbeat(gameId)
        .catch((err) => {
          if (this.gameId === gameId) this.reconnect(`项目心跳失败: ${(err as Error).message}`);
        })
        .finally(() => (beating = false));
    }, APP_HEARTBEAT_INTERVAL_MS);
  }

  private async probeLive(): Promise<void> {
    if (!this.running || !this.roomId || this.probing) return;
    this.probing = true;
    try {
      const state = await fetchRoomLiveState(this.roomId);
      const stable = this.lastProbeLive === state.live;
      this.lastProbeLive = state.live;
      if (!stable || Date.now() - this.lastNoticeAt < NOTICE_GRACE_MS) return;
      this.liveStatusSink?.(state.live ? 'live' : 'offline', { roomLocked: state.locked });
    } catch (err) {
      if (this.probeErrorLimiter.tryAcquire()) this.logger.warn({ err: (err as Error).message }, '查询直播间开播状态失败');
    } finally {
      this.probing = false;
    }
  }

  private isRefreshDue(now = Date.now()): boolean {
    return now - this.connectedAt >= REFRESH_MIN_AGE_MS && toBeijing(new Date(now)).getUTCHours() === REFRESH_HOUR;
  }

  private async heartbeat(gameId: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.api.heartbeat(gameId);
      } catch (err) {
        // 平台明确返回错误码（如场次已失效）时重试没用，直接重连
        if (err instanceof BiliApiError || attempt >= HEARTBEAT_RETRIES || this.gameId !== gameId) throw err;
        this.logger.info({ err: (err as Error).message }, 'B 站项目心跳失败，稍后重试');
        await sleep(HEARTBEAT_RETRY_MS);
      }
    }
  }

  private reconnect(reason: string): void {
    if (!this.running || !this.connected) return;
    this.logger.warn(reason);
    this.liveLog?.record('source_status', {
      source: this.name,
      status: 'disconnected',
      reason,
      connectCount: this.connectCount,
    });
    this.connected = false;
    void this.teardown().then(() => this.wakeUp?.());
  }

  private async teardown(): Promise<void> {
    this.connected = false;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.socket.close();
    const gameId = this.gameId;
    this.gameId = null;
    if (gameId) {
      await this.api.end(gameId).catch(() => undefined);
      this.clearGameState();
    }
  }

  /** 结束上次进程遗留的场次（7003 表示已过期，同样视为已清理） */
  private async endStaleSession(): Promise<void> {
    const stale = this.loadGameState();
    if (!stale) return;
    try {
      await this.api.end(stale);
      this.logger.info({ gameId: stale }, '已结束上次遗留的 B 站场次');
    } catch (err) {
      this.logger.info({ gameId: stale, err: (err as Error).message }, '遗留 B 站场次已失效');
    }
    this.clearGameState();
  }

  private loadGameState(): string | null {
    if (!this.gameStateFile) return null;
    try {
      const { gameId } = JSON.parse(readFileSync(this.gameStateFile, 'utf8')) as { gameId?: unknown };
      return typeof gameId === 'string' && gameId ? gameId : null;
    } catch {
      return null;
    }
  }

  private saveGameState(gameId: string): void {
    if (!this.gameStateFile) return;
    try {
      writeFileSync(this.gameStateFile, JSON.stringify({ gameId, startedAt: new Date().toISOString() }));
    } catch (err) {
      this.logger.warn({ err }, '写入 B 站场次状态失败');
    }
  }

  private clearGameState(): void {
    if (this.gameStateFile) rmSync(this.gameStateFile, { force: true });
  }

  private dispatch(cmd: BiliCommand, sink: ViewerEventSink, onActivity?: ViewerActivitySink): void {
    const eventMapper = COMMAND_MAPPERS[cmd.cmd];
    if (eventMapper) {
      const event = eventMapper(cmd.data);
      if (event?.user.id) sink(event);
      return;
    }
    const activityMapper = ACTIVITY_MAPPERS[cmd.cmd];
    if (activityMapper) {
      const activity = activityMapper(cmd.data);
      if (activity?.user.id) onActivity?.(activity);
      return;
    }
    switch (cmd.cmd) {
      case 'LIVE_OPEN_PLATFORM_LIVE_START':
      case 'LIVE_OPEN_PLATFORM_LIVE_END':
        this.lastNoticeAt = Date.now();
        this.lastProbeLive = null;
        return this.liveStatusSink?.(cmd.cmd === 'LIVE_OPEN_PLATFORM_LIVE_START' ? 'start' : 'end');
      case 'LIVE_OPEN_PLATFORM_INTERACTION_END':
        // 自己结束的旧场次也会收到；只有当前场次被平台停推时才需要重连
        if (str(cmd.data.game_id) === this.gameId) this.reconnect('平台停止推送消息');
        return;
    }
    if (this.unknownCmdLimiter.tryAcquire()) {
      this.liveLog?.record('source_unknown_cmd', { source: this.name, cmd: cmd.cmd });
    }
  }
}
