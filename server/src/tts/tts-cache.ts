import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AudioClip } from '@bcdh/shared';
import type { Logger } from '../core/logger';

interface CacheMeta {
  mime: string;
  durationMs: number;
}

/**
 * TTS 本地磁盘缓存：
 * - 按 (provider+音色+语速, 文本) 做 SHA-256 索引，换音色不串音
 * - 命中时 0 费用、0 网络延迟，显著降低高频话术与冷场小课堂成本
 * - 超过容量上限时按最近访问时间（mtime）自动 LRU 清理
 */
export class TtsDiskCache {
  private readonly dir: string;
  private ready: Promise<void> | null = null;
  private writesSincePrune = 0;
  private pruning = false;

  constructor(
    dataDir: string,
    private readonly maxBytes: number,
    private readonly logger: Logger,
  ) {
    this.dir = join(dataDir, 'tts-cache');
  }

  get enabled(): boolean {
    return this.maxBytes > 0;
  }

  async get(namespace: string, text: string): Promise<AudioClip | null> {
    if (!this.enabled) return null;
    const key = hashKey(namespace, text);
    const metaPath = join(this.dir, `${key}.json`);
    const binPath = join(this.dir, `${key}.bin`);
    try {
      const [metaRaw, audioBuf] = await Promise.all([readFile(metaPath, 'utf8'), readFile(binPath)]);
      const meta = JSON.parse(metaRaw) as Partial<CacheMeta>;
      if (typeof meta.mime !== 'string' || typeof meta.durationMs !== 'number' || !audioBuf.length) return null;
      const now = new Date();
      void utimes(binPath, now, now).catch(() => {});
      return { mime: meta.mime, base64: audioBuf.toString('base64'), durationMs: meta.durationMs };
    } catch {
      return null;
    }
  }

  async set(namespace: string, text: string, clip: AudioClip): Promise<void> {
    if (!this.enabled || !clip.base64) return;
    const audioBuf = Buffer.from(clip.base64, 'base64');
    if (!audioBuf.length || audioBuf.length > this.maxBytes) return;

    try {
      await this.ensureDir();
      const key = hashKey(namespace, text);
      const binTmp = join(this.dir, `${key}.bin.tmp`);
      const metaTmp = join(this.dir, `${key}.json.tmp`);
      const binPath = join(this.dir, `${key}.bin`);
      const metaPath = join(this.dir, `${key}.json`);
      const meta: CacheMeta = { mime: clip.mime, durationMs: clip.durationMs };

      await Promise.all([writeFile(binTmp, audioBuf), writeFile(metaTmp, JSON.stringify(meta))]);
      await Promise.all([rename(binTmp, binPath), rename(metaTmp, metaPath)]);

      this.writesSincePrune += 1;
      if (this.writesSincePrune >= 20) {
        this.writesSincePrune = 0;
        void this.prune();
      }
    } catch (err) {
      this.logger.warn({ err }, 'TTS 缓存写入失败');
    }
  }

  private ensureDir(): Promise<void> {
    if (!this.ready) this.ready = mkdir(this.dir, { recursive: true }).then(() => undefined);
    return this.ready;
  }

  private async prune(): Promise<void> {
    if (this.pruning) return;
    this.pruning = true;
    try {
      const files = await readdir(this.dir);
      const entries: { key: string; size: number; mtimeMs: number }[] = [];
      let total = 0;

      for (const file of files) {
        if (!file.endsWith('.bin')) continue;
        const full = join(this.dir, file);
        try {
          const info = await stat(full);
          total += info.size;
          entries.push({ key: file.slice(0, -4), size: info.size, mtimeMs: info.mtimeMs });
        } catch {
          // 并发删除时忽略
        }
      }

      if (total <= this.maxBytes) return;
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const target = Math.floor(this.maxBytes * 0.85);
      for (const item of entries) {
        if (total <= target) break;
        await Promise.allSettled([unlink(join(this.dir, `${item.key}.bin`)), unlink(join(this.dir, `${item.key}.json`))]);
        total -= item.size;
      }
    } catch (err) {
      this.logger.warn({ err }, 'TTS 缓存清理失败');
    } finally {
      this.pruning = false;
    }
  }
}

function hashKey(namespace: string, text: string): string {
  return createHash('sha256').update(`${namespace}\n${text}`).digest('hex').slice(0, 32);
}
