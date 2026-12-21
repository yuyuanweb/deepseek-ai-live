import type { Alerter } from '../budget/alerter';

/**
 * 「持续一段时间才算故障」的告警：条件成立满 thresholdMs 才告警一次，恢复后再通知一次。
 * 用于断线、断开这类偶尔闪一下会自己好的情况，避免一闪就报。
 */
export class SustainedAlert {
  private since: number | null = null;
  private alerted = false;

  constructor(
    private readonly alerter: Pick<Alerter, 'send'>,
    private readonly thresholdMs: number,
    private readonly messages: { down: (minutes: number) => string; up: string },
  ) {}

  update(failing: boolean, now = Date.now()): void {
    if (!failing) {
      this.since = null;
      if (this.alerted) void this.alerter.send(this.messages.up);
      this.alerted = false;
      return;
    }
    this.since ??= now;
    if (this.alerted || now - this.since < this.thresholdMs) return;
    this.alerted = true;
    void this.alerter.send(this.messages.down(Math.round((now - this.since) / 60_000)));
  }
}
