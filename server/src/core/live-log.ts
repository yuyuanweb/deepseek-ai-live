import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { BudgetStatus } from '@bcdh/shared';
import { beijingDate } from './time';

export type LiveEventType =
  | 'session_start'
  | 'session_end'
  | 'source_status'
  | 'source_unknown_cmd'
  | 'live_status'
  | 'danmaku_in'
  | 'danmaku_dropped'
  | 'danmaku_blocked'
  | 'nickname_sanitized'
  | 'viewer_activity'
  | 'activity_dropped'
  | 'queue_drop'
  | 'batch_taken'
  | 'llm_turn'
  | 'speech_out'
  | 'speech_blocked'
  | 'board_blocked'
  | 'standby_state'
  | 'standby_speech'
  | 'standby_interrupted'
  | 'like_ack'
  | 'stage_client'
  | 'stage_backpressure'
  | 'client_telemetry'
  | 'budget_level'
  | 'admin'
  | 'runtime_error'
  | 'speech_segment'
  | 'scene_change'
  | 'interaction'
  | 'welcome'
  | 'command'
  | 'code_job'
  | 'layout_repair'
  | 'idle_lesson'
  | 'pitch'
  | 'program'
  | 'daily_review';

type LogStreamName = 'events' | 'standby' | 'summary';

const STANDBY_STREAM_EVENTS = new Set<LiveEventType>(['standby_speech', 'standby_interrupted', 'like_ack']);
const DATE_DIR_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LATENCY_SAMPLES = 5_000;
/** 可视化日志在内存里保留的最近事件数 */
const RING_SIZE = 1_500;
/** 这些字段很长，可视化日志里截断 */
const LONG_FIELDS = new Set(['userPrompt', 'rawOutput', 'code', 'html', 'stack']);

export interface RingEntry {
  seq: number;
  ts: string;
  type: string;
  data: Record<string, unknown>;
}

export interface LiveLogOptions {
  logLlmIo: boolean;
  retentionDays: number;
}

interface LatencyStats {
  count: number;
  avg: number;
  p50: number;
  p95: number;
  max: number;
}

interface MetricsBucket {
  startedAt: number;
  danmakuIn: number;
  danmakuByKind: Record<string, number>;
  danmakuPassive: number;
  wokeFromStandby: number;
  danmakuDropped: Record<string, number>;
  danmakuBlocked: Record<string, number>;
  nicknameSanitized: number;
  activityIn: Record<string, number>;
  activityDropped: Record<string, number>;
  queueDrop: Record<string, number>;
  batchesTaken: number;
  viewerMsgsAnswered: number;
  /** 喂饭、跳舞这类互动指令不走大模型，由互动台词回应，也算已回复 */
  interactionsAnswered: number;
  llmCalls: number;
  llmFallbacks: number;
  llmParseFallbacks: number;
  llmHistoryTruncations: number;
  llmCacheHitTokens: number;
  llmCacheMissTokens: number;
  llmOutputTokens: number;
  llmCostCny: number;
  speechOut: number;
  speechBlocked: number;
  boardBlocked: number;
  invalidResourceCount: number;
  ttsByOutcome: Record<string, number>;
  ttsBilledChars: number;
  ttsCostCny: number;
  standbyClips: number;
  standbyInterrupted: number;
  likeAckTriggered: number;
  standbyMs: number;
  liveMs: number;
  sourceConnects: number;
  sourceDisconnects: number;
  stageConnects: number;
  stageDisconnects: number;
  stageBackpressureDrops: number;
  clientTelemetry: Record<string, number>;
  runtimeErrors: number;
  queueWaitMs: number[];
  /** 大模型首字 */
  llmFirstTokenMs: number[];
  /** 大模型生成完整回复的总耗时（边生成边播，不直接决定开口速度） */
  llmMs: number[];
  ttsMs: number[];
  speakWaitMs: number[];
  e2eMs: number[];
}

function createBucket(now = Date.now()): MetricsBucket {
  return {
    startedAt: now,
    danmakuIn: 0,
    danmakuByKind: {},
    danmakuPassive: 0,
    wokeFromStandby: 0,
    danmakuDropped: {},
    danmakuBlocked: {},
    nicknameSanitized: 0,
    activityIn: {},
    activityDropped: {},
    queueDrop: {},
    batchesTaken: 0,
    viewerMsgsAnswered: 0,
    interactionsAnswered: 0,
    llmCalls: 0,
    llmFallbacks: 0,
    llmParseFallbacks: 0,
    llmHistoryTruncations: 0,
    llmCacheHitTokens: 0,
    llmCacheMissTokens: 0,
    llmOutputTokens: 0,
    llmCostCny: 0,
    speechOut: 0,
    speechBlocked: 0,
    boardBlocked: 0,
    invalidResourceCount: 0,
    ttsByOutcome: {},
    ttsBilledChars: 0,
    ttsCostCny: 0,
    standbyClips: 0,
    standbyInterrupted: 0,
    likeAckTriggered: 0,
    standbyMs: 0,
    liveMs: 0,
    sourceConnects: 0,
    sourceDisconnects: 0,
    stageConnects: 0,
    stageDisconnects: 0,
    stageBackpressureDrops: 0,
    clientTelemetry: {},
    runtimeErrors: 0,
    queueWaitMs: [],
    llmFirstTokenMs: [],
    llmMs: [],
    ttsMs: [],
    speakWaitMs: [],
    e2eMs: [],
  };
}

function inc(map: Record<string, number>, key: string, by = 1): void {
  map[key] = (map[key] ?? 0) + by;
}

function pushSample(arr: number[], value: unknown): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return;
  if (arr.length < MAX_LATENCY_SAMPLES) {
    arr.push(value);
  } else {
    const idx = Math.floor(Math.random() * arr.length);
    arr[idx] = value;
  }
}

function computeLatency(samples: number[]): LatencyStats | null {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const atPct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]!;
  return {
    count: sorted.length,
    avg: Math.round(sum / sorted.length),
    p50: Math.round(atPct(0.5)),
    p95: Math.round(atPct(0.95)),
    max: Math.round(sorted[sorted.length - 1]!),
  };
}

function sumValues(map: Record<string, number>): number {
  let total = 0;
  for (const v of Object.values(map)) total += v;
  return total;
}

const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

function serializeBucket(b: MetricsBucket, now: number) {
  const totalPromptTokens = b.llmCacheHitTokens + b.llmCacheMissTokens;
  const totalIncoming = b.danmakuIn + sumValues(b.danmakuDropped) + sumValues(b.danmakuBlocked);
  const totalStateMs = b.standbyMs + b.liveMs;
  return {
    windowSec: Math.round((now - b.startedAt) / 1000),
    funnel: {
      totalIncoming,
      accepted: b.danmakuIn,
      byKind: b.danmakuByKind,
      passive: b.danmakuPassive,
      wokeFromStandby: b.wokeFromStandby,
      dropped: b.danmakuDropped,
      blocked: b.danmakuBlocked,
      queueDrop: b.queueDrop,
      answered: b.viewerMsgsAnswered + b.interactionsAnswered,
      answerRate: b.danmakuIn > 0 ? round4((b.viewerMsgsAnswered + b.interactionsAnswered) / b.danmakuIn) : null,
      nicknameSanitized: b.nicknameSanitized,
    },
    activities: {
      accepted: b.activityIn,
      dropped: b.activityDropped,
    },
    llm: {
      calls: b.llmCalls,
      fallbacks: b.llmFallbacks,
      parseFallbacks: b.llmParseFallbacks,
      historyTruncations: b.llmHistoryTruncations,
      cacheHitTokens: b.llmCacheHitTokens,
      cacheMissTokens: b.llmCacheMissTokens,
      outputTokens: b.llmOutputTokens,
      cacheHitRate: totalPromptTokens > 0 ? round4(b.llmCacheHitTokens / totalPromptTokens) : null,
      costCny: round4(b.llmCostCny),
    },
    tts: {
      byOutcome: b.ttsByOutcome,
      billedChars: b.ttsBilledChars,
      costCny: round4(b.ttsCostCny),
    },
    speech: {
      batchesTaken: b.batchesTaken,
      liveSpeeches: b.speechOut,
      speechBlocked: b.speechBlocked,
      boardBlocked: b.boardBlocked,
      invalidResourceCount: b.invalidResourceCount,
    },
    standby: {
      clipsPlayed: b.standbyClips,
      interrupted: b.standbyInterrupted,
      likeAckTriggered: b.likeAckTriggered,
      standbySec: Math.round(b.standbyMs / 1000),
      liveSec: Math.round(b.liveMs / 1000),
      standbyRatio: totalStateMs > 0 ? round4(b.standbyMs / totalStateMs) : null,
    },
    latencyMs: {
      queueWait: computeLatency(b.queueWaitMs),
      llmFirstToken: computeLatency(b.llmFirstTokenMs),
      llmTotal: computeLatency(b.llmMs),
      tts: computeLatency(b.ttsMs),
      speakWait: computeLatency(b.speakWaitMs),
      e2e: computeLatency(b.e2eMs),
    },
    health: {
      sourceConnects: b.sourceConnects,
      sourceDisconnects: b.sourceDisconnects,
      stageConnects: b.stageConnects,
      stageDisconnects: b.stageDisconnects,
      stageBackpressureDrops: b.stageBackpressureDrops,
      clientTelemetry: b.clientTelemetry,
      runtimeErrors: b.runtimeErrors,
    },
  };
}

/**
 * 直播结构化日志与指标中心：
 * 按北京时间日期落盘到 <dataDir>/logs/YYYY-MM-DD/：
 * - events.jsonl：互动、调度、LLM/TTS 全链路、审核、连接、异常等核心事件
 * - standby.jsonl：无人态循环播报与打断精简日志（独立拆分，不淹没真人互动）
 * - summary.jsonl：定时及下播聚合指标快照
 */
export class LiveLog {
  readonly sessionId: string;
  readonly startedAt: number;
  readonly logLlmIo: boolean;

  private readonly logsRoot: string;
  private readonly retentionDays: number;
  private readonly ensuredDates = new Set<string>();
  private lastCleanupDate = '';
  private writeQueue: Promise<unknown> = Promise.resolve();

  private readonly sessionBucket: MetricsBucket;
  private intervalBucket: MetricsBucket;

  private readonly ring: RingEntry[] = [];
  private seq = 0;
  private inStandby = false;
  private stateSince: number;
  private summaryTimer: NodeJS.Timeout | null = null;
  private budgetProvider: (() => BudgetStatus) | null = null;

  constructor(dataDir: string, options: LiveLogOptions) {
    this.sessionId = randomUUID().slice(0, 8);
    this.startedAt = Date.now();
    this.stateSince = this.startedAt;
    this.logLlmIo = options.logLlmIo;
    this.retentionDays = options.retentionDays;
    this.logsRoot = join(dataDir, 'logs');
    this.sessionBucket = createBucket(this.startedAt);
    this.intervalBucket = createBucket(this.startedAt);
    void this.cleanupOldDirs();
  }

  /** 记录结构化事件，自动路由至 events.jsonl 或 standby.jsonl 并更新内存指标 */
  record(event: LiveEventType, payload: Record<string, unknown> = {}): void {
    const stream: LogStreamName = STANDBY_STREAM_EVENTS.has(event) ? 'standby' : 'events';
    LiveLog.applyMetrics(event, payload, [this.sessionBucket, this.intervalBucket]);
    this.pushRing(event, payload);
    this.enqueueLine(stream, {
      at: new Date().toISOString(),
      sessionId: this.sessionId,
      event,
      ...payload,
    });
  }

  /** 可视化日志：取 seq 之后的事件 */
  recent(sinceSeq = 0, limit = 500): RingEntry[] {
    const list = sinceSeq > 0 ? this.ring.filter((e) => e.seq > sinceSeq) : this.ring;
    return list.slice(-limit);
  }

  get lastSeq(): number {
    return this.seq;
  }

  /** 从当天的持久化事件重算指标，跨会话汇总，并逐条交给复盘筛选样本。 */
  async reviewDay(asOf: Date, observe: (event: Record<string, unknown>) => void) {
    const date = beijingDate(asOf);
    const startMs = Date.parse(`${date}T00:00:00+08:00`);
    const endMs = asOf.getTime();
    const bucket = createBucket(startMs);
    const sessions = new Set<string>();
    const llmByModel: Record<string, number> = Object.create(null);
    let eventCount = 0;
    await this.flush();

    for (const stream of ['events', 'standby']) {
      const file = await open(join(this.logsRoot, date, `${stream}.jsonl`), 'r').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!file) continue;
      try {
        for await (const line of file.readLines()) {
          let data: Record<string, unknown>;
          try {
            data = JSON.parse(line);
          } catch {
            // 另一个进程追加时可能读到不完整的最后一行。
            continue;
          }
          if (!data || typeof data.event !== 'string' || typeof data.at !== 'string') continue;
          const at = Date.parse(data.at);
          if (!Number.isFinite(at) || at < startMs || at > endMs) continue;
          eventCount += 1;
          if (typeof data.sessionId === 'string') sessions.add(data.sessionId);
          if (data.event === 'llm_turn' && typeof data.model === 'string') inc(llmByModel, data.model);
          LiveLog.applyMetrics(data.event, data, [bucket]);
          observe(data);
        }
      } finally {
        await file.close();
      }
    }

    const { windowSec, standby, ...metrics } = serializeBucket(bucket, endMs);
    return {
      windowSec,
      sessions: sessions.size,
      eventCount,
      ...metrics,
      llm: { ...metrics.llm, repliesByModel: llmByModel },
      standby: { clipsPlayed: standby.clipsPlayed, interrupted: standby.interrupted, likeAckTriggered: standby.likeAckTriggered },
    };
  }

  private pushRing(event: string, payload: Record<string, unknown>): void {
    const data: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload)) {
      data[k] = LONG_FIELDS.has(k) && typeof v === 'string' && v.length > 400 ? `${v.slice(0, 400)}…` : v;
    }
    this.seq += 1;
    this.ring.push({ seq: this.seq, ts: new Date().toISOString(), type: event, data });
    if (this.ring.length > RING_SIZE) this.ring.splice(0, this.ring.length - RING_SIZE);
  }

  /** 仅计入防刷/限流丢弃计数而不写明文行（用于被限频的高频刷屏场景，保证漏斗计数 100% 准确） */
  countDroppedDanmaku(reason: string): void {
    inc(this.sessionBucket.danmakuDropped, reason);
    inc(this.intervalBucket.danmakuDropped, reason);
  }

  countDroppedActivity(kind: string): void {
    inc(this.sessionBucket.activityDropped, kind);
    inc(this.intervalBucket.activityDropped, kind);
  }

  countBackpressureDrop(): void {
    this.sessionBucket.stageBackpressureDrops += 1;
    this.intervalBucket.stageBackpressureDrops += 1;
  }

  /** 同步无人态与活跃态时间切分 */
  setStandbyState(active: boolean, reason: string): void {
    if (this.inStandby === active) return;
    const now = Date.now();
    const elapsed = Math.max(0, now - this.stateSince);
    this.accumulateStateTime(elapsed);
    this.inStandby = active;
    this.stateSince = now;
    this.record('standby_state', {
      state: active ? 'entered' : 'exited',
      reason,
      prevStateMs: elapsed,
    });
  }

  /** 开启定时汇总快照 */
  startPeriodicSummary(intervalMs: number, getBudgetStatus: () => BudgetStatus): void {
    this.budgetProvider = getBudgetStatus;
    if (this.summaryTimer) clearInterval(this.summaryTimer);
    this.summaryTimer = setInterval(() => {
      this.writeSummary('periodic');
    }, intervalMs);
    this.summaryTimer.unref();
  }

  /** 输出一条聚合快照到 summary.jsonl，并重置区间计数 */
  writeSummary(trigger: 'periodic' | 'shutdown'): void {
    const now = Date.now();
    const elapsed = Math.max(0, now - this.stateSince);
    this.accumulateStateTime(elapsed);
    this.stateSince = now;

    const record = {
      at: new Date().toISOString(),
      sessionId: this.sessionId,
      event: 'session_summary',
      trigger,
      uptimeSec: Math.round((now - this.startedAt) / 1000),
      budget: this.budgetProvider?.() ?? null,
      interval: serializeBucket(this.intervalBucket, now),
      session: serializeBucket(this.sessionBucket, now),
    };
    this.enqueueLine('summary', record);
    this.intervalBucket = createBucket(now);
  }

  /** 停止定时器、写下播事件与最终汇总，并等待所有磁盘写入落盘 */
  async close(reason: string): Promise<void> {
    if (this.summaryTimer) {
      clearInterval(this.summaryTimer);
      this.summaryTimer = null;
    }
    this.record('session_end', {
      reason,
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
    });
    this.writeSummary('shutdown');
    await this.flush();
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  private accumulateStateTime(elapsedMs: number): void {
    if (elapsedMs <= 0) return;
    if (this.inStandby) {
      this.sessionBucket.standbyMs += elapsedMs;
      this.intervalBucket.standbyMs += elapsedMs;
    } else {
      this.sessionBucket.liveMs += elapsedMs;
      this.intervalBucket.liveMs += elapsedMs;
    }
  }

  private enqueueLine(stream: LogStreamName, obj: Record<string, unknown>): void {
    const date = beijingDate(new Date(String(obj.at)));
    const dir = join(this.logsRoot, date);
    const file = join(dir, stream + '.jsonl');
    let line: string;
    try {
      line = JSON.stringify(obj) + '\n';
    } catch {
      return;
    }

    if (date !== this.lastCleanupDate) {
      this.lastCleanupDate = date;
      void this.cleanupOldDirs();
    }

    this.writeQueue = this.writeQueue
      .then(async () => {
        if (!this.ensuredDates.has(date)) {
          await mkdir(dir, { recursive: true });
          this.ensuredDates.add(date);
        }
        await appendFile(file, line);
      })
      .catch(() => undefined);
  }

  private async cleanupOldDirs(): Promise<void> {
    if (this.retentionDays <= 0) return;
    try {
      const entries = await readdir(this.logsRoot, { withFileTypes: true });
      const cutoff = Date.now() - this.retentionDays * 86_400_000;
      const cutoffDate = beijingDate(new Date(cutoff));
      for (const entry of entries) {
        if (!entry.isDirectory() || !DATE_DIR_RE.test(entry.name)) continue;
        if (entry.name < cutoffDate) {
          await rm(join(this.logsRoot, entry.name), { recursive: true, force: true });
        }
      }
    } catch {
      // 目录尚未创建或清理失败时静默忽略
    }
  }

  private static applyMetrics(event: string, p: Record<string, unknown>, buckets: MetricsBucket[]): void {
    for (const b of buckets) {
      switch (event) {
        case 'danmaku_in':
          b.danmakuIn += 1;
          inc(b.danmakuByKind, String(p.kind ?? 'danmaku'));
          if (p.passive === true) b.danmakuPassive += 1;
          if (p.wokeFromStandby === true) b.wokeFromStandby += 1;
          break;
        case 'danmaku_dropped':
          inc(b.danmakuDropped, String(p.reason ?? 'unknown'));
          break;
        case 'danmaku_blocked':
          inc(b.danmakuBlocked, String(p.reason ?? 'unknown'));
          break;
        case 'nickname_sanitized':
          b.nicknameSanitized += 1;
          break;
        case 'viewer_activity':
          inc(b.activityIn, String(p.kind ?? 'unknown'));
          break;
        case 'activity_dropped':
          inc(b.activityDropped, String(p.kind ?? 'unknown'));
          break;
        case 'queue_drop':
          inc(b.queueDrop, String(p.reason ?? 'unknown'));
          break;
        case 'interaction':
          if (p.throttled !== true) b.interactionsAnswered += 1;
          break;
        case 'batch_taken':
          b.batchesTaken += 1;
          if (typeof p.viewerCount === 'number') b.viewerMsgsAnswered += p.viewerCount;
          pushSample(b.queueWaitMs, p.oldestWaitMs);
          break;
        case 'llm_turn':
          b.llmCalls += 1;
          if (p.usedFallback === true) b.llmFallbacks += 1;
          if (p.jsonOk === false) b.llmParseFallbacks += 1;
          if (p.historyTruncated === true) b.llmHistoryTruncations += 1;
          if (typeof p.cacheHitTokens === 'number') b.llmCacheHitTokens += p.cacheHitTokens;
          if (typeof p.cacheMissTokens === 'number') b.llmCacheMissTokens += p.cacheMissTokens;
          if (typeof p.outputTokens === 'number') b.llmOutputTokens += p.outputTokens;
          if (typeof p.costCny === 'number') b.llmCostCny += p.costCny;
          if (Array.isArray(p.invalidResources)) b.invalidResourceCount += p.invalidResources.length;
          pushSample(b.llmFirstTokenMs, p.firstTokenMs);
          pushSample(b.llmMs, p.latencyMs);
          break;
        case 'speech_out': {
          b.speechOut += 1;
          pushSample(b.speakWaitMs, p.speakWaitMs);
          pushSample(b.e2eMs, p.e2eOldestMs);
          const tts = p.tts as Record<string, unknown> | undefined;
          if (tts?.outcome === 'synthesized' || (!tts?.outcome && typeof p.ttsMs === 'number' && p.ttsMs > 0)) {
            pushSample(b.ttsMs, p.ttsMs);
          }
          if (tts) {
            inc(b.ttsByOutcome, String(tts.outcome ?? 'unknown'));
            if (typeof tts.billedChars === 'number') b.ttsBilledChars += tts.billedChars;
            if (typeof tts.costCny === 'number') b.ttsCostCny += tts.costCny;
          }
          break;
        }
        case 'speech_segment':
          if (typeof p.ttsOutcome === 'string') inc(b.ttsByOutcome, p.ttsOutcome);
          if (typeof p.ttsBilledChars === 'number') b.ttsBilledChars += p.ttsBilledChars;
          if (typeof p.ttsCostCny === 'number') b.ttsCostCny += p.ttsCostCny;
          if (p.seq === 0) {
            if (p.ttsOutcome === 'synthesized') pushSample(b.ttsMs, p.ttsMs);
            pushSample(b.speakWaitMs, p.waitMs);
          }
          break;
        case 'speech_blocked':
          b.speechBlocked += 1;
          break;
        case 'board_blocked':
          b.boardBlocked += 1;
          break;
        case 'standby_speech':
          b.standbyClips += 1;
          if (typeof p.ttsOutcome === 'string') inc(b.ttsByOutcome, p.ttsOutcome);
          if (typeof p.ttsBilledChars === 'number') b.ttsBilledChars += p.ttsBilledChars;
          if (typeof p.ttsCostCny === 'number') b.ttsCostCny += p.ttsCostCny;
          break;
        case 'standby_interrupted':
          b.standbyInterrupted += 1;
          break;
        case 'like_ack':
          if (p.triggered === true) b.likeAckTriggered += 1;
          break;
        case 'source_status':
          if (p.status === 'connected') b.sourceConnects += 1;
          if (p.status === 'disconnected') b.sourceDisconnects += 1;
          break;
        case 'stage_client':
          if (p.action === 'connected') b.stageConnects += 1;
          if (p.action === 'disconnected') b.stageDisconnects += 1;
          break;
        case 'stage_backpressure':
          b.stageBackpressureDrops += 1;
          break;
        case 'client_telemetry':
          inc(b.clientTelemetry, String(p.kind ?? 'unknown'));
          break;
        case 'runtime_error':
          b.runtimeErrors += 1;
          break;
        default:
          break;
      }
    }
  }
}
