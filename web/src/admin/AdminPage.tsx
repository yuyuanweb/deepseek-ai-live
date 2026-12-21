import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AdminStatus, ObsStreamStatus, StageMode, ViewerEventKind } from '@bcdh/shared';
import { adminApi, tokenStore } from './admin-api';
import { AnalyticsPanel } from './AnalyticsPanel';
import { ChangelogPanel, LogPanel, ReportPanel } from './LogPanel';
import { useAdminStatus } from './useAdminStatus';
import './admin.css';

const TABS = ['control', 'logs', 'analytics', 'reports', 'changelog'] as const;
type Tab = (typeof TABS)[number];
const tabFromHash = (): Tab | null => {
  const hash = window.location.hash.slice(1);
  return (TABS as readonly string[]).includes(hash) ? (hash as Tab) : null;
};

const MODE_LABEL: Record<StageMode, string> = { live: '直播中', degraded: '省电模式', resting: '休息中' };

function LoginForm({ onLogin }: { onLogin: (token: string) => void }) {
  const [token, setToken] = useState('');
  return (
    <form
      className="admin-card admin-login"
      onSubmit={(e) => {
        e.preventDefault();
        onLogin(token.trim());
      }}
    >
      <h1>AI 直播间 · 管理后台</h1>
      <input type="password" placeholder="ADMIN_TOKEN" value={token} onChange={(e) => setToken(e.target.value)} autoFocus />
      <button type="submit">进入</button>
    </form>
  );
}

function StatusPanel({ status }: { status: AdminStatus }) {
  const { budget } = status;
  const ratio = Math.min(budget.spentCny / budget.limitCny, 1);
  return (
    <section className="admin-card">
      <ObsPanel onAir={status.onAir} />

      <h2>运行状态</h2>
      <dl className="admin-stats">
        <dt>模式</dt>
        <dd>{MODE_LABEL[status.mode]}{status.paused && '（已手动暂停）'}</dd>
        <dt>直播间</dt>
        <dd>{status.onAir ? '直播中' : '未开播'}</dd>
        <dt>弹幕源</dt>
        <dd>
          {status.source.name} · {status.source.connected ? '已连接' : '未连接'}
        </dd>
        <dt>待回应消息</dt>
        <dd>{status.pendingMessages}</dd>
        <dt>闲聊</dt>
        <dd>{status.idleTalk ? '开' : '关'}</dd>
      </dl>

      <h2>今日预算 · {budget.date}</h2>
      <div className={`admin-budget admin-budget--${budget.level}`}>
        <i style={{ width: `${ratio * 100}%` }} />
      </div>
      <p className="admin-budget__text">
        已花费 ¥{budget.spentCny.toFixed(2)} / ¥{budget.limitCny}
      </p>
      <ul className="admin-breakdown">
        {Object.entries(budget.breakdown).map(([k, v]) => (
          <li key={k}>
            <span>{k}</span>
            <span>¥{v.toFixed(4)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const OBS_POLL_MS = 10_000;

function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} 小时 ${m} 分` : `${m} 分 ${s % 60} 秒`;
}

function describeObs(obs: ObsStreamStatus): string {
  if (!obs.reachable) return `连不上 OBS：${obs.error ?? '未知原因'}`;
  if (!obs.streaming) return '未推流';
  if (!obs.pushing) return '推流开着，但还没推出去（正在连接或断线重连）。B 站没开播或推流码不对时会一直这样';
  const dropped = obs.totalFrames ? ` · 丢帧 ${((obs.skippedFrames / obs.totalFrames) * 100).toFixed(2)}%` : '';
  return `推流中 · 已推 ${formatDuration(obs.durationMs)}${dropped}`;
}

/** 上下播：开停直播机 OBS 的推流。B 站那边的开播 / 关播仍在 B 站直播中心操作 */
function ObsPanel({ onAir }: { onAir: boolean }) {
  const [obs, setObs] = useState<ObsStreamStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setObs(await adminApi.obs());
    } catch (err) {
      setMessage((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(refresh, OBS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const toggle = async (action: 'start' | 'stop') => {
    if (action === 'stop' && !window.confirm('确定停止 OBS 推流？直播间画面会中断。')) return;
    setBusy(true);
    setMessage(action === 'start' ? '正在开始推流，最多等 15 秒…' : '正在停止推流…');
    try {
      const next = await adminApi.obsStream({ action });
      setObs(next);
      setMessage(action === 'start' ? '已开始推流' : '已停止推流');
    } catch (err) {
      setMessage((err as Error).message);
      void refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h2>上下播 · OBS 推流</h2>
      <p className={`admin-obs__state${obs?.streaming && !obs.pushing ? ' is-warn' : ''}`}>{obs ? describeObs(obs) : '查询中…'}</p>
      <div className="admin-row">
        <button disabled={busy || !obs?.reachable || obs.streaming} onClick={() => void toggle('start')}>
          开始推流
        </button>
        <button className="is-danger" disabled={busy || !obs?.reachable || !obs.streaming} onClick={() => void toggle('stop')}>
          停止推流
        </button>
      </div>
      {message && <p className="admin-message">{message}</p>}
      <p className="admin-hint">
        B 站直播间：{onAir ? '直播中' : '未开播'}。这里只开停 OBS 推流；B 站要求先开播（或换推流码）时，在 B 站直播中心操作。
      </p>
    </>
  );
}

function ActionPanel({ status, onDone }: { status: AdminStatus; onDone: () => void }) {
  const [userName, setUserName] = useState('测试观众');
  const [text, setText] = useState('');
  const [kind, setKind] = useState<ViewerEventKind>('danmaku');
  const [valueCny, setValueCny] = useState(0);
  const [line, setLine] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>, ok: string) => {
    try {
      await action();
      setMessage(ok);
      onDone();
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  const inject = (e: FormEvent) => {
    e.preventDefault();
    void run(() => adminApi.injectDanmaku({ userName, text, kind, valueCny }), '弹幕已注入').then(() => setText(''));
  };

  const say = (e: FormEvent) => {
    e.preventDefault();
    void run(() => adminApi.say({ text: line }), '已加入插话队列').then(() => setLine(''));
  };

  return (
    <section className="admin-card">
      <h2>直播控制</h2>
      <div className="admin-row">
        {status.paused ? (
          <button onClick={() => run(adminApi.resume, '已恢复')}>恢复直播</button>
        ) : (
          <button className="is-danger" onClick={() => run(adminApi.pause, '已暂停')}>
            暂停 AI
          </button>
        )}
        <button
          className={status.idleTalk ? '' : 'is-muted'}
          onClick={() =>
            run(
              () => adminApi.setSettings({ idleTalk: !status.idleTalk }),
              status.idleTalk ? '已关闭闲聊' : '已开启闲聊',
            )
          }
        >
          {status.idleTalk ? '闲聊：开' : '闲聊：关'}
        </button>
        <button
          type="button"
          aria-pressed={status.soundEnabled}
          className={status.soundEnabled ? '' : 'is-muted'}
          onClick={() =>
            run(
              () => adminApi.setSettings({ soundEnabled: !status.soundEnabled }),
              status.soundEnabled ? '已关闭直播声音' : '已开启直播声音',
            )
          }
        >
          直播声音 · {status.soundEnabled ? '开' : '关'}
        </button>
        <button
          type="button"
          aria-pressed={status.shopCart}
          className={status.shopCart ? '' : 'is-muted'}
          onClick={() =>
            run(
              () => adminApi.setSettings({ shopCart: !status.shopCart }),
              status.shopCart ? '已关闭带货口播' : '已开启带货口播',
            )
          }
        >
          带货口播 · {status.shopCart ? '开' : '关'}
        </button>
      </div>
      <p className="admin-hint">开启后，无人互动时大肥鱼会自己讲小课堂、穿插口播推荐（大模型不可用时退回固定片单），有真人互动会立刻打断。</p>

      <p className="admin-hint">带货口播：打开前先确认编程导航和面试鸭都在直播间购物车里，否则观众点不到。商品下架时记得关闭。</p>

      <p className="admin-hint">关闭声音后字幕照常显示。若浏览器拦截自动播放，请在直播预览页点击一下，再收听。</p>

      <h2>直播间指令</h2>
      <div className="admin-row">
        <button className="is-muted" onClick={() => run(() => adminApi.op({ op: 'clear_board' }), '黑板已擦干净')}>
          擦黑板
        </button>
        <button className="is-muted" onClick={() => run(() => adminApi.op({ op: 'scene', value: 'next' }), '已换背景')}>
          换个背景
        </button>
        <button className="is-muted" onClick={() => run(() => adminApi.op({ op: 'scene', value: 'night' }), '已切到夜晚')}>
          夜晚小屋
        </button>
        <button className="is-muted" onClick={() => run(() => adminApi.op({ op: 'scene', value: 'day' }), '已切到白天')}>
          白天
        </button>
        <button className="is-muted" onClick={() => run(() => adminApi.op({ op: 'panel', value: 'danmaku' }), '右侧切到弹幕')}>
          右侧：弹幕
        </button>
        <button className="is-muted" onClick={() => run(() => adminApi.op({ op: 'panel', value: 'status' }), '右侧切到玩法')}>
          右侧：玩法
        </button>
        <button className="is-muted" onClick={() => run(() => adminApi.op({ op: 'panel', value: 'none' }), '已收起右侧附卡')}>
          右侧：收起
        </button>
      </div>
      <p className="admin-hint">观众在弹幕里说「换个背景」「擦黑板」「我要加群」「帮我写个贪吃蛇」时，AI 会自己执行；临时改动过一会儿会自动复原。</p>

      <h2>注入测试弹幕</h2>
      <form className="admin-form" onSubmit={inject}>
        <input value={userName} onChange={(e) => setUserName(e.target.value)} placeholder="昵称" />
        <select value={kind} onChange={(e) => setKind(e.target.value as ViewerEventKind)}>
          <option value="danmaku">弹幕</option>
          <option value="gift">礼物</option>
          <option value="superchat">醒目留言</option>
        </select>
        {kind !== 'danmaku' && (
          <input type="number" min={0} value={valueCny} onChange={(e) => setValueCny(Number(e.target.value))} placeholder="金额" />
        )}
        <input className="admin-form__grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="内容，如：RAG 和微调有什么区别？" />
        <button type="submit" disabled={!text.trim()}>
          发送
        </button>
      </form>

      <h2>让 AI 说一句</h2>
      <form className="admin-form" onSubmit={say}>
        <input className="admin-form__grow" value={line} onChange={(e) => setLine(e.target.value)} placeholder="会经过内容审核后播出" />
        <button type="submit" disabled={!line.trim()}>
          插话
        </button>
      </form>

      {message && <p className="admin-message">{message}</p>}
    </section>
  );
}

export function AdminPage() {
  const [authed, setAuthed] = useState(() => Boolean(tokenStore.get()));
  const logout = useCallback(() => {
    tokenStore.clear();
    setAuthed(false);
  }, []);
  const { status, error, refresh } = useAdminStatus(authed, logout);
  const [tab, setTab] = useState<Tab>(() => tabFromHash() ?? (window.location.pathname.includes('logs') ? 'logs' : 'control'));
  const switchTab = (next: Tab) => {
    setTab(next);
    window.history.replaceState(null, '', `#${next}`);
  };

  if (!authed) {
    return (
      <div className="admin">
        <LoginForm
          onLogin={(token) => {
            tokenStore.set(token);
            setAuthed(true);
          }}
        />
      </div>
    );
  }

  return (
    <div className="admin">
      <header className="admin-header">
        <h1>AI 直播间 · 管理后台</h1>
        <nav className="admin-tabs">
          <button className={tab === 'control' ? '' : 'is-muted'} onClick={() => switchTab('control')}>
            控制
          </button>
          <button className={tab === 'logs' ? '' : 'is-muted'} onClick={() => switchTab('logs')}>
            可视化日志
          </button>
          <button className={tab === 'analytics' ? '' : 'is-muted'} onClick={() => switchTab('analytics')}>
            数据分析
          </button>
          <button className={tab === 'reports' ? '' : 'is-muted'} onClick={() => switchTab('reports')}>
            每日复盘
          </button>
          <button className={tab === 'changelog' ? '' : 'is-muted'} onClick={() => switchTab('changelog')}>
            更新日志
          </button>
        </nav>
        <button onClick={logout}>退出</button>
      </header>
      {error && <p className="admin-message">{error}</p>}
      {tab === 'control' && status && (
        <div className="admin-grid">
          <StatusPanel status={status} />
          <ActionPanel status={status} onDone={refresh} />
        </div>
      )}
      {tab === 'logs' && <LogPanel />}
      {tab === 'analytics' && <AnalyticsPanel />}
      {tab === 'reports' && <ReportPanel />}
      {tab === 'changelog' && <ChangelogPanel />}
    </div>
  );
}
