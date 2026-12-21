import { brotliDecompressSync, inflateSync } from 'node:zlib';

/**
 * B 站直播长连协议（大端序），Header 固定 16 字节：
 * PacketLength(4) | HeaderLength(2) | Version(2) | Operation(4) | SequenceId(4)
 */
export const Op = {
  HEARTBEAT: 2,
  HEARTBEAT_REPLY: 3,
  MESSAGE: 5,
  AUTH: 7,
  AUTH_REPLY: 8,
} as const;

const HEADER_LENGTH = 16;

const Version = {
  PLAIN: 0,
  HEARTBEAT: 1,
  ZLIB: 2,
  BROTLI: 3,
} as const;

export interface Packet {
  op: number;
  body: Buffer;
}

export function encodePacket(op: number, body: string = ''): Buffer {
  const payload = Buffer.from(body, 'utf8');
  const header = Buffer.alloc(HEADER_LENGTH);
  header.writeUInt32BE(HEADER_LENGTH + payload.length, 0);
  header.writeUInt16BE(HEADER_LENGTH, 4);
  header.writeUInt16BE(Version.HEARTBEAT, 6);
  header.writeUInt32BE(op, 8);
  header.writeUInt32BE(1, 12);
  return Buffer.concat([header, payload]);
}

/** 解析一帧数据，压缩包内可能嵌套多个完整的包，递归展开 */
export function decodePackets(buffer: Buffer): Packet[] {
  const packets: Packet[] = [];
  let offset = 0;
  while (offset + HEADER_LENGTH <= buffer.length) {
    const packetLength = buffer.readUInt32BE(offset);
    const headerLength = buffer.readUInt16BE(offset + 4);
    const version = buffer.readUInt16BE(offset + 6);
    const op = buffer.readUInt32BE(offset + 8);
    // 长度不合法（比如 0）时 offset 不前进，会原地死循环把整个服务卡死；这一帧剩下的直接丢掉
    if (packetLength < HEADER_LENGTH || headerLength < HEADER_LENGTH || headerLength > packetLength || offset + packetLength > buffer.length) break;
    const body = buffer.subarray(offset + headerLength, offset + packetLength);

    if (op === Op.MESSAGE && version === Version.ZLIB) {
      packets.push(...decodePackets(inflateSync(body)));
    } else if (op === Op.MESSAGE && version === Version.BROTLI) {
      packets.push(...decodePackets(brotliDecompressSync(body)));
    } else {
      packets.push({ op, body });
    }
    offset += packetLength;
  }
  return packets;
}
