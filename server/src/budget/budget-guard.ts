import { EventEmitter } from 'node:events';
import type { BudgetLevel, BudgetStatus } from '@bcdh/shared';
import type { UsageStore } from './usage-store';

export class BudgetExceededError extends Error {
  constructor() {
    super('今日预算已用完');
  }
}

interface BudgetGuardEvents {
  level: [next: BudgetLevel, prev: BudgetLevel];
}

/**
 * 每日预算熔断：
 * - normal：正常运行
 * - degraded：达到降级比例，切换备用模型、停止闲聊和接任务
 * - halted：预算用完，拒绝一切付费调用
 */
export class BudgetGuard extends EventEmitter<BudgetGuardEvents> {
  private current: BudgetLevel;
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly store: UsageStore,
    private readonly dailyLimitCny: number,
    private readonly degradeRatio: number,
  ) {
    super();
    this.current = this.compute();
    // 跨天后自动恢复
    this.timer = setInterval(() => this.refresh(), 60_000);
    this.timer.unref();
  }

  get level(): BudgetLevel {
    return this.current;
  }

  record(category: string, cny: number): void {
    if (cny <= 0) return;
    this.store.add(category, cny);
    this.refresh();
  }

  assertCanSpend(): void {
    if (this.current === 'halted') throw new BudgetExceededError();
  }

  status(): BudgetStatus {
    const { date, items } = this.store.snapshot();
    return {
      date,
      spentCny: round(this.store.total()),
      limitCny: this.dailyLimitCny,
      level: this.current,
      breakdown: Object.fromEntries(Object.entries(items).map(([k, v]) => [k, round(v)])),
    };
  }

  close(): void {
    clearInterval(this.timer);
  }

  private refresh(): void {
    const next = this.compute();
    if (next === this.current) return;
    const prev = this.current;
    this.current = next;
    this.emit('level', next, prev);
  }

  private compute(): BudgetLevel {
    const ratio = this.store.total() / this.dailyLimitCny;
    if (ratio >= 1) return 'halted';
    if (ratio >= this.degradeRatio) return 'degraded';
    return 'normal';
  }
}

const round = (v: number) => Math.round(v * 10_000) / 10_000;
