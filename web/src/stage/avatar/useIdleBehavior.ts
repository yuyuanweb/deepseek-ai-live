import { useEffect, useState } from 'react';
import type { AvatarAction } from '@bcdh/shared';
import type { EffectKind, MotionKind } from './pose-config';

interface IdleAct {
  id: string;
  action: AvatarAction;
  /** 覆盖该动作默认的身体动效，让同一套立绘也能演出更多动作 */
  motion?: MotionKind;
  /** 覆盖头顶特效 */
  effect?: EffectKind;
  weight: number;
  caption?: string[];
}

/** 没人说话时的丰富小动作：干饭、敲代码、听歌摇摆、伸懒腰、探头张望、转圈、比心…… */
const IDLE_ACTS: IdleAct[] = [
  { id: 'eat', action: 'eat', weight: 3, caption: ['偷吃一口', '白米饭真香', '嘘，别告诉鱼皮'] },
  { id: 'typing', action: 'typing', weight: 3, caption: ['写点代码', 'Vibe 一下', '修个 Bug'] },
  { id: 'think', action: 'think', weight: 2, caption: ['今天讲点啥呢', '嗯……', '在想一个好例子'] },
  { id: 'groove', action: 'talk', motion: 'groove', effect: 'music', weight: 2.5, caption: ['哼个小曲～', '摸鱼时间♪', '跟着节奏摇起来'] },
  { id: 'peek', action: 'talk', motion: 'peek', effect: 'question', weight: 2, caption: ['大家在看啥呢？', '悄悄观察弹幕', '有人来提问吗～'] },
  { id: 'stretch', action: 'cheer', motion: 'stretch', effect: 'sparkles', weight: 2, caption: ['伸个懒腰～', '活动一下筋骨', '写代码久了要放松'] },
  { id: 'wave', action: 'wave', weight: 1.5, caption: ['有人吗～', '快来提问！', '哈喽新来的朋友'] },
  { id: 'spin', action: 'cheer', motion: 'spin', effect: 'confetti', weight: 1.5, caption: ['转个圈圈～', '好开心呀！'] },
  { id: 'proud', action: 'thumbsUp', motion: 'proud', effect: 'sparkles', weight: 1.5, caption: ['代码一次过！', '不愧是我～'] },
  { id: 'fidget', action: 'shy', motion: 'fidget', effect: 'none', weight: 1.2, caption: ['我才没有摸鱼……', '别盯着我看啦'] },
  { id: 'heart', action: 'heart', weight: 1.2, caption: ['谢谢大家陪伴～', '给你们比个心'] },
];

const REST_MIN_MS = 4_500;
const REST_MAX_MS = 9_000;
const ACT_MIN_MS = 3_600;
const ACT_MAX_MS = 6_200;

const between = (min: number, max: number) => min + Math.random() * (max - min);

function pickAct(previous: string | undefined): IdleAct {
  const pool = IDLE_ACTS.filter((a) => a.id !== previous);
  let roll = Math.random() * pool.reduce((sum, a) => sum + a.weight, 0);
  for (const act of pool) {
    roll -= act.weight;
    if (roll <= 0) return act;
  }
  return pool[0]!;
}

export interface IdleMoment {
  action: AvatarAction;
  motion?: MotionKind;
  effect?: EffectKind;
  caption?: string;
}

/** 待机时随机间隔做一个小动作，做完回到站立；不待机时立刻停 */
export function useIdleBehavior(enabled: boolean): IdleMoment | null {
  const [moment, setMoment] = useState<IdleMoment | null>(null);

  useEffect(() => {
    if (!enabled) {
      setMoment(null);
      return;
    }
    let timer: number;
    let last: string | undefined;
    const rest = () => {
      setMoment(null);
      timer = window.setTimeout(act, between(REST_MIN_MS, REST_MAX_MS));
    };
    const act = () => {
      const next = pickAct(last);
      last = next.id;
      const caption = next.caption && Math.random() < 0.65 ? next.caption[Math.floor(Math.random() * next.caption.length)] : undefined;
      setMoment({ action: next.action, motion: next.motion, effect: next.effect, caption });
      timer = window.setTimeout(rest, between(ACT_MIN_MS, ACT_MAX_MS));
    };
    timer = window.setTimeout(act, between(1_800, 3_500));
    return () => window.clearTimeout(timer);
  }, [enabled]);

  return moment;
}
