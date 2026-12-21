import { useEffect, useState } from 'react';
import type { SpeechCue } from './useStageConnection';

/** 台词展示时长结束后 cue 不会清空，这里自己计时判断是否还在说 */
export function useCueActive(cue: SpeechCue | null): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!cue) {
      setActive(false);
      return;
    }
    const remaining = cue.startedAt + cue.durationMs - Date.now();
    if (remaining <= 0) {
      setActive(false);
      return;
    }
    setActive(true);
    const timer = window.setTimeout(() => setActive(false), remaining);
    return () => window.clearTimeout(timer);
  }, [cue]);
  return active;
}
