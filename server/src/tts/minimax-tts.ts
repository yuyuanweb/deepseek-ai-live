import type { AudioClip } from '@bcdh/shared';
import type { BudgetGuard } from '../budget/budget-guard';
import { minimaxCostCny } from '../budget/pricing';
import type { TtsConfig } from '../config';
import type { Logger } from '../core/logger';
import { ttsFetchSignal, type SpeechSynthesizer, type SynthesizeOptions, type TtsResult } from './speech-synthesizer';

type MiniMaxConfig = Extract<TtsConfig, { provider: 'minimax' }>;

interface T2aResponse {
  data?: { audio?: string };
  extra_info?: { audio_length?: number; usage_characters?: number };
  base_resp?: { status_code: number; status_msg: string };
}

/** MiniMax 同步语音合成 https://platform.minimax.cn/docs/api-reference/speech-t2a-http */
export class MiniMaxTts implements SpeechSynthesizer {
  constructor(
    private readonly config: MiniMaxConfig,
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
      return { clip: null, meta: { provider: 'minimax', outcome: 'aborted', latencyMs: 0, inputChars } };
    }
    if (this.budget.level === 'halted') {
      return { clip: null, meta: { provider: 'minimax', outcome: 'skipped_budget_halted', latencyMs: 0, inputChars } };
    }
    try {
      const res = await fetch(`${this.config.baseURL}/v1/t2a_v2`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.config.apiKey}` },
        body: JSON.stringify({
          model: this.config.model,
          text,
          stream: false,
          voice_setting: { voice_id: this.config.voiceId, speed: 1.05, vol: 1, pitch: 0 },
          audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
        }),
        signal: ttsFetchSignal(10_000, options?.signal),
      });
      const body = (await res.json()) as T2aResponse;
      if (body.base_resp?.status_code !== 0 || !body.data?.audio) {
        this.logger.error({ status: res.status, resp: body.base_resp }, 'MiniMax 语音合成失败');
        return {
          clip: null,
          meta: {
            provider: 'minimax',
            outcome: 'error',
            latencyMs: Date.now() - startedAt,
            inputChars,
            error: {
              status: res.status,
              code: body.base_resp?.status_code,
              message: body.base_resp?.status_msg ?? 'minimax tts failed',
            },
          },
        };
      }

      const billedChars = body.extra_info?.usage_characters ?? text.length * 2;
      const costCny = minimaxCostCny(this.config.model, billedChars);
      this.budget.record(`tts:${this.config.model}`, costCny);

      const audioBuf = Buffer.from(body.data.audio, 'hex');
      const durationMs = body.extra_info?.audio_length ?? 0;
      return {
        clip: { mime: 'audio/mpeg', base64: audioBuf.toString('base64'), durationMs },
        meta: {
          provider: 'minimax',
          outcome: 'synthesized',
          latencyMs: Date.now() - startedAt,
          inputChars,
          billedChars,
          costCny: Math.round(costCny * 10_000) / 10_000,
          audioBytes: audioBuf.length,
          durationMs,
        },
      };
    } catch (err) {
      if (options?.signal?.aborted) {
        return {
          clip: null,
          meta: { provider: 'minimax', outcome: 'aborted', latencyMs: Date.now() - startedAt, inputChars },
        };
      }
      this.logger.error({ err }, 'MiniMax 语音合成异常');
      return {
        clip: null,
        meta: {
          provider: 'minimax',
          outcome: 'error',
          latencyMs: Date.now() - startedAt,
          inputChars,
          error: { message: err instanceof Error ? err.message : String(err) },
        },
      };
    }
  }
}
