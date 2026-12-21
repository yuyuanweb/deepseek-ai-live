import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AudioOutage, DanmakuSample, DayAnalytics, HourBucket, LatencySummary } from '@bcdh/shared';
import type { LiveLog } from '../core/live-log';
import type { Logger } from '../core/logger';
import { beijingDate, toBeijing } from '../core/time';

/** 同一画面端两次音频失败间隔小于这个值，算同一段故障 */
const OUTAGE_MERGE_MS = 2 * 60_000;
/** 零星几次失败不算故障 */
const OUTAGE_MIN_ERRORS = 5;
const RECENT_DANMAKU = 40;
/** 今天的数据在内存里缓存多久（日志一直在写，不必每次都重算） */
const TODAY_TTL_MS = 60_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const round2 = (v: number) => Math.round(v * 100) / 100;
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** 北京时间 HH:mm */
export function beijingClock(ms: number): string {
  return toBeijing(new Date(ms)).toISOString().slice(11, 16);
}

function inc(map: Record<string, number>, key: string, by = 1): void {
  map[key] = (map[key] ?? 0) + by;
}

/**
 * 日志汇总（reviewDay）里没有的统计：画面端音频故障、按来源的 TTS、观众去重、按小时分布等。
 * 逐条喂事件，最后 result() 取结果；每日复盘和数据分析共用。
 */
export function dayExtras() {
  const outages: AudioOutage[] = [];
  const openOutages = new Map<string, { from: number; to: number; errors: number }>();
  const danmakuAt: number[] = [];
  const ttsSynthChars: Record<string, number> = Object.create(null);
  let ttsSegments = 0;
  let ttsCacheHits = 0;
  const viewers = new Set<string>();
  const chatters = new Set<string>();
  let gifts = 0;
  let giftCny = 0;
  const hourly: HourBucket[] = Array.from({ length: 24 }, (_, hour) => ({ hour, danmaku: 0, enters: 0, replies: 0 }));
  const recent: DanmakuSample[] = [];
  const codeJobs = { started: 0, done: 0, failed: 0 };
  let commands = 0;
  let interactions = 0;
  let lessons = 0;
  let pitches = 0;
  let clips = 0;
  const interruptedBy: Record<string, number> = Object.create(null);
  let welcomeInline = 0;
  let welcomeStandalone = 0;
  const errorsByComponent: Record<string, number> = Object.create(null);
  let stageReconnects = 0;
  const sessionSpan = new Map<string, { first: number; last: number }>();
  const sessionsStarted = new Set<string>();

  const closeOutage = (clientId: string, w: { from: number; to: number; errors: number }) => {
    if (w.errors < OUTAGE_MIN_ERRORS) return;
    outages.push({
      clientId,
      from: beijingClock(w.from),
      to: beijingClock(w.to),
      minutes: Math.round((w.to - w.from) / 6_000) / 10,
      errors: w.errors,
      danmakuDuring: danmakuAt.filter((t) => t >= w.from && t <= w.to).length,
    });
  };

  return {
    observe(e: Record<string, unknown>) {
      const at = Date.parse(String(e.at));
      if (!Number.isFinite(at)) return;
      const hour = toBeijing(new Date(at)).getUTCHours();
      if (typeof e.sessionId === 'string') {
        const span = sessionSpan.get(e.sessionId);
        if (span) span.last = at;
        else sessionSpan.set(e.sessionId, { first: at, last: at });
      }
      const userId = typeof e.userId === 'string' ? e.userId : typeof e.userName === 'string' ? `name:${e.userName}` : null;

      switch (e.event) {
        case 'danmaku_in': {
          danmakuAt.push(at);
          hourly[hour]!.danmaku += 1;
          if (userId) {
            viewers.add(userId);
            chatters.add(userId);
          }
          if (e.kind === 'gift' || e.kind === 'superchat') {
            gifts += 1;
            giftCny += typeof e.valueCny === 'number' ? e.valueCny : 0;
          }
          if (e.kind === 'danmaku' && typeof e.text === 'string') {
            recent.push({ time: beijingClock(at), userName: String(e.userName ?? ''), text: e.text.slice(0, 80) });
            if (recent.length > RECENT_DANMAKU) recent.shift();
          }
          break;
        }
        case 'viewer_activity':
          if (userId) viewers.add(userId);
          if (e.kind === 'enter') hourly[hour]!.enters += 1;
          break;
        case 'llm_turn':
          hourly[hour]!.replies += 1;
          break;
        case 'speech_segment':
          if (e.ttsOutcome === 'synthesized' || e.ttsOutcome === 'cache_hit') {
            ttsSegments += 1;
            if (e.ttsOutcome === 'cache_hit') ttsCacheHits += 1;
          }
          if (e.ttsOutcome === 'synthesized' && typeof e.text === 'string') {
            inc(ttsSynthChars, String(e.source ?? 'unknown'), Array.from(e.text).length);
          }
          break;
        case 'code_job':
          if (e.phase === 'start') codeJobs.started += 1;
          else if (e.phase === 'done') codeJobs.done += 1;
          else if (e.phase === 'failed' || e.phase === 'error') codeJobs.failed += 1;
          break;
        case 'session_start':
          if (typeof e.sessionId === 'string') sessionsStarted.add(e.sessionId);
          break;
        case 'command':
          // 排队的作品轮到时会再记一条（fromQueue），点的时候已经算过
          if (!e.fromQueue) commands += 1;
          break;
        case 'interaction':
          interactions += 1;
          break;
        case 'idle_lesson':
          lessons += 1;
          break;
        case 'pitch':
          pitches += 1;
          break;
        case 'standby_speech':
          clips += 1;
          break;
        case 'standby_interrupted':
          inc(interruptedBy, String(e.reason ?? 'unknown'));
          break;
        case 'welcome':
          if (e.mode === 'inline') welcomeInline += 1;
          else welcomeStandalone += 1;
          break;
        case 'runtime_error':
          inc(errorsByComponent, String(e.component ?? 'unknown'));
          break;
        case 'client_telemetry': {
          if (e.kind === 'ws_reconnected') stageReconnects += 1;
          if (e.kind !== 'audio_error') break;
          const clientId = String(e.clientId ?? '?');
          const w = openOutages.get(clientId);
          if (w && at - w.to <= OUTAGE_MERGE_MS) {
            w.to = at;
            w.errors += 1;
            break;
          }
          if (w) closeOutage(clientId, w);
          openOutages.set(clientId, { from: at, to: at, errors: 1 });
          break;
        }
      }
    },
    result() {
      for (const [clientId, w] of openOutages) closeOutage(clientId, w);
      openOutages.clear();
      let onlineMs = 0;
      for (const span of sessionSpan.values()) onlineMs += span.last - span.first;

      return {
        audioOutages: outages,
        ttsSynthCharsBySource: ttsSynthChars,
        ttsCacheHitRate: ttsSegments > 0 ? round4(ttsCacheHits / ttsSegments) : null,
        uniqueViewers: viewers.size,
        chatters: chatters.size,
        gifts,
        giftCny: round2(giftCny),
        hourly,
        recentDanmaku: recent,
        codeJobs,
        commands,
        interactions,
        lessons,
        pitches,
        clips,
        interruptedBy,
        welcomeInline,
        welcomeStandalone,
        errorsByComponent,
        stageReconnects,
        onlineMinutes: Math.round(onlineMs / 60_000),
        sessionsStarted,
      };
    },
  };
}

function latency(v: { count: number; p50: number; p95: number; max: number } | null): LatencySummary | null {
  return v ? { count: v.count, p50: v.p50, p95: v.p95, max: v.max } : null;
}

/**
 * 无人轮播占比：用每 15 分钟一次的 summary 快照里的累计时长（standby_state 事件不覆盖所有状态切换）。
 * 每场取当天最后一个快照；跨零点的场次减去当天第一个快照（最多少算 15 分钟）。
 */
async function standbyRatioOf(logsDir: string, date: string, startedToday: Set<string>): Promise<number | null> {
  const text = await readFile(join(logsDir, date, 'summary.jsonl'), 'utf8').catch(() => '');
  const bySession = new Map<string, { first: { s: number; l: number }; last: { s: number; l: number } }>();
  for (const line of text.split('\n')) {
    let e: { sessionId?: string; session?: { standby?: { standbySec?: number; liveSec?: number } } };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const st = e.session?.standby;
    if (!e.sessionId || typeof st?.standbySec !== 'number' || typeof st.liveSec !== 'number') continue;
    const point = { s: st.standbySec, l: st.liveSec };
    const cur = bySession.get(e.sessionId);
    if (cur) cur.last = point;
    else bySession.set(e.sessionId, { first: point, last: point });
  }
  let standby = 0;
  let live = 0;
  for (const [sessionId, { first, last }] of bySession) {
    const base = startedToday.has(sessionId) ? { s: 0, l: 0 } : first;
    standby += last.s - base.s;
    live += last.l - base.l;
  }
  return standby + live > 0 ? round4(standby / (standby + live)) : null;
}

/** 从当天日志算一天的数据 */
export async function computeDay(liveLog: LiveLog, date: string, now = Date.now(), logsDir?: string): Promise<DayAnalytics | null> {
  const dayEnd = Date.parse(`${date}T00:00:00+08:00`) + DAY_MS - 1;
  const asOf = new Date(Math.min(dayEnd, now));
  const extras = dayExtras();
  const m = await liveLog.reviewDay(asOf, extras.observe);
  if (m.eventCount === 0) return null;
  const x = extras.result();
  const standbyRatio = logsDir ? await standbyRatioOf(logsDir, date, x.sessionsStarted) : null;
  const llmCny = m.llm.costCny;
  const ttsCny = m.tts.costCny;
  const totalCny = round4(llmCny + ttsCny);
  return {
    date,
    computedAt: new Date(now).toISOString(),
    final: now > dayEnd,
    sessions: m.sessions,
    onlineMinutes: x.onlineMinutes,
    standbyRatio,
    audience: {
      uniqueViewers: x.uniqueViewers,
      chatters: x.chatters,
      enters: m.activities.accepted.enter ?? 0,
      likes: m.activities.accepted.like ?? 0,
      danmaku: m.funnel.accepted,
      gifts: x.gifts,
      giftCny: x.giftCny,
    },
    replies: {
      answered: m.funnel.answered,
      answerRate: m.funnel.answerRate,
      e2e: latency(m.latencyMs.e2e),
      llm: latency(m.latencyMs.llmTotal),
      queueWait: latency(m.latencyMs.queueWait),
      codeJobs: x.codeJobs,
      commands: x.commands,
      interactions: x.interactions,
    },
    cost: {
      llmCny,
      ttsCny,
      totalCny,
      perOnlineHourCny: x.onlineMinutes > 0 ? round2(totalCny / (x.onlineMinutes / 60)) : null,
      ttsBilledChars: m.tts.billedChars,
      ttsSynthCharsBySource: x.ttsSynthCharsBySource,
      ttsCacheHitRate: x.ttsCacheHitRate,
      llmCacheHitRate: m.llm.cacheHitRate,
    },
    standby: {
      lessons: x.lessons,
      pitches: x.pitches,
      clips: x.clips,
      interruptedBy: x.interruptedBy,
      welcomeInline: x.welcomeInline,
      welcomeStandalone: x.welcomeStandalone,
    },
    health: {
      runtimeErrors: m.health.runtimeErrors,
      runtimeErrorsByComponent: x.errorsByComponent,
      audioOutages: x.audioOutages,
      audioOutageMinutes: round2(x.audioOutages.reduce((sum, o) => sum + o.minutes, 0)),
      sourceDisconnects: m.health.sourceDisconnects,
      stageReconnects: x.stageReconnects,
    },
    hourly: x.hourly,
    recentDanmaku: x.recentDanmaku,
  };
}

/**
 * 数据分析存档：过完的日子算一次后写进 data/analytics/日期.json 长期保存
 * （原始日志只保留 LOG_RETENTION_DAYS 天，汇总数据不随日志清理），今天的数据现算、短暂缓存。
 */
export class AnalyticsStore {
  private readonly dir: string;
  private readonly logsDir: string;
  private today: { at: number; value: DayAnalytics | null } | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: { liveLog: LiveLog; dataDir: string; logger: Logger },
  ) {
    this.dir = join(deps.dataDir, 'analytics');
    this.logsDir = join(deps.dataDir, 'logs');
  }

  /** 启动时和每小时把已过完、还没归档的日子补归档 */
  start(): void {
    const run = () => void this.archivePastDays().catch((err) => this.deps.logger.warn({ err }, '数据归档失败'));
    setTimeout(run, 30_000).unref();
    this.timer = setInterval(run, 60 * 60_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** 最近 days 天（含今天）有数据的日子，按日期升序 */
  async range(days: number, now = Date.now()): Promise<DayAnalytics[]> {
    const out: DayAnalytics[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const day = await this.day(beijingDate(new Date(now - i * DAY_MS)), now);
      if (day) out.push(day);
    }
    return out;
  }

  async day(date: string, now = Date.now()): Promise<DayAnalytics | null> {
    if (!DATE_RE.test(date)) return null;
    const today = beijingDate(new Date(now));
    if (date > today) return null;
    if (date === today) {
      if (this.today && this.today.value?.date === date && now - this.today.at < TODAY_TTL_MS) return this.today.value;
      const value = await computeDay(this.deps.liveLog, date, now, this.logsDir);
      this.today = { at: now, value };
      return value;
    }
    const cached = await this.readArchive(date);
    if (cached) return cached;
    const value = await computeDay(this.deps.liveLog, date, now, this.logsDir);
    if (value) await this.writeArchive(value);
    return value;
  }

  private async archivePastDays(): Promise<void> {
    const today = beijingDate();
    const dates = (await readdir(this.logsDir).catch(() => [] as string[])).filter((d) => DATE_RE.test(d) && d < today);
    for (const date of dates) {
      if (!(await this.readArchive(date))) await this.day(date);
    }
  }

  private async readArchive(date: string): Promise<DayAnalytics | null> {
    try {
      return JSON.parse(await readFile(join(this.dir, `${date}.json`), 'utf8')) as DayAnalytics;
    } catch {
      return null;
    }
  }

  private async writeArchive(day: DayAnalytics): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, `${day.date}.json`), `${JSON.stringify(day, null, 1)}\n`, 'utf8');
  }
}
