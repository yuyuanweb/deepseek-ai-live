import type { AvatarAction } from '@bcdh/shared';

/** 立绘文件名，对应 web/public/avatar/*.webp，由 scripts/avatar 生成 */
export type AvatarPose =
  | 'idle'
  | 'explain'
  | 'point'
  | 'wave'
  | 'cheer'
  | 'heart'
  | 'thumbsUp'
  | 'shy'
  | 'surprised'
  | 'think'
  | 'eat'
  | 'sleep'
  | 'typing';

export type EffectKind = 'none' | 'hearts' | 'sparkles' | 'tears' | 'question' | 'exclaim' | 'music' | 'zzz' | 'rice' | 'confetti' | 'code';

export type MotionKind =
  | 'breathe'
  | 'nod'
  | 'explain'
  | 'point'
  | 'wave'
  | 'cheer'
  | 'heart'
  | 'thumbsUp'
  | 'shy'
  | 'surprised'
  | 'think'
  | 'munch'
  | 'type'
  | 'doze'
  | 'groove'
  | 'peek'
  | 'stretch'
  | 'spin'
  | 'proud'
  | 'fidget'
  | 'dance';

export interface ActionStyle {
  pose: AvatarPose;
  effect: EffectKind;
  motion: MotionKind;
}

export const IDLE_STYLE: ActionStyle = { pose: 'idle', effect: 'none', motion: 'breathe' };

export const ACTION_STYLES: Record<AvatarAction, ActionStyle> = {
  talk: { pose: 'idle', effect: 'none', motion: 'nod' },
  explain: { pose: 'explain', effect: 'sparkles', motion: 'explain' },
  point: { pose: 'point', effect: 'none', motion: 'point' },
  wave: { pose: 'wave', effect: 'music', motion: 'wave' },
  cheer: { pose: 'cheer', effect: 'confetti', motion: 'cheer' },
  heart: { pose: 'heart', effect: 'hearts', motion: 'heart' },
  thumbsUp: { pose: 'thumbsUp', effect: 'sparkles', motion: 'thumbsUp' },
  shy: { pose: 'shy', effect: 'tears', motion: 'shy' },
  surprised: { pose: 'surprised', effect: 'exclaim', motion: 'surprised' },
  think: { pose: 'think', effect: 'question', motion: 'think' },
  eat: { pose: 'eat', effect: 'rice', motion: 'munch' },
  typing: { pose: 'typing', effect: 'code', motion: 'type' },
  sleep: { pose: 'sleep', effect: 'zzz', motion: 'doze' },
  // 观众点「跳个舞」：欢呼立绘 + 整段编舞，头顶飘音符
  dance: { pose: 'cheer', effect: 'music', motion: 'dance' },
};

/** 有张嘴版本的立绘，说话时按音量切换 */
export const TALK_POSES: ReadonlySet<AvatarPose> = new Set(['idle', 'explain', 'point', 'wave', 'cheer', 'heart', 'thumbsUp', 'shy']);

/** 坐姿立绘画得比站姿大，统一缩小一点 */
export const POSE_SCALE: Partial<Record<AvatarPose, number>> = { eat: 0.88, sleep: 0.82, typing: 0.9 };

/** 指向画面左侧的动作不能镜像，否则会指向黑板反方向 */
export const NO_FLIP_POSES: ReadonlySet<AvatarPose> = new Set(['point']);

export function poseUrl(pose: AvatarPose, mouthOpen = false): string {
  return `/avatar/${pose}${mouthOpen ? '-talk' : ''}.webp`;
}

export function allPoseUrls(): string[] {
  const poses = new Set(Object.values(ACTION_STYLES).map((s) => s.pose));
  return [...poses].flatMap((pose) => (TALK_POSES.has(pose) ? [poseUrl(pose), poseUrl(pose, true)] : [poseUrl(pose)]));
}
