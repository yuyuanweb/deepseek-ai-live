import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { decodePackets, encodePacket, Op } from './packet';

export interface BiliCommand {
  cmd: string;
  data: Record<string, unknown>;
}

interface DanmakuSocketEvents {
  command: [BiliCommand];
  close: [reason: string];
}

const HEARTBEAT_INTERVAL_MS = 30_000;
const AUTH_TIMEOUT_MS = 10_000;

/** 弹幕长连：鉴权 → 每 30 秒心跳 → 推送 cmd 消息 */
export class BiliDanmakuSocket extends EventEmitter<DanmakuSocketEvents> {
  private ws: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  /** 鉴权成功后 resolve */
  connect(url: string, authBody: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.binaryType = 'nodebuffer';
      const authTimer = setTimeout(() => {
        reject(new Error('弹幕长连鉴权超时'));
        ws.terminate();
      }, AUTH_TIMEOUT_MS);

      ws.on('open', () => ws.send(encodePacket(Op.AUTH, authBody)));
      ws.on('message', (data: Buffer) => {
        for (const packet of decodePackets(data)) {
          if (packet.op === Op.AUTH_REPLY) {
            clearTimeout(authTimer);
            const { code } = JSON.parse(packet.body.toString('utf8')) as { code: number };
            if (code !== 0) {
              reject(new Error(`弹幕长连鉴权失败 code=${code}`));
              ws.close();
              return;
            }
            this.startHeartbeat();
            resolve();
          } else if (packet.op === Op.MESSAGE) {
            this.emitCommand(packet.body);
          }
        }
      });
      ws.on('close', (code) => {
        clearTimeout(authTimer);
        this.stopHeartbeat();
        reject(new Error(`弹幕长连已关闭 code=${code}`));
        this.emit('close', `code=${code}`);
      });
      ws.on('error', () => {
        // close 事件会随后触发，统一在 close 中处理
      });
    });
  }

  close(): void {
    this.stopHeartbeat();
    this.ws?.removeAllListeners('close');
    this.ws?.close();
    this.ws = null;
  }

  private emitCommand(body: Buffer): void {
    try {
      this.emit('command', JSON.parse(body.toString('utf8')) as BiliCommand);
    } catch {
      // 忽略无法解析的消息
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => this.ws?.send(encodePacket(Op.HEARTBEAT)), HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
}
