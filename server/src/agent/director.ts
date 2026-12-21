import { randomUUID } from 'node:crypto';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { AvatarAction, LessonBoard, ScenePeriod, SidePanel, SpeechAction } from '@bcdh/shared';
import { BudgetExceededError } from '../budget/budget-guard';
import type { LiveLog } from '../core/live-log';
import type { Logger } from '../core/logger';
import type { LiveStatus } from '../danmaku/types';
import { cartLineOf, cartProductNames, isCatalogId, pitchCouponOf, pitchOf, productCardOf, productLinkOf, resolveBoardImage, showcaseResources } from '../knowledge/catalog';
import { LlmUnavailableError, type LlmCallMeta, type LlmGateway } from '../llm/llm-gateway';
import { ANONYMOUS_NAME, sanitizeForPrompt, type Moderator } from '../moderation/moderator';
import { parsePeriod, parsePlace, periodAt, type SceneDirector } from '../stage/scene-director';
import type { StageHub } from '../stage/stage-hub';
import type { SpeechSynthesizer } from '../tts/speech-synthesizer';
import type { AvatarController } from './avatar-controller';
import { IdleTopics } from './idle-topics';

export interface CodeStudioLike {
  clearQueue(): void;
  describeShownEdit(now?: number): string | null;
  describeAccess(userName: string | undefined): string | null;
  isRestricted(userName: string | undefined, now?: number): boolean;
  cancel(): void;
  request(
    requirement: string,
    userName: string | undefined,
    edit?: boolean,
  ): { kind: 'start' } | { kind: 'queued'; position: number; line: string } | { kind: 'refuse'; line: string };
  takeReady(): { requirement: string; userName?: string; edit: boolean } | null;
  run(
    requirement: string,
    userName: string | undefined,
    edit?: boolean,
  ): Promise<{ ok: boolean; line: string; brief?: string; retry?: { requirement: string; userName?: string } } | null>;
}
import { interactionLine, type Interaction } from './interactions';
import {
  announceLine,
  currentSlotIndex,
  PROGRAM_ANNOUNCE_BEFORE_MS,
  PROGRAM_LATE_LIMIT_MS,
  showtimeLine,
  slotOf,
  spokenTime,
} from './program-schedule';
import type { LiveControl } from './live-control';
import type { MessageScheduler, PendingMessage } from './message-scheduler';
import {
  buildBatchPrompt,
  buildChatSystemPrompt,
  buildIdlePrompt,
  parseReplyDetailed,
  type ReplyPlan,
  type StageOp,
} from './persona';
import { ReplyStreamParser, splitSentences } from './reply-stream';
import { SpeechPipeline } from './speech-pipeline';
import { buildLikeAckPlan, StandbyPlaylist } from './standby-playlist';

export interface DirectorOptions {
  prefetchLeadMs: number;
  /** 开播后尚无人互动时，等待多久启动首段无人轮播 */
  standbyInitialDelayMs: number;
  /** 真人最后一次互动及 AI 直播回复结束后，静默多久判定为无人态 */
  standbyAfterMs: number;
  /** 无人时每段小课堂之间的停顿 */
  standbyGapMs: number;
  /** 最近这么久内有观众进房/点赞/互动，才算「有人在看」，才允许 LLM 现编小课堂；0 = 永不现编 */
  freshLessonPresenceMs: number;
  /** 两段现编小课堂之间的最小间隔，中间播 0 成本片单 */
  freshLessonGapMs: number;
}

interface DirectorDeps {
  aiName: string;
  modelLabel: string;
  llm: LlmGateway;
  tts: SpeechSynthesizer;
  moderator: Moderator;
  hub: StageHub;
  avatar: AvatarController;
  scheduler: MessageScheduler;
  liveControl: LiveControl;
  liveLog: LiveLog;
  logger: Logger;
  scenes: SceneDirector;
  code: CodeStudioLike | null;
  options: DirectorOptions;
}

type SpeechSource = 'viewer_batch' | 'admin' | 'like_ack' | 'interaction' | 'welcome' | 'code' | 'standby' | 'program';

interface ManualItem {
  speech: string;
  action: SpeechAction;
  priority: boolean;
  source: Exclude<SpeechSource, 'viewer_batch' | 'standby'>;
  replyTo?: string[];
  board?: ReplyPlan['board'];
  /** 互动表演，见 Interaction.perform */
  perform?: { action: AvatarAction; ms: number; lead?: boolean };
  /** 开口时直接贴到黑板上的内容（产品卡片）；正在展示观众作品时不贴 */
  boardView?: Omit<LessonBoard, 'id' | 'at'>;
  /** 开口时底部推荐区高亮的产品 */
  spotlightId?: string;
  /** 说完后多久内不插待机闲聊，让观众看完黑板 */
  holdAfterMs?: number;
}

const TICK_MS = 200;
/** 先演后说的互动，动作最后这一小段和开口重叠，衔接不显得卡顿 */
const PERFORM_LEAD_OVERLAP_MS = 300;
/**
 * KV-Cache 友好的分批截断策略：
 * 允许历史增长到 MAX_TURNS 轮后，再一次性裁回 KEEP_TURNS 轮，避免每轮弹出头部导致缓存全部失效。
 */
const HISTORY_MAX_TURNS = 10;
const HISTORY_KEEP_TURNS = 4;
const MAX_COMPLETION_TOKENS = 900;
/** 回复观众时主模型这么久没开口就换备用模型（平时首字 p95 约 2.5 秒） */
const REPLY_FIRST_TOKEN_TIMEOUT_MS = 8_000;
const GAP_AFTER_SPEECH_MS = 400;
/** 点赞打断无人轮播后的致谢冷却 */
const LIKE_ACK_COOLDOWN_MS = 20_000;
/** 进房欢迎：攒一小会儿一起欢迎，避免逐个念名字刷屏 */
const WELCOME_GATHER_MS = 2_500;
/** 12-08 新号 2 小时欢迎了 253 次、间隔中位数 19 秒，占了约三成说话时间：平时也至少隔 45 秒 */
const WELCOME_COOLDOWN_MS = 60_000;
/**
 * 弹幕多的时候欢迎语放慢、回复说短：12-08 新号开播半小时进房 1044 人次，欢迎语占了约三成说话时间，
 * 每条回复平均 69 字、约 11 秒，弹幕到开口中位数从 2.3 秒涨到 7.8 秒。
 */
const BUSY_WINDOW_MS = 60_000;
const BUSY_MIN_DANMAKU = 3;
/** 12-08 19:56 部署后欢迎间隔中位数 47 秒、仍占 23% 的说话时间：平时 60 秒、弹幕多时 120 秒 */
const BUSY_WELCOME_COOLDOWN_MS = 120_000;
/**
 * 弹幕多时台词的硬上限（按句截断，第一句总会说完）。提示词要求 70 字以内，
 * 12-08 部署后弹幕多的 206 条回复里仍有 55 条超过 70 字、最长 124 字；排在后面的观众多等的就是这些。
 */
const BUSY_SPEECH_MAX_CHARS = 85;
/** 观众追问「你没回答我」「刚才说的啥」时，把她最近回这个人的话带给模型 */
const LAST_REPLY_KEEP_MS = 30 * 60_000;
const LAST_REPLY_MAX_USERS = 300;
const LAST_REPLY_QUOTE_CHARS = 70;
const FOLLOW_UP_RE = /没回|回答我|回我|没理|理我|没看到|没看见|刚才|刚刚|上次|之前|还记得|记得我|你说过|说过什么|说的啥|说了啥|然后呢|没听|没懂|没实现|需求呢|问题呢/;
const WELCOME_MAX_NAMES = 3;
/** 观众在问节目安排：这时才把节目单带给模型 */
const PROGRAM_QUESTION_RE = /节目|几点|接下来|待会|等会|下一档|产品时间|预告|什么时候|啥时候|安排/;
/** 产品时间播完这么久之内，提醒模型已经介绍过，别照着黑板上的卡片再介绍一遍 */
const PROGRAM_RECENT_MS = 10 * 60_000;
/** 同一观众连续互动的冷却 */
const INTERACTION_USER_COOLDOWN_MS = 8_000;
/**
 * 无人态每讲几段小课堂插一段产品口播。以前是 3：每小时约 46 次，12 条口播约 16 分钟就轮一遍，
 * 12-06 以「挂机、录播」被切断时这是重复最多的内容之一。现在每小时约 19 次，同一条约 40 分钟一次。
 */
const PITCH_EVERY = 6;
const MAX_MANUAL_QUEUE = 6;
/** 有观众在等时可以往后让一让的台词；管理员插话、互动道谢、点赞致谢是在回应某个人，不让 */
const DEFERRABLE_SOURCES: ReadonlySet<ManualItem['source']> = new Set(['code', 'program', 'welcome']);
const PERIODS: ScenePeriod[] = ['morning', 'day', 'evening', 'night'];
/** 口播贴出优惠券后停多久再讲下一段：下一段会换掉黑板，得留时间扫码 */
const COUPON_HOLD_MS = 15_000;
/** 产品卡片临时盖住观众作品：讲完后再留这么久让观众看网址，然后撤掉、作品露回来 */
const COVER_HOLD_MS = 15_000;
/** 兜底：没有台词收尾时（比如后台直接发指令），最多盖这么久 */
const COVER_MAX_MS = 60_000;
/** 观众明确要求擦黑板时的兜底匹配，防止大模型口头说「擦好了」却漏输出 clear_board 指令 */
const CLEAR_BOARD_RE = /(擦|清|清空|抹|去掉|关掉).{0,5}黑板|黑板.{0,4}(擦|清空|清掉)/;

/**
 * 每句都给一条能直接照发的弹幕，降低开口门槛。
 * 写成「带名字的短句 + 固定句」：固定句单独合成，能命中 TTS 缓存。
 */
const WELCOME_LINES = [
  '欢迎{names}！发弹幕「写个贪吃蛇」，我现场写给你看～',
  '{names}来啦！发弹幕「喂饭」，我就开吃～',
  '欢迎{names}！发「什么是 Agent」，我在黑板上讲给你听～',
  '{names}你好呀！发弹幕「换背景」，我带你换个地方～',
  '欢迎{names}！发「怎么学 AI」，我给你指条路～',
  '嗨{names}！发弹幕「跳个舞」试试～',
  '欢迎{names}！喜欢的话点个关注，我天天都在～',
  '{names}来啦！点个关注，下次还能找到我～',
];
const NIGHT_WELCOME_LINES = [
  '欢迎{names}！这么晚还没睡呀，发「抱抱」给你充个电～',
  '{names}晚上好！睡不着就发「什么是 RAG」，我小声讲～',
  '欢迎{names}！夜深了，困了就发「晚安」，早点休息哦～',
  '欢迎{names}！点个关注，睡不着就来找我～',
];
/** 刚写完作品时的欢迎：顺手把新观众引到互动玩法上（{title} 为作品名） */
const CODE_HOOK_WELCOME_LINES = [
  '欢迎{names}！刚写好了「{title}」，就在画面上，想要别的发弹幕「写个xx」～',
  '{names}来得巧，「{title}」刚出炉，你也可以发弹幕点一个小作品～',
];
/** 刚开播时观众集中收到提醒进来，这段时间的欢迎语以关注和开口为主 */
const OPENING_MS = 10 * 60_000;
const OPENING_WELCOME_LINES = [
  '欢迎{names}！刚开播你就来啦，点个关注，下次还能找到我～',
  '{names}来得真早！发弹幕「写个贪吃蛇」，我现场写给你看～',
];
/** 无人轮播讲到一半时插播的欢迎，说完接着讲 */
const INLINE_WELCOME_LINES = [
  '插播一下，欢迎{names}！我们接着聊～',
  '欢迎{names}，发「喂饭」可以投喂我，我们继续～',
  '{names}来啦！发「写个贪吃蛇」我就现场写，我们继续～',
  '欢迎{names}！觉得有用就点个关注，我们继续～',
];
/** 像是在点作品、改作品或问冷却的弹幕；只有这时才把「能不能点」告诉模型，否则它会逢人就提冷却 */
const WORK_REQUEST_RE =
  /写|做|画|绘|改|换|加|戴|穿|变|把|调|整|弄|搞|生成|重新|再来|来个|来一个|想看|想玩|(?<!需|不|只)要|作品|游戏|程序|代码|网页|动画|冷却|cd|开始|继续|可以|行吧|好了/i;
/**
 * 作品记在谁名下：一批弹幕里有好几个人时，以前一律记给第一个人。12-08 三次「你刚点过一个作品啦」
 * 都是把别人点的作品记到了刚点过的人头上，大肥鱼答应「马上写」又被拒。
 * 先用模型填的 for（消息编号）；没填或不对时，在像是点作品的弹幕里按和需求的字面重合度挑；都没有才退回第一个人。
 */
export function workRequester(op: { value: string; for?: number }, batch: readonly PendingMessage[], fallback?: string): string | undefined {
  const byIndex = op.for ? batch[op.for - 1] : undefined;
  if (byIndex?.source === 'viewer' && byIndex.kind === 'danmaku') return byIndex.userName;
  const asks = batch.filter((m) => m.source === 'viewer' && m.kind === 'danmaku' && WORK_REQUEST_RE.test(m.text));
  if (asks.length === 1) return asks[0]!.userName;
  if (asks.length > 1) {
    const grams = bigrams(op.value);
    let best = asks[0]!;
    let bestScore = -1;
    // 同分取后来的：追问「想要」「再来一个」一般在后面
    for (const m of asks) {
      const score = [...bigrams(m.text)].filter((g) => grams.has(g)).length;
      if (score >= bestScore) {
        best = m;
        bestScore = score;
      }
    }
    return best.userName;
  }
  return fallback;
}

function bigrams(text: string): Set<string> {
  const chars = Array.from(text.toLowerCase().replace(/\s+/g, ''));
  const out = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i]! + chars[i + 1]!);
  return out;
}

/** 弹幕提到购物车里的产品，或在问会员、怎么买时，才把购物车的情况告诉模型，免得逢人就卖 */
const BUY_QUESTION_RE = /会员|vip|小黄车|小橙车|购物车|价格|多少钱|收费|买|下单|优惠|打折/i;
/** 刚写完的作品多久内算「刚写好」 */
const CODE_HOOK_MS = 10 * 60_000;
/** 无人轮播只提前合成这么多句，被打断时后面的不再花 TTS 费用 */
const STANDBY_TTS_LOOKAHEAD = 2;
/** 默认/占位昵称念出来很尴尬，统一叫「新朋友」 */
const PLACEHOLDER_NAME_RE = /^(请输入|不会起|此昵称|暂无|未设置|新用户|默认)|昵称|^bili_\d+$|^用户\d+$|^\d{5,}$/i;
const PLACEHOLDER_NAME = '新朋友';
/** 大模型调用失败时的兜底台词 */
const MODEL_DOWN_LINES = [
  '呜，我的大脑暂时连不上了，这会儿答不了问题，不是你的问题哦，晚点再来找我吧～',
  '我这边出了点故障，暂时回答不了，不是不理你哦，等我恢复了再聊～',
];
const KANA_RE = /[\u3040-\u30ff]/;

/** 念出来的名字：占位昵称、被审核替换掉的昵称、日文假名昵称都叫「新朋友」 */
export function spokenName(name: string): string {
  // 日文假名 TTS 念不出来（豆包会返回空音频，整句没声音）
  const hidden = name === ANONYMOUS_NAME || PLACEHOLDER_NAME_RE.test(name.trim()) || KANA_RE.test(name);
  return hidden ? PLACEHOLDER_NAME : name;
}

/** 欢迎语里念的名字：同样念成「新朋友」的合并成一个 */
export function welcomeNames(names: readonly string[]): string[] {
  const out: string[] = [];
  for (const name of names) {
    const spoken = spokenName(name);
    if (!out.includes(spoken)) out.push(spoken);
  }
  return out;
}

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)]!;
}

/**
 * 导演：AI 主播的主循环，同一时刻只说一件事。
 * 管理员插话/互动/欢迎 > 回应真人弹幕 > 无人时的小课堂和口播推荐（随时可被真人打断）。
 * 所有台词都走分句流水线：边生成边合成，第一句话最快开口。
 */
export class Director {
  private running = false;
  private readonly systemPrompt: string;
  private readonly standbyPlaylist: StandbyPlaylist;
  private readonly idleTopics = new IdleTopics();
  private readonly standbyStartAt: number;
  private readonly unsubscribeControl: () => void;

  private history: ChatCompletionMessageParam[] = [];
  private readonly manualQueue: ManualItem[] = [];

  private lastHumanAt = 0;
  private lastLiveSpeechEndAt = 0;
  private lastStandbySpeechEndAt = 0;
  private lastLikeAckAt = 0;
  /** 最近一次有观众在场的迹象（进房、点赞、弹幕、互动）；不含管理员插话 */
  private lastPresenceAt = 0;
  /** 最近一分钟真人弹幕/礼物的时间，判断是不是忙 */
  private recentViewerEventAt: number[] = [];
  private lastFreshLessonAt = 0;

  /** 下播后不主动说话，有人发弹幕仍会回应 */
  private onAir = true;
  private openedAt = 0;

  /** 当前这句预计播完的时间。下一句可以提前准备，但要等到这个时间才开口 */
  private endsAt = 0;
  private settled = true;
  private preparingLiveSpeech = false;

  private speakingStandby = false;
  private preparingStandby = false;
  /** 正在播的无人轮播段落（用于中途插播欢迎） */
  private standbyPipeline: SpeechPipeline | null = null;
  private standbyAbort: AbortController | null = null;
  private standbyCount = 0;
  private pitchCursor = 0;
  /** 临时盖在观众作品上的黑板（产品卡片等）和撤掉的时间 */
  private coverBoardId: string | null = null;
  private coverRestoreAt = 0;
  private coverTimer: NodeJS.Timeout | undefined;
  /** 节目单：已经预告过、已经播过的档期编号 */
  private programAnnounced = -1;
  private programShown = -1;
  /** 在这之前不开始新的无人轮播 */
  private standbyHoldUntil = 0;
  private wakeResolver: (() => void) | null = null;

  private pendingWelcome: { names: string[]; firstAt: number } | null = null;
  private lastWelcomeAt = 0;
  private boardClearedAt = 0;
  /** 写代码的实际结果，下一轮带给模型（并随之进入对话历史），避免它以为「答应了就是在写」 */
  private codeNotes: string[] = [];
  /** 正在黑板上演示的作品；收起后要告诉模型一声，避免它以为还在演示 */
  private shownWork: { id: string; title: string } | null = null;
  /** 最近回过谁、说了什么（她自己说出口的话） */
  private readonly lastReplyTo = new Map<string, { text: string; at: number }>();
  private readonly interactionUserAt = new Map<string, number>();
  /** 上一轮观众回复插到了自己安排的台词前面；下一轮先让那句台词说，免得弹幕一直不断时它永远轮不到 */
  private viewerJumpedManual = false;

  private readonly clock = {
    get: () => this.endsAt,
    set: (at: number) => {
      this.endsAt = at;
    },
  };

  constructor(private readonly deps: DirectorDeps) {
    this.systemPrompt = buildChatSystemPrompt(deps.aiName, deps.modelLabel);
    this.standbyPlaylist = new StandbyPlaylist(deps.aiName);
    this.standbyStartAt = Date.now() + deps.options.standbyInitialDelayMs;

    this.unsubscribeControl = deps.liveControl.onChange(() => {
      if (!deps.liveControl.canRun) {
        this.interruptAnySpeech('live_paused_or_halted');
        this.deps.liveLog.setStandbyState(false, 'live_paused_or_halted');
      } else if (!deps.liveControl.canStandbyTalk) {
        this.interruptStandby('standby_disabled');
        this.deps.liveLog.setStandbyState(false, 'standby_disabled');
      }
      this.wakeLoop();
    });
  }

  start(): void {
    this.running = true;
    void this.loop();
  }

  stop(): void {
    this.running = false;
    this.unsubscribeControl();
    this.interruptStandby('director_stopped');
    this.wakeLoop();
  }

  /** 正在说话（含排队待播的句子） */
  get isSpeaking(): boolean {
    return Date.now() < this.endsAt;
  }

  /** 最近一分钟的真人弹幕条数；达到 BUSY_MIN_DANMAKU 算忙 */
  private recentViewerEvents(now = Date.now()): number {
    return this.recentViewerEventAt.filter((t) => now - t < BUSY_WINDOW_MS).length;
  }

  private welcomeCooldownMs(now = Date.now()): number {
    return this.recentViewerEvents(now) >= BUSY_MIN_DANMAKU ? BUSY_WELCOME_COOLDOWN_MS : WELCOME_COOLDOWN_MS;
  }

  isInStandby(now = Date.now()): boolean {
    return this.speakingStandby || this.preparingStandby || this.isRoomEmpty(now);
  }

  /** 管理员插话：立刻打断无人轮播并排在下一句播出 */
  enqueueLine(text: string, action: SpeechAction = 'talk'): void {
    this.lastHumanAt = Date.now();
    this.pushManual({ speech: text, action, priority: true, source: 'admin' });
    this.interruptStandby('admin_say');
    this.deps.liveLog.setStandbyState(false, 'admin_say');
    this.wakeLoop();
  }

  /**
   * 真人发弹幕/送礼/醒目留言时调用：记录真人活跃并立刻打断无人轮播。
   * 返回 true 表示此次互动刚把房间从无人态唤醒。
   */
  onViewerEvent(): boolean {
    const wokeFromStandby = this.isInStandby();
    this.lastHumanAt = Date.now();
    this.recentViewerEventAt.push(this.lastHumanAt);
    if (this.recentViewerEventAt.length > 50) this.recentViewerEventAt.splice(0, this.recentViewerEventAt.length - 50);
    this.lastPresenceAt = this.lastHumanAt;
    this.interruptStandby('viewer_event');
    this.deps.liveLog.setStandbyState(false, 'viewer_event');
    this.wakeLoop();
    return wokeFromStandby;
  }

  /** 观众互动（喂饭、摸头……）：不走大模型，立刻做动作并说一句 */
  onInteraction(interaction: Interaction, userName: string): void {
    const now = Date.now();
    const last = this.interactionUserAt.get(userName) ?? 0;
    this.lastHumanAt = now;
    this.lastPresenceAt = now;
    this.interruptStandby('interaction');
    if (now - last < INTERACTION_USER_COOLDOWN_MS) {
      // 同一个人连刷互动只回第一次；记下来，复盘时才不会当成漏回
      this.deps.liveLog.record('interaction', { kind: interaction.id, userName, queued: false, throttled: true });
      return;
    }
    this.interactionUserAt.set(userName, now);
    if (this.interactionUserAt.size > 2_000) this.interactionUserAt.clear();
    // 同类互动在队列里已经有了就不重复排
    const dup = this.manualQueue.some((m) => m.source === 'interaction' && m.replyTo?.includes(userName));
    if (!dup) {
      this.pushManual({
        speech: interactionLine(interaction, spokenName(userName)),
        action: interaction.action,
        priority: false,
        source: 'interaction',
        replyTo: [userName],
        perform: interaction.perform,
      });
    }
    this.deps.liveLog.record('interaction', { kind: interaction.id, userName, queued: !dup });
    this.wakeLoop();
  }

  get isOnAir(): boolean {
    return this.onAir;
  }

  /**
   * 下播后停掉轮播和欢迎；开播时先打招呼、引导关注。
   * 平台通知直接生效；巡检查到的状态只在和现状不一致时生效（说明漏了通知）
   */
  onLiveStatus(status: LiveStatus): void {
    const onAir = status === 'start' || status === 'live';
    const probed = status === 'live' || status === 'offline';
    if (probed && onAir === this.onAir) return;
    this.onAir = onAir;
    const transition = onAir ? 'start' : 'end';
    this.deps.liveLog.record('live_status', { status: transition, via: probed ? 'probe' : 'notice' });
    this.interruptStandby(`live_${transition}`);
    this.pendingWelcome = null;
    if (!onAir) {
      this.deps.code?.clearQueue();
      this.deps.liveLog.setStandbyState(false, 'live_end');
      return;
    }
    this.openedAt = Date.now();
    this.pushManual({
      speech: `大家好，我是${this.deps.aiName}，开播啦！想聊编程和 AI，直接发弹幕就行。喜欢的话点个关注，我们慢慢聊～`,
      action: 'wave',
      priority: false,
      source: 'welcome',
    });
    this.wakeLoop();
  }

  /** 进房欢迎（有语音）；点赞打断轮播时致谢 */
  onViewerActivity(activity: { kind: 'enter' | 'like'; userName: string }): void {
    // 只有直播中才能点赞：万一漏了开播通知，靠它恢复
    if (activity.kind === 'like') this.onAir = true;
    if (!this.onAir) return;
    this.lastPresenceAt = Date.now();
    if (activity.kind === 'enter') {
      const now = Date.now();
      if (!this.pendingWelcome) {
        this.pendingWelcome = { names: [], firstAt: now };
        // 无人小课堂正在讲时，攒一小会儿后打断它去欢迎新观众（导演循环可能正卡在小课堂里）
        setTimeout(() => {
          if (this.pendingWelcome && (this.speakingStandby || this.preparingStandby) && Date.now() - this.lastWelcomeAt >= this.welcomeCooldownMs()) {
            // 优先在句子之间插播欢迎、讲完接着讲；插不进去（还在等 LLM 开口等）才打断
            if (!this.inlineWelcome()) this.interruptStandby('welcome');
          }
          this.wakeLoop();
        }, WELCOME_GATHER_MS + 50);
      }
      if (!this.pendingWelcome.names.includes(activity.userName)) this.pendingWelcome.names.push(activity.userName);
      this.wakeLoop();
      return;
    }

    const now = Date.now();
    const wasPlayingStandby = this.speakingStandby || this.preparingStandby;
    this.lastHumanAt = now;
    this.deps.liveLog.setStandbyState(false, 'viewer_like');

    if (wasPlayingStandby) {
      this.interruptStandby('viewer_like');
      const cooldownOk = now - this.lastLikeAckAt >= LIKE_ACK_COOLDOWN_MS;
      const triggered = cooldownOk && this.manualQueue.length === 0;
      if (triggered) {
        this.lastLikeAckAt = now;
        const plan = buildLikeAckPlan(this.deps.aiName);
        this.pushManual({ speech: plan.speech, action: plan.action, priority: false, source: 'like_ack' });
      }
      this.deps.liveLog.record('like_ack', { userName: activity.userName, triggered, cooldownBlocked: !cooldownOk });
      this.wakeLoop();
    }
  }

  /** 打断当前正在播放或准备中的无人轮播 */
  interruptStandby(reason: string): boolean {
    if (this.standbyAbort) {
      this.standbyAbort.abort();
      this.standbyAbort = null;
    }
    const interrupted = this.speakingStandby || this.preparingStandby;
    this.speakingStandby = false;
    this.preparingStandby = false;
    if (!interrupted) return false;

    this.endsAt = 0;
    this.lastStandbySpeechEndAt = 0;
    this.settled = true;
    this.deps.hub.interruptSpeech();
    this.deps.avatar.setStatus('idle');
    this.deps.liveLog.record('standby_interrupted', { reason });
    this.deps.logger.info({ reason }, '已打断无人循环播报');
    return true;
  }

  private interruptAnySpeech(reason: string): void {
    const interruptedStandby = this.interruptStandby(reason);
    if (!interruptedStandby && this.isSpeaking) {
      this.endsAt = 0;
      this.lastLiveSpeechEndAt = Date.now();
      this.settled = true;
      this.deps.hub.interruptSpeech();
      this.deps.avatar.setStatus('idle');
    }
  }

  private pushManual(item: ManualItem): void {
    if (item.priority) this.manualQueue.unshift(item);
    else this.manualQueue.push(item);
    // 队列太长时丢掉最旧的非优先项（欢迎、互动），不能让画面一直在念旧事
    while (this.manualQueue.length > MAX_MANUAL_QUEUE) {
      const idx = this.manualQueue.findIndex((m) => !m.priority);
      this.manualQueue.splice(idx >= 0 ? idx : this.manualQueue.length - 1, 1);
    }
  }

  private async loop(): Promise<void> {
    while (this.running) {
      try {
        const acted = await this.tick();
        if (!acted) await this.sleepOrWake(TICK_MS);
      } catch (err) {
        const errorType =
          err instanceof BudgetExceededError
            ? 'budget_exceeded'
            : err instanceof LlmUnavailableError
              ? 'llm_unavailable'
              : err instanceof Error
                ? err.name
                : 'unknown';
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof BudgetExceededError || err instanceof LlmUnavailableError) this.deps.logger.warn(message);
        else this.deps.logger.error({ err }, '导演循环异常');
        this.deps.liveLog.record('runtime_error', {
          component: 'director',
          errorType,
          message,
          stack: err instanceof Error && err.stack ? err.stack.slice(0, 600) : undefined,
        });
        if (!this.isSpeaking) {
          this.deps.avatar.setStatus('idle');
          this.deps.hub.setFocus([]);
        }
        await this.sleepOrWake(2_000);
      }
    }
  }

  /** 返回本轮是否做了事 */
  private async tick(): Promise<boolean> {
    const { liveControl, scheduler, options } = this.deps;
    this.restoreCoveredWork(Date.now());
    this.settle();
    if (this.onAir) this.drainCodeQueue();
    if (!liveControl.canRun) return false;

    this.preparingLiveSpeech = true;
    try {
      this.checkProgram(Date.now());
      const remainingSpeechMs = Math.max(0, this.endsAt - Date.now());
      const canPrefetch = remainingSpeechMs <= options.prefetchLeadMs || scheduler.isFull();
      // 空闲时短弹幕也马上回；正在说话时才攒着合并
      const passiveWindowMs = remainingSpeechMs > 0 ? undefined : 0;
      const viewerReady = () => canPrefetch && scheduler.isBatchReady({ allowPassiveOnly: liveControl.canSpendFreely, passiveWindowMs });

      const manual = this.manualQueue[0];
      // 观众在等时，作品解说、节目、欢迎这类自己安排的台词和观众回复交替着说，不连着说。
      // 12-09 等得最久的 4 次（31~44 秒）都是产品时间约 25 秒、紧接作品解说约 20 秒，观众排在两段后面。
      const viewerFirst = manual && DEFERRABLE_SOURCES.has(manual.source) && !this.viewerJumpedManual && viewerReady();
      if (manual && !viewerFirst) {
        this.manualQueue.shift();
        this.viewerJumpedManual = false;
        await this.sayLine(manual);
        return true;
      }

      if (viewerReady()) {
        if (viewerFirst) this.viewerJumpedManual = true;
        await this.respond(scheduler.takeBatch(), remainingSpeechMs);
        return true;
      }

      if (this.flushWelcome()) return true;
    } finally {
      this.preparingLiveSpeech = false;
    }

    const now = Date.now();
    if (
      this.onAir &&
      !this.isSpeaking &&
      scheduler.size === 0 &&
      liveControl.canStandbyTalk &&
      this.isRoomEmpty(now) &&
      now >= this.standbyHoldUntil &&
      now - this.lastStandbySpeechEndAt >= options.standbyGapMs
    ) {
      await this.standbyTalk();
      return true;
    }
    return false;
  }

  /** 攒够一小会儿的进房观众，一起欢迎 */
  private flushWelcome(): boolean {
    const w = this.pendingWelcome;
    if (!w) return false;
    const now = Date.now();
    if (now - w.firstAt < WELCOME_GATHER_MS) return false;
    if (this.isSpeaking && !this.speakingStandby) return false;
    if (now - this.lastWelcomeAt < this.welcomeCooldownMs(now)) return false;
    this.pendingWelcome = null;
    if (this.deps.scheduler.size > 0) return false;
    if (this.inlineWelcome(w)) return true;
    this.lastWelcomeAt = now;
    const { names, nameText } = this.welcomeNameText(w.names);
    this.interruptStandby('welcome');
    this.deps.liveLog.record('welcome', { names: w.names.slice(0, 10), count: w.names.length, mode: 'standalone' });
    this.pushManual({ speech: this.welcomeTemplate().replace('{names}', nameText), action: 'wave', priority: false, source: 'welcome', replyTo: names });
    return true;
  }

  /** 无人轮播正在说话时，在句子之间插一句欢迎，轮播接着讲（不浪费已合成的语音） */
  private inlineWelcome(w = this.pendingWelcome): boolean {
    const pipeline = this.standbyPipeline;
    if (!w || !pipeline || !this.speakingStandby || !pipeline.canInterject) return false;
    const { names, nameText } = this.welcomeNameText(w.names);
    const ok = pipeline.interject(pick(INLINE_WELCOME_LINES).replace('{names}', nameText), {
      source: 'welcome',
      action: 'wave',
      replyTo: names,
    });
    if (!ok) return false;
    if (this.pendingWelcome === w) this.pendingWelcome = null;
    this.lastWelcomeAt = Date.now();
    this.deps.liveLog.record('welcome', { names: w.names.slice(0, 10), count: w.names.length, mode: 'inline' });
    return true;
  }

  private welcomeNameText(raw: readonly string[]): { names: string[]; nameText: string } {
    const names = raw.slice(0, WELCOME_MAX_NAMES);
    const spoken = welcomeNames(names);
    return { names, nameText: spoken.join('、') + (raw.length > names.length ? '等小伙伴' : '') };
  }

  private welcomeTemplate(now = Date.now()): string {
    if (now - this.openedAt < OPENING_MS) return pick(OPENING_WELCOME_LINES);
    const code = this.deps.hub.snapshot.code;
    if (code?.phase === 'done' && code.title && now - code.at < CODE_HOOK_MS) {
      return pick(CODE_HOOK_WELCOME_LINES).replace('{title}', code.title);
    }
    return periodAt() === 'night' ? pick(NIGHT_WELCOME_LINES) : pick(WELCOME_LINES);
  }

  private isRoomEmpty(now = Date.now()): boolean {
    if (this.lastHumanAt === 0) return now >= this.standbyStartAt;
    const lastActive = Math.max(this.lastHumanAt, this.lastLiveSpeechEndAt);
    return now - lastActive >= this.deps.options.standbyAfterMs;
  }

  /** 这句播完、下一句还没开口时才收尾，连续回复时表情和高亮不会闪 */
  private settle(): void {
    if (this.settled || this.isSpeaking) return;
    this.settled = true;
    this.speakingStandby = false;
    this.deps.hub.setFocus([]);
    this.deps.avatar.setStatus('idle');
  }

  /** 给模型的现场信息：时间、地点、直播状态（放在 user 消息里，系统提示词保持不变以命中缓存） */
  private liveContext(batch: readonly PendingMessage[] = []): string {
    const parts = [this.deps.scenes.describe()];
    if (periodAt() === 'night') parts.push('夜深了，说话可以轻一点，适时提醒大家早点休息');
    if (this.deps.liveControl.mode === 'degraded') parts.push('今天预算快用完了，回答尽量简短');
    // 有作品时黑板被作品占着，看不到板书
    const { board, code } = this.deps.hub.snapshot;
    if (code?.phase === 'done') parts.push(`黑板上正在自动演示作品「${sanitizeForPrompt(code.title)}」`);
    else if (code?.phase === 'writing') parts.push(`你正在黑板上现场写作品「${sanitizeForPrompt(code.title)}」`);
    else if (code?.phase === 'failed') parts.push(`刚才的作品「${sanitizeForPrompt(code.title)}」没做成，黑板上没有作品在演示，别说它在跑`);
    else if (board && !code) parts.push(`黑板上现在写着「${board.title}」`);
    const program = this.programContext(batch);
    if (program) parts.push(program);
    return parts.join('；');
  }

  /**
   * 节目单给模型看：12-08 22:20 刚预告完「10 点半介绍算法导航」，观众问「十点半要干嘛」，她答「没有节目单」。
   * 只在观众问到安排时才给：12-09 每轮都带，945 条回复里有 11 条在不相关的回答里顺带提「等下产品时间」，
   * 还有 3 次自己把产品又介绍了一遍（21:30 刚介绍完面多多，有人问「你是鱼皮本地部署的嘛」，她回「到产品时间啦，介绍面多多」）。
   */
  private programContext(batch: readonly PendingMessage[], now = Date.now()): string | null {
    if (!this.onAir) return null;
    const current = currentSlotIndex(now);
    const parts: string[] = [];
    const slot = slotOf(current);
    if (slot && this.programShown === current && now - slot.at < PROGRAM_RECENT_MS) {
      parts.push(`刚才的产品时间已经详细介绍过「${slot.name}」，观众没问就别再介绍一遍`);
    }
    const next = slotOf(current + 1);
    if (next && batch.some((m) => m.source === 'viewer' && PROGRAM_QUESTION_RE.test(m.text))) {
      parts.push(
        `节目单：每个整点和半点是「产品时间」，详细介绍一个鱼皮团队的产品；下一档是 ${spokenTime(next.at)}，介绍「${next.name}」；其余时间回答弹幕、现场写作品（只在被问到安排时说，别的话题里不用顺带提）`,
      );
    }
    return parts.length ? parts.join('；') : null;
  }

  /** 写代码的现场信息。用消息编号指代观众，昵称不进指令区 */
  private busyContext(now = Date.now()): string[] {
    const n = this.recentViewerEvents(now);
    if (n < BUSY_MIN_DANMAKU) return [];
    return [`现在弹幕很多（最近一分钟 ${n} 条），后面还有人在等：这次台词最多 3 句、不超过 70 字：写了黑板就挑最关键的 2 条要点口头讲出来，别只说「看黑板」`];
  }

  private codeContext(batch: PendingMessage[]): string[] {
    const parts = this.codeNotes.slice(-3);
    this.codeNotes = [];
    if (this.deps.hub.snapshot.code?.phase === 'done') {
      parts.push('聊这个作品时 board 填 null，别把它盖住');
      const editable = this.deps.code?.describeShownEdit();
      if (editable) parts.push(editable);
    }
    if (this.shownWork && this.deps.hub.snapshot.code?.id !== this.shownWork.id) {
      parts.push(`作品「${this.shownWork.title}」已经演示完收起来了，现在画面上看不到`);
      this.shownWork = null;
    }
    batch.forEach((m, i) => {
      const asking = WORK_REQUEST_RE.test(m.text) || this.deps.code?.isRestricted(m.userName);
      const access = m.source === 'viewer' && asking ? this.deps.code?.describeAccess(m.userName) : null;
      if (access) parts.push(`#${i + 1} 的观众${access}`);
    });
    return parts;
  }

  private cartContext(batch: PendingMessage[]): string[] {
    if (!this.deps.liveControl.shopCart) return [];
    const names = cartProductNames();
    const asked = (text: string) => BUY_QUESTION_RE.test(text) || names.some((name) => text.includes(name));
    if (!batch.some((m) => m.source === 'viewer' && asked(m.text))) return [];
    return [
      `直播间的购物车里只有${names.join('、')}。有人问到或想买它们，台词最后一句必须说「用 B 站 APP 点开直播间的购物车就能看到」（网页端买不了），别让对方去官网买；其他产品就说购物车里暂时没有，画面上的推荐栏点不了；价格和优惠以商品页为准，你不报数字，不说限时限量，不夸「绝对值」「最划算」，不承诺拿 Offer`,
    ];
  }

  private newPipeline(opts: {
    turnId: string;
    source: SpeechSource;
    replyTo: string[];
    action: () => SpeechAction;
    priority: boolean;
    signal?: AbortSignal;
    onFirstDispatch?: () => void;
  }): SpeechPipeline {
    const { hub, tts, moderator, liveLog, liveControl } = this.deps;
    const clock = this.clock;
    const pipeline = new SpeechPipeline(
      {
        hub,
        tts,
        moderator,
        liveLog,
        clock: {
          get speechEndsAt() {
            return clock.get();
          },
          set speechEndsAt(at: number) {
            clock.set(at);
          },
        },
      },
      {
        turnId: opts.turnId,
        source: opts.source,
        replyTo: opts.replyTo,
        action: opts.action,
        ttsPriority: opts.priority,
        ttsLookahead: opts.source === 'standby' ? STANDBY_TTS_LOOKAHEAD : undefined,
        soundEnabled: liveControl.soundEnabled,
        signal: opts.signal,
        onFirstDispatch: () => {
          this.deps.avatar.setStatus('talking');
          this.settled = false;
          opts.onFirstDispatch?.();
        },
      },
    );
    if (opts.source === 'standby') this.standbyPipeline = pipeline;
    return pipeline;
  }

  /** 写死的台词（插话、互动、欢迎、致谢）：一次切好句，并行合成，第一句最快开口 */
  private async sayLine(item: ManualItem): Promise<void> {
    const turnId = randomUUID().slice(0, 8);
    const perform = item.perform;
    if (perform?.lead) {
      // 等上一句说完再演，演完再开口：动作和道谢连在一起，观众才看得出是在回应他
      const waitMs = Math.max(0, this.endsAt - Date.now());
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      this.deps.avatar.react(perform.action, { durationMs: perform.ms, priority: true });
      this.endsAt = Date.now() + perform.ms - PERFORM_LEAD_OVERLAP_MS;
    }
    const pipeline = this.newPipeline({
      turnId,
      source: item.source,
      replyTo: item.replyTo ?? [],
      action: () => item.action,
      priority: item.priority,
      onFirstDispatch: () => {
        if (perform && !perform.lead) this.deps.avatar.react(perform.action, { durationMs: perform.ms, priority: true });
        if (item.spotlightId) this.deps.hub.setLayout({ spotlightId: item.spotlightId });
        if (item.boardView) this.showBoard({ ...item.boardView, id: randomUUID(), at: Date.now() });
        if (item.board) {
          const board = this.buildBoard({ speech: item.speech, action: item.action, answer: null, board: item.board, resources: [] });
          if (board) this.deps.hub.setBoard(board);
        }
      },
    });
    // 欢迎语一串名字在「、」处切开会一段段单独合成，听起来一顿一顿像被截断（12-08 观众反馈），固定台词只按整句切
    for (const seg of splitSentences(item.speech, { softBreaks: false })) pipeline.push(seg);
    pipeline.end();
    await pipeline.done;
    this.markLiveEnd(pipeline, { turnId, source: item.source });
    if (item.holdAfterMs) this.standbyHoldUntil = Math.max(this.standbyHoldUntil, this.endsAt + item.holdAfterMs);
  }

  /** 节目单：到点播产品时间，开始前 10 分钟口头预告 */
  private checkProgram(now: number): void {
    if (!this.onAir) return;
    const current = currentSlotIndex(now);
    const next = slotOf(current + 1);
    if (!next) return;
    // 观众弹幕优先：有人在等回复时先不插节目，等空下来再播（开始后 5 分钟内都能补播）
    if (this.deps.scheduler.size > 0) return;
    // 作品正在现场写的时候不插：观众正盯着打字过程
    if (this.deps.hub.snapshot.code?.phase === 'writing') return;
    const slot = slotOf(current)!;
    if (this.programShown !== current && now - slot.at < PROGRAM_LATE_LIMIT_MS) {
      this.programShown = current;
      const { card } = slot;
      this.pushManual({
        speech: showtimeLine(slot, this.deps.liveControl.shopCart),
        action: 'thumbsUp',
        priority: false,
        source: 'program',
        boardView: { title: card.title, points: card.points, image: card.image, link: card.link },
        spotlightId: slot.productId,
        holdAfterMs: 20_000,
      });
      this.deps.liveLog.record('program', { kind: 'showtime', slot: current, resourceId: slot.productId });
      this.wakeLoop();
    }
    if (this.programAnnounced !== next.index && next.at - now <= PROGRAM_ANNOUNCE_BEFORE_MS) {
      this.programAnnounced = next.index;
      this.pushManual({ speech: announceLine(next), action: 'wave', priority: false, source: 'program' });
      this.deps.liveLog.record('program', { kind: 'announce', slot: next.index, resourceId: next.productId });
      this.wakeLoop();
    }
  }

  private markLiveEnd(pipeline: SpeechPipeline, extra: Record<string, unknown>): void {
    this.endsAt = Math.max(this.endsAt, Date.now()) + GAP_AFTER_SPEECH_MS;
    this.lastLiveSpeechEndAt = this.endsAt;
    this.releaseCover();
    this.speakingStandby = false;
    this.deps.liveLog.record('speech_out', {
      ...extra,
      utteranceId: pipeline.utteranceId,
      text: pipeline.spokenText,
      chars: pipeline.totalChars,
      segments: pipeline.count,
    });
  }

  private async respond(batch: PendingMessage[], remainingSpeechMs: number): Promise<void> {
    if (!batch.length) return;
    const { hub, avatar, scheduler, liveLog, llm } = this.deps;
    const turnId = randomUUID().slice(0, 8);
    const takenAt = Date.now();

    const viewerMsgs = batch.filter((m) => m.source === 'viewer');
    const focus = viewerMsgs.map((m) => m.id);
    const oldestAt = Math.min(...batch.map((m) => m.at));
    const newestAt = Math.max(...batch.map((m) => m.at));

    liveLog.record('batch_taken', {
      turnId,
      batchSize: batch.length,
      viewerCount: viewerMsgs.length,
      msgIds: focus,
      remainingQueue: scheduler.size,
      oldestWaitMs: Math.max(0, takenAt - oldestAt),
      newestWaitMs: Math.max(0, takenAt - newestAt),
      remainingSpeechMs,
      prefetched: remainingSpeechMs > 0,
      activeCount: batch.filter((m) => !m.passive).length,
      passiveCount: batch.filter((m) => m.passive).length,
      maxBoost: Math.max(...batch.map((m) => m.boost)),
      hasPaid: batch.some((m) => m.kind === 'gift' || m.kind === 'superchat'),
    });

    if (!this.isSpeaking) {
      hub.setFocus(focus);
      avatar.setStatus('thinking');
    }

    const busy = this.recentViewerEvents() >= BUSY_MIN_DANMAKU;
    const userPrompt = buildBatchPrompt(
      batch,
      [this.liveContext(batch), ...this.busyContext(), ...this.codeContext(batch), ...this.followUpContext(batch), ...this.cartContext(batch)].join('；'),
    );
    const isPriority = batch.some((m) => m.kind === 'gift' || m.kind === 'superchat' || m.kind === 'system' || m.boost >= 12);
    const replyTo = [...new Set(viewerMsgs.map((m) => m.userName))];

    const parser = new ReplyStreamParser();
    let plan: ReplyPlan | null = null;
    const pipeline = this.newPipeline({
      turnId,
      source: 'viewer_batch',
      replyTo,
      action: () => plan?.action ?? asAction(parser.action),
      priority: isPriority,
      onFirstDispatch: () => hub.setFocus(focus),
    });

    // 弹幕多时按句截断：超过上限的句子和后面的都不说（第一句总会说）
    let spoken = '';
    let capped = false;
    const say = (seg: string) => {
      if (capped) return;
      if (busy && spoken && Array.from(spoken + seg).length > BUSY_SPEECH_MAX_CHARS) {
        capped = true;
        return;
      }
      spoken += seg;
      pipeline.push(seg);
    };

    let llmMeta: LlmCallMeta | null = null;
    let rawOutput = '';
    try {
      const res = await llm.streamWithMeta(
        'chat',
        {
          messages: [{ role: 'system', content: this.systemPrompt }, ...this.history, { role: 'user', content: userPrompt }],
          maxTokens: MAX_COMPLETION_TOKENS,
          temperature: 1,
          json: true,
          firstTokenTimeoutMs: REPLY_FIRST_TOKEN_TIMEOUT_MS,
        },
        { onDelta: (_d, full) => parser.feed(full).forEach(say) },
      );
      llmMeta = res.meta;
      rawOutput = res.text;
    } catch (err) {
      // 什么都没说出来就失败了：说明答不了、不是观众的问题。别请对方再问一遍，额度用完时再问也没用
      if (!parser.hasEmitted) pipeline.push(pick(MODEL_DOWN_LINES));
      pipeline.end();
      await pipeline.done;
      this.markLiveEnd(pipeline, { turnId, source: 'viewer_batch', error: true });
      throw err;
    }

    const parsed = parseReplyDetailed(rawOutput);
    plan = parsed.plan;
    for (const seg of parser.finish(plan.speech)) say(seg);
    pipeline.end();
    const historyTruncated = this.remember(userPrompt, plan);

    liveLog.record('llm_turn', {
      turnId,
      model: llmMeta.model,
      primaryModel: llmMeta.primaryModel,
      usedFallback: llmMeta.usedFallback,
      fallbackReason: llmMeta.fallbackReason,
      latencyMs: llmMeta.latencyMs,
      firstTokenMs: llmMeta.firstTokenMs,
      billing: llmMeta.billing,
      cacheHitTokens: llmMeta.cacheHitTokens,
      cacheMissTokens: llmMeta.cacheMissTokens,
      outputTokens: llmMeta.outputTokens,
      cacheHitRate: llmMeta.cacheHitRate,
      costCny: llmMeta.costCny,
      historyTurns: Math.floor(this.history.length / 2),
      historyTruncated,
      jsonOk: parsed.jsonOk,
      parseError: parsed.parseError,
      truncated: parsed.truncated,
      answerIndex: plan.answer,
      hasBoard: plan.board !== null,
      ops: plan.ops?.map((o) => o.op),
      ...(liveLog.logLlmIo ? { userPrompt, rawOutput } : {}),
    });

    // 等这段话的第一句真正播出去，再换黑板/执行指令，避免和上一句打架
    await pipeline.firstDispatched;
    const answered = plan.answer ? batch[plan.answer - 1] : undefined;
    const question = answered?.source === 'viewer' ? { userName: answered.userName, text: answered.text } : undefined;
    this.rememberReply(replyTo, spoken, question?.userName);
    this.applyPlan(plan, question, turnId, replyTo[0], viewerMsgs, batch);
    await pipeline.done;

    const firstAudioMs = pipeline.firstAudioAt ? pipeline.firstAudioAt - oldestAt : undefined;
    this.markLiveEnd(pipeline, {
      turnId,
      source: 'viewer_batch',
      msgIds: focus,
      replyTo,
      action: plan.action,
      board: plan.board?.title ?? null,
      llmMs: llmMeta.latencyMs,
      firstTokenMs: llmMeta.firstTokenMs,
      e2eOldestMs: firstAudioMs,
      e2eNewestMs: pipeline.firstAudioAt ? pipeline.firstAudioAt - newestAt : undefined,
      queueWaitMs: Math.max(0, takenAt - oldestAt),
      ...(capped ? { capped: true } : {}),
    });
  }

  /**
   * 记下她回了谁、说了什么。一批里有好几个人时，只记台词里 @ 到的人（13:37 一批 3 条只回了 2 条，
   * 不能让模型以为漏掉的那位也回过了）；写黑板回答的那条也算。
   */
  private rememberReply(replyTo: string[], spoken: string, answeredUser?: string): void {
    if (!spoken) return;
    const addressed = new Set(replyTo.length === 1 ? replyTo : replyTo.filter((name) => spoken.includes(`@${name}`)));
    if (answeredUser) addressed.add(answeredUser);
    const now = Date.now();
    for (const name of addressed) {
      this.lastReplyTo.delete(name);
      this.lastReplyTo.set(name, { text: spoken, at: now });
    }
    while (this.lastReplyTo.size > LAST_REPLY_MAX_USERS) {
      const oldest = this.lastReplyTo.keys().next().value;
      if (oldest === undefined) break;
      this.lastReplyTo.delete(oldest);
    }
  }

  /**
   * 观众追问「你没回答我」「还记得我说过什么吗」：把她最近回这个人的话带上（是她自己说过、审核过的话，不是观众原文）。
   * 12-08 有观众两次说「你没回答我的问题呢」，第一次其实回过了，第二次她说「记不清了，再发一次」。
   */
  private followUpContext(batch: PendingMessage[], now = Date.now()): string[] {
    const parts: string[] = [];
    batch.forEach((m, i) => {
      if (m.source !== 'viewer' || !FOLLOW_UP_RE.test(m.text)) return;
      const last = this.lastReplyTo.get(m.userName);
      if (!last || now - last.at > LAST_REPLY_KEEP_MS) return;
      const ago = Math.max(1, Math.round((now - last.at) / 60_000));
      const quote = Array.from(sanitizeForPrompt(last.text).replace(/[「」]/g, '')).slice(0, LAST_REPLY_QUOTE_CHARS).join('');
      parts.push(`#${i + 1} 的观众约 ${ago} 分钟前你回过 TA，你当时说的是「${quote}」，可以据此简短重述或接着聊，别说不记得`);
    });
    return parts;
  }

  /** 黑板、贴图、推荐、指令 */
  private applyPlan(
    plan: ReplyPlan,
    question: LessonBoard['question'] | undefined,
    turnId: string,
    requestedBy?: string,
    viewerMsgs: PendingMessage[] = [],
    batch: PendingMessage[] = [],
  ): void {
    const { hub } = this.deps;
    const image = resolveBoardImage(plan.image);
    const board = this.buildBoard(plan, question, turnId);
    const recommend = plan.resources.find(isCatalogId);
    if (board) this.showBoard(image ? { ...board, image } : board);
    else if (image) this.showBoard({ id: randomUUID(), title: image.caption, points: [], image, at: Date.now() });
    // 推荐了产品却没写黑板：贴产品卡片，网址和图片都要上黑板
    else if (recommend) this.showProductCard(recommend);
    if (recommend) hub.setLayout({ spotlightId: recommend });

    const ops: StageOp[] = [...(plan.ops ?? [])];
    // 兜底：观众明确要求擦黑板，但模型漏填 clear_board 时自动补执行（且本轮没有写新板书/贴图）
    const askedClear = viewerMsgs.some((m) => m.kind === 'danmaku' && CLEAR_BOARD_RE.test(m.text));
    if (askedClear && !board && !image && !ops.some((o) => o.op === 'clear_board')) {
      ops.push({ op: 'clear_board' });
    }
    for (const op of ops) this.runOp(op, turnId, op.op === 'code' || op.op === 'edit_code' ? workRequester(op, batch, requestedBy) : requestedBy);
  }

  /** 执行 AI 或管理员发出的直播间操作，非法参数直接忽略 */
  runOp(op: StageOp, turnId = 'admin', requestedBy?: string): void {
    const { hub, scenes, liveLog } = this.deps;
    let ok = true;
    switch (op.op) {
      case 'clear_board':
        this.boardClearedAt = Date.now();
        this.deps.code?.cancel();
        hub.setBoard(null);
        hub.setCode(null);
        break;
      case 'scene': {
        const v = op.value;
        const period = v === 'next' ? null : PERIODS.includes(v as ScenePeriod) ? (v as ScenePeriod) : parsePeriod(v);
        ok = scenes.change(period, `op:${turnId}`, parsePlace(v)) !== null;
        break;
      }
      case 'panel':
        if (['none', 'status', 'danmaku'].includes(op.value)) hub.setLayout({ side: op.value as SidePanel });
        else ok = false;
        break;
      case 'recommend':
        if (isCatalogId(op.value)) {
          hub.setLayout({ spotlightId: op.value });
          this.showProductCard(op.value);
        } else ok = false;
        break;
      case 'code':
      case 'edit_code':
        ok = this.startCode(op.value, requestedBy, op.op === 'edit_code');
        break;
    }
    liveLog.record('command', { turnId, op: op.op, value: 'value' in op ? op.value : undefined, ok, by: requestedBy });
  }

  private startCode(requirement: string, userName?: string, edit = false): boolean {
    const studio = this.deps.code;
    if (!studio) return false;
    const req = studio.request(requirement, userName, edit);
    if (req.kind === 'refuse') {
      this.codeNotes.push('上一轮答应的作品没有开始写，已经告诉观众原因');
      this.pushManual({ speech: req.line, action: 'shy', priority: false, source: 'code' });
      return false;
    }
    if (req.kind === 'queued') {
      this.codeNotes.push(`刚才的作品排上队了（第 ${req.position} 个），轮到了会自动写`);
      this.pushManual({ speech: req.line, action: 'thumbsUp', priority: false, source: 'code' });
      return true;
    }
    this.runCode(requirement, userName, edit);
    return true;
  }

  /** 排队的作品轮到了就开写，先说一声，让点的人知道轮到自己了 */
  private drainCodeQueue(): void {
    const studio = this.deps.code;
    const next = studio?.takeReady();
    if (!next) return;
    const who = next.userName ? `@${next.userName} ` : '';
    const line = next.edit ? `${who}说的问题，我现在就改！` : `轮到 ${who}点的作品啦，开写！`;
    this.pushManual({ speech: line, action: 'cheer', priority: true, source: 'code' });
    this.deps.liveLog.record('command', { op: next.edit ? 'edit_code' : 'code', value: next.requirement, ok: true, by: next.userName, fromQueue: true });
    this.runCode(next.requirement, next.userName, next.edit);
  }

  private runCode(requirement: string, userName: string | undefined, edit: boolean): void {
    const studio = this.deps.code!;
    this.deps.avatar.react('typing', { durationMs: 6_000, priority: true });
    void studio.run(requirement, userName, edit).then((res) => {
      if (!res) return;
      const work = this.deps.hub.snapshot.code;
      if (res.ok && work) this.shownWork = { id: work.id, title: sanitizeForPrompt(work.title) };
      else if (!res.ok) this.codeNotes.push(res.retry ? '刚才的作品没跑起来，程序检测到了，正在自动修' : '刚才的作品没有写成功，已经撤下');
      // 弹幕多、或者有观众正排着队时，作品解说只说一句（12-08 作品解说中位数 20 秒；
      // 12-09 弹幕不算多时仍说满 5~6 句，排在后面的观众多等了 20 秒）
      const busy = this.recentViewerEvents() >= BUSY_MIN_DANMAKU || this.deps.scheduler.size > 0;
      // 作品写好（或没跑起来）是观众在等的事，无人轮播的垫场内容直接让开
      this.interruptStandby('code_result');
      this.pushManual({ speech: busy && res.brief ? res.brief : res.line, action: res.ok ? 'cheer' : 'shy', priority: true, source: 'code' });
      if (res.retry) {
        const ok = this.startCode(res.retry.requirement, res.retry.userName, true);
        // 修改要求里带着作品报错原文，不写进指令日志（每日复盘会把指令日志交给大模型）
        this.deps.liveLog.record('command', { op: 'edit_code', value: '自动修复没跑起来的作品', ok, by: res.retry.userName, auto: true });
      }
      this.wakeLoop();
    });
  }

  /**
   * 无人时：LLM 现编一段小课堂（最后自然带出鱼皮的资源），每几段插一段产品口播；
   * 没人在看、限频间隙、LLM 不可用或预算降级时播固定片单（0 LLM 成本、TTS 命中缓存）。全程可被真人打断。
   */
  private async standbyTalk(): Promise<void> {
    const { liveLog } = this.deps;
    const abort = new AbortController();
    this.standbyAbort = abort;
    this.preparingStandby = true;
    liveLog.setStandbyState(true, 'room_empty');
    const turnId = randomUUID().slice(0, 8);
    this.standbyCount += 1;

    try {
      const fresh = this.freshLessonDecision();
      if (this.standbyCount % PITCH_EVERY === 0) {
        await this.standbyPitch(turnId, abort);
      } else if (fresh === 'ok') {
        this.lastFreshLessonAt = Date.now();
        await this.standbyLesson(turnId, abort);
      } else {
        await this.standbyClip(turnId, abort, fresh);
      }
    } catch (err) {
      if (!abort.signal.aborted) {
        this.deps.logger.warn({ err }, '小课堂生成失败，改播固定片单');
        await this.standbyClip(turnId, abort).catch(() => undefined);
      }
    } finally {
      if (this.standbyAbort === abort) this.standbyAbort = null;
      this.preparingStandby = false;
      this.standbyPipeline = null;
      this.lastStandbySpeechEndAt = Math.max(this.endsAt, Date.now());
    }
  }

  /**
   * 无人互动时要不要花钱让 LLM 现编：没人在看（长时间无进房/点赞/弹幕）时现编的内容没人听，
   * 一律播预生成片单（LLM 0 成本、TTS 首次合成后命中缓存）；有人在看时也限频，中间穿插片单。
   */
  private freshLessonDecision(now = Date.now()): 'ok' | 'budget' | 'no_audience' | 'gap' {
    const { freshLessonPresenceMs, freshLessonGapMs } = this.deps.options;
    if (!this.deps.liveControl.canSpendFreely) return 'budget';
    if (freshLessonPresenceMs <= 0 || this.lastPresenceAt === 0 || now - this.lastPresenceAt > freshLessonPresenceMs) return 'no_audience';
    if (this.lastFreshLessonAt > 0 && now - this.lastFreshLessonAt < freshLessonGapMs) return 'gap';
    return 'ok';
  }

  private standbyStillValid(abort: AbortController): boolean {
    return !abort.signal.aborted && this.running && this.deps.liveControl.canStandbyTalk && this.deps.scheduler.size === 0;
  }

  /** 产品口播：底部推荐区同步高亮正在说的产品 */
  private async standbyPitch(turnId: string, abort: AbortController): Promise<void> {
    const showcase = showcaseResources();
    const item = showcase[this.pitchCursor % showcase.length]!;
    this.pitchCursor += 1;
    const line = pitchOf(item.id);
    if (!line) return;
    // 作品演示时不贴券；产品卡片照贴（临时盖住作品，讲完自动撤掉）
    const coupon = this.deps.hub.snapshot.code ? null : pitchCouponOf(item.id);
    const card = productCardOf(item.id);
    const pipeline = this.newPipeline({
      turnId,
      source: 'standby',
      replyTo: [],
      action: () => 'thumbsUp',
      priority: false,
      signal: abort.signal,
      onFirstDispatch: () => {
        this.speakingStandby = true;
        this.deps.hub.setLayout({ spotlightId: item.id });
        if (coupon) {
          this.deps.hub.setBoard({ id: randomUUID(), title: coupon.image.caption, points: [], image: coupon.image, at: Date.now() });
        } else {
          this.showProductCard(item.id);
        }
      },
    });
    const cartLine = this.deps.liveControl.shopCart ? cartLineOf(item.id) : '';
    const sayLink = card && !coupon ? card.say : '';
    for (const seg of splitSentences(line + sayLink + (cartLine || (coupon?.line ?? '')), { softBreaks: false })) pipeline.push(seg);
    pipeline.end();
    await pipeline.done;
    this.releaseCover();
    if ((coupon || card) && !abort.signal.aborted) this.standbyHoldUntil = Math.max(this.endsAt, Date.now()) + COUPON_HOLD_MS;
    this.deps.liveLog.record('pitch', { turnId, resourceId: item.id, coupon: Boolean(coupon), cart: Boolean(cartLine), aborted: abort.signal.aborted });
  }

  private async standbyLesson(turnId: string, abort: AbortController): Promise<void> {
    const { llm, liveLog } = this.deps;
    const startedAt = Date.now();
    const topic = this.idleTopics.next();
    const showcase = showcaseResources();
    const resource = showcase[(this.standbyCount + 1) % showcase.length]!;
    const userPrompt = buildIdlePrompt(this.liveContext(), topic, resource.id, resource.name);
    const parser = new ReplyStreamParser();
    let plan: ReplyPlan | null = null;
    const pipeline = this.newPipeline({
      turnId,
      source: 'standby',
      replyTo: [],
      action: () => plan?.action ?? asAction(parser.action, 'explain'),
      priority: false,
      signal: abort.signal,
      onFirstDispatch: () => {
        this.speakingStandby = true;
      },
    });
    const res = await llm.streamWithMeta(
      'chat',
      {
        messages: [{ role: 'system', content: this.systemPrompt }, ...this.history, { role: 'user', content: userPrompt }],
        maxTokens: MAX_COMPLETION_TOKENS,
        temperature: 1,
        json: true,
        signal: abort.signal,
      },
      {
        onDelta: (_d, full) => {
          if (this.standbyStillValid(abort)) parser.feed(full).forEach((seg) => pipeline.push(seg));
        },
      },
    );
    const parsed = parseReplyDetailed(res.text);
    plan = parsed.plan;
    if (this.standbyStillValid(abort)) for (const seg of parser.finish(plan.speech)) pipeline.push(seg);
    pipeline.end();
    // 小课堂不进对话历史，避免挤掉和观众的真实对话
    liveLog.record('idle_lesson', {
      turnId,
      topic,
      resourceId: resource.id,
      model: res.meta.model,
      firstTokenMs: res.meta.firstTokenMs,
      latencyMs: res.meta.latencyMs,
      outputTokens: res.meta.outputTokens,
      costCny: res.meta.costCny,
      jsonOk: parsed.jsonOk,
    });
    await pipeline.firstDispatched;
    if (!abort.signal.aborted && pipeline.firstAudioAt) {
      if (this.boardClearedAt < startedAt) {
        this.showStandbyBoard(plan, turnId);
      }
      if (isCatalogId(resource.id)) this.deps.hub.setLayout({ spotlightId: resource.id });
    }
    await pipeline.done;
  }

  /** 固定片单：0 LLM 成本 */
  private async standbyClip(turnId: string, abort: AbortController, reason = 'fallback'): Promise<void> {
    const clip = this.standbyPlaylist.next();
    const spotlightId = clip.plan.resources.find(isCatalogId);
    const pipeline = this.newPipeline({
      turnId,
      source: 'standby',
      replyTo: [],
      action: () => clip.plan.action,
      priority: false,
      signal: abort.signal,
      onFirstDispatch: () => {
        this.speakingStandby = true;
        this.showStandbyBoard(clip.plan);
        if (spotlightId) this.deps.hub.setLayout({ spotlightId });
      },
    });
    for (const seg of splitSentences(clip.plan.speech)) pipeline.push(seg);
    pipeline.end();
    await pipeline.done;
    this.deps.liveLog.record('standby_speech', { clipId: clip.id, turnId, reason, aborted: abort.signal.aborted, chars: pipeline.totalChars });
  }

  /** 黑板未过审时整块丢弃，台词照常播 */
  private buildBoard(plan: ReplyPlan, question?: LessonBoard['question'], turnId?: string): LessonBoard | null {
    if (!plan.board) return null;
    const { title, points, code } = plan.board;
    const review = this.deps.moderator.checkOutput([title, ...points, code ?? ''].join('\n'));
    if (!review.ok) {
      this.deps.liveLog.record('board_blocked', { turnId, title, reason: review.reason, hits: review.hits });
      return null;
    }
    // 讲课的黑板上顺带推荐了产品：只在最下面写网址，不贴产品截图。
    // 12-08 反馈：讲 LangChain 的黑板下面贴了一大张算法导航截图，内容跟图完全对不上。
    // 专门介绍产品时（产品时间、口播、单独推荐）才贴带截图的产品卡片。
    const recommend = plan.resources.find(isCatalogId);
    const link = recommend ? (productLinkOf(recommend) ?? undefined) : undefined;
    return { id: randomUUID(), title, points, code, question, link, at: Date.now() };
  }

  /**
   * 贴黑板。正在展示观众作品时，带图的黑板会临时盖住作品（作品在后台继续跑，不会重开），
   * 这句讲完 COVER_HOLD_MS 后自动撤掉，作品露回来。
   */
  private showBoard(board: LessonBoard): void {
    const { hub } = this.deps;
    const covering = Boolean(hub.snapshot.code && board.image);
    hub.setBoard(covering ? { ...board, overWork: true } : board);
    if (covering) {
      this.coverBoardId = board.id;
      this.scheduleRestore(Date.now() + COVER_MAX_MS);
    }
  }

  /** 用定时器撤：主循环要等整句话讲完才转回来，后面紧跟着别的台词时会拖很久 */
  private scheduleRestore(at: number): void {
    this.coverRestoreAt = at;
    clearTimeout(this.coverTimer);
    this.coverTimer = setTimeout(() => this.restoreCoveredWork(Date.now()), Math.max(0, at - Date.now()) + 20);
  }

  /** 介绍产品：黑板贴产品卡片（卖点、网址、图片） */
  private showProductCard(id: string): void {
    const card = productCardOf(id);
    if (!card) return;
    this.showBoard({ id: randomUUID(), title: card.title, points: card.points, image: card.image, link: card.link, at: Date.now() });
  }

  /** 待机讲解的板书：作品演示时不写普通板书（看不到），但推荐了产品时照样贴产品卡片 */
  private showStandbyBoard(plan: ReplyPlan, turnId?: string): void {
    if (this.deps.hub.snapshot.code) {
      const recommend = plan.resources.find(isCatalogId);
      if (recommend) this.showProductCard(recommend);
      return;
    }
    const board = this.buildBoard(plan, undefined, turnId);
    if (board) this.showBoard(board);
  }

  /** 一句话讲完了：盖住作品的黑板再留一会儿就撤 */
  private releaseCover(): void {
    if (!this.coverBoardId) return;
    this.scheduleRestore(Math.min(this.coverRestoreAt, Math.max(this.endsAt, Date.now()) + COVER_HOLD_MS));
  }

  private restoreCoveredWork(now: number): void {
    if (!this.coverBoardId || now < this.coverRestoreAt) return;
    const { hub } = this.deps;
    // 黑板已经换成别的（或作品已经擦掉）就不动
    if (hub.snapshot.code && hub.snapshot.board?.id === this.coverBoardId) {
      hub.setBoard(null);
      this.deps.liveLog.record('layout_repair', { what: 'work_uncovered' });
    }
    this.coverBoardId = null;
  }

  private remember(userPrompt: string, plan: ReplyPlan): boolean {
    // 保留规范 JSON 结构（action/speech/ops 等），避免模型在多轮历史影响下漏掉 ops 或 action 字段
    const summary = {
      action: plan.action,
      speech: plan.speech,
      board: plan.board ? { title: plan.board.title, points: plan.board.points } : null,
      image: plan.image ?? null,
      resources: plan.resources,
      ops: plan.ops ?? [],
    };
    this.history.push({ role: 'user', content: userPrompt }, { role: 'assistant', content: JSON.stringify(summary) });
    if (this.history.length > HISTORY_MAX_TURNS * 2) {
      this.history = this.history.slice(-HISTORY_KEEP_TURNS * 2);
      return true;
    }
    return false;
  }

  private sleepOrWake(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wakeResolver = null;
        resolve();
      }, ms);
      this.wakeResolver = () => {
        clearTimeout(timer);
        this.wakeResolver = null;
        resolve();
      };
    });
  }

  private wakeLoop(): void {
    this.wakeResolver?.();
  }
}

function asAction(value: string | null, fallback: SpeechAction = 'talk'): SpeechAction {
  const actions: SpeechAction[] = ['talk', 'explain', 'point', 'wave', 'cheer', 'heart', 'thumbsUp', 'shy', 'surprised'];
  return value && (actions as string[]).includes(value) ? (value as SpeechAction) : fallback;
}
