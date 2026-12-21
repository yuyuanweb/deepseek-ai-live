import type { AvatarAction, AvatarReaction, AvatarStatus } from '@bcdh/shared';
import type { EffectKind, MotionKind } from './pose-config';
import { useIdleBehavior } from './useIdleBehavior';

/** 这些说话动作是站着聊天，可以边走边说；指黑板、比心这类有明确手势的动作要站定做 */
const WALKABLE_SPEECH = new Set<AvatarAction>(['talk', 'explain']);

interface DirectorInput {
  status: AvatarStatus;
  resting: boolean;
  /** 正在播的台词动作，没在说话时为 null */
  speechAction: AvatarAction | null;
  reaction: AvatarReaction | null;
}

export interface AvatarDirection {
  /** null 表示普通站立待机 */
  action: AvatarAction | null;
  /** 可选：覆盖动作默认动效 */
  motion?: MotionKind;
  /** 可选：覆盖动作默认头顶特效 */
  effect?: EffectKind;
  caption?: string;
  /** 可以四处走动（待机、普通聊天时） */
  roaming: boolean;
}

/**
 * 决定大肥鱼此刻做什么，优先级从高到低：
 * 休息 > 即时反应（礼物、点名） > 说话动作 > 思考 > 待机小动作 > 站立
 */
export function useAvatarDirector({ status, resting, speechAction, reaction }: DirectorInput): AvatarDirection {
  const idle = !resting && !reaction && !speechAction && status === 'idle';
  const idleMoment = useIdleBehavior(idle);

  if (resting) return { action: 'sleep', roaming: false };
  // 不出无声的头顶小字：她「说」的每句话都要有声音，动作本身负责表情
  if (reaction) return { action: reaction.action, roaming: false };
  if (speechAction) return { action: speechAction, roaming: WALKABLE_SPEECH.has(speechAction) };
  if (status === 'thinking') return { action: 'think', roaming: false };
  if (idleMoment) {
    return {
      action: idleMoment.action,
      motion: idleMoment.motion,
      effect: idleMoment.effect,
      roaming: false,
    };
  }
  return { action: null, roaming: true };
}
