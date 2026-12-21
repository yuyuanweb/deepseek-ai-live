/**
 * 在直播机上控制 OBS 推流。一般不直接调用，由本机 `ops/live.sh obs <status|start|stop>` 通过 SSH 转发。
 * 只读 .env 里的 OBS_WS_URL / OBS_WS_PASSWORD，不加载整套服务配置，服务没起来时也能用。
 */
import { config as loadDotenv } from 'dotenv';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeStream as describe, getStreamStatus, setStreaming, type ObsOptions } from '../obs/obs-client';

loadDotenv({ path: resolve(fileURLToPath(new URL('../../../', import.meta.url)), '.env'), quiet: true });

const opts: ObsOptions = {
  url: process.env.OBS_WS_URL?.trim() || 'ws://127.0.0.1:4455',
  password: process.env.OBS_WS_PASSWORD?.trim() || undefined,
};

const action = process.argv[2] ?? 'status';
try {
  if (action === 'status') {
    const s = await getStreamStatus(opts);
    console.log(describe(s));
    process.exitCode = s.reachable ? 0 : 2;
  } else if (action === 'start' || action === 'stop') {
    console.log(describe(await setStreaming(opts, action === 'start')));
  } else {
    console.error('用法：obs.ts status|start|stop');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(`错误：${(err as Error).message}`);
  process.exitCode = 1;
}
