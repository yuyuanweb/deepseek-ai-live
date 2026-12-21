import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beijingDate } from '../core/time';

interface DailyUsage {
  date: string;
  /** 分类 → 花费（元），如 llm:deepseek-flash、tts:minimax */
  items: Record<string, number>;
}

/** 当日花费的持久化存储，服务重启后不会清零 */
export class UsageStore {
  private readonly file: string;
  private usage: DailyUsage;
  private dirty = false;
  private readonly timer: NodeJS.Timeout;

  constructor(dataDir: string) {
    this.file = join(dataDir, 'budget.json');
    mkdirSync(dirname(this.file), { recursive: true });
    this.usage = this.load();
    this.timer = setInterval(() => this.flush(), 5_000);
    this.timer.unref();
  }

  add(category: string, cny: number): void {
    this.rollover();
    this.usage.items[category] = (this.usage.items[category] ?? 0) + cny;
    this.dirty = true;
  }

  snapshot(): DailyUsage {
    this.rollover();
    return { date: this.usage.date, items: { ...this.usage.items } };
  }

  total(): number {
    return Object.values(this.snapshot().items).reduce((sum, v) => sum + v, 0);
  }

  flush(): void {
    if (!this.dirty) return;
    writeFileSync(this.file, JSON.stringify(this.usage, null, 2));
    this.dirty = false;
  }

  close(): void {
    clearInterval(this.timer);
    this.flush();
  }

  private rollover(): void {
    const today = beijingDate();
    if (this.usage.date === today) return;
    this.usage = { date: today, items: {} };
    this.dirty = true;
  }

  private load(): DailyUsage {
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8')) as DailyUsage;
      if (data.date === beijingDate()) return data;
    } catch {
      // 文件不存在或损坏时从零开始
    }
    return { date: beijingDate(), items: {} };
  }
}
