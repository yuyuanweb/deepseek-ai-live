import type { ViewerEvent } from '../danmaku/types';
import { topicBoost } from './topic-ranker';

export interface PendingMessage {
  /** viewer：观众消息；system：内部通知（如面试题结果），需要 AI 播报 */
  source: 'viewer' | 'system';
  id: string;
  userName: string;
  kind: ViewerEvent['kind'] | 'system';
  text: string;
  valueCny: number;
  at: number;
  /** 附加给模型的上下文，如观众画像 */
  note?: string;
  /** 话题加权，编程和 AI 问题优先 */
  boost: number;
  /** 纯水/情绪短弹幕：不单独高频触发 LLM+TTS，优先随实质消息打包回应 */
  passive?: boolean;
}

export interface BatchReadyOptions {
  /** 是否允许仅由纯水弹幕单独触发一轮回复（预算降级时可关闭） */
  allowPassiveOnly?: boolean;
  /** 纯水弹幕攒够多少条才单独触发 */
  passiveMinCount?: number;
  /** 纯水弹幕最长等待多少毫秒才单独触发 */
  passiveWindowMs?: number;
}

export type QueueDropReason = 'queue_full' | 'stale';

interface SchedulerOptions {
  maxQueue: number;
  batchSize: number;
  perUserCooldownMs: number;
  staleAfterMs: number;
  onDrop?: (reason: QueueDropReason, message: PendingMessage, queueSize: number) => void;
}

const DEFAULT_OPTIONS: SchedulerOptions = {
  maxQueue: 60,
  batchSize: 6,
  perUserCooldownMs: 4_000,
  staleAfterMs: 60_000,
};

const MAX_TRACKED_USERS = 5_000;

function priorityOf(m: PendingMessage): number {
  const base = { system: 100, superchat: 50, gift: 20, danmaku: 0 }[m.kind];
  const passivePenalty = m.passive ? -5 : 0;
  return base + Math.min(m.valueCny, 100) + m.boost + passivePenalty;
}

/**
 * 弹幕调度：
 * - 同一观众冷却期内的普通弹幕直接丢弃，防刷屏
 * - 按优先级（系统通知 > 醒目留言 > 礼物 > 弹幕）+ 付费金额 + 话题分排序
 * - 批量取出，让 AI 一次挑重点回应，而不是逐条排队造成延迟
 */
export class MessageScheduler {
  private queue: PendingMessage[] = [];
  private readonly lastSeenByUser = new Map<string, number>();
  private readonly options: SchedulerOptions;
  private lastActivity = Date.now();

  constructor(options: Partial<SchedulerOptions> = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  get size(): number {
    return this.queue.length;
  }

  get lastActivityAt(): number {
    return this.lastActivity;
  }

  enqueueViewer(event: ViewerEvent, userName: string, note?: string, passive = false): boolean {
    const now = Date.now();
    if (event.kind === 'danmaku') {
      const last = this.lastSeenByUser.get(event.user.id) ?? 0;
      if (now - last < this.options.perUserCooldownMs) return false;
    }
    this.lastSeenByUser.delete(event.user.id);
    this.lastSeenByUser.set(event.user.id, now);
    if (this.lastSeenByUser.size > MAX_TRACKED_USERS) {
      const oldest = this.lastSeenByUser.keys().next().value;
      if (oldest !== undefined) this.lastSeenByUser.delete(oldest);
    }
    this.push({
      source: 'viewer',
      id: event.id,
      userName,
      kind: event.kind,
      text: event.text,
      valueCny: event.valueCny,
      at: event.at,
      note,
      boost: event.kind === 'gift' ? 0 : topicBoost(event.text),
      passive,
    });
    return true;
  }

  enqueueSystem(text: string): void {
    this.push({ source: 'system', id: `sys:${Date.now()}`, userName: '系统', kind: 'system', text, valueCny: 0, at: Date.now(), boost: 0 });
  }

  /** 是否已攒满一批（可在播报期间提前准备） */
  isFull(): boolean {
    return this.queue.length >= this.options.batchSize;
  }

  /** 最早一条消息已等待的时长，用于纯水弹幕降频 */
  oldestWaitMs(now = Date.now()): number {
    return this.queue.length ? now - Math.min(...this.queue.map((m) => m.at)) : 0;
  }

  /**
   * 有实质消息就立刻可取，不额外攒批：主播说话期间弹幕会自然堆积，
   * 空闲时再等只会白白增加首句延迟。
   */
  isBatchReady(options: BatchReadyOptions = {}): boolean {
    this.pruneStale();
    if (!this.queue.length) return false;

    if (this.queue.some((m) => !m.passive)) return true;

    // 队列里全是纯水/短情绪弹幕：降频合并或降级态下直接跳过
    if (options.allowPassiveOnly === false) return false;
    const minCount = options.passiveMinCount ?? 4;
    const passiveWindow = options.passiveWindowMs ?? 6_000;
    return this.queue.length >= minCount || this.oldestWaitMs() >= passiveWindow;
  }

  takeBatch(): PendingMessage[] {
    this.pruneStale();
    this.queue.sort((a, b) => priorityOf(b) - priorityOf(a) || a.at - b.at);
    return this.queue.splice(0, this.options.batchSize);
  }

  private pruneStale(now = Date.now()): void {
    const kept: PendingMessage[] = [];
    for (const m of this.queue) {
      if (m.kind === 'danmaku' && now - m.at >= this.options.staleAfterMs) {
        this.options.onDrop?.('stale', m, this.queue.length);
      } else {
        kept.push(m);
      }
    }
    this.queue = kept;
  }

  private push(message: PendingMessage): void {
    this.lastActivity = Date.now();
    this.queue.push(message);
    if (this.queue.length <= this.options.maxQueue) return;
    // 队列满时淘汰优先级最低、最旧的一条
    let victim = 0;
    for (let i = 1; i < this.queue.length; i++) {
      const a = this.queue[i]!;
      const b = this.queue[victim]!;
      if (priorityOf(a) < priorityOf(b) || (priorityOf(a) === priorityOf(b) && a.at < b.at)) victim = i;
    }
    const [dropped] = this.queue.splice(victim, 1);
    if (dropped) this.options.onDrop?.('queue_full', dropped, this.queue.length);
  }
}
