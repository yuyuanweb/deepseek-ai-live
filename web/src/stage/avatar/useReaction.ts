import { useCallback, useEffect, useRef, useState } from 'react';
import type { AvatarReaction } from '@bcdh/shared';

/** 即时反应只保留最新一个，播完自动清掉 */
export function useReaction() {
  const [reaction, setReaction] = useState<AvatarReaction | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const push = useCallback((next: AvatarReaction) => {
    window.clearTimeout(timer.current);
    setReaction(next);
    timer.current = window.setTimeout(() => setReaction(null), next.durationMs);
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return { reaction, push };
}
