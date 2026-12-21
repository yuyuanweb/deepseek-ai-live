import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { SettingsBody } from '@bcdh/shared';

const FileSchema = z.object({
  idleTalk: z.boolean(),
  soundEnabled: z.boolean().default(true),
  shopCart: z.boolean().default(false),
});

export type LiveSettings = z.infer<typeof FileSchema>;

/** 运行时设置：后台可改，写入 data/settings.json，重启后仍生效 */
export class SettingsStore {
  private readonly file: string;
  private settings: LiveSettings;

  constructor(dataDir: string, defaults: LiveSettings) {
    this.file = join(dataDir, 'settings.json');
    mkdirSync(dataDir, { recursive: true });
    this.settings = this.load(defaults);
  }

  get idleTalk(): boolean {
    return this.settings.idleTalk;
  }

  get soundEnabled(): boolean {
    return this.settings.soundEnabled;
  }

  get shopCart(): boolean {
    return this.settings.shopCart;
  }

  update(patch: SettingsBody): void {
    const next = {
      idleTalk: patch.idleTalk ?? this.idleTalk,
      soundEnabled: patch.soundEnabled ?? this.soundEnabled,
      shopCart: patch.shopCart ?? this.shopCart,
    };
    if (next.idleTalk === this.idleTalk && next.soundEnabled === this.soundEnabled && next.shopCart === this.shopCart) return;
    writeFileSync(this.file, JSON.stringify(next, null, 2));
    this.settings = next;
  }

  private load(defaults: LiveSettings): LiveSettings {
    try {
      return { ...defaults, ...FileSchema.parse(JSON.parse(readFileSync(this.file, 'utf8'))) };
    } catch {
      return { ...defaults };
    }
  }
}
