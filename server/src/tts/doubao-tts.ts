import { randomUUID } from 'node:crypto';
import type { AudioClip } from '@bcdh/shared';
import type { BudgetGuard } from '../budget/budget-guard';
import { doubaoCostCny } from '../budget/pricing';
import type { TtsConfig } from '../config';
import type { Logger } from '../core/logger';
import { ttsFetchSignal, type SpeechSynthesizer, type SynthesizeOptions, type TtsResult } from './speech-synthesizer';

type DoubaoConfig = Extract<TtsConfig, { provider: 'doubao' }>;

const ENDPOINT = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';
const DONE_CODE = 20_000_000;
/** 固定码率，才能从音频字节数算出时长 */
const MP3_BIT_RATE = 64_000;

interface DoubaoChunk {
  code: number;
  message?: string;
  data?: string | null;
  usage?: { text_words?: number };
}

/** 响应是若干 JSON 对象首尾相接（不保证有换行），按括号深度切分 */
function splitJsonObjects(text: string): string[] {
  const objects: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0 && start >= 0) objects.push(text.slice(start, i + 1));
    }
  }
  return objects;
}

/** 豆包语音合成模型 2.0，HTTP 单向流式 https://www.volcengine.com/docs/6561/1598757 */
export class DoubaoTts implements SpeechSynthesizer {
  constructor(
    private readonly config: DoubaoConfig,
    private readonly budget: BudgetGuard,
    private readonly logger: Logger,
  ) {}

  async synthesize(text: string, options?: SynthesizeOptions): Promise<AudioClip | null> {
    return (await this.synthesizeWithMeta(text, options)).clip;
  }

  async synthesizeWithMeta(text: string, options?: SynthesizeOptions): Promise<TtsResult> {
    const startedAt = Date.now();
    const inputChars = Array.from(text).length;
    if (options?.signal?.aborted) {
      return { clip: null, meta: { provider: 'doubao', outcome: 'aborted', latencyMs: 0, inputChars } };
    }
    if (this.budget.level === 'halted') {
      return { clip: null, meta: { provider: 'doubao', outcome: 'skipped_budget_halted', latencyMs: 0, inputChars } };
    }
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          user: { uid: 'ai-live' },
          req_params: {
            text,
            speaker: this.config.speaker,
            audio_params: { format: 'mp3', sample_rate: 24_000, bit_rate: MP3_BIT_RATE, speech_rate: this.config.speechRate },
          },
        }),
        signal: ttsFetchSignal(15_000, options?.signal),
      });

      const body = await res.text();
      const chunks = splitJsonObjects(body).flatMap((s) => {
        try {
          return [JSON.parse(s) as DoubaoChunk];
        } catch {
          return [];
        }
      });
      const failed = chunks.find((c) => c.code !== 0 && c.code !== DONE_CODE);
      const done = chunks.find((c) => c.code === DONE_CODE);
      if (!res.ok || failed || !done) {
        const logId = res.headers.get('X-Tt-Logid');
        // 欠费、鉴权失败时返回的不是流式分片，要把原文记下来才知道原因（12-06 欠费 403 时日志里只有状态码）
        const errorBody = res.ok ? undefined : body.trim().slice(0, 300) || undefined;
        this.logger.error(
          { status: res.status, logId, code: failed?.code, message: failed?.message, body: errorBody },
          '豆包语音合成失败',
        );
        return {
          clip: null,
          meta: {
            provider: 'doubao',
            outcome: 'error',
            latencyMs: Date.now() - startedAt,
            inputChars,
            error: {
              status: res.status,
              code: failed?.code,
              logId,
              message: failed?.message ?? (errorBody ? `HTTP ${res.status}: ${errorBody.slice(0, 160)}` : `doubao tts failed (HTTP ${res.status})`),
            },
          },
        };
      }

      const audio = Buffer.concat(chunks.filter((c) => c.data).map((c) => Buffer.from(c.data!, 'base64')));
      if (!audio.length) {
        return {
          clip: null,
          meta: {
            provider: 'doubao',
            outcome: 'error',
            latencyMs: Date.now() - startedAt,
            inputChars,
            error: { message: 'empty audio buffer' },
          },
        };
      }

      const billedChars = done.usage?.text_words ?? inputChars;
      const costCny = doubaoCostCny(billedChars, this.config.pricePer10kChars);
      this.budget.record(`tts:doubao-${this.config.resourceId}`, costCny);

      const durationMs = Math.round((audio.length * 8 * 1000) / MP3_BIT_RATE);
      return {
        clip: { mime: 'audio/mpeg', base64: audio.toString('base64'), durationMs },
        meta: {
          provider: 'doubao',
          outcome: 'synthesized',
          latencyMs: Date.now() - startedAt,
          inputChars,
          billedChars,
          costCny: Math.round(costCny * 10_000) / 10_000,
          audioBytes: audio.length,
          durationMs,
        },
      };
    } catch (err) {
      if (options?.signal?.aborted) {
        return {
          clip: null,
          meta: { provider: 'doubao', outcome: 'aborted', latencyMs: Date.now() - startedAt, inputChars },
        };
      }
      this.logger.error({ err }, '豆包语音合成异常');
      return {
        clip: null,
        meta: {
          provider: 'doubao',
          outcome: 'error',
          latencyMs: Date.now() - startedAt,
          inputChars,
          error: { message: err instanceof Error ? err.message : String(err) },
        },
      };
    }
  }

  private headers(): Record<string, string> {
    const auth: Record<string, string> =
      this.config.auth.kind === 'apiKey'
        ? { 'X-Api-Key': this.config.auth.apiKey }
        : { 'X-Api-App-Id': this.config.auth.appId, 'X-Api-Access-Key': this.config.auth.accessToken };
    return {
      ...auth,
      'X-Api-Resource-Id': this.config.resourceId,
      'X-Api-Request-Id': randomUUID(),
      'X-Control-Require-Usage-Tokens-Return': 'text_words',
      'Content-Type': 'application/json',
    };
  }
}
