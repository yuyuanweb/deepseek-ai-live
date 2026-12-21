import { useEffect, useRef, useState } from 'react';
import type { HostStats, StageMode } from '@bcdh/shared';

/** token 数字滚动增长，看得到她在「花脑子」 */
function useCountUp(target: number): number {
  const [value, setValue] = useState(target);
  const fromRef = useRef(target);
  useEffect(() => {
    const from = fromRef.current;
    if (from === target) return;
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 900);
      const v = Math.round(from + (target - from) * (1 - (1 - t) ** 3));
      setValue(v);
      fromRef.current = v;
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return value;
}

/**
 * 弹幕玩法：只写发什么，不写小字说明（12-08 反馈）。3×3 九宫格，
 * 每一项都是观众照着发就能触发的原话（「喂饭」而不是「喂饭互动」）
 */
const PLAYS = ['提问', '写代码', '学 AI', '学编程', '喂饭', '跳个舞', '摸摸头', '换背景', '我要加群'];

/** 平时不显示状态，只在不正常时提示一下 */
const MODE_HINT: Partial<Record<StageMode, string>> = { degraded: '省电模式', resting: '吃饭去了' };

/** 右上角信息卡：今天消耗了多少 token（她在「花脑子」）+ 怎么用弹幕跟她玩 */
export function HostStatus({ stats, mode, connected }: { stats: HostStats; mode: StageMode; connected: boolean; aiName: string }) {
  const tokens = useCountUp(stats.tokensToday);
  const hint = connected ? MODE_HINT[mode] : '重连中';
  return (
    <section className="host">
      <div className="host__head">
        <span>今日消耗 Token</span>
        <span className="host__tags">
          {hint && <span className="host__hint">{hint}</span>}
          <span className="host__ai">AI 生成的虚拟主播</span>
        </span>
      </div>
      <b className="host__tokens">{tokens.toLocaleString('en-US')}</b>
      <div className="host__divider">发弹幕和我互动</div>
      <ul className="host__plays">
        {PLAYS.map((say) => (
          <li key={say}>{say}</li>
        ))}
      </ul>
      <div className="host__follow">点个关注，下次还能找到我</div>
    </section>
  );
}
