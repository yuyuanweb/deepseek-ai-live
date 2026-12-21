/**
 * 大肥鱼的动作表。动作写死在代码里，模型和弹幕只能选名字，改不出表外的动作。
 * 每个动作在页面上对应一张立绘、一个身体动效和一个头顶特效。
 */

/** 说话时可选的动作，这些立绘都有张嘴版本用于口型 */
export const SPEECH_ACTIONS = ['talk', 'explain', 'point', 'wave', 'cheer', 'heart', 'thumbsUp', 'shy', 'surprised'] as const;

/** 只用于即时反应和待机小动作 */
export const AMBIENT_ACTIONS = ['think', 'eat', 'typing', 'sleep', 'dance'] as const;

export const AVATAR_ACTIONS = [...SPEECH_ACTIONS, ...AMBIENT_ACTIONS] as const;

export type SpeechAction = (typeof SPEECH_ACTIONS)[number];
export type AvatarAction = (typeof AVATAR_ACTIONS)[number];

export function isSpeechAction(value: unknown): value is SpeechAction {
  return typeof value === 'string' && (SPEECH_ACTIONS as readonly string[]).includes(value);
}

/** 服务端维护的常驻状态；瞬时动作通过 reaction 事件下发 */
export type AvatarStatus = 'idle' | 'thinking' | 'talking';

/** 不经过大模型的即时反应，比如收到礼物立刻比心，用来遮住生成延迟 */
export interface AvatarReaction {
  id: string;
  action: AvatarAction;
  durationMs: number;
  /** 头顶小字，不走语音 */
  caption?: string;
}
