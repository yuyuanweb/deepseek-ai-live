import { useEffect, useRef, useState } from 'react';

const WALK_SPEED_PX_PER_S = 140;
const PAUSE_MIN_MS = 3_000;
const PAUSE_MAX_MS = 7_000;
/** 每次至少走这么远，否则看起来像原地抖一下 */
const MIN_STEP_PX = 160;
/** 一次最多走这么远，避免横穿整个画面走十几秒 */
const MAX_STEP_PX = 620;

export interface WanderBounds {
  /** 相对默认站位的水平偏移范围（画布像素） */
  min: number;
  max: number;
}

export interface WanderState {
  /** 相对默认站位的水平偏移 */
  x: number;
  facing: 'left' | 'right';
  walking: boolean;
  durationMs: number;
}

const between = (min: number, max: number) => min + Math.random() * (max - min);
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** 在活动范围内挑下一个落脚点：离当前位置有一定距离，又不会一口气走太远 */
function pickTarget(from: number, { min, max }: WanderBounds): number {
  for (let i = 0; i < 6; i++) {
    const target = between(min, max);
    const dist = Math.abs(target - from);
    if (dist >= MIN_STEP_PX && dist <= MAX_STEP_PX) return target;
  }
  const dir = from - min > max - from ? -1 : 1;
  return clamp(from + dir * between(MIN_STEP_PX, MAX_STEP_PX), min, max);
}

/**
 * 待机时在活动范围内四处溜达。
 * - 不待机时不再起步，正在走的这一步走完就停，站定后转回正面。
 * - 活动范围变了（比如黑板上出了内容）而她站在范围外，不管在不在待机都马上走回来，不挡黑板。
 */
export function useWander(roaming: boolean, bounds: WanderBounds): WanderState {
  const [state, setState] = useState<WanderState>({ x: 0, facing: 'right', walking: false, durationMs: 0 });
  const xRef = useRef(0);
  const arriveTimer = useRef<number | undefined>(undefined);
  const pauseTimer = useRef<number | undefined>(undefined);
  const roamingRef = useRef(roaming);
  roamingRef.current = roaming;
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;
  const { min, max } = bounds;

  const walkTo = useRef((target: number, onArrive: () => void) => {
    window.clearTimeout(arriveTimer.current);
    const from = xRef.current;
    const durationMs = (Math.abs(target - from) / WALK_SPEED_PX_PER_S) * 1000;
    setState({ x: target, facing: target > from ? 'right' : 'left', walking: true, durationMs });
    xRef.current = target;
    arriveTimer.current = window.setTimeout(() => {
      arriveTimer.current = undefined;
      setState((s) => ({ ...s, walking: false, facing: roamingRef.current ? s.facing : 'right' }));
      onArrive();
    }, durationMs);
  }).current;

  useEffect(
    () => () => {
      window.clearTimeout(arriveTimer.current);
      window.clearTimeout(pauseTimer.current);
    },
    [],
  );

  /**
   * 下一次可以出发的时间点。直播里状态切得很勤（说一句、停一下、思考、待机小动作），
   * 如果每次被打断都重新计时，就永远凑不满一次停顿，她会一直站着。
   * 所以只记「什么时候该走」，被打断不清零，恢复可走时到点就走。
   */
  const nextWalkAt = useRef(Date.now() + between(PAUSE_MIN_MS, PAUSE_MAX_MS));

  useEffect(() => {
    const arrived = () => {
      nextWalkAt.current = Date.now() + between(PAUSE_MIN_MS, PAUSE_MAX_MS);
      if (roamingRef.current) schedule();
    };
    const schedule = () => {
      window.clearTimeout(pauseTimer.current);
      pauseTimer.current = window.setTimeout(
        () => {
          if (roamingRef.current && !arriveTimer.current) walkTo(pickTarget(xRef.current, boundsRef.current), arrived);
        },
        Math.max(0, nextWalkAt.current - Date.now()),
      );
    };

    // 站在范围外：立刻走回最近的边界（包括正在说话、正在走的时候）
    const inside = clamp(xRef.current, min, max);
    if (inside !== xRef.current) {
      walkTo(inside, arrived);
      return () => window.clearTimeout(pauseTimer.current);
    }

    if (!roaming) {
      if (!arriveTimer.current) setState((s) => ({ ...s, facing: 'right' }));
      return;
    }
    if (!arriveTimer.current) schedule();
    return () => window.clearTimeout(pauseTimer.current);
  }, [roaming, min, max, walkTo]);

  return state;
}
