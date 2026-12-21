import type { BilibiliConfig } from '../../../config';
import { signBiliRequest } from './signer';

const API_BASE = 'https://live-open.biliapi.com';

export interface BiliStartResult {
  gameId: string;
  wssLinks: string[];
  authBody: string;
  roomId: number;
  anchorName: string;
}

export class BiliApiError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(`B 站开放平台错误 ${code}: ${message}`);
  }
}

interface BiliResponse<T> {
  code: number;
  message: string;
  data: T;
}

interface StartData {
  game_info: { game_id: string };
  websocket_info: { auth_body: string; wss_link: string[] };
  anchor_info: { room_id: number; uname: string };
}

/** B 站直播开放平台「互动玩法」接口 https://open-live.bilibili.com/ */
export class BiliOpenApi {
  constructor(private readonly config: BilibiliConfig) {}

  async start(): Promise<BiliStartResult> {
    const data = await this.post<StartData>('/v2/app/start', { code: this.config.anchorCode, app_id: this.config.appId });
    return {
      gameId: data.game_info.game_id,
      wssLinks: data.websocket_info.wss_link,
      authBody: data.websocket_info.auth_body,
      roomId: data.anchor_info.room_id,
      anchorName: data.anchor_info.uname,
    };
  }

  /** 每 20 秒调用一次，超过 60 秒无心跳平台会关闭长连 */
  async heartbeat(gameId: string): Promise<void> {
    await this.post('/v2/app/heartbeat', { game_id: gameId });
  }

  async end(gameId: string): Promise<void> {
    await this.post('/v2/app/end', { app_id: this.config.appId, game_id: gameId });
  }

  private async post<T>(path: string, payload: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify(payload);
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: signBiliRequest(body, this.config.accessKeyId, this.config.accessKeySecret),
      body,
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json()) as BiliResponse<T>;
    if (json.code !== 0) throw new BiliApiError(json.code, json.message);
    return json.data;
  }
}

export interface RoomLiveState {
  live: boolean;
  /** 房间被封禁 */
  locked: boolean;
}

/**
 * 查房间当前是否在播（B 站公开接口，不需要开放平台签名）。
 * live_status：0 未开播，1 直播中，2 轮播（放录像，不算在播）
 */
export async function fetchRoomLiveState(roomId: number): Promise<RoomLiveState> {
  const res = await fetch(`https://api.live.bilibili.com/room/v1/Room/room_init?id=${roomId}`, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(8_000),
  });
  const json = (await res.json()) as BiliResponse<{ live_status: number; is_locked: boolean }>;
  if (json.code !== 0) throw new BiliApiError(json.code, json.message);
  return { live: json.data.live_status === 1, locked: Boolean(json.data.is_locked) };
}
