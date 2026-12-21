import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { pino, type DestinationStream, type Level, type StreamEntry } from 'pino';
import { config } from '../config';
import { beijingDate } from './time';

/** 按北京时间自然日自动切换文件的写入流，写入 <dataDir>/logs/YYYY-MM-DD/runtime.log */
class DailyRuntimeLogStream extends Writable {
  private readonly baseDir: string;
  private currentDate = '';
  private currentStream: WriteStream | null = null;

  constructor(dataDir: string) {
    super();
    this.baseDir = join(dataDir, 'logs');
  }

  private ensureStream(): WriteStream | null {
    const today = beijingDate();
    if (this.currentStream && this.currentDate === today) return this.currentStream;
    this.currentStream?.end();
    this.currentStream = null;
    try {
      const dir = join(this.baseDir, today);
      mkdirSync(dir, { recursive: true });
      const stream = createWriteStream(join(dir, 'runtime.log'), { flags: 'a' });
      stream.on('error', () => {
        // 磁盘异常不影响直播主流程
      });
      this.currentDate = today;
      this.currentStream = stream;
      return stream;
    } catch {
      return null;
    }
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const stream = this.ensureStream();
    if (!stream) {
      callback();
      return;
    }
    if (!stream.write(chunk)) {
      stream.once('drain', () => callback());
    } else {
      callback();
    }
  }

  flushAndClose(): Promise<void> {
    const stream = this.currentStream;
    this.currentStream = null;
    if (!stream) return Promise.resolve();
    return new Promise((resolve) => {
      stream.once('finish', resolve);
      stream.once('error', resolve);
      stream.end();
    });
  }
}

async function createConsoleStream(): Promise<DestinationStream> {
  if (config.isProduction) return process.stdout;
  try {
    const { default: pretty } = await import('pino-pretty');
    return pretty({ translateTime: 'SYS:HH:MM:ss' });
  } catch {
    return process.stdout;
  }
}

const VALID_LEVELS = new Set<Level>(['fatal', 'error', 'warn', 'info', 'debug', 'trace']);
const envLevel = process.env.LOG_LEVEL as Level | undefined;
const level: Level = envLevel && VALID_LEVELS.has(envLevel) ? envLevel : 'info';
const runtimeFileStream = new DailyRuntimeLogStream(config.dataDir);
const consoleStream = await createConsoleStream();

const streams: StreamEntry[] = [
  { level, stream: consoleStream },
  { level, stream: runtimeFileStream },
];

export const logger = pino(
  {
    level,
    timestamp: pino.stdTimeFunctions.isoTime,
  },
  pino.multistream(streams),
);

export function flushLogger(): Promise<void> {
  return runtimeFileStream.flushAndClose();
}

export type Logger = typeof logger;
