/** 直播画面（Stage）与服务端之间的 WebSocket 协议 */
import type { AvatarReaction, AvatarStatus, SpeechAction } from './avatar';

export type StageMode = 'live' | 'degraded' | 'resting';

export type ViewerEventKind = 'danmaku' | 'gift' | 'superchat';

export interface DanmakuItem {
  id: string;
  kind: ViewerEventKind;
  userName: string;
  text: string;
  valueCny: number;
  at: number;
}

/**
 * 一句台词的一个分段。大模型边生成边切句，每句单独合成语音并按顺序播放，
 * 气泡里显示的永远是正在念的那一句，声音和文字对得上。
 */
export interface SpeechView {
  id: string;
  /** 同一轮回复的所有分段共享同一个 utteranceId */
  utteranceId: string;
  /** 分段序号，从 0 开始 */
  seq: number;
  text: string;
  replyTo: string[];
  action: SpeechAction;
  /** 这句话推荐的自家产品，画面上显示名称和链接 */
  resources: ResourceView[];
  at: number;
  /** 没有音频时，靠它决定台词的展示时长 */
  durationMs?: number;
}

export interface AudioClip {
  mime: string;
  base64: string;
  durationMs: number;
}

/** 自家产品资源，只能从服务端的固定目录里选，模型编不出链接 */
export interface ResourceView {
  id: string;
  name: string;
  tagline: string;
  /** 画面上展示的短地址 */
  link: string;
}

/** 黑板上可以展示的图片，只能从服务端固定目录里选 */
export interface BoardImage {
  id: string;
  src: string;
  caption: string;
  /** 横版大图（如优惠券）：占满黑板宽度，图里已有文字，不再显示说明 */
  wide?: boolean;
  /** 产品网站截图：黑板上排在要点下面、尽量大，带浏览器边框 */
  shot?: boolean;
}

/** 讲解黑板：回答技术问题时把要点写在黑板上，也可以贴图片 */
export interface LessonBoard {
  id: string;
  title: string;
  points: string[];
  code?: string;
  image?: BoardImage;
  question?: { userName: string; text: string };
  /** 推荐的产品网址，写在黑板最下面 */
  link?: { name: string; url: string };
  /** 临时盖在观众作品上（产品卡片等），讲完会撤掉、作品露回来；画面巡检不因它收起作品 */
  overWork?: boolean;
  at: number;
}

/** 写代码模式：AI 现场写一个单文件小作品，在沙箱里展示成品 */
/**
 * 观众点单作品的 CSP：断网、禁止加载任何外部资源。
 * 服务端写进页面 <meta>，舞台同时放在 iframe 的 csp 属性上由浏览器强制执行（双保险）。
 */
export const CODE_PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";

export interface CodePreview {
  id: string;
  title: string;
  /** writing：正在写，code 逐步出现；done：可以预览 */
  phase: 'writing' | 'done' | 'failed';
  code: string;
  /** 完整 HTML，只在 sandbox iframe（无 same-origin、无网络）里运行 */
  html?: string;
  requestedBy?: string;
  at: number;
}

/** 背景场景：真实照片，按北京时间时段轮换 */
export interface SceneView {
  id: string;
  src: string;
  period: ScenePeriod;
  /** 场景名，给 AI 和日志看 */
  label: string;
}

export type ScenePeriod = 'morning' | 'day' | 'evening' | 'night';

/** 大肥鱼状态框 */
export interface HostStats {
  modelLabel: string;
  tokensToday: number;
}

/** 右侧附卡显示什么，默认不挂卡片（none），可以被弹幕指令或 AI 临时切换，过期会自动收起 */
export type SidePanel = 'none' | 'status' | 'danmaku';

export interface StageLayout {
  side: SidePanel;
  /** 底部推荐区当前被口播或指令高亮的产品 id */
  spotlightId: string | null;
  /** 高亮产品资料，包含未加入轮播的产品。 */
  spotlightResource?: ResourceView;
}

export interface StageSnapshot {
  aiName: string;
  mode: StageMode;
  soundEnabled: boolean;
  avatar: AvatarStatus;
  danmaku: DanmakuItem[];
  focusIds: string[];
  speech: SpeechView | null;
  board: LessonBoard | null;
  code: CodePreview | null;
  scene: SceneView | null;
  stats: HostStats;
  layout: StageLayout;
  /** 画面推荐区的自家产品 */
  showcase: ResourceView[];
}

export type StageEvent =
  | { type: 'snapshot'; snapshot: StageSnapshot }
  | { type: 'danmaku'; item: DanmakuItem }
  | { type: 'focus'; ids: string[] }
  | { type: 'avatar'; status: AvatarStatus }
  | { type: 'reaction'; reaction: AvatarReaction }
  | { type: 'mode'; mode: StageMode }
  | { type: 'sound'; enabled: boolean }
  | { type: 'speech'; speech: SpeechView; audio: AudioClip | null }
  | { type: 'speech_interrupt' }
  | { type: 'board'; board: LessonBoard | null }
  | { type: 'code'; code: CodePreview | null }
  | { type: 'scene'; scene: SceneView | null }
  | { type: 'stats'; stats: HostStats }
  | { type: 'layout'; layout: StageLayout }
  | { type: 'ping'; at: number };

/** 直播画面（OBS/浏览器）上报给服务端的轻量播放与连接遥测 */
export type StageClientTelemetry =
  | { type: 'telemetry'; kind: 'autoplay_blocked'; speechId: string; error: string }
  | { type: 'telemetry'; kind: 'audio_error'; speechId: string; error: string }
  | { type: 'telemetry'; kind: 'ws_reconnected'; attempts: number; downtimeMs: number }
  | { type: 'telemetry'; kind: 'render_error'; component: string; error: string }
  /** 作品自检结果（见 work-health.ts）：作品能伪造，服务端只拿它判断作品算不算失败 */
  | { type: 'telemetry'; kind: 'work_health'; workId: string; status: 'ok' | 'error' | 'blank'; errors: number; error: string };
