import type { Alerter } from '../budget/alerter';

/** 主备模型都失败才算一次；连续这么多次就告警，偶发一次不打扰 */
const FAILURES_TO_ALERT = 2;
/** 时好时坏时，两次故障告警至少隔多久 */
const ALERT_COOLDOWN_MS = 10 * 60_000;
/**
 * 主模型连续失败这么多次（备用模型在顶着）就告警。主模型失败后 60 秒内直接走备用，
 * 所以 3 次至少跨 2 分钟，偶发一次超时不会报
 */
const PRIMARY_FAILURES_TO_ALERT = 3;

/** 大模型答不了时画面和语音照常，看门狗也显示正常，必须主动告警 */
export class LlmHealthMonitor {
  private failures = 0;
  private lastAlertAt = 0;
  private alerted = false;
  private primaryFailures = 0;
  private primaryAlerted = false;

  constructor(private readonly alerter: Pick<Alerter, 'send'>) {}

  /**
   * 主模型额度用完、欠费时备用模型会顶上，观众察觉不到，但要有人去充值或等额度重置
   * （11-27 主模型余额不足、12-04 五小时额度用完都是这样过去的）
   */
  onPrimaryResult(model: string, error: string | null): void {
    if (error === null) {
      this.primaryFailures = 0;
      if (this.primaryAlerted) void this.alerter.send(`主模型 ${model} 已恢复。`);
      this.primaryAlerted = false;
      return;
    }
    this.primaryFailures += 1;
    if (this.primaryAlerted || this.primaryFailures < PRIMARY_FAILURES_TO_ALERT) return;
    this.primaryAlerted = true;
    void this.alerter.send(
      `主模型 ${model} 连续 ${this.primaryFailures} 次调用失败，现在由备用模型回答观众，回复正常。请检查主模型的额度、余额和密钥。错误：${error.slice(0, 160)}`,
    );
  }

  /** error 为 null 表示调用成功 */
  onResult(error: string | null, now = Date.now()): void {
    if (error === null) {
      this.failures = 0;
      if (this.alerted) void this.alerter.send('大模型已恢复，可以正常回答观众了。');
      this.alerted = false;
      return;
    }
    this.failures += 1;
    if (this.alerted || this.failures < FAILURES_TO_ALERT || now - this.lastAlertAt < ALERT_COOLDOWN_MS) return;
    this.lastAlertAt = now;
    this.alerted = true;
    void this.alerter.send(
      `大模型连续 ${this.failures} 次调用失败（主模型和备用模型都不可用），现在答不了观众的问题。请检查额度、余额和密钥。错误：${error.slice(0, 120)}`,
    );
  }
}
