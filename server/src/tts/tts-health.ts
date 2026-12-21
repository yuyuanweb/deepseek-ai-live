import type { Alerter } from '../budget/alerter';

/** 连续这么多次语音合成失败就告警；偶发一两次不打扰 */
const FAILURES_TO_ALERT = 3;
/** 时好时坏时，两次故障告警至少隔多久 */
const ALERT_COOLDOWN_MS = 10 * 60_000;

/**
 * 语音合成告警：合成失败时只有字幕没有声音，但无人轮播用的是缓存语音，画面和声音看着都正常，
 * 看门狗和画面端音频监控都发现不了。12-06 豆包欠费 403 了 3 小时 41 分钟，观众说「回复我的时候没声音了」才知道。
 */
export class TtsHealthMonitor {
  private failures = 0;
  private lastAlertAt = 0;
  private alerted = false;

  constructor(private readonly alerter: Pick<Alerter, 'send'>) {}

  /** error 为 null 表示合成成功 */
  onResult(error: string | null, now = Date.now()): void {
    if (error === null) {
      this.failures = 0;
      if (this.alerted) void this.alerter.send('语音合成已恢复，观众回复有声音了。');
      this.alerted = false;
      return;
    }
    this.failures += 1;
    if (this.alerted || this.failures < FAILURES_TO_ALERT || now - this.lastAlertAt < ALERT_COOLDOWN_MS) return;
    this.lastAlertAt = now;
    this.alerted = true;
    void this.alerter.send(
      `语音合成连续 ${this.failures} 次失败，观众回复和欢迎语现在没有声音（轮播用缓存，听起来正常）。` +
        `请检查语音服务余额、资源包和密钥（豆包 403 多半是欠费）。错误：${error.slice(0, 160)}`,
    );
  }
}
