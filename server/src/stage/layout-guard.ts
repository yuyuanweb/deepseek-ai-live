import type { LiveLog } from '../core/live-log';
import { SlidingWindowLimiter } from '../core/rate-limiter';
import type { StageHub } from './stage-hub';

const CHECK_MS = 10_000;
/** 右侧附卡被打开后多久自动收起 */
const SIDE_RESET_MS = 2 * 60_000;
const SPOTLIGHT_RESET_MS = 60_000;
/** 代码作品展示多久后收起；有观众的新板书等着显示时，至少展示 1 分钟再让位。写代码卡住多久算失败 */
const CODE_DONE_MS = 3 * 60_000;
const CODE_YIELD_MS = 60_000;
const CODE_STUCK_MS = 3 * 60_000;
/** 黑板内容放太久就擦掉，避免一直挂着旧问题 */
const BOARD_STALE_MS = 15 * 60_000;
/** 「说话中」状态卡住多久强制回待机 */
const TALKING_STUCK_MS = 45_000;

/**
 * 画面自愈巡检：观众和 AI 可以随意改画面（切面板、换推荐、贴图、写代码），
 * 这里定期把「临时改动」按时复原，把卡住的状态拉回正常，画面报错时重发快照。
 */
export class LayoutGuard {
  private timer: NodeJS.Timeout | null = null;
  private readonly since = new Map<string, { value: string; at: number }>();
  private readonly resyncLimiter = new SlidingWindowLimiter(6, 60_000);

  constructor(
    private readonly hub: StageHub,
    private readonly liveLog: LiveLog,
    private readonly isSpeaking: () => boolean,
  ) {
    hub.onRenderError = (component) => this.onRenderError(component);
  }

  start(): void {
    this.timer = setInterval(() => this.check(), CHECK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** 记录某个值从什么时候开始保持不变 */
  private age(key: string, value: string): number {
    const now = Date.now();
    const prev = this.since.get(key);
    if (!prev || prev.value !== value) {
      this.since.set(key, { value, at: now });
      return 0;
    }
    return now - prev.at;
  }

  private repair(what: string, detail: Record<string, unknown>, fix: () => void): void {
    fix();
    this.since.delete(what);
    this.liveLog.record('layout_repair', { what, ...detail });
  }

  check(): void {
    const s = this.hub.snapshot;
    const { layout } = s;

    if (layout.side !== 'none' && this.age('side', layout.side) > SIDE_RESET_MS) {
      this.repair('side', { from: layout.side }, () => this.hub.setLayout({ side: 'none' }));
    }
    if (layout.spotlightId && this.age('spotlight', layout.spotlightId) > SPOTLIGHT_RESET_MS) {
      this.repair('spotlight', { from: layout.spotlightId }, () => this.hub.setLayout({ spotlightId: null }));
    }

    if (s.code) {
      const key = `${s.code.id}:${s.code.phase}`;
      const age = this.age('code', key);
      // 临时盖在作品上的产品卡片不算「新板书等着显示」，否则作品会被提前收起，卡片撤掉后就露不回来了
      const doneLimit = s.board && s.board.at > s.code.at && !s.board.overWork ? CODE_YIELD_MS : CODE_DONE_MS;
      const limit = s.code.phase === 'writing' ? CODE_STUCK_MS : s.code.phase === 'failed' ? 20_000 : doneLimit;
      if (age > limit) this.repair('code', { phase: s.code.phase }, () => this.hub.setCode(null));
    }

    if (s.board && this.age('board', s.board.id) > BOARD_STALE_MS) {
      this.repair('board', { title: s.board.title }, () => this.hub.setBoard(null));
    }

    if (s.avatar === 'talking' && !this.isSpeaking() && this.age('avatar', 'talking') > TALKING_STUCK_MS) {
      this.repair('avatar', { from: 'talking' }, () => this.hub.setAvatarStatus('idle'));
    } else if (s.avatar !== 'talking') {
      this.since.delete('avatar');
    }
  }

  private onRenderError(component: string): void {
    if (!this.resyncLimiter.tryAcquire()) return;
    this.liveLog.record('layout_repair', { what: 'render_error', component });
    this.hub.resync();
  }
}
