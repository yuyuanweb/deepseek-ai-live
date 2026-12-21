import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from '../core/logger';
import type { ViewerEvent } from '../danmaku/types';

interface ViewerProfile {
  name: string;
  messageCount: number;
  giftCny: number;
  firstSeen: number;
  lastSeen: number;
}

const MAX_VIEWERS = 5_000;
const SAVE_DELAY_MS = 10_000;

/** 记住常来的观众，让 AI 能认出「老朋友」，按最近活跃做 LRU 淘汰；落盘保存，重启和部署后不丢 */
export class ViewerMemory {
  private viewers = new Map<string, ViewerProfile>();
  private readonly file: string;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly logger: Logger,
  ) {
    this.file = join(dataDir, 'viewers.json');
    this.load();
  }

  touch(event: ViewerEvent, displayName: string): ViewerProfile {
    const profile = this.count(event.user.id, displayName, event.kind, event.valueCny, event.at);
    this.saveTimer ??= setTimeout(() => this.flush(), SAVE_DELAY_MS).unref();
    return profile;
  }

  /** 给模型看的一句话观众画像 */
  describe(userId: string): string {
    const p = this.viewers.get(userId);
    if (!p) return '新观众';
    const tags = [p.messageCount <= 1 ? '第一次发言' : `第${p.messageCount}次发言`];
    if (p.giftCny > 0) tags.push('送过礼物');
    return tags.join('·');
  }

  /** 先写临时文件再改名，避免写到一半断电留下坏文件 */
  flush(): void {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      mkdirSync(this.dataDir, { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify([...this.viewers]));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      this.logger.warn({ err }, '保存观众记忆失败');
    }
  }

  private count(id: string, name: string, kind: string, valueCny: number, at: number): ViewerProfile {
    const profile: ViewerProfile = this.viewers.get(id) ?? { name, messageCount: 0, giftCny: 0, firstSeen: at, lastSeen: at };
    profile.name = name;
    profile.lastSeen = at;
    profile.giftCny += valueCny;
    if (kind !== 'gift') profile.messageCount += 1;

    this.viewers.delete(id);
    this.viewers.set(id, profile);
    if (this.viewers.size > MAX_VIEWERS) {
      const oldest = this.viewers.keys().next().value;
      if (oldest !== undefined) this.viewers.delete(oldest);
    }
    return profile;
  }

  private load(): void {
    try {
      this.viewers = new Map(JSON.parse(readFileSync(this.file, 'utf8')) as [string, ViewerProfile][]);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.logger.warn({ err }, '观众记忆文件损坏，改从日志恢复');
    }
    this.rebuildFromLogs();
  }

  /** 还没有存档时（首次升级、文件丢失），用保留的弹幕日志数出每位观众的发言次数 */
  private rebuildFromLogs(): void {
    const logsDir = join(this.dataDir, 'logs');
    let days: string[] = [];
    try {
      days = readdirSync(logsDir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    } catch {
      return; // 全新部署，没有日志
    }
    for (const day of days) {
      let text = '';
      try {
        text = readFileSync(join(logsDir, day, 'events.jsonl'), 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        if (!line.includes('"event":"danmaku_in"')) continue;
        try {
          const e = JSON.parse(line) as { at: string; userId?: string; userName: string; kind: string; valueCny?: number };
          if (e.userId) this.count(e.userId, e.userName, e.kind, e.valueCny ?? 0, Date.parse(e.at));
        } catch {
          // 进程被杀时可能留下半行，跳过
        }
      }
    }
    if (!this.viewers.size) return;
    this.logger.info({ viewers: this.viewers.size }, '已从历史日志恢复观众记忆');
    this.saveTimer = setTimeout(() => this.flush(), SAVE_DELAY_MS).unref();
  }
}
