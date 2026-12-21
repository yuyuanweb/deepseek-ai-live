import type { LiveLog } from '../core/live-log';
import { markActivity } from '../core/hang-watchdog';
import { SlidingWindowLimiter } from '../core/rate-limiter';
import type { ViewerActivity, ViewerEvent } from '../danmaku/types';
import { ANONYMOUS_NAME, sanitizeForPrompt, type Moderator } from '../moderation/moderator';
import { normalizeForMatch } from '../moderation/text-normalizer';
import type { StageHub } from '../stage/stage-hub';
import type { AvatarController } from './avatar-controller';
import { matchInteraction, type Interaction } from './interactions';
import type { MessageScheduler } from './message-scheduler';
import { isPassiveDanmaku, pickReaction } from './reaction-rules';
import { topicBoost } from './topic-ranker';
import type { ViewerMemory } from './viewer-memory';

export interface ViewerIngestOptions {
  /** 单用户普通弹幕冷却（毫秒），前置拦截，防刷屏上屏与恶意打断 */
  perUserDanmakuCooldownMs?: number;
  /** 全局相同弹幕去重窗口（毫秒），防多小号矩阵复读刷屏 */
  duplicateWindowMs?: number;
  /** 全局普通弹幕限流：10 秒内最多接收多少条 */
  globalDanmakuPer10s?: number;
  /** 单用户点赞节流（毫秒） */
  likeUserCooldownMs?: number;
  /** 单用户进房节流（毫秒） */
  enterUserCooldownMs?: number;
  /** 全局点赞/进房节流：10 秒内最多处理多少条 */
  globalActivityPer10s?: number;
}

interface ViewerIngestDeps {
  moderator: Moderator;
  memory: ViewerMemory;
  scheduler: MessageScheduler;
  avatar: AvatarController;
  hub: StageHub;
  liveLog: LiveLog;
  /** 真人发弹幕/送礼/醒目留言时回调：用于立刻打断无人轮播；返回 true 表示刚从无人态唤醒 */
  onViewerEvent?: () => boolean;
  /** 交给导演处理入场欢迎和点赞对轮播的影响 */
  onViewerActivity?: (activity: { kind: ViewerActivity['kind']; userName: string }) => void;
  /** 喂饭、摸头这类互动：不进大模型，导演直接做动作并说话 */
  onInteraction?: (interaction: Interaction, userName: string) => void;
  options?: ViewerIngestOptions;
}

const MAX_TRACKED_USERS = 5_000;
const MAX_TRACKED_DUPES = 500;
const SHORT_TEXT_THRESHOLD = 3;
const SHORT_TEXT_MAX_HITS = 3;
/**
 * 一长串没有空格的字母数字：12-08 有观众连发三条「yewtug893yeiwuyie…」，她回了两次「又是乱码呀」。
 * 既不是问题也念不出来，不上屏、不回。只用一个字符类加长度，线性匹配，没有回溯风险。
 */
const GIBBERISH_RE = /^[A-Za-z0-9]{24,}$/;

function touchBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

/**
 * 观众消息入口：前置防刷限流/去重 → 内容审核 → 记住观众 → 上屏 → 打断无人轮播 → 即时反应 → 进入调度队列。
 * 未通过限流或审核的普通弹幕不上屏、不打断轮播、不进模型；礼物与醒目留言豁免刷屏限流。
 */
export class ViewerIngest {
  private readonly perUserDanmakuCooldownMs: number;
  private readonly duplicateWindowMs: number;
  private readonly likeUserCooldownMs: number;
  private readonly enterUserCooldownMs: number;

  private readonly danmakuUserLastAt = new Map<string, number>();
  private readonly recentContentHits = new Map<string, number[]>();
  private readonly activityUserLastAt = new Map<string, number>();

  private readonly globalDanmakuLimiter: SlidingWindowLimiter;
  private readonly globalActivityLimiter: SlidingWindowLimiter;
  private readonly blockedAuditLimiter = new SlidingWindowLimiter(20, 10_000);
  private readonly droppedAuditLimiter = new SlidingWindowLimiter(20, 10_000);

  constructor(private readonly deps: ViewerIngestDeps) {
    const opts = deps.options ?? {};
    this.perUserDanmakuCooldownMs = opts.perUserDanmakuCooldownMs ?? 4_000;
    this.duplicateWindowMs = opts.duplicateWindowMs ?? 10_000;
    this.likeUserCooldownMs = opts.likeUserCooldownMs ?? 15_000;
    this.enterUserCooldownMs = opts.enterUserCooldownMs ?? 60_000;
    this.globalDanmakuLimiter = new SlidingWindowLimiter(opts.globalDanmakuPer10s ?? 30, 10_000);
    this.globalActivityLimiter = new SlidingWindowLimiter(opts.globalActivityPer10s ?? 10, 10_000);
  }

  readonly handle = (event: ViewerEvent): void => {
    const { moderator, memory, scheduler, avatar, hub, liveLog, onViewerEvent } = this.deps;
    markActivity(`收到${event.kind} ${event.user.name}：${event.text}`);
    const now = Date.now();

    // 1. 普通弹幕前置防刷（只读检查）：单用户冷却 + 全局重复内容去重（礼物/醒目留言豁免）
    if (event.kind === 'danmaku') {
      const floodReason = this.detectFloodReason(event.user.id, event.text, now);
      if (floodReason) {
        this.recordDroppedDanmaku(floodReason, event, now);
        return;
      }
    }

    // 2. 输入审核（礼物文案由平台生成，无需审核；放于全局配额前，避免垃圾弹幕挤占正常观众配额）
    if (event.kind !== 'gift') {
      const review = moderator.checkInput(event.text);
      if (!review.ok) {
        if (this.blockedAuditLimiter.tryAcquire(now)) {
          liveLog.record('danmaku_blocked', {
            msgId: event.id,
            userId: event.user.id,
            text: event.text.slice(0, 120),
            reason: review.reason,
            hits: review.hits,
          });
        } else {
          liveLog.countDroppedDanmaku(`blocked_${review.reason}`);
        }
        return;
      }
    }

    // 3. 通过审核的普通弹幕再扣减全局频率上限并登记冷却/去重表
    if (event.kind === 'danmaku') {
      if (!this.globalDanmakuLimiter.tryAcquire(now)) {
        this.recordDroppedDanmaku('global_rate_limit', event, now);
        return;
      }
      this.recordDanmakuAccepted(event.user.id, event.text, now);
    }

    const userName = moderator.safeName(event.user.name);
    if (userName === ANONYMOUS_NAME && event.user.name.trim()) {
      liveLog.record('nickname_sanitized', { userId: event.user.id, rawName: event.user.name.slice(0, 32) });
    }
    const cleanText = event.kind === 'gift' ? event.text : sanitizeForPrompt(event.text);
    const cleanEvent: ViewerEvent = cleanText === event.text ? event : { ...event, text: cleanText };

    const profile = memory.touch(cleanEvent, userName);
    hub.pushDanmaku({
      id: cleanEvent.id,
      kind: cleanEvent.kind,
      userName,
      text: cleanEvent.text,
      valueCny: cleanEvent.valueCny,
      at: cleanEvent.at,
    });

    // 立刻通知导演有真人互动（若正在播无人循环内容则瞬间打断）
    const wokeFromStandby = onViewerEvent?.() ?? false;

    // 互动类弹幕（喂饭、摸头……）直接交给导演，不消耗大模型
    const interaction = cleanEvent.kind === 'danmaku' ? matchInteraction(cleanEvent.text) : null;
    if (interaction && this.deps.onInteraction) {
      liveLog.record('danmaku_in', {
        msgId: cleanEvent.id,
        userId: cleanEvent.user.id,
        userName,
        kind: cleanEvent.kind,
        text: cleanEvent.text,
        valueCny: cleanEvent.valueCny,
        messageCount: profile.messageCount,
        interaction: interaction.id,
        wokeFromStandby,
      });
      this.deps.onInteraction(interaction, userName);
      return;
    }

    // 大模型要一两秒才能开口，先用动作接住观众（只做动作不出字：她说的每句话都要有声音）
    const reaction = pickReaction(cleanEvent, {
      userName,
      firstMessage: profile.messageCount === 1 && cleanEvent.kind === 'danmaku',
    });
    if (reaction) avatar.react(reaction.action, { priority: reaction.priority });

    // 刚从无人态被唤醒的首条弹幕（哪怕只是「来了」「你好」）不做纯水降频，立刻回应接住观众
    const passive = wokeFromStandby ? false : isPassiveDanmaku(cleanEvent, reaction);
    const boost = cleanEvent.kind === 'gift' ? 0 : topicBoost(cleanEvent.text);
    const platformLagMs =
      cleanEvent.platformAt && cleanEvent.at >= cleanEvent.platformAt ? cleanEvent.at - cleanEvent.platformAt : undefined;

    liveLog.record('danmaku_in', {
      msgId: cleanEvent.id,
      userId: cleanEvent.user.id,
      userName,
      kind: cleanEvent.kind,
      text: cleanEvent.text,
      valueCny: cleanEvent.valueCny,
      platformLagMs,
      messageCount: profile.messageCount,
      totalGiftCny: Math.round(profile.giftCny * 100) / 100,
      topicBoost: boost,
      passive,
      wokeFromStandby,
      reaction: reaction?.action ?? null,
    });

    const enqueued = scheduler.enqueueViewer(cleanEvent, userName, memory.describe(cleanEvent.user.id), passive);
    if (!enqueued) {
      liveLog.record('danmaku_dropped', {
        reason: 'scheduler_cooldown',
        msgId: cleanEvent.id,
        userId: cleanEvent.user.id,
        kind: cleanEvent.kind,
        text: cleanEvent.text.slice(0, 80),
      });
    }
  };

  readonly handleActivity = (activity: ViewerActivity): void => {
    const { moderator, avatar, liveLog, onViewerActivity } = this.deps;
    const now = Date.now();

    // 单用户节流 + 全局节流，避免高频点赞或进房刷屏
    const cooldown = activity.kind === 'like' ? this.likeUserCooldownMs : this.enterUserCooldownMs;
    const key = `${activity.kind}:${activity.user.id}`;
    const lastAt = this.activityUserLastAt.get(key) ?? 0;
    if (now - lastAt < cooldown) {
      liveLog.countDroppedActivity(`${activity.kind}_user_cooldown`);
      return;
    }
    if (!this.globalActivityLimiter.tryAcquire(now)) {
      liveLog.countDroppedActivity(`${activity.kind}_global_limit`);
      return;
    }
    touchBoundedMap(this.activityUserLastAt, key, now, MAX_TRACKED_USERS);

    const userName = moderator.safeName(activity.user.name);
    if (userName === ANONYMOUS_NAME && activity.user.name.trim()) {
      liveLog.record('nickname_sanitized', { userId: activity.user.id, rawName: activity.user.name.slice(0, 32), kind: activity.kind });
    }
    liveLog.record('viewer_activity', { userId: activity.user.id, userName, kind: activity.kind });

    if (activity.kind === 'like') {
      avatar.react('cheer', { priority: false });
    }

    onViewerActivity?.({ kind: activity.kind, userName });
  };

  private recordDroppedDanmaku(reason: 'user_cooldown' | 'duplicate_flood' | 'global_rate_limit' | 'gibberish', event: ViewerEvent, now: number): void {
    if (this.droppedAuditLimiter.tryAcquire(now)) {
      this.deps.liveLog.record('danmaku_dropped', {
        reason,
        msgId: event.id,
        userId: event.user.id,
        kind: event.kind,
        text: event.text.slice(0, 80),
      });
    } else {
      this.deps.liveLog.countDroppedDanmaku(reason);
    }
  }

  private detectFloodReason(userId: string, text: string, now: number): 'user_cooldown' | 'duplicate_flood' | 'gibberish' | null {
    const lastAt = this.danmakuUserLastAt.get(userId) ?? 0;
    if (now - lastAt < this.perUserDanmakuCooldownMs) return 'user_cooldown';
    if (GIBBERISH_RE.test(text.trim())) return 'gibberish';

    const normalized = normalizeForMatch(text);
    if (normalized) {
      const hits = (this.recentContentHits.get(normalized) ?? []).filter((t) => now - t < this.duplicateWindowMs);
      const maxAllowed = Array.from(normalized).length <= SHORT_TEXT_THRESHOLD ? SHORT_TEXT_MAX_HITS : 1;
      if (hits.length >= maxAllowed) return 'duplicate_flood';
    }

    return null;
  }

  private recordDanmakuAccepted(userId: string, text: string, now: number): void {
    touchBoundedMap(this.danmakuUserLastAt, userId, now, MAX_TRACKED_USERS);
    const normalized = normalizeForMatch(text);
    if (!normalized) return;
    const hits = (this.recentContentHits.get(normalized) ?? []).filter((t) => now - t < this.duplicateWindowMs);
    hits.push(now);
    touchBoundedMap(this.recentContentHits, normalized, hits, MAX_TRACKED_DUPES);
  }
}
