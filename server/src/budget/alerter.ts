import type { AppConfig } from '../config';
import type { Logger } from '../core/logger';

type AlertConfig = NonNullable<AppConfig['alert']>;

const PAYLOAD_BUILDERS: Record<AlertConfig['kind'], (text: string) => unknown> = {
  feishu: (text) => ({ msg_type: 'text', content: { text } }),
  wecom: (text) => ({ msgtype: 'text', text: { content: text } }),
};

/** 推送告警到管理员群机器人；未配置 webhook 时只写日志 */
export class Alerter {
  constructor(
    private readonly alert: AppConfig['alert'],
    private readonly logger: Logger,
  ) {}

  async send(text: string): Promise<void> {
    const message = `[AI 直播间] ${text}`;
    this.logger.warn(message);
    if (!this.alert) return;
    try {
      const res = await fetch(this.alert.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(PAYLOAD_BUILDERS[this.alert.kind](message)),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) this.logger.error({ status: res.status }, '告警推送失败');
    } catch (err) {
      this.logger.error({ err }, '告警推送失败');
    }
  }
}
