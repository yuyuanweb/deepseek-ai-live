import OpenAI from 'openai';
import type { ChatCompletionCreateParams, ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { CompletionUsage } from 'openai/resources/completions';
import type { BudgetGuard } from '../budget/budget-guard';
import { isKnownModel, llmCostCny, type TokenUsage } from '../budget/pricing';
import type { AppConfig, ModelProfile } from '../config';
import type { Logger } from '../core/logger';
import { SlidingWindowLimiter } from '../core/rate-limiter';
import { beijingDate } from '../core/time';

/** chat：弹幕回复和判题，要快 */
export type LlmRole = 'chat';

export interface LlmRequest {
  messages: ChatCompletionMessageParam[];
  maxTokens: number;
  json?: boolean;
  temperature?: number;
  signal?: AbortSignal;
  /**
   * 仅流式：主模型这么久还没吐出正文就放弃，改用备用模型（备用模型不限时）。
   * 观众在等回复时用：思考模型偶尔首字较慢，或把输出额度全花在思考上
   */
  firstTokenTimeoutMs?: number;
  /** 单次调用总硬超时（毫秒），防止流式长连中途卡死占用主循环；默认取 ROLE_TIMEOUT_MS */
  timeoutMs?: number;
}

export class LlmUnavailableError extends Error {}

export interface LlmCallMeta {
  model: string;
  primaryModel: string;
  usedFallback: boolean;
  fallbackReason?: string;
  latencyMs: number;
  /** 流式时首个正文 token 的耗时 */
  firstTokenMs?: number;
  billing: AppConfig['llm']['billing'];
  cacheHitTokens: number;
  cacheMissTokens: number;
  outputTokens: number;
  cacheHitRate: number | null;
  costCny: number;
}

export interface LlmCompletionResult {
  text: string;
  meta: LlmCallMeta;
}

const ROLE_TIMEOUT_MS: Record<LlmRole, number> = { chat: 45_000 };
/** 主模型失败后多久内直接走备用模型，避免每轮都先撞一次墙再切换（余额不足、限流时尤其明显） */
const PRIMARY_COOLDOWN_MS = 60_000;

export interface LlmStreamHandlers {
  /** 正文增量（不含思考内容） */
  onDelta?: (delta: string, fullText: string) => void;
}

export interface TokenStats {
  date: string;
  tokensToday: number;
  lastModel: string | null;
  lastUsedFallback: boolean;
}

/** DeepSeek 返回 prompt_cache_hit_tokens，其它 OpenAI 兼容厂商返回 prompt_tokens_details.cached_tokens */
type ProviderUsage = CompletionUsage & { prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number };

function toTokenUsage(usage: ProviderUsage): TokenUsage {
  const hit = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
  const miss = usage.prompt_cache_miss_tokens ?? Math.max(usage.prompt_tokens - hit, 0);
  return { cacheHitTokens: hit, cacheMissTokens: miss, outputTokens: usage.completion_tokens };
}

/**
 * 统一的大模型调用入口：
 * - 按预算等级选择模型（降级后走备用模型）
 * - 全局限流，防止异常循环把钱烧光
 * - 每次调用按实际 usage 记账
 */
export class LlmGateway {
  private readonly clients = new Map<string, OpenAI>();
  private readonly limiter = new SlidingWindowLimiter(40, 60_000);
  private primaryDownUntil = 0;
  private primaryDownReason = '';
  private tokens: TokenStats = { date: beijingDate(), tokensToday: 0, lastModel: null, lastUsedFallback: false };
  private readonly tokenListeners = new Set<(stats: TokenStats) => void>();
  /** 每次调用的最终结果（已含备用模型兜底）：成功为 null，失败为错误信息；主动取消不算 */
  onResult: ((error: string | null) => void) | null = null;
  /** 每次实际调用主模型的结果：成功为 null，失败为错误信息（失败后已交给备用模型兜底） */
  onPrimaryResult: ((model: string, error: string | null) => void) | null = null;

  constructor(
    private readonly profiles: AppConfig['llm'],
    private readonly budget: BudgetGuard,
    private readonly logger: Logger,
    initialTokensToday = 0,
  ) {
    this.tokens.tokensToday = initialTokensToday;
    for (const profile of [profiles.chat, profiles.fallback]) {
      if (profile && !isKnownModel(profile.model)) {
        logger.warn({ model: profile.model }, '模型未登记价格，将按偏贵价格估算花费');
      }
    }
  }

  async complete(role: LlmRole, req: LlmRequest): Promise<string> {
    const { text } = await this.completeWithMeta(role, req);
    return text;
  }

  async completeWithMeta(role: LlmRole, req: LlmRequest): Promise<LlmCompletionResult> {
    return this.run(role, req, null);
  }

  /** 流式生成：正文边生成边回调，用于「边想边说」降低首句延迟 */
  async streamWithMeta(role: LlmRole, req: LlmRequest, handlers: LlmStreamHandlers): Promise<LlmCompletionResult> {
    return this.run(role, req, handlers);
  }

  get tokenStats(): TokenStats {
    this.rollTokenDay();
    return { ...this.tokens };
  }

  /** token 统计变化时通知（状态框展示） */
  onTokens(listener: (stats: TokenStats) => void): void {
    this.tokenListeners.add(listener);
  }

  private async run(role: LlmRole, req: LlmRequest, handlers: LlmStreamHandlers | null): Promise<LlmCompletionResult> {
    const profile = this.acquire(role);
    try {
      const result = await this.invokeWithFallback(profile, role, req, handlers);
      this.onResult?.(null);
      return result;
    } catch (err) {
      if (!req.signal?.aborted) this.onResult?.(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  private async invokeWithFallback(
    profile: ModelProfile,
    role: LlmRole,
    req: LlmRequest,
    handlers: LlmStreamHandlers | null,
  ): Promise<LlmCompletionResult> {
    const primaryModel = this.profiles[role].model;
    const fallback = this.profiles.fallback;
    let fallbackReason: string | undefined = profile !== this.profiles[role] ? 'budget_degraded' : undefined;
    // 熔断：主模型刚失败过，冷却期内直接用备用模型
    if (!fallbackReason && fallback && Date.now() < this.primaryDownUntil) {
      profile = fallback;
      fallbackReason = `primary_cooldown: ${this.primaryDownReason}`;
    }
    const startedAt = Date.now();
    let emitted = false;
    const guarded: LlmStreamHandlers | null = handlers
      ? {
          onDelta: (delta, full) => {
            emitted = true;
            handlers.onDelta?.(delta, full);
          },
        }
      : null;
    try {
      // 已经在用备用模型时不限首字时间，再切也没有别的模型可用
      const firstTokenTimeoutMs = fallback && fallback !== profile ? req.firstTokenTimeoutMs : undefined;
      const result = await this.invoke(profile, role, req, primaryModel, profile !== this.profiles[role], fallbackReason, startedAt, guarded, firstTokenTimeoutMs);
      if (profile === this.profiles[role]) this.onPrimaryResult?.(profile.model, null);
      return result;
    } catch (err) {
      // 已经吐出部分内容时不能再换模型重来，否则会说两遍
      if (fallback && fallback !== profile && !req.signal?.aborted && !emitted) {
        const reason = err instanceof Error ? err.message : String(err);
        this.onPrimaryResult?.(profile.model, reason);
        this.primaryDownUntil = Date.now() + PRIMARY_COOLDOWN_MS;
        this.primaryDownReason = reason.slice(0, 120);
        this.logger.warn({ err: reason, from: profile.model, to: fallback.model }, '主模型调用失败，自动切换备用模型兜底');
        return await this.invoke(fallback, role, req, primaryModel, true, reason, startedAt, guarded);
      }
      throw err;
    }
  }

  private async invoke(
    profile: ModelProfile,
    role: LlmRole,
    req: LlmRequest,
    primaryModel: string,
    usedFallback: boolean,
    fallbackReason: string | undefined,
    startedAt: number,
    handlers: LlmStreamHandlers | null,
    firstTokenTimeoutMs?: number,
  ): Promise<LlmCompletionResult> {
    let text = '';
    let rawUsage: ProviderUsage | null = null;
    let firstTokenMs: number | undefined;
    if (handlers) {
      const hardTimeoutMs = req.timeoutMs ?? ROLE_TIMEOUT_MS[role];
      const hardAbort = new AbortController();
      const hardTimer = setTimeout(() => hardAbort.abort(), hardTimeoutMs);
      const firstTokenAbort = firstTokenTimeoutMs ? new AbortController() : null;
      const firstTokenTimer = firstTokenAbort ? setTimeout(() => firstTokenAbort.abort(), firstTokenTimeoutMs) : null;
      const signals = [req.signal, hardAbort.signal, firstTokenAbort?.signal].filter((s): s is AbortSignal => Boolean(s));
      try {
        const stream = await this.client(profile, role).chat.completions.create(
          { ...this.baseParams(profile, req), stream: true, stream_options: { include_usage: true } },
          { signal: AbortSignal.any(signals) },
        );
        for await (const chunk of stream) {
          const delta = chunk.choices[0]?.delta?.content;
          if (delta) {
            if (firstTokenMs === undefined) {
              firstTokenMs = Date.now() - startedAt;
              if (firstTokenTimer) clearTimeout(firstTokenTimer);
            }
            text += delta;
            handlers.onDelta?.(delta, text);
          }
          if (chunk.usage) rawUsage = chunk.usage as ProviderUsage;
        }
      } catch (err) {
        if (firstTokenAbort?.signal.aborted && !req.signal?.aborted) {
          throw new Error(`${profile.model} 超过 ${Math.round(firstTokenTimeoutMs! / 1000)} 秒没有开口`);
        }
        if (hardAbort.signal.aborted && !req.signal?.aborted) {
          throw new Error(`${profile.model} 流式响应超过 ${Math.round(hardTimeoutMs / 1000)} 秒硬超时`);
        }
        throw err;
      } finally {
        clearTimeout(hardTimer);
        if (firstTokenTimer) clearTimeout(firstTokenTimer);
      }
    } else {
      const res = await this.client(profile, role).chat.completions.create(
        { ...this.baseParams(profile, req), stream: false },
        { signal: req.signal },
      );
      text = res.choices[0]?.message.content ?? '';
      rawUsage = (res.usage as ProviderUsage | undefined) ?? null;
    }
    const usage = rawUsage ? this.record(profile, rawUsage) : null;
    // 12-06 GLM 把 900 token 输出额度全花在思考上，正文为空，观众等了 23 秒什么也没听到：当失败处理，交给备用模型
    if (!text.trim()) throw new Error(`${profile.model} 返回了空内容（输出 ${usage?.outputTokens ?? 0} token）`);
    this.tokens.lastModel = profile.model;
    this.tokens.lastUsedFallback = usedFallback;
    const latencyMs = Date.now() - startedAt;
    return {
      text,
      meta: {
        model: profile.model,
        primaryModel,
        usedFallback,
        fallbackReason,
        latencyMs,
        firstTokenMs,
        billing: this.profiles.billing,
        cacheHitTokens: usage?.cacheHitTokens ?? 0,
        cacheMissTokens: usage?.cacheMissTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        cacheHitRate: usage?.cacheHitRate ?? null,
        costCny: usage?.costCny ?? 0,
      },
    };
  }

  private rollTokenDay(): void {
    const today = beijingDate();
    if (this.tokens.date !== today) this.tokens = { date: today, tokensToday: 0, lastModel: this.tokens.lastModel, lastUsedFallback: false };
  }

  private resolve(role: LlmRole): ModelProfile | null {
    if (this.budget.level === 'halted') return null;
    if (this.budget.level === 'degraded') return this.profiles.fallback ?? this.profiles.chat;
    return this.profiles[role];
  }

  private acquire(role: LlmRole): ModelProfile {
    this.budget.assertCanSpend();
    const profile = this.resolve(role);
    if (!profile) throw new LlmUnavailableError(`当前预算等级下 ${role} 模型不可用`);
    if (!this.limiter.tryAcquire()) throw new LlmUnavailableError('大模型调用过于频繁，已限流');
    return profile;
  }

  private baseParams(profile: ModelProfile, req: LlmRequest): ChatCompletionCreateParams {
    const params: ChatCompletionCreateParams & { thinking?: { type: string }; reasoning_effort?: string } = {
      model: profile.model,
      messages: req.messages,
      max_tokens: req.maxTokens,
      temperature: req.temperature,
      response_format: req.json ? { type: 'json_object' } : undefined,
    };
    if (profile.thinking !== 'omit') params.thinking = { type: profile.thinking };
    if (profile.reasoningEffort !== 'omit') params.reasoning_effort = profile.reasoningEffort;
    return params;
  }

  private client(profile: ModelProfile, role: LlmRole): OpenAI {
    const key = `${role}|${profile.baseURL}|${profile.model}`;
    let client = this.clients.get(key);
    if (!client) {
      client = new OpenAI({ baseURL: profile.baseURL, apiKey: profile.apiKey, timeout: ROLE_TIMEOUT_MS[role], maxRetries: 1 });
      this.clients.set(key, client);
    }
    return client;
  }

  private record(profile: ModelProfile, usage: ProviderUsage) {
    const tokens = toTokenUsage(usage);
    const cost = this.profiles.billing === 'subscription' ? 0 : llmCostCny(profile.model, tokens);
    const totalInput = tokens.cacheHitTokens + tokens.cacheMissTokens;
    const cacheHitRate = totalInput > 0 ? Math.round((tokens.cacheHitTokens / totalInput) * 1000) / 10 : null;
    this.budget.record(`llm:${profile.model}`, cost);
    this.rollTokenDay();
    // 思考模型的 reasoning tokens 计入 completion_tokens，状态框如实展示
    this.tokens.tokensToday += (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0);
    for (const fn of this.tokenListeners) fn({ ...this.tokens });
    this.logger.debug({ model: profile.model, billing: this.profiles.billing, ...tokens, cacheHitRate, cost }, 'llm usage');
    return { ...tokens, cacheHitRate, costCny: Math.round(cost * 10_000) / 10_000 };
  }
}
