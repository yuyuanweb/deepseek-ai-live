import type { SettingsBody, StageMode } from '@bcdh/shared';
import type { Alerter } from '../budget/alerter';
import type { BudgetGuard } from '../budget/budget-guard';
import type { LiveLog } from '../core/live-log';
import type { SettingsStore } from '../core/settings-store';
import type { StageHub } from '../stage/stage-hub';

const LEVEL_ALERTS = {
  normal: '预算恢复正常',
  degraded: '今日花费已达降级线：已切换备用模型、停止主动闲聊，普通闲聊降级为纯字幕',
  halted: '今日预算已用完：AI 进入休息状态',
} as const;

/** 直播运行模式：由「管理员暂停」和「预算等级」共同决定 */
export class LiveControl {
  private paused = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly hub: StageHub,
    private readonly budget: BudgetGuard,
    private readonly settings: SettingsStore,
    alerter: Alerter,
    liveLog: LiveLog,
  ) {
    budget.on('level', (next, prev) => {
      liveLog.record('budget_level', { next, prev, status: budget.status() });
      void alerter.send(`${LEVEL_ALERTS[next]}（${budget.status().spentCny} / ${budget.status().limitCny} 元）`);
      this.sync();
    });
    this.hub.setSoundEnabled(settings.soundEnabled);
    this.sync();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get mode(): StageMode {
    return this.hub.mode;
  }

  /** 是否允许 AI 说话 */
  get canRun(): boolean {
    return this.hub.mode !== 'resting';
  }

  /** 是否允许非必要开销（闲聊、接任务） */
  get canSpendFreely(): boolean {
    return this.hub.mode === 'live';
  }

  get idleTalk(): boolean {
    return this.settings.idleTalk;
  }

  /** 无人弹幕时是否允许付费主动找话题 */
  get canIdleTalk(): boolean {
    return this.canSpendFreely && this.settings.idleTalk;
  }

  /**
   * 无人时是否允许播放 0-LLM 成本循环小课堂：
   * 只要未暂停、未耗尽停机且未关闭闲聊开关即可运行（预算降级态也会自动复用本地音频缓存，不产生额外开销）。
   */
  get canStandbyTalk(): boolean {
    return this.canRun && this.settings.idleTalk;
  }

  get soundEnabled(): boolean {
    return this.settings.soundEnabled;
  }

  /** 商品已在直播间购物车里，可以引导观众去看 */
  get shopCart(): boolean {
    return this.settings.shopCart;
  }

  setSettings(patch: SettingsBody): void {
    this.settings.update(patch);
    this.hub.setSoundEnabled(this.settings.soundEnabled);
    this.notify();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.sync();
  }

  private sync(): void {
    const level = this.budget.level;
    const mode: StageMode = this.paused || level === 'halted' ? 'resting' : level === 'degraded' ? 'degraded' : 'live';
    this.hub.setMode(mode);
    this.notify();
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}
