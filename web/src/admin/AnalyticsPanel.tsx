import { useEffect, useMemo, useState } from 'react';
import type { DayAnalytics, LatencySummary } from '@bcdh/shared';
import { adminApi } from './admin-api';

const RANGES = [7, 14, 30] as const;

const SOURCE_LABEL: Record<string, string> = {
  standby: '无人轮播',
  welcome: '欢迎语',
  viewer_batch: '弹幕回复',
  code: '写代码',
  interaction: '互动玩法',
  like_ack: '点赞致谢',
  admin: '管理员插话',
  program: '节目单',
};
const INTERRUPT_LABEL: Record<string, string> = {
  welcome: '欢迎新观众',
  viewer_event: '真人弹幕/礼物',
  viewer_like: '点赞',
  director_stopped: '服务停止',
  standby_disabled: '关闭闲聊',
};

const yuan = (v: number) => `¥${v.toFixed(2)}`;
const pct = (v: number | null) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);
const sec = (ms: number | undefined) => (ms === undefined ? '—' : `${(ms / 1000).toFixed(1)}s`);
const int = (v: number) => v.toLocaleString('zh-CN');
const shortDate = (d: string) => d.slice(5);
const hours = (min: number) => `${(min / 60).toFixed(1)}h`;

interface Series {
  key: string;
  label: string;
  /** 分类色槽位：1 蓝 / 2 橙 */
  slot: 1 | 2;
  value: (d: DayAnalytics) => number;
}

/** 柱状趋势图（单系列或堆叠两系列），HTML 实现，悬停显示数值 */
function TrendChart({
  title,
  days,
  series,
  format,
  stacked = false,
}: {
  title: string;
  days: DayAnalytics[];
  series: Series[];
  format: (v: number) => string;
  stacked?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const totals = days.map((d) => (stacked ? series.reduce((sum, s) => sum + s.value(d), 0) : Math.max(...series.map((s) => s.value(d)))));
  const max = Math.max(...totals, 0) || 1;
  const latest = days.length ? days[days.length - 1]! : null;
  const shown = hover !== null ? days[hover] : latest;
  return (
    <figure className="viz-card">
      <figcaption>
        <span className="viz-card__title">{title}</span>
        {shown && (
          <span className="viz-card__readout">
            {shortDate(shown.date)}
            {series.map((s) => (
              <span key={s.key}>
                {series.length > 1 && <i className={`viz-swatch viz-swatch--${s.slot}`} />}
                {series.length > 1 && `${s.label} `}
                <b>{format(s.value(shown))}</b>
              </span>
            ))}
          </span>
        )}
      </figcaption>
      {series.length > 1 && (
        <div className="viz-legend">
          {series.map((s) => (
            <span key={s.key}>
              <i className={`viz-swatch viz-swatch--${s.slot}`} />
              {s.label}
            </span>
          ))}
        </div>
      )}
      <div className="viz-bars" onMouseLeave={() => setHover(null)}>
        {days.map((d, i) => (
          <div
            key={d.date}
            className={`viz-bars__col${hover === i ? ' is-hover' : ''}`}
            onMouseEnter={() => setHover(i)}
            title={`${d.date}：${series.map((s) => `${series.length > 1 ? `${s.label} ` : ''}${format(s.value(d))}`).join('，')}`}
          >
            <div className={stacked ? 'viz-stack' : 'viz-group'}>
              {series.map((s) => {
                const v = s.value(d);
                return (
                  <i
                    key={s.key}
                    className={`viz-bar viz-bar--${s.slot}`}
                    style={{ height: `${(v / max) * 100}%` }}
                  />
                );
              })}
            </div>
            <span className="viz-bars__label">{shortDate(d.date)}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

/** 当天 24 小时分布 */
function HourlyChart({ day, pick, title }: { day: DayAnalytics; pick: 'enters' | 'danmaku'; title: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...day.hourly.map((h) => h[pick]), 0) || 1;
  const peak = day.hourly.reduce((a, b) => (b[pick] > a[pick] ? b : a));
  const shown = hover !== null ? day.hourly[hover]! : peak;
  return (
    <figure className="viz-card">
      <figcaption>
        <span className="viz-card__title">{title}</span>
        <span className="viz-card__readout">
          {hover === null ? '峰值 ' : ''}
          {shown.hour}:00–{shown.hour + 1}:00 <b>{shown[pick]}</b>
        </span>
      </figcaption>
      <div className="viz-bars viz-bars--dense" onMouseLeave={() => setHover(null)}>
        {day.hourly.map((h, i) => (
          <div
            key={h.hour}
            className={`viz-bars__col${hover === i ? ' is-hover' : ''}`}
            onMouseEnter={() => setHover(i)}
            title={`${h.hour}:00 ${h[pick]}`}
          >
            <div className="viz-group">
              <i className="viz-bar viz-bar--1" style={{ height: `${(h[pick] / max) * 100}%` }} />
            </div>
            <span className="viz-bars__label">{h.hour % 3 === 0 ? h.hour : ''}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

/** 横向条形：各来源 TTS 计费字数 */
function SourceBars({ data }: { data: Record<string, number> }) {
  const rows = Object.entries(data).sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((sum, [, v]) => sum + v, 0);
  const max = rows[0]?.[1] || 1;
  if (!rows.length) return <p className="admin-hint">当天没有现场合成。</p>;
  return (
    <ul className="viz-hbars">
      {rows.map(([source, chars]) => (
        <li key={source} title={`${SOURCE_LABEL[source] ?? source}：${int(chars)} 字`}>
          <span className="viz-hbars__name">{SOURCE_LABEL[source] ?? source}</span>
          <span className="viz-hbars__track">
            <i className="viz-bar viz-bar--1" style={{ width: `${(chars / max) * 100}%` }} />
          </span>
          <span className="viz-hbars__value">
            {int(chars)} 字 · {pct(total ? chars / total : null)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Delta({ now, prev, format, lowerIsBetter = false }: { now: number | null; prev: number | null | undefined; format: (v: number) => string; lowerIsBetter?: boolean }) {
  if (now === null || prev === null || prev === undefined) return null;
  const diff = now - prev;
  if (Math.abs(diff) < 1e-9) return <span className="kpi__delta">与前一天持平</span>;
  const better = lowerIsBetter ? diff < 0 : diff > 0;
  return (
    <span className="kpi__delta">
      {diff > 0 ? '▲' : '▼'} {format(Math.abs(diff))} 较前一天{better ? '（变好）' : ''}
    </span>
  );
}

function Kpi({
  label,
  value,
  hint,
  delta,
}: {
  label: string;
  value: string;
  hint?: string;
  delta?: React.ReactNode;
}) {
  return (
    <div className="kpi">
      <span className="kpi__label">{label}</span>
      <span className="kpi__value">{value}</span>
      {hint && <span className="kpi__hint">{hint}</span>}
      {delta}
    </div>
  );
}

const latencyText = (l: LatencySummary | null) => (l ? `${sec(l.p50)} / ${sec(l.p95)}` : '—');

function DayDetail({ day, prev }: { day: DayAnalytics; prev: DayAnalytics | undefined }) {
  const interrupts = Object.entries(day.standby.interruptedBy).sort((a, b) => b[1] - a[1]);
  const welcomes = day.standby.welcomeInline + day.standby.welcomeStandalone;
  return (
    <>
      <div className="kpi-row">
        <Kpi
          label="去重观众"
          value={int(day.audience.uniqueViewers)}
          hint={`进房 ${int(day.audience.enters)} 次 · 发言 ${day.audience.chatters} 人`}
          delta={<Delta now={day.audience.uniqueViewers} prev={prev?.audience.uniqueViewers} format={int} />}
        />
        <Kpi
          label="弹幕"
          value={int(day.audience.danmaku)}
          hint={`礼物 ${day.audience.gifts} 个 · ${yuan(day.audience.giftCny)}`}
          delta={<Delta now={day.audience.danmaku} prev={prev?.audience.danmaku} format={int} />}
        />
        <Kpi
          label="回复率"
          value={pct(day.replies.answerRate)}
          hint={`已回复 ${day.replies.answered} 条`}
          delta={<Delta now={day.replies.answerRate} prev={prev?.replies.answerRate} format={(v) => `${(v * 100).toFixed(1)} 个百分点`} />}
        />
        <Kpi
          label="端到端延迟 p50 / p95"
          value={latencyText(day.replies.e2e)}
          hint={`模型生成完整回复 ${latencyText(day.replies.llm)}`}
          delta={<Delta now={day.replies.e2e?.p95 ?? null} prev={prev?.replies.e2e?.p95} format={(v) => `p95 ${sec(v)}`} lowerIsBetter />}
        />
        <Kpi
          label="总花费"
          value={yuan(day.cost.totalCny)}
          hint={`TTS ${yuan(day.cost.ttsCny)} · LLM ${yuan(day.cost.llmCny)}`}
          delta={<Delta now={day.cost.totalCny} prev={prev?.cost.totalCny} format={yuan} lowerIsBetter />}
        />
        <Kpi
          label="每在线小时花费"
          value={day.cost.perOnlineHourCny === null ? '—' : yuan(day.cost.perOnlineHourCny)}
          hint={`在线 ${hours(day.onlineMinutes)} · ${day.sessions} 场`}
          delta={<Delta now={day.cost.perOnlineHourCny} prev={prev?.cost.perOnlineHourCny} format={yuan} lowerIsBetter />}
        />
        <Kpi label="无人轮播占比" value={pct(day.standbyRatio)} hint={`TTS 缓存命中 ${pct(day.cost.ttsCacheHitRate)}`} />
        <Kpi
          label="音频故障"
          value={day.health.audioOutageMinutes > 0 ? `${day.health.audioOutageMinutes} 分钟` : '无'}
          hint={`服务端报错 ${day.health.runtimeErrors} · 画面重连 ${day.health.stageReconnects}`}
        />
      </div>

      <div className="viz-grid">
        <HourlyChart day={day} pick="enters" title="每小时进房（北京时间）" />
        <HourlyChart day={day} pick="danmaku" title="每小时弹幕（北京时间）" />
      </div>

      <div className="viz-grid">
        <section className="viz-card">
          <div className="viz-card__title">TTS 现场合成字数（按来源，即计费部分）</div>
          <SourceBars data={day.cost.ttsSynthCharsBySource} />
        </section>
        <section className="viz-card">
          <div className="viz-card__title">无人轮播</div>
          <table className="viz-table">
            <tbody>
              <tr>
                <th>现编小课堂 / 片单 / 口播</th>
                <td>
                  {day.standby.lessons} / {day.standby.clips} / {day.standby.pitches}
                </td>
              </tr>
              <tr>
                <th>欢迎语：插播 / 单独播</th>
                <td>
                  {day.standby.welcomeInline} / {day.standby.welcomeStandalone}
                  {welcomes > 0 && `（插播 ${pct(day.standby.welcomeInline / welcomes)}）`}
                </td>
              </tr>
              {interrupts.map(([reason, n]) => (
                <tr key={reason}>
                  <th>被打断：{INTERRUPT_LABEL[reason] ?? reason}</th>
                  <td>{n}</td>
                </tr>
              ))}
              <tr>
                <th>写代码 开始 / 完成 / 失败</th>
                <td>
                  {day.replies.codeJobs.started} / {day.replies.codeJobs.done} / {day.replies.codeJobs.failed}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      {day.health.audioOutages.length > 0 && (
        <section className="viz-card viz-card--alert">
          <div className="viz-card__title">⚠ 画面端音频故障（这段时间观众听不到声音）</div>
          <table className="viz-table">
            <thead>
              <tr>
                <th>时段</th>
                <th>时长</th>
                <th>失败次数</th>
                <th>期间弹幕</th>
                <th>画面端</th>
              </tr>
            </thead>
            <tbody>
              {day.health.audioOutages.map((o) => (
                <tr key={`${o.clientId}-${o.from}`}>
                  <td>
                    {o.from}–{o.to}
                  </td>
                  <td>{o.minutes} 分钟</td>
                  <td>{o.errors}</td>
                  <td>{o.danmakuDuring}</td>
                  <td>{o.clientId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="viz-card">
        <div className="viz-card__title">最近弹幕（{day.recentDanmaku.length} 条）</div>
        <ul className="viz-danmaku">
          {[...day.recentDanmaku].reverse().map((d, i) => (
            <li key={i}>
              <time>{d.time}</time>
              <span className="viz-danmaku__user">{d.userName}</span>
              <span>{d.text}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

export function AnalyticsPanel() {
  const [range, setRange] = useState<(typeof RANGES)[number]>(14);
  const [days, setDays] = useState<DayAnalytics[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = (r = range) => {
    setLoading(true);
    adminApi
      .analytics(r)
      .then(
        (res) => {
          setDays(res.days);
          setError(null);
        },
        (err: Error) => setError(err.message),
      )
      .finally(() => setLoading(false));
  };
  useEffect(() => load(range), [range]);

  const index = useMemo(() => {
    const i = selected ? days.findIndex((d) => d.date === selected) : -1;
    return i >= 0 ? i : days.length - 1;
  }, [days, selected]);
  const day = days[index];
  const prev = index > 0 ? days[index - 1] : undefined;

  return (
    <section className="admin-card analytics">
      <div className="log__toolbar">
        <h2>数据分析（按北京时间自然日，仅内部可见）</h2>
        <div className="admin-row">
          {RANGES.map((r) => (
            <button key={r} className={r === range ? '' : 'is-muted'} onClick={() => setRange(r)}>
              近 {r} 天
            </button>
          ))}
          <button className="is-muted" disabled={loading} onClick={() => load()}>
            {loading ? '加载中…' : '刷新'}
          </button>
        </div>
      </div>
      {error && <p className="admin-message">{error}</p>}
      {!loading && days.length === 0 && !error && <p className="admin-hint">这段时间没有直播数据。</p>}

      {days.length > 0 && (
        <>
          <h3>趋势</h3>
          <div className="viz-grid viz-grid--3">
            <TrendChart
              title="去重观众"
              days={days}
              series={[{ key: 'viewers', label: '观众', slot: 1, value: (d) => d.audience.uniqueViewers }]}
              format={int}
            />
            <TrendChart
              title="弹幕数"
              days={days}
              series={[{ key: 'danmaku', label: '弹幕', slot: 1, value: (d) => d.audience.danmaku }]}
              format={int}
            />
            <TrendChart
              title="每日花费"
              days={days}
              stacked
              series={[
                { key: 'tts', label: 'TTS', slot: 1, value: (d) => d.cost.ttsCny },
                { key: 'llm', label: 'LLM', slot: 2, value: (d) => d.cost.llmCny },
              ]}
              format={yuan}
            />
            <TrendChart
              title="每在线小时花费"
              days={days}
              series={[{ key: 'perHour', label: '每小时', slot: 1, value: (d) => d.cost.perOnlineHourCny ?? 0 }]}
              format={yuan}
            />
            <TrendChart
              title="端到端回复延迟"
              days={days}
              series={[
                { key: 'p50', label: 'p50', slot: 1, value: (d) => d.replies.e2e?.p50 ?? 0 },
                { key: 'p95', label: 'p95', slot: 2, value: (d) => d.replies.e2e?.p95 ?? 0 },
              ]}
              format={sec}
            />
            <TrendChart
              title="回复率"
              days={days}
              series={[{ key: 'rate', label: '回复率', slot: 1, value: (d) => d.replies.answerRate ?? 0 }]}
              format={(v) => pct(v)}
            />
          </div>

          <div className="analytics__day">
            <h3>单日详情</h3>
            <select value={day?.date} onChange={(e) => setSelected(e.target.value)}>
              {[...days].reverse().map((d) => (
                <option key={d.date} value={d.date}>
                  {d.date}
                  {d.final ? '' : '（今天，实时）'}
                </option>
              ))}
            </select>
          </div>
          {day && <DayDetail day={day} prev={prev} />}

          <h3>每日明细</h3>
          <div className="viz-table-wrap">
            <table className="viz-table viz-table--days">
              <thead>
                <tr>
                  <th>日期</th>
                  <th>在线</th>
                  <th>观众</th>
                  <th>弹幕</th>
                  <th>回复率</th>
                  <th>延迟 p50/p95</th>
                  <th>TTS</th>
                  <th>LLM</th>
                  <th>每小时</th>
                  <th>轮播占比</th>
                  <th>音频故障</th>
                  <th>报错</th>
                </tr>
              </thead>
              <tbody>
                {[...days].reverse().map((d) => (
                  <tr key={d.date} className={d.date === day?.date ? 'is-selected' : ''} onClick={() => setSelected(d.date)}>
                    <td>{d.date}</td>
                    <td>{hours(d.onlineMinutes)}</td>
                    <td>{int(d.audience.uniqueViewers)}</td>
                    <td>{d.audience.danmaku}</td>
                    <td>{pct(d.replies.answerRate)}</td>
                    <td>{latencyText(d.replies.e2e)}</td>
                    <td>{yuan(d.cost.ttsCny)}</td>
                    <td>{yuan(d.cost.llmCny)}</td>
                    <td>{d.cost.perOnlineHourCny === null ? '—' : yuan(d.cost.perOnlineHourCny)}</td>
                    <td>{pct(d.standbyRatio)}</td>
                    <td>{d.health.audioOutageMinutes > 0 ? `${d.health.audioOutageMinutes} 分钟` : '—'}</td>
                    <td>{d.health.runtimeErrors}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="admin-hint">
            过完的日子会归档到直播机 data/analytics/（不随原始日志 14 天清理），本机 <code>ops/live.sh sync-logs</code> 会一并拉回长期保存。
          </p>
        </>
      )}
    </section>
  );
}
