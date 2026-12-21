import { randomUUID } from 'node:crypto';
import type { AvatarAction, AvatarStatus } from '@bcdh/shared';
import type { StageHub } from '../stage/stage-hub';

const DEFAULT_REACTION_MS = 3_000;
/** 普通反应的最小间隔，弹幕刷屏时形象不会抽搐 */
const MIN_GAP_MS = 2_500;

/** 形象控制：常驻状态（待机、思考、说话）+ 即时反应（比心、委屈、干饭等） */
export class AvatarController {
  private lastReactionAt = 0;

  constructor(private readonly hub: StageHub) {}

  setStatus(status: AvatarStatus): void {
    this.hub.setAvatarStatus(status);
  }

  react(action: AvatarAction, options: { caption?: string; durationMs?: number; priority?: boolean } = {}): boolean {
    const now = Date.now();
    if (!options.priority && now - this.lastReactionAt < MIN_GAP_MS) return false;
    this.lastReactionAt = now;
    this.hub.pushReaction({
      id: randomUUID(),
      action,
      durationMs: options.durationMs ?? DEFAULT_REACTION_MS,
      caption: options.caption?.slice(0, 16),
    });
    return true;
  }
}
