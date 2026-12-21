import type { Alerter } from '../budget/alerter';

/** 某个画面端 1 分钟内报这么多次音频失败，就认为推流在静音 */
const ERRORS_TO_ALERT = 5;
const WINDOW_MS = 60_000;
/** 同一问题告警后至少隔多久再告警 */
const ALERT_COOLDOWN_MS = 10 * 60_000;

/**
 * 画面端音频健康监控：OBS 里的画面播放失败时，画面照常动、观众却听不到声音，
 * 服务端日志里看不出异常，必须靠画面端上报的 audio_error 主动告警。
 */
export class AudioHealthMonitor {
  private readonly hits = new Map<string, number[]>();
  private lastAlertAt = 0;

  constructor(private readonly alerter: Pick<Alerter, 'send'>) {}

  onAudioError(clientId: string, error: string, now = Date.now()): void {
    const recent = (this.hits.get(clientId) ?? []).filter((t) => now - t < WINDOW_MS);
    recent.push(now);
    this.hits.set(clientId, recent);
    // 只留最近有错的画面端，避免 Map 无限增长
    for (const [id, times] of this.hits) {
      if (id !== clientId && times.every((t) => now - t >= WINDOW_MS)) this.hits.delete(id);
    }
    if (recent.length < ERRORS_TO_ALERT || now - this.lastAlertAt < ALERT_COOLDOWN_MS) return;
    this.lastAlertAt = now;
    void this.alerter.send(
      `画面端 ${clientId} 1 分钟内音频播放失败 ${recent.length} 次，直播可能没有声音（画面会自动重建播放器/刷新）。` +
        `如持续，请在 OBS 里刷新浏览器源。错误：${error.slice(0, 120)}`,
    );
  }
}
