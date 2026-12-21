import type { StageMode, ViewerEventKind } from './stage';

export type BudgetLevel = 'normal' | 'degraded' | 'halted';

export interface BudgetStatus {
  date: string;
  spentCny: number;
  limitCny: number;
  level: BudgetLevel;
  breakdown: Record<string, number>;
}

export interface AdminStatus {
  mode: StageMode;
  paused: boolean;
  idleTalk: boolean;
  soundEnabled: boolean;
  /** 商品已在直播间购物车里，可以口播引导 */
  shopCart: boolean;
  budget: BudgetStatus;
  source: { name: string; connected: boolean };
  /** 直播间是否在播（B 站通知 + 定时巡检）；下播时弹幕源仍可能显示已连接 */
  onAir: boolean;
  pendingMessages: number;
}

/** OBS 推流状态（直播机上的 OBS，经 obs-websocket 查询） */
export interface ObsStreamStatus {
  /** 连得上 OBS 的 WebSocket 服务器 */
  reachable: boolean;
  streaming: boolean;
  /** 推流断开、OBS 正在自动重连 */
  reconnecting: boolean;
  /**
   * 画面真的在往推流服务器送：OBS 的推流开着、没在重连、已经推了一段时间。
   * B 站没开播或推流码不对时，OBS 会一直「连上 → 被断开 → 重连」，streaming 为 true 但这里是 false
   */
  pushing: boolean;
  /** 已推出的字节数 */
  bytes: number;
  durationMs: number;
  skippedFrames: number;
  totalFrames: number;
  /** 连不上时的原因 */
  error?: string;
}

export interface ObsStreamBody {
  action: 'start' | 'stop';
}

export interface InjectDanmakuBody {
  userName: string;
  text: string;
  kind?: ViewerEventKind;
  valueCny?: number;
}

export interface SayBody {
  text: string;
}

export interface SettingsBody {
  idleTalk?: boolean;
  soundEnabled?: boolean;
  shopCart?: boolean;
}

/** 可视化日志里的一条事件 */
export interface LogEntry {
  seq: number;
  ts: string;
  type: string;
  data: Record<string, unknown>;
}

export interface LogsResponse {
  entries: LogEntry[];
  lastSeq: number;
}

export interface ReportItem {
  date: string;
  content: string;
}
