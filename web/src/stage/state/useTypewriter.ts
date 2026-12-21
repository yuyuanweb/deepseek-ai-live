import { useEffect, useState } from 'react';

/** 在 durationMs 内逐字显示文本，让字幕节奏贴近语音 */
export function useTypewriter(text: string, durationMs: number): string {
  const [count, setCount] = useState(0);

  useEffect(() => {
    setCount(0);
    if (!text) return;
    const chars = Array.from(text).length;
    const interval = Math.max(30, Math.min(120, (durationMs * 0.85) / chars));
    const timer = window.setInterval(() => {
      setCount((c) => {
        if (c + 1 >= chars) window.clearInterval(timer);
        return c + 1;
      });
    }, interval);
    return () => window.clearInterval(timer);
  }, [text, durationMs]);

  return Array.from(text).slice(0, count).join('');
}
