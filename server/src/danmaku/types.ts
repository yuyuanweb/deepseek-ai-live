import type { ViewerEventKind } from '@bcdh/shared';

/** 各直播平台的弹幕、礼物、醒目留言统一转换成该结构 */
export interface ViewerEvent {
  id: string;
  kind: ViewerEventKind;
  user: { id: string; name: string };
  text: string;
  /** 付费价值（元），免费弹幕为 0 */
  valueCny: number;
  at: number;
  /** 平台侧原始时间戳（毫秒，可用于计算平台到本服务的接入延迟） */
  platformAt?: number;
}

/** 轻量级观众行为（进房、点赞）：用于入场欢迎和点赞反馈，不进弹幕墙 */
export interface ViewerActivity {
  kind: 'enter' | 'like';
  user: { id: string; name: string };
  text?: string;
  at: number;
  platformAt?: number;
}

export type ViewerEventSink = (event: ViewerEvent) => void;
export type ViewerActivitySink = (activity: ViewerActivity) => void;
/**
 * start / end：平台推来的开播、下播通知。
 * live / offline：主动查到的房间当前状态（定时巡检），用来纠正漏掉的通知；和现状一致时什么都不做
 */
export type LiveStatus = 'start' | 'end' | 'live' | 'offline';
export interface LiveStatusDetail {
  /** 巡检发现房间被封禁 */
  roomLocked?: boolean;
}
export type LiveStatusSink = (status: LiveStatus, detail?: LiveStatusDetail) => void;

export interface DanmakuSource {
  readonly name: string;
  start(sink: ViewerEventSink, onActivity?: ViewerActivitySink, onLiveStatus?: LiveStatusSink): Promise<void>;
  stop(): Promise<void>;
  isConnected(): boolean;
}
