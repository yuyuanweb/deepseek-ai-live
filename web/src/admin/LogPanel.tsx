import { useEffect, useMemo, useRef, useState } from 'react';
import { Markdown } from './Markdown';
import type { LogEntry } from '@bcdh/shared';
import { adminApi } from './admin-api';

const POLL_MS = 2_000;
const KEEP = 1_500;

type Category = 'all' | 'viewer' | 'speech' | 'llm' | 'stage' | 'error';

const CATEGORY_OF: Record<string, Exclude<Category, 'all'>> = {
  danmaku_in: 'viewer',
  danmaku_dropped: 'viewer',
  danmaku_blocked: 'viewer',
  viewer_activity: 'viewer',
  interaction: 'viewer',
  welcome: 'viewer',
  like_ack: 'viewer',
  speech_segment: 'speech',
  speech_out: 'speech',
  speech_blocked: 'speech',
  standby_speech: 'speech',
  standby_interrupted: 'speech',
  pitch: 'speech',
  program: 'speech',
  llm_turn: 'llm',
  idle_lesson: 'llm',
  batch_taken: 'llm',
  code_job: 'llm',
  daily_review: 'llm',
  scene_change: 'stage',
  command: 'stage',
  layout_repair: 'stage',
  stage_client: 'stage',
  client_telemetry: 'stage',
  runtime_error: 'error',
  queue_drop: 'error',
  board_blocked: 'error',
};

const CATEGORY_LABEL: Record<Category, string> = {
  all: '全部',
  viewer: '观众',
  speech: '说话',
  llm: '大模型',
  stage: '画面/指令',
  error: '异常',
};

const TYPE_LABEL: Record<string, string> = {
  danmaku_in: '弹幕',
  interaction: '互动',
  welcome: '欢迎',
  speech_segment: '念一句',
  speech_out: '说完',
  llm_turn: '大模型回复',
  idle_lesson: '小课堂',
  batch_taken: '取弹幕',
  scene_change: '换背景',
  command: '指令',
  layout_repair: '自愈',
  runtime_error: '报错',
  code_job: '写代码',
  pitch: '口播推荐',
  program: '节目单',
  standby_interrupted: '被打断',
  viewer_activity: '进房/点赞',
  live_status: '开播/下播',
};

function str(v: unknown): string {
  return v === undefined || v === null ? '' : String(v);
}

function summarize(e: LogEntry): string {
  const d = e.data;
  switch (e.type) {
    case 'danmaku_in':
      return `${str(d.userName)}：${str(d.text)}${d.interaction ? `（互动 ${str(d.interaction)}）` : ''}`;
    case 'speech_segment':
      return `#${str(d.seq)} ${str(d.text)} · TTS ${str(d.ttsMs)}ms ${str(d.ttsOutcome)}`;
    case 'speech_out':
      return `[${str(d.source)}] ${str(d.text).slice(0, 60)}${d.e2eOldestMs ? ` · 首音 ${str(d.e2eOldestMs)}ms` : ''}`;
    case 'llm_turn':
      return `${str(d.model)}${d.usedFallback ? '（备用）' : ''} · 首字 ${str(d.firstTokenMs)}ms · 总 ${str(d.latencyMs)}ms · 出 ${str(d.outputTokens)} tok${d.ops && Array.isArray(d.ops) && d.ops.length ? ` · 指令 ${(d.ops as string[]).join(',')}` : ''}`;
    case 'idle_lesson':
      return `${str(d.topic)} → ${str(d.resourceId)} · 首字 ${str(d.firstTokenMs)}ms`;
    case 'scene_change':
      return `${str(d.sceneId)}（${str(d.period)}）原因 ${str(d.reason)}`;
    case 'command':
      return `${d.fromQueue ? '（排队轮到）' : ''}${str(d.op)} ${str(d.value)} ${d.ok ? '✓' : '✗'} ${d.by ? `by ${str(d.by)}` : ''}`;
    case 'layout_repair':
      return `${str(d.what)} ${str(d.from ?? d.phase ?? d.component ?? '')}`;
    case 'runtime_error':
      return `${str(d.component)} ${str(d.errorType)} ${str(d.message ?? JSON.stringify(d.error ?? ''))}`.slice(0, 160);
    case 'code_job':
      return `${str(d.phase)} ${str(d.requirement ?? d.reason ?? '')}`;
    case 'interaction':
      return `${str(d.userName)} ${str(d.kind)}`;
    case 'welcome':
      return `欢迎 ${(d.names as string[] | undefined)?.join('、') ?? ''}`;
    default:
      return JSON.stringify(d).slice(0, 160);
  }
}

interface TurnRow {
  turnId: string;
  at: string;
  text: string;
  queueMs: number;
  llmFirstMs: number;
  ttsMs: number;
  e2eMs: number;
  model: string;
}

/** 每轮回复的延迟拆解：排队 → 大模型首字 → 首句语音合成 → 开口 */
function buildTurns(entries: LogEntry[]): TurnRow[] {
  const firstSeg = new Map<string, number>();
  const model = new Map<string, string>();
  for (const e of entries) {
    if (e.type === 'speech_segment' && e.data.seq === 0) firstSeg.set(str(e.data.turnId), Number(e.data.ttsMs) || 0);
    if (e.type === 'llm_turn') model.set(str(e.data.turnId), `${str(e.data.model)}${e.data.usedFallback ? '*' : ''}`);
  }
  return entries
    .filter((e) => e.type === 'speech_out' && e.data.source === 'viewer_batch' && typeof e.data.e2eOldestMs === 'number')
    .slice(-14)
    .reverse()
    .map((e) => {
      const turnId = str(e.data.turnId);
      return {
        turnId,
        at: e.ts.slice(11, 19),
        text: str(e.data.text),
        queueMs: Number(e.data.queueWaitMs) || 0,
        llmFirstMs: Number(e.data.firstTokenMs) || 0,
        ttsMs: firstSeg.get(turnId) ?? 0,
        e2eMs: Number(e.data.e2eOldestMs) || 0,
        model: model.get(turnId) ?? '',
      };
    });
}

function avg(values: number[]): number {
  return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0;
}

export function LogPanel() {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [category, setCategory] = useState<Category>('all');
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastSeq = useRef(0);

  useEffect(() => {
    if (paused) return;
    let stop = false;
    const poll = async () => {
      try {
        const res = await adminApi.logs(lastSeq.current);
        if (stop) return;
        if (res.lastSeq < lastSeq.current) {
          // 服务重启过：从头拉
          lastSeq.current = 0;
          setEntries([]);
          return;
        }
        lastSeq.current = res.lastSeq;
        if (res.entries.length) setEntries((prev) => [...prev, ...res.entries].slice(-KEEP));
        setError(null);
      } catch (err) {
        setError((err as Error).message);
      }
    };
    void poll();
    const timer = window.setInterval(poll, POLL_MS);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [paused]);

  const turns = useMemo(() => buildTurns(entries), [entries]);
  const maxMs = Math.max(4_000, ...turns.map((t) => t.e2eMs));
  const shown = useMemo(
    () =>
      entries
        .filter((e) => category === 'all' || CATEGORY_OF[e.type] === category)
        .slice(-200)
        .reverse(),
    [entries, category],
  );
  const errors = entries.filter((e) => e.type === 'runtime_error').length;
  const repairs = entries.filter((e) => e.type === 'layout_repair').length;

  return (
    <section className="admin-card log">
      <div className="log__kpis">
        <div>
          <span>平均首音延迟</span>
          <b>{avg(turns.map((t) => t.e2eMs))} ms</b>
        </div>
        <div>
          <span>大模型首字</span>
          <b>{avg(turns.map((t) => t.llmFirstMs))} ms</b>
        </div>
        <div>
          <span>首句语音合成</span>
          <b>{avg(turns.map((t) => t.ttsMs))} ms</b>
        </div>
        <div>
          <span>报错 / 自愈</span>
          <b>
            {errors} / {repairs}
          </b>
        </div>
      </div>

      <h2>最近回复延迟（观众发弹幕 → 大肥鱼开口）</h2>
      <div className="log__legend">
        <i className="seg-queue" />排队攒批 <i className="seg-llm" />大模型首字 <i className="seg-tts" />首句语音 <i className="seg-rest" />其它
      </div>
      <ul className="log__turns">
        {turns.map((t) => {
          const rest = Math.max(0, t.e2eMs - t.queueMs - t.llmFirstMs - t.ttsMs);
          const pct = (v: number) => `${(v / maxMs) * 100}%`;
          return (
            <li key={t.turnId}>
              <span className="log__time">{t.at}</span>
              <div className="log__bar" title={`${t.e2eMs}ms`}>
                <i className="seg-queue" style={{ width: pct(t.queueMs) }} />
                <i className="seg-llm" style={{ width: pct(t.llmFirstMs) }} />
                <i className="seg-tts" style={{ width: pct(t.ttsMs) }} />
                <i className="seg-rest" style={{ width: pct(rest) }} />
              </div>
              <span className="log__ms">{(t.e2eMs / 1000).toFixed(1)}s</span>
              <span className="log__text">
                {t.model && <em>{t.model}</em>} {t.text}
              </span>
            </li>
          );
        })}
        {turns.length === 0 && <li className="log__empty">还没有观众弹幕的回复，去「控制」里注入一条测试弹幕试试</li>}
      </ul>

      <div className="log__toolbar">
        <h2>事件流</h2>
        <div className="log__filters">
          {(Object.keys(CATEGORY_LABEL) as Category[]).map((c) => (
            <button key={c} className={c === category ? '' : 'is-muted'} onClick={() => setCategory(c)}>
              {CATEGORY_LABEL[c]}
            </button>
          ))}
          <button className="is-muted" onClick={() => setPaused((p) => !p)}>
            {paused ? '继续' : '暂停'}
          </button>
        </div>
      </div>
      {error && <p className="admin-message">{error}</p>}
      <ul className="log__events">
        {shown.map((e) => (
          <li key={e.seq} className={`log__ev log__ev--${CATEGORY_OF[e.type] ?? 'other'}`}>
            <span className="log__time">{new Date(e.ts).toLocaleTimeString('zh-CN', { hour12: false })}</span>
            <span className="log__type">{TYPE_LABEL[e.type] ?? e.type}</span>
            <span className="log__sum">{summarize(e)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ReportPanel() {
  const [reports, setReports] = useState<{ date: string; content: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = () => adminApi.reports().then((r) => setReports(r.reports), (err: Error) => setError(err.message));
  useEffect(() => {
    void load();
  }, []);
  return (
    <section className="admin-card">
      <div className="log__toolbar">
        <h2>每日复盘（AI 自动整理优化点，每天定时推送到管理员群）</h2>
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await adminApi.runReport();
              await load();
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? '整理中…' : '现在整理一次'}
        </button>
      </div>
      {error && <p className="admin-message">{error}</p>}
      {reports.map((r) => (
        <details key={r.date} className="report" open={r === reports[0]}>
          <summary>{r.date}</summary>
          <Markdown source={r.content} />
        </details>
      ))}
      {reports.length === 0 && <p className="admin-hint">还没有复盘记录。</p>}
    </section>
  );
}

/** 更新日志：docs/CHANGELOG.md，每次部署前更新 */
export function ChangelogPanel() {
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    adminApi.changelog().then((r) => setContent(r.content), (err: Error) => setError(err.message));
  }, []);
  return (
    <section className="admin-card changelog">
      {error && <p className="admin-message">{error}</p>}
      {content === '' && <p className="admin-hint">还没有更新日志（docs/CHANGELOG.md）。</p>}
      {content && <Markdown source={content} />}
    </section>
  );
}
