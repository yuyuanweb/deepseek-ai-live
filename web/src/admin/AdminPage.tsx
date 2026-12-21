import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AdminStatus, ViewerEventKind } from '@bcdh/shared';
import { adminApi, tokenStore, UnauthorizedError } from './admin-api';
import './admin.css';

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

export function AdminPage() {
  const [authed, setAuthed] = useState(() => Boolean(tokenStore.get()));
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [userName, setUserName] = useState('测试观众');
  const [text, setText] = useState('');
  const [kind, setKind] = useState<ViewerEventKind>('danmaku');
  const [line, setLine] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const logout = useCallback(() => {
    tokenStore.clear();
    setAuthed(false);
    setStatus(null);
  }, []);

  const refresh = useCallback(async () => {
    if (!authed) return;
    try {
      setStatus(await adminApi.status());
      setError(null);
    } catch (err) {
      if (err instanceof UnauthorizedError) logout();
      else setError((err as Error).message);
    }
  }, [authed, logout]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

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

  const inject = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await adminApi.injectDanmaku({ userName, text, kind });
      setMessage('模拟弹幕已注入');
      setText('');
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  const say = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await adminApi.say({ text: line });
      setMessage('已推送到舞台');
      setLine('');
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  return (
    <div className="admin">
      <header className="admin-header">
        <h1>AI 直播间 · 管理后台</h1>
        <button onClick={logout}>退出</button>
      </header>
      {error && <p className="admin-message">{error}</p>}
      <div className="admin-grid">
        <section className="admin-card">
          <h2>运行状态</h2>
          {status ? (
            <dl className="admin-stats">
              <dt>弹幕源</dt>
              <dd>
                {status.source.name} · {status.source.connected ? '已连接' : '未连接'}
              </dd>
              <dt>模式</dt>
              <dd>{status.mode}</dd>
            </dl>
          ) : (
            <p className="admin-hint">加载中…</p>
          )}
        </section>
        <section className="admin-card">
          <h2>注入测试弹幕</h2>
          <form className="admin-form" onSubmit={(e) => void inject(e)}>
            <input value={userName} onChange={(e) => setUserName(e.target.value)} placeholder="昵称" />
            <select value={kind} onChange={(e) => setKind(e.target.value as ViewerEventKind)}>
              <option value="danmaku">弹幕</option>
              <option value="gift">礼物</option>
              <option value="superchat">醒目留言</option>
            </select>
            <input className="admin-form__grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="输入弹幕内容，点击发送后在首页观察舞台" />
            <button type="submit" disabled={!text.trim()}>
              发送
            </button>
          </form>
          <h2>让 AI 说一句</h2>
          <form className="admin-form" onSubmit={(e) => void say(e)}>
            <input className="admin-form__grow" value={line} onChange={(e) => setLine(e.target.value)} placeholder="直接推一条字幕到舞台气泡" />
            <button type="submit" disabled={!line.trim()}>
              播报
            </button>
          </form>
          {message && <p className="admin-message">{message}</p>}
        </section>
      </div>
    </div>
  );
}
