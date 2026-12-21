import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SpeechCue } from '../state/useStageConnection';
import { useTypewriter } from '../state/useTypewriter';

/** 句与句之间的空隙里气泡不消失，避免一闪一闪 */
const HOLD_MS = 900;

const STAGE_W = 1920;
const EDGE = 24;
/** 气泡和右上角信息卡之间至少留这么宽 */
const PANEL_GAP = 20;
/** 头顶模式：尾巴尖离头发顶部的距离、尾巴离气泡左右边缘至少多远（避开圆角） */
const ABOVE_GAP = 40;
const TAIL_MARGIN = 46;
/** 平时尾巴放在离气泡右边缘这么远的地方，气泡主要向左长，不挡住她 */
const TAIL_FROM_RIGHT = 170;
/** 她站在黑板右边时，气泡不伸进黑板，和黑板右边缘至少留这么宽 */
const BOARD_GAP = 14;
/** 侧边模式：气泡右边缘离头部中心的距离 */
const SIDE_OFFSET = 175;
/** 侧边模式要回到头顶模式时，尾巴需要离气泡右边缘再多留这么多，免得在临界点来回跳 */
const HYSTERESIS = 30;

/**
 * 立绘在画布里的位置（见 avatar-mesh：840 画布里放 640 立绘，脚底离画布底 40px）：
 * 头发顶部约在画布 173px 处，脸（嘴巴高度）约在 400px 处，头部水平居中
 */
const CANVAS = 840;
const HAIR_TOP = 173 / CANVAS;
const FACE_Y = 400 / CANVAS;

type Placement = { mode: 'above' | 'side'; x: number; y: number; tail: number };

/**
 * 算气泡放哪：
 * - 平时在头顶上方，尾巴指向她的头，跟着她走
 * - 她走到右上角信息卡下面时头顶放不下，改放到她头部左侧、和脸齐平，尾巴横着指向她
 * 所有坐标都是 1920×1080 舞台坐标
 */
function place(live: HTMLElement, bubble: HTMLElement, prev: Placement['mode']): Placement | null {
  const canvas = live.querySelector<HTMLElement>('.fish__canvas, .fish__sprite');
  if (!canvas) return null;
  const L = live.getBoundingClientRect();
  const scale = L.width / STAGE_W || 1;
  const c = canvas.getBoundingClientRect();
  const cw = c.width / scale;
  const headX = (c.left - L.left) / scale + cw / 2;
  const hairTop = (c.top - L.top) / scale + cw * HAIR_TOP;
  const faceY = (c.top - L.top) / scale + cw * FACE_Y;

  const panel = live.querySelector<HTMLElement>('.live__right')?.getBoundingClientRect();
  const panelLeft = panel ? (panel.left - L.left) / scale : STAGE_W;
  const panelBottom = panel ? (panel.bottom - L.top) / scale : 0;
  const w = bubble.offsetWidth;
  const h = bubble.offsetHeight;
  const maxRightAt = (top: number) => (top < panelBottom + PANEL_GAP ? panelLeft - PANEL_GAP : STAGE_W - EDGE);

  const board = live.querySelector<HTMLElement>('.chalk')?.getBoundingClientRect();
  const boardRight = board ? (board.right - L.left) / scale : 0;

  // 头顶模式：她在黑板右边时，气泡尽量不盖黑板（放不下时优先不盖右侧弹幕栏）
  const aboveTop = hairTop - ABOVE_GAP - h;
  const minLeft = headX > boardRight ? boardRight + BOARD_GAP : EDGE;
  const aboveLeft = Math.max(EDGE, Math.min(Math.max(minLeft, headX - (w - TAIL_FROM_RIGHT)), maxRightAt(aboveTop) - w));
  const aboveTail = headX - aboveLeft;
  const tailLimit = w - TAIL_MARGIN - (prev === 'side' ? HYSTERESIS : 0);
  if (aboveTail >= TAIL_MARGIN && aboveTail <= tailLimit) {
    return { mode: 'above', x: aboveLeft, y: aboveTop, tail: aboveTail };
  }

  // 侧边模式：放在头部左侧，和脸齐平
  const sideTop = Math.max(EDGE, faceY - h * 0.6);
  const sideRight = Math.min(headX - SIDE_OFFSET, maxRightAt(sideTop));
  const sideLeft = Math.max(EDGE, sideRight - w);
  const sideTail = Math.min(h - 30, Math.max(30, faceY - sideTop));
  return { mode: 'side', x: sideLeft, y: sideTop, tail: sideTail };
}

/** 说话气泡：只显示正在念的这一句，逐字出现，节奏跟着语音走；位置跟着大肥鱼走 */
export function SpeechBubble({ cue, replyLine }: { cue: SpeechCue | null; replyLine?: { userName: string; text: string; more: number } | null }) {
  const [visible, setVisible] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!cue) {
      setVisible(false);
      return;
    }
    setVisible(true);
    const remaining = cue.startedAt + cue.durationMs + HOLD_MS - Date.now();
    const timer = window.setTimeout(() => setVisible(false), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [cue]);

  const text = useTypewriter(visible && cue ? cue.speech.text : '', cue?.durationMs ?? 0);
  const shown = visible && cue;

  // 每帧跟随：直接改样式，不触发 React 重渲染
  useLayoutEffect(() => {
    const el = ref.current;
    const live = el?.closest<HTMLElement>('.live');
    if (!el || !live) return;
    let mode: Placement['mode'] = 'above';
    let frame = 0;
    const apply = () => {
      const p = place(live, el, mode);
      if (p) {
        if (p.mode !== mode) {
          mode = p.mode;
          el.classList.toggle('bubble--side', mode === 'side');
        }
        el.style.translate = `${p.x.toFixed(1)}px ${p.y.toFixed(1)}px`;
        el.style.setProperty('--tail', `${p.tail.toFixed(1)}px`);
        el.style.visibility = 'visible';
      }
      frame = requestAnimationFrame(apply);
    };
    apply();
    return () => cancelAnimationFrame(frame);
  }, [shown ? cue.speech.utteranceId : null]);

  if (!shown) return null;
  return (
    <div className="bubble" key={cue.speech.utteranceId} ref={ref} style={{ visibility: 'hidden' }}>
      {replyLine && (
        <div className="bubble__reply">
          <b>回复 @{replyLine.userName}{replyLine.more > 0 ? ` 等 ${replyLine.more + 1} 人` : ''}</b>
          <span>{replyLine.text}</span>
        </div>
      )}
      {/* 整句隐形占位撑开尺寸，逐字的文字叠在上面，气泡不会边打字边变形 */}
      <div className="bubble__text">
        <span className="bubble__ghost" aria-hidden>{cue.speech.text}</span>
        <span className="bubble__typed">{text}</span>
      </div>
    </div>
  );
}
