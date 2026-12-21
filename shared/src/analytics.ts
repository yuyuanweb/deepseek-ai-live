/** 管理后台「数据分析」：按北京时间自然日汇总的直播数据（仅内部可见） */

export interface LatencySummary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

/** 画面端音频故障时段：这段时间画面照常、观众听不到声音 */
export interface AudioOutage {
  clientId: string;
  /** 北京时间 HH:mm */
  from: string;
  to: string;
  minutes: number;
  errors: number;
  danmakuDuring: number;
}

export interface HourBucket {
  /** 北京时间 0~23 */
  hour: number;
  danmaku: number;
  enters: number;
  replies: number;
}

export interface DanmakuSample {
  /** 北京时间 HH:mm */
  time: string;
  userName: string;
  text: string;
}

export interface DayAnalytics {
  date: string;
  computedAt: string;
  /** 已过完的日子，数据不会再变（已落盘归档） */
  final: boolean;
  sessions: number;
  /** 服务在线总时长（各场次首末事件之间） */
  onlineMinutes: number;
  /** 无人轮播时长占比 */
  standbyRatio: number | null;

  audience: {
    /** 发过弹幕或进过房的去重观众 */
    uniqueViewers: number;
    /** 发过弹幕的去重观众 */
    chatters: number;
    enters: number;
    likes: number;
    danmaku: number;
    gifts: number;
    giftCny: number;
  };

  replies: {
    answered: number;
    answerRate: number | null;
    e2e: LatencySummary | null;
    llm: LatencySummary | null;
    queueWait: LatencySummary | null;
    codeJobs: { started: number; done: number; failed: number };
    commands: number;
    interactions: number;
  };

  cost: {
    llmCny: number;
    ttsCny: number;
    totalCny: number;
    /** 每在线小时花费 */
    perOnlineHourCny: number | null;
    ttsBilledChars: number;
    /** 各来源现场合成（计费）的字数 */
    ttsSynthCharsBySource: Record<string, number>;
    /** TTS 段落缓存命中率（按段） */
    ttsCacheHitRate: number | null;
    llmCacheHitRate: number | null;
  };

  standby: {
    lessons: number;
    pitches: number;
    clips: number;
    interruptedBy: Record<string, number>;
    welcomeInline: number;
    welcomeStandalone: number;
  };

  health: {
    runtimeErrors: number;
    runtimeErrorsByComponent: Record<string, number>;
    audioOutages: AudioOutage[];
    audioOutageMinutes: number;
    sourceDisconnects: number;
    stageReconnects: number;
  };

  hourly: HourBucket[];
  /** 当天最近的弹幕（复盘看观众在问什么） */
  recentDanmaku: DanmakuSample[];
}

export interface AnalyticsResponse {
  days: DayAnalytics[];
}

export interface ChangelogResponse {
  content: string;
}
