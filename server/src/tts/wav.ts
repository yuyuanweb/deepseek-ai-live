/** 从 WAV 头算时长：遍历 RIFF 块，找到 fmt 和 data。不是合法 WAV 时返回 null */
export function wavDurationMs(wav: Buffer): number | null {
  if (wav.length < 12 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE') return null;

  let byteRate = 0;
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = wav.toString('latin1', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= wav.length) byteRate = wav.readUInt32LE(body + 8);
    if (id === 'data') {
      if (!byteRate) return null;
      // 流式写出的 WAV，data 大小可能是占位值，以实际字节数为准
      const dataBytes = Math.min(size, wav.length - body);
      return Math.round((dataBytes * 1000) / byteRate);
    }
    offset = body + size + (size % 2);
  }
  return null;
}
