import type { Alerter } from '../budget/alerter';
import type { LiveStatus, LiveStatusDetail } from './types';

/** 一直没开播时，每隔多久再提醒一次 */
const REMIND_EVERY_MS = 3 * 60 * 60_000;

function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

/**
 * 开播状态告警：全天在播的直播间下播了（被切断、断流、手动下播），服务和弹幕连接照常，
 * 看门狗看不出来。12-06 18:34 直播被切断，16 小时没人发现。
 */
export class LiveStatusMonitor {
  private onAir: boolean | null = null;
  private offSince = 0;
  /** 下播是本进程亲眼看到的（之前在播）；服务启动时就没在播的话，不知道是什么时候停的 */
  private offSinceKnown = false;
  private lastAlertAt = 0;

  constructor(private readonly alerter: Pick<Alerter, 'send'>) {}

  /** 每次收到开播状态（含巡检）后调用，onAir 为导演处理后的当前状态 */
  update(onAir: boolean, status: LiveStatus, detail?: LiveStatusDetail, now = Date.now()): void {
    const prev = this.onAir;
    this.onAir = onAir;
    if (onAir) {
      if (prev === false) {
        const span = formatDuration(now - this.offSince);
        void this.alerter.send(`直播间已恢复开播（${this.offSinceKnown ? `停播 ${span}` : `服务启动前就已停播，至少停了 ${span}`}）。`);
      }
      return;
    }
    const locked = detail?.roomLocked ? '，房间显示已被封禁' : '';
    if (prev !== false) {
      this.offSince = now;
      this.offSinceKnown = prev === true;
      this.lastAlertAt = now;
      const how = status === 'end' ? '收到 B 站下播通知' : prev === null ? '服务启动后巡检发现直播间没在播' : '巡检发现直播间没在播';
      void this.alerter.send(
        `直播间已下播：${how}${locked}。不是主动下播的话，请看 B 站直播中心有没有切断或违规通知，在 OBS 里重新开始推流，必要时换新的推流码。`,
      );
      return;
    }
    if (now - this.lastAlertAt >= REMIND_EVERY_MS) {
      this.lastAlertAt = now;
      void this.alerter.send(`直播间仍未开播，已停播${this.offSinceKnown ? '' : '至少'} ${formatDuration(now - this.offSince)}${locked}。`);
    }
  }
}
