import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import {
  CODE_PREVIEW_CSP,
  WORK_HEALTH_MESSAGE_KEY,
  WORK_HEALTH_MONITOR,
  WORK_HEALTH_STATUSES,
  type BoardImage,
  type CodePreview,
  type LessonBoard,
  type WorkHealthStatus,
} from '@bcdh/shared';

function BoardPhoto({ image }: { image: BoardImage }) {
  const [broken, setBroken] = useState(false);
  return (
    <figure className={image.shot ? 'chalk__photo chalk__photo--shot' : image.wide ? 'chalk__photo chalk__photo--wide' : 'chalk__photo'}>
      {broken ? <div className="chalk__photo-missing">二维码在直播间简介里～</div> : <img src={image.src} alt="" onError={() => setBroken(true)} />}
      {!image.wide && <figcaption>{image.caption}</figcaption>}
    </figure>
  );
}

/** 内容超出黑板时整体缩小字号，避免最后几行看不见；最多缩到 60%，再小就看不清了 */
function useFitBoard(id: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const el = ref.current;
      const surface = el?.parentElement;
      if (!el || !surface) return;
      for (let scale = 1; scale >= 0.6; scale -= 0.05) {
        el.style.setProperty('--fit', scale.toFixed(2));
        if (surface.scrollHeight <= surface.clientHeight) break;
      }
    };
    fit();
    // 手写字体晚到会改变高度，加载完再量一次
    void document.fonts.ready.then(fit);
    // 图片（产品截图）加载完才有高度：以前只在贴上去的那一刻量，截图出来后把最下面的网址挤出了黑板（12-08 反馈）
    const el = ref.current;
    el?.addEventListener('load', fit, true);
    return () => el?.removeEventListener('load', fit, true);
  }, [id]);
  return ref;
}

function Lesson({ board }: { board: LessonBoard }) {
  const ref = useFitBoard(board.id);
  return (
    <div className="chalk__lesson" key={board.id} ref={ref}>
      {board.question && (
        <div className="chalk__question">
          @{board.question.userName}：{board.question.text}
        </div>
      )}
      <h2 className="chalk__title">{board.title}</h2>
      <div className={board.image?.shot ? 'chalk__body chalk__body--stack' : 'chalk__body'}>
        {board.points.length > 0 && (
          <ol className="chalk__points">
            {board.points.map((point, i) => (
              <li key={i} style={{ '--i': i } as CSSProperties}>
                {point}
              </li>
            ))}
          </ol>
        )}
        {board.image && <BoardPhoto key={board.image.src} image={board.image} />}
      </div>
      {board.code && (
        <pre className="chalk__code" style={{ '--i': board.points.length } as CSSProperties}>
          {board.code}
        </pre>
      )}
      {board.link && (
        <div className="chalk__link" style={{ '--i': board.points.length + 1 } as CSSProperties}>
          <span>{board.link.name}</span>
          <b>{board.link.url}</b>
        </div>
      )}
    </div>
  );
}

/** 写代码模式：先看她「打字」，写完在沙箱里运行成品 */
function CodeView({ code, hidden, onHealth }: { code: CodePreview; hidden: boolean; onHealth?: (msg: WorkHealthReport) => void }) {
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [code.code]);
  return (
    <div className="chalk__studio" hidden={hidden}>
      <div className="chalk__studio-head">
        <span className={`chalk__studio-dot chalk__studio-dot--${code.phase}`} />
        {code.phase === 'writing' ? '正在写：' : code.phase === 'done' ? '成品：' : '没写成：'}
        {code.title}
        {code.requestedBy && <span className="chalk__studio-by"> · @{code.requestedBy}</span>}
      </div>
      {code.phase === 'done' && code.html ? (
        <SandboxPreview key={code.id} html={code.html} workId={code.id} onHealth={onHealth} />
      ) : (
        <pre ref={pre} className="chalk__typing">
          {code.code || (code.phase === 'failed' ? '// 这次没写成，换个需求再试试' : '// 思考中…')}
          {code.phase === 'writing' && <i className="chalk__caret" />}
        </pre>
      )}
    </div>
  );
}

/**
 * 作品沙箱：只允许脚本，不给 same-origin，作品碰不到直播页面。
 * - csp 属性：浏览器强制执行的 CSP（不依赖页面里的 meta），跳到任何没声明接受该策略的地址都会被拦
 * - 作品只允许停留在初始页面：iframe 第二次 load 说明它跳走了（可能想把本机地址的内容显示上直播），立刻撤下
 */
/** 作品按 960 宽设计；高度跟着黑板上的展示区走，让作品铺满，不留黑边（12-08 反馈） */
const PREVIEW_DESIGN_WIDTH = 960;

function useFillFrame() {
  const box = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState({ scale: 0.775, height: 540 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const { clientWidth: w, clientHeight: h } = el;
      if (!w || !h) return;
      const scale = w / PREVIEW_DESIGN_WIDTH;
      setFrame({ scale, height: Math.round(h / scale) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { box, frame };
}

/** 浏览器默认 body 有 8px 外边距，作品四周会露白边 */
const RESET_STYLE = '<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden}</style>';
function withReset(html: string): string {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + RESET_STYLE) : RESET_STYLE + html;
}

/**
 * 自检脚本放在作品所有脚本前面，才能收到作品一开始就抛的错。
 * 服务端已把 CSP <meta> 放在最前头（doctype 后面），自检脚本跟在它后面，同样受 CSP 约束。
 */
function withMonitor(html: string): string {
  const csp = html.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/i);
  if (csp?.index !== undefined) {
    const at = csp.index + csp[0].length;
    return html.slice(0, at) + WORK_HEALTH_MONITOR + html.slice(at);
  }
  const doctype = html.match(/^<!doctype[^>]*>/i)?.[0] ?? '';
  return doctype + WORK_HEALTH_MONITOR + html.slice(doctype.length);
}

/** 每个作品最多转发几条自检消息：作品能伪造这条消息，不能让它刷屏 */
const MAX_HEALTH_REPORTS = 3;

/** 只认来自这个作品 iframe、格式对的自检消息，转给服务端 */
function useWorkHealth(frameRef: RefObject<HTMLIFrameElement | null>, workId: string, onHealth?: (msg: WorkHealthReport) => void) {
  const sent = useRef(0);
  const onHealthRef = useRef(onHealth);
  onHealthRef.current = onHealth;
  useEffect(() => {
    sent.current = 0;
    const onMessage = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const data = e.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object' || data[WORK_HEALTH_MESSAGE_KEY] !== 1) return;
      const status = data.status;
      if (typeof status !== 'string' || !(WORK_HEALTH_STATUSES as readonly string[]).includes(status)) return;
      if (sent.current >= MAX_HEALTH_REPORTS) return;
      sent.current += 1;
      const errors = typeof data.errors === 'number' && Number.isFinite(data.errors) ? Math.min(10_000, Math.max(0, Math.floor(data.errors))) : 0;
      const error = typeof data.error === 'string' ? data.error.slice(0, 160) : '';
      onHealthRef.current?.({ workId, status: status as WorkHealthStatus, errors, error });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frameRef, workId]);
}

export interface WorkHealthReport {
  workId: string;
  status: WorkHealthStatus;
  errors: number;
  error: string;
}

function SandboxPreview({ html, workId, onHealth }: { html: string; workId: string; onHealth?: (msg: WorkHealthReport) => void }) {
  const loads = useRef(0);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [killed, setKilled] = useState(false);
  const { box, frame } = useFillFrame();
  useWorkHealth(frameRef, workId, onHealth);
  if (killed) return <div className="chalk__photo-missing">这个作品想跳到别的页面，已经被我关掉啦</div>;
  const extra = { csp: CODE_PREVIEW_CSP } as Record<string, string>;
  return (
    <div className="chalk__preview" ref={box}>
      <iframe
        ref={frameRef}
        style={{ width: PREVIEW_DESIGN_WIDTH, height: frame.height, transform: `scale(${frame.scale})` }}
        title="作品预览"
        sandbox="allow-scripts"
        srcDoc={withReset(withMonitor(html))}
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'"
        onLoad={() => {
          loads.current += 1;
          if (loads.current > 1) setKilled(true);
        }}
        {...extra}
      />
    </div>
  );
}

/** 挂在墙上的小黑板：讲解要点、贴图片（群二维码）、写代码展示成品；擦完后保持干干净净 */
export function Chalkboard({
  board,
  code,
  onWorkHealth,
}: {
  board: LessonBoard | null;
  code: CodePreview | null;
  onWorkHealth?: (msg: WorkHealthReport) => void;
}) {
  // 新贴的图片优先。暂时隐藏作品，避免卸载 iframe 导致游戏重新开始。
  const showImage = Boolean(board?.image && code && board.at >= code.at);
  return (
    <section className="chalk">
      <div className="chalk__surface">
        {code && <CodeView code={code} hidden={showImage} onHealth={onWorkHealth} />}
        {board && (!code || showImage) && <Lesson board={board} />}
      </div>
      <div className="chalk__ledge">
        <i />
        <i />
      </div>
    </section>
  );
}
