import { useEffect, useState } from 'react';
import type { SceneView } from '@bcdh/shared';

interface Layer {
  key: string;
  src: string | null;
  period: SceneView['period'];
}

/** 实拍背景：新图加载好之后再交叉淡入，不会闪白；图片坏了退回渐变底色 */
export function SceneBackdrop({ scene }: { scene: SceneView | null }) {
  const [layers, setLayers] = useState<Layer[]>([]);

  useEffect(() => {
    const period = scene?.period ?? 'day';
    if (!scene) {
      setLayers([{ key: 'fallback', src: null, period }]);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setLayers((prev) => [...prev.slice(-1), { key: `${scene.id}-${Date.now()}`, src: scene.src, period }]);
    };
    img.onerror = () => !cancelled && setLayers([{ key: 'fallback', src: null, period }]);
    img.src = scene.src;
    return () => {
      cancelled = true;
    };
  }, [scene]);

  return (
    <div className="backdrop" aria-hidden>
      {layers.map((l, i) => (
        <div
          key={l.key}
          className={`backdrop__layer backdrop__layer--${l.period} ${i === layers.length - 1 ? 'is-front' : ''}`}
          style={l.src ? { backgroundImage: `url(${l.src})` } : undefined}
        />
      ))}
      <div className={`backdrop__tint backdrop__tint--${scene?.period ?? 'day'}`} />
    </div>
  );
}
