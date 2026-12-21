import type { AudioClip } from '@bcdh/shared';
import type { BudgetGuard } from '../budget/budget-guard';
import { deepseekTtsCostCny } from '../budget/pricing';
import type { TtsConfig } from '../config';
import type { Logger } from '../core/logger';
import { ttsFetchSignal, type SpeechSynthesizer, type SynthesizeOptions, type TtsResult } from './speech-synthesizer';
import { wavDurationMs } from './wav';

type DeepSeekTtsConfig = Extract<TtsConfig, { provider: 'deepseek' }>;

/** DeepSeek 语音合成，整段合成，响应体是 WAV https://api-docs.deepseek.com/zh-cn/guides/tts/ */
export class DeepSeekTts implements SpeechSynthesizer {
  constructor(
    private readonly config: DeepSeekTtsConfig,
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
      return { clip: null, meta: { provider: 'deepseek', outcome: 'aborted', latencyMs: 0, inputChars } };
    }
    if (this.budget.level === 'halted') {
      return { clip: null, meta: { provider: 'deepseek', outcome: 'skipped_budget_halted', latencyMs: 0, inputChars } };
    }
    try {
      const res = await fetch(`${this.config.baseURL}/v1/tools/tts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice_id: this.config.voiceId, format: 'wav' }),
        signal: ttsFetchSignal(20_000, options?.signal),
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 300);
        this.logger.error({ status: res.status, body }, 'DeepSeek 语音合成失败');
        return {
          clip: null,
          meta: {
            provider: 'deepseek',
            outcome: 'error',
            latencyMs: Date.now() - startedAt,
            inputChars,
            error: { status: res.status, message: body || 'deepseek tts failed' },
          },
        };
      }

      const wav = Buffer.from(await res.arrayBuffer());
      const durationMs = wavDurationMs(wav);
      if (!durationMs) {
        this.logger.error({ bytes: wav.length }, 'DeepSeek 返回的不是有效 WAV');
        return {
          clip: null,
          meta: {
            provider: 'deepseek',
            outcome: 'error',
            latencyMs: Date.now() - startedAt,
            inputChars,
            error: { message: `invalid wav (${wav.length} bytes)` },
          },
        };
      }
      const costCny = deepseekTtsCostCny(text, this.config.discount);
      this.budget.record('tts:deepseek', costCny);
      return {
        clip: { mime: 'audio/wav', base64: wav.toString('base64'), durationMs },
        meta: {
          provider: 'deepseek',
          outcome: 'synthesized',
          latencyMs: Date.now() - startedAt,
          inputChars,
          billedChars: inputChars,
          costCny: Math.round(costCny * 10_000) / 10_000,
          audioBytes: wav.length,
          durationMs,
        },
      };
    } catch (err) {
      if (options?.signal?.aborted) {
        return {
          clip: null,
          meta: { provider: 'deepseek', outcome: 'aborted', latencyMs: Date.now() - startedAt, inputChars },
        };
      }
      this.logger.error({ err }, 'DeepSeek 语音合成异常');
      return {
        clip: null,
        meta: {
          provider: 'deepseek',
          outcome: 'error',
          latencyMs: Date.now() - startedAt,
          inputChars,
          error: { message: err instanceof Error ? err.message : String(err) },
        },
      };
    }
  }
}
