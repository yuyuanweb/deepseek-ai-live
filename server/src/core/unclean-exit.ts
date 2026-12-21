import { readFileSync, writeFileSync } from 'node:fs';
import type { Alerter } from '../budget/alerter';
import { toBeijing } from './time';

/**
 * launchd 会把崩溃的进程自动拉起来，画面恢复了也就没人知道崩过：启动时发现上次没正常退出就告警。
 * 启动阶段反复崩溃时每次都会走到这里，30 分钟内只报一次
 */
export function checkUncleanExit(
  marker: string,
  alerter: Pick<Alerter, 'send'>,
  cooldownMs: number,
  now = Date.now(),
  /** 看门狗留下的卡死诊断，有的话跟着告警一起发 */
  detail?: string,
): void {
  let alertedAt: number | null = null;
  try {
    const prev = JSON.parse(readFileSync(marker, 'utf8')) as { startedAt?: string; alertedAt?: number | null };
    alertedAt = prev.alertedAt ?? null;
    if (alertedAt === null || now - alertedAt >= cooldownMs) {
      alertedAt = now;
      void alerter.send(
        `服务上次没有正常退出（崩溃、被强杀或直播机断电重启，上次启动于 ${prev.startedAt ? toBeijing(new Date(prev.startedAt)).toISOString().slice(5, 16).replace('T', ' ') : '未知'}），已自动重新启动。${detail ? `${detail}。` : ''}排查：ops/live.sh logs stderr、ops/live.sh errors`,
      );
    }
  } catch {
    // 没有标记文件：上次是正常退出或首次启动
  }
  try {
    writeFileSync(marker, JSON.stringify({ startedAt: new Date(now).toISOString(), alertedAt }));
  } catch {
    // 写不了只是少一个告警，不影响直播
  }
}
