import type { AudioClip } from '@bcdh/shared';
import type { BudgetGuard } from '../budget/budget-guard';
import type { TtsConfig } from '../config';
import type { Logger } from '../core/logger';
import { DeepSeekTts } from './deepseek-tts';
import { DoubaoTts } from './doubao-tts';
import { MiniMaxTts } from './minimax-tts';
import type { TtsDiskCache } from './tts-cache';

export interface SynthesizeOptions {
  /**
   * 重要语音标记（技术提问、礼物、醒目留言、管理员插话）：
   * - true：在预算 degraded 降级态下仍允许付费合成
   * - false/省略：在 degraded 降级态下仅复用本地缓存，未命中时降级为纯字幕以延长直播续航
   */
  priority?: boolean;
  /** 可选取消信号（例如无人轮播在合成中途被真人弹幕打断） */
  signal?: AbortSignal;
}

export function ttsFetchSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

export type TtsOutcome =
  | 'cache_hit'
  | 'synthesized'
  | 'skipped_disabled'
  | 'skipped_muted'
  | 'skipped_empty'
  | 'skipped_budget_halted'
  | 'skipped_budget_degraded'
  | 'aborted'
  | 'error';

export interface TtsErrorDetail {
  status?: number;
  code?: number | string;
  logId?: string | null;
  message: string;
}

export interface TtsMeta {
  provider: TtsConfig['provider'];
  outcome: TtsOutcome;
  latencyMs: number;
  inputChars: number;
  billedChars?: number;
  costCny?: number;
  audioBytes?: number;
  durationMs?: number;
  error?: TtsErrorDetail;
}

export interface TtsResult {
  clip: AudioClip | null;
  meta: TtsMeta;
}

export function base64ByteLength(base64: string): number {
  const len = base64.length;
  if (!len) return 0;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((len * 3) / 4) - padding;
}

export interface SpeechSynthesizer {
  /** 合成失败或未启用时返回 null，由调用方降级为纯字幕 */
  synthesize(text: string, options?: SynthesizeOptions): Promise<AudioClip | null>;
  /** 返回音频片段与详细合成诊断元数据 */
  synthesizeWithMeta(text: string, options?: SynthesizeOptions): Promise<TtsResult>;
}

class SilentTts implements SpeechSynthesizer {
  async synthesize(): Promise<null> {
    return null;
  }

  async synthesizeWithMeta(text: string): Promise<TtsResult> {
    return {
      clip: null,
      meta: { provider: 'none', outcome: 'skipped_disabled', latencyMs: 0, inputChars: Array.from(text).length },
    };
  }
}

/** 清理不适合直接朗读的符号（如点名用的 @、偶发的 markdown 符号），字幕仍保留原文 */
export function sanitizeTtsText(text: string): string {
  return text
    .replace(/[@＠]+/g, '')
    .replace(/[`*_~]+/g, '')
    .replace(/([一-龥])\s+([一-龥])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function cacheNamespaceOf(config: TtsConfig): string {
  switch (config.provider) {
    case 'deepseek':
      return `deepseek:${config.voiceId}`;
    case 'doubao':
      return `doubao:${config.resourceId}:${config.speaker}:${config.speechRate}`;
    case 'minimax':
      return `minimax:${config.model}:${config.voiceId}`;
    default:
      return 'none';
  }
}

/** 第一次失败在这么短时间内返回的才重试 */
const RETRY_WITHIN_MS = 5_000;

function isTransientTtsError(error: TtsErrorDetail | undefined): boolean {
  if (!error) return false;
  if (error.status !== undefined) return error.status >= 500;
  return !/abort|timeout/i.test(error.message);
}

/** 缓存 + 降级保护层：优先命中本地音频缓存（0 费用），未命中时按预算等级决定是否发起付费合成 */
class CachedGuardedTts implements SpeechSynthesizer {
  constructor(
    private readonly inner: SpeechSynthesizer,
    private readonly provider: TtsConfig['provider'],
    private readonly namespace: string,
    private readonly cache: TtsDiskCache | null,
    private readonly budget: BudgetGuard,
    private readonly logger: Logger,
    private readonly onResult?: TtsResultListener,
  ) {}

  async synthesize(text: string, options?: SynthesizeOptions): Promise<AudioClip | null> {
    return (await this.synthesizeWithMeta(text, options)).clip;
  }

  async synthesizeWithMeta(text: string, options?: SynthesizeOptions): Promise<TtsResult> {
    const startedAt = Date.now();
    const inputChars = Array.from(text).length;
    if (options?.signal?.aborted) {
      return { clip: null, meta: { provider: this.provider, outcome: 'aborted', latencyMs: 0, inputChars } };
    }
    const cached = await this.cache?.get(this.namespace, text);
    if (options?.signal?.aborted) {
      return {
        clip: null,
        meta: { provider: this.provider, outcome: 'aborted', latencyMs: Date.now() - startedAt, inputChars },
      };
    }
    if (cached) {
      this.logger.debug({ chars: text.length, namespace: this.namespace }, 'TTS 命中本地缓存（0 费用）');
      return {
        clip: cached,
        meta: {
          provider: this.provider,
          outcome: 'cache_hit',
          latencyMs: Date.now() - startedAt,
          inputChars,
          billedChars: 0,
          costCny: 0,
          audioBytes: base64ByteLength(cached.base64),
          durationMs: cached.durationMs,
        },
      };
    }

    if (this.budget.level === 'halted') {
      return {
        clip: null,
        meta: { provider: this.provider, outcome: 'skipped_budget_halted', latencyMs: Date.now() - startedAt, inputChars },
      };
    }
    if (this.budget.level === 'degraded' && !options?.priority) {
      this.logger.debug({ chars: text.length }, '预算降级态：普通台词跳过付费 TTS，降级为纯字幕');
      return {
        clip: null,
        meta: { provider: this.provider, outcome: 'skipped_budget_degraded', latencyMs: Date.now() - startedAt, inputChars },
      };
    }

    let res = await this.inner.synthesizeWithMeta(text, options);
    // 偶发的失败（没返回音频、服务端 5xx）马上重试一次：12-08 三次失败里两次是「empty audio buffer」。
    // 4xx（欠费 403、限流 429）重试也没用；已经等了很久的（比如超时）也不重试，免得这句话拖得更久
    if (res.meta.outcome === 'error' && isTransientTtsError(res.meta.error) && !options?.signal?.aborted && Date.now() - startedAt < RETRY_WITHIN_MS) {
      this.logger.warn({ error: res.meta.error?.message }, 'TTS 偶发失败，重试一次');
      res = await this.inner.synthesizeWithMeta(text, options);
    }
    if (res.clip) void this.cache?.set(this.namespace, text, res.clip);
    if (res.meta.outcome === 'synthesized') this.onResult?.(null);
    else if (res.meta.outcome === 'error') this.onResult?.(res.meta.error?.message ?? 'unknown error');
    return {
      clip: res.clip,
      meta: { ...res.meta, latencyMs: Date.now() - startedAt },
    };
  }
}

class SanitizingTts implements SpeechSynthesizer {
  constructor(
    private readonly inner: SpeechSynthesizer,
    private readonly provider: TtsConfig['provider'],
  ) {}

  synthesize(text: string, options?: SynthesizeOptions): Promise<AudioClip | null> {
    const cleaned = sanitizeTtsText(text);
    if (!cleaned) return Promise.resolve(null);
    return this.inner.synthesize(cleaned, options);
  }

  synthesizeWithMeta(text: string, options?: SynthesizeOptions): Promise<TtsResult> {
    const cleaned = sanitizeTtsText(text);
    if (!cleaned) {
      return Promise.resolve({
        clip: null,
        meta: { provider: this.provider, outcome: 'skipped_empty', latencyMs: 0, inputChars: 0 },
      });
    }
    return this.inner.synthesizeWithMeta(cleaned, options);
  }
}

/** 每次真正调用语音服务后的结果（不含缓存命中、预算跳过、取消）：成功为 null，失败为错误信息 */
export type TtsResultListener = (error: string | null) => void;

export function createSpeechSynthesizer(
  config: TtsConfig,
  budget: BudgetGuard,
  logger: Logger,
  cache: TtsDiskCache | null = null,
  onResult?: TtsResultListener,
): SpeechSynthesizer {
  let base: SpeechSynthesizer;
  switch (config.provider) {
    case 'deepseek':
      base = new DeepSeekTts(config, budget, logger);
      break;
    case 'doubao':
      base = new DoubaoTts(config, budget, logger);
      break;
    case 'minimax':
      base = new MiniMaxTts(config, budget, logger);
      break;
    default:
      return new SilentTts();
  }
  const guarded = new CachedGuardedTts(base, config.provider, cacheNamespaceOf(config), cache, budget, logger, onResult);
  return new SanitizingTts(guarded, config.provider);
}
