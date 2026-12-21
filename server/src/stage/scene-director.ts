import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ScenePeriod, SceneView } from '@bcdh/shared';
import type { LiveLog } from '../core/live-log';
import { toBeijing } from '../core/time';
import type { StageHub } from './stage-hub';

interface SceneDef {
  id: string;
  label: string;
  /** 这张图适合哪些时段 */
  periods: ScenePeriod[];
  outdoor?: boolean;
}

export type ScenePlace = 'indoor' | 'outdoor';

/** 和 scripts/scenes/generate.mjs 里的 id 一一对应，图片在 web/public/scenes/<id>.webp */
const SCENES: SceneDef[] = [
  { id: 'morning-study', label: '清晨洒满阳光的小书房', periods: ['morning'] },
  { id: 'day-desk', label: '白天靠窗的出租屋工作角', periods: ['morning', 'day'] },
  { id: 'day-cafe', label: '白天安静的街角咖啡馆', periods: ['day'] },
  { id: 'afternoon-living', label: '傍晚洒着夕阳的客厅', periods: ['day', 'evening'] },
  { id: 'evening-room', label: '入夜后开着台灯的房间', periods: ['evening'] },
  { id: 'night-bedroom', label: '深夜的小卧室，准备睡觉了', periods: ['night'] },
  { id: 'night-cozy', label: '挂着暖色串灯的温馨小屋', periods: ['evening', 'night'] },
  { id: 'latenight-moon', label: '凌晨只有月光的卧室', periods: ['night'] },
  // 室外
  { id: 'morning-park', label: '清晨湖边的小区公园', periods: ['morning'], outdoor: true },
  { id: 'day-rooftop', label: '阳光很好的楼顶天台', periods: ['day'], outdoor: true },
  { id: 'day-campus', label: '大学校园的林荫草坪', periods: ['morning', 'day'], outdoor: true },
  { id: 'evening-riverside', label: '傍晚看晚霞的江边步道', periods: ['evening'], outdoor: true },
  { id: 'night-market', label: '热热闹闹的街边夜市', periods: ['evening', 'night'], outdoor: true },
  { id: 'night-camping', label: '满天星星的郊外露营地', periods: ['night'], outdoor: true },
];

const PERIOD_LABEL: Record<ScenePeriod, string> = { morning: '早上', day: '白天', evening: '傍晚', night: '夜里' };
/** 观众手动指定时段后保持多久，之后回到跟随北京时间 */
const OVERRIDE_MS = 30 * 60_000;
const CHECK_MS = 30_000;

export function periodAt(at = new Date()): ScenePeriod {
  const h = toBeijing(at).getUTCHours();
  if (h >= 6 && h < 10) return 'morning';
  if (h >= 10 && h < 17) return 'day';
  if (h >= 17 && h < 22) return 'evening';
  return 'night';
}

/** 弹幕/AI 的换背景意图里有没有指定室内外 */
export function parsePlace(text: string): ScenePlace | null {
  if (/outdoor|户外|室外|外面|出去|公园|天台|校园|江边|河边|夜市|露营|星空/.test(text)) return 'outdoor';
  if (/indoor|室内|屋里|家里|回家|房间|卧室|书房|客厅/.test(text)) return 'indoor';
  return null;
}

export function parsePeriod(text: string): ScenePeriod | null {
  if (/早|清晨|上午/.test(text)) return 'morning';
  if (/白天|中午|下午|咖啡/.test(text)) return 'day';
  if (/傍晚|黄昏|晚霞|夕阳/.test(text)) return 'evening';
  if (/晚|夜|睡|卧室|月/.test(text)) return 'night';
  return null;
}

/**
 * 背景导演：跟随北京时间切换白天/傍晚/夜晚的实拍背景，每隔一段时间换个位置；
 * 弹幕或 AI 可以手动换，过一会儿自动回到跟随时间。图片缺失时自动跳过（自愈）。
 */
export class SceneDirector {
  private timer: NodeJS.Timeout | null = null;
  private lastSwitchAt = 0;
  private override: { period: ScenePeriod | null; until: number } | null = null;
  private readonly cursor = new Map<ScenePeriod, number>();

  constructor(
    private readonly hub: StageHub,
    private readonly liveLog: LiveLog,
    private readonly publicDirs: string[],
    private readonly rotateMs: number,
  ) {}

  start(): void {
    this.switchTo(this.pick(this.targetPeriod()), 'start');
    this.timer = setInterval(() => this.tick(), CHECK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** 给 AI 的一句话现场描述 */
  describe(): string {
    const scene = this.hub.snapshot.scene;
    const period = periodAt();
    return scene ? `现在是北京时间${PERIOD_LABEL[period]}，你在「${scene.label}」直播` : `现在是北京时间${PERIOD_LABEL[period]}`;
  }

  /** 换背景：指定时段则换到该时段，否则在当前时段内换一个位置；指定室内外时优先挑对应的 */
  change(period: ScenePeriod | null, reason: string, place: ScenePlace | null = null): SceneView | null {
    if (period) this.override = { period, until: Date.now() + OVERRIDE_MS };
    const next = this.pick(period ?? this.targetPeriod(), this.hub.snapshot.scene?.id, place);
    if (!next) return null;
    this.switchTo(next, reason);
    return this.hub.snapshot.scene;
  }

  private tick(): void {
    if (this.override && Date.now() > this.override.until) this.override = null;
    const target = this.targetPeriod();
    const current = this.hub.snapshot.scene;
    const available = this.available();
    // 自愈：当前背景图丢了、或者和时段对不上，立即换
    const broken = current && !available.some((s) => s.id === current.id);
    const wrongPeriod = current && !SCENES.find((s) => s.id === current.id)?.periods.includes(target);
    if (!current || broken || wrongPeriod) {
      const next = this.pick(target);
      if (next) this.switchTo(next, broken ? 'repair_missing' : 'period_change');
      else if (current && broken) this.hub.setScene(null);
      return;
    }
    if (Date.now() - this.lastSwitchAt >= this.rotateMs) {
      const next = this.pick(target, current.id);
      if (next && next.id !== current.id) this.switchTo(next, 'rotate');
      else this.lastSwitchAt = Date.now();
    }
  }

  private targetPeriod(): ScenePeriod {
    return this.override?.period ?? periodAt();
  }

  private available(): SceneDef[] {
    return SCENES.filter((s) => this.publicDirs.some((dir) => existsSync(resolve(dir, 'scenes', `${s.id}.webp`))));
  }

  private pick(period: ScenePeriod, excludeId?: string, place: ScenePlace | null = null): SceneDef | null {
    let available = this.available();
    if (place) {
      const wanted = available.filter((s) => !!s.outdoor === (place === 'outdoor'));
      if (wanted.length) available = wanted;
    }
    let pool = available.filter((s) => s.periods.includes(period));
    if (!pool.length) pool = available;
    if (!pool.length) return null;
    if (excludeId && pool.length > 1) {
      const currentIdx = pool.findIndex((s) => s.id === excludeId);
      if (currentIdx >= 0) {
        const nextIdx = (currentIdx + 1) % pool.length;
        this.cursor.set(period, nextIdx + 1);
        return pool[nextIdx]!;
      }
    }
    const i = (this.cursor.get(period) ?? 0) % pool.length;
    this.cursor.set(period, i + 1);
    return pool[i]!;
  }

  private switchTo(def: SceneDef | null, reason: string): void {
    if (!def) return;
    this.lastSwitchAt = Date.now();
    const period = this.targetPeriod();
    const scene: SceneView = { id: def.id, label: def.label, period, src: `/scenes/${def.id}.webp` };
    if (this.hub.snapshot.scene?.id === scene.id) return;
    this.hub.setScene(scene);
    this.liveLog.record('scene_change', { sceneId: def.id, period, reason });
  }
}
