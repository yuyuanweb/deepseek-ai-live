import { useEffect, useState } from 'react';
import type { LevelReader } from '../state/useSpeechPlayer';

/** 滞回阈值：超过 OPEN 张嘴，低于 CLOSE 闭嘴，避免在阈值附近来回闪 */
const OPEN_LEVEL = 0.16;
const CLOSE_LEVEL = 0.08;
/** 两帧切换的最短间隔，太快看起来像抽搐 */
const MIN_HOLD_MS = 70;
/** 没有音频（TTS 关闭或失败）时按这个节奏模拟开合 */
const FAKE_PERIOD_MS = 180;

/** 说话时按音量决定嘴巴开合 */
export function useLipSync(speaking: boolean, readLevel: LevelReader): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!speaking) {
      setOpen(false);
      return;
    }
    let frame = 0;
    let current = false;
    let changedAt = 0;
    const loop = (now: number) => {
      const level = readLevel();
      const next =
        level === null
          ? Math.sin(now / FAKE_PERIOD_MS) + Math.sin(now / (FAKE_PERIOD_MS * 0.37)) > 0.4
          : current
            ? level > CLOSE_LEVEL
            : level > OPEN_LEVEL;
      if (next !== current && now - changedAt >= MIN_HOLD_MS) {
        current = next;
        changedAt = now;
        setOpen(next);
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [speaking, readLevel]);

  return open;
}
