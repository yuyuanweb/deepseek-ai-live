import { toBeijing } from '../core/time';

export interface TokenUsage {
  cacheHitTokens: number;
  cacheMissTokens: number;
  outputTokens: number;
}

/** 单位：元 / 百万 tokens */
interface ModelPrice {
  cacheHit: number;
  cacheMiss: number;
  output: number;
}

interface PriceRule {
  match: RegExp;
  price: ModelPrice;
  /** DeepSeek 峰谷计价：空闲时段价格 */
  offPeakPrice?: ModelPrice;
}

/**
 * 价格来源（核对于 2026-11-18）：
 * - DeepSeek https://api-docs.deepseek.com/zh-cn/quick_start/pricing
 *   deepseek-flash 即 V4.1-Flash-1017，旧名 deepseek-v4-flash 路由到同一模型并按同价计费
 * - 智谱 https://docs.bigmodel.cn/cn/guide/start/pricing
 */
const LLM_PRICE_RULES: PriceRule[] = [
  {
    match: /^deepseek-(flash|v4-flash|chat)/,
    price: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
    offPeakPrice: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
  },
  {
    match: /^deepseek-(v4-pro|reasoner)/,
    price: { cacheHit: 0.3, cacheMiss: 9, output: 27 },
    offPeakPrice: { cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 },
  },
  { match: /^glm-5\.3-flashx/, price: { cacheHit: 0.57, cacheMiss: 2, output: 7 } },
  { match: /^glm-5\.3-flash/, price: { cacheHit: 0.23, cacheMiss: 0.8, output: 2.8 } },
  { match: /^glm-4\.7-flash$/, price: { cacheHit: 0, cacheMiss: 0, output: 0 } },
];

/** 未登记的模型按偏贵的价格估算，宁可早熔断也不要超支 */
const UNKNOWN_MODEL_PRICE: ModelPrice = { cacheHit: 2, cacheMiss: 10, output: 30 };

/** DeepSeek 高峰时段：北京时间周一至周五 9:00-12:00、14:00-18:00 */
function isDeepSeekPeak(at: Date): boolean {
  const bj = toBeijing(at);
  const day = bj.getUTCDay();
  const hour = bj.getUTCHours();
  if (day === 0 || day === 6) return false;
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
}

export function isKnownModel(model: string): boolean {
  return LLM_PRICE_RULES.some((r) => r.match.test(model));
}

export function llmCostCny(model: string, usage: TokenUsage, at = new Date()): number {
  const rule = LLM_PRICE_RULES.find((r) => r.match.test(model));
  const price = !rule ? UNKNOWN_MODEL_PRICE : rule.offPeakPrice && !isDeepSeekPeak(at) ? rule.offPeakPrice : rule.price;
  return (
    (usage.cacheHitTokens * price.cacheHit + usage.cacheMissTokens * price.cacheMiss + usage.outputTokens * price.output) /
    1_000_000
  );
}

/**
 * MiniMax 按字符计费，1 个汉字算 2 个字符。
 * 价格来源 https://platform.minimax.cn/docs/guides/pricing-paygo
 */
const MINIMAX_PRICE_PER_10K_CHARS: Record<string, number> = {
  turbo: 2,
  hd: 3.5,
};

/**
 * 豆包语音合成模型 2.0 后付费 3 元/万字符，1 个汉字算 1 个字符；购买预付费资源包时可按折后单价传入。
 * 价格来源 https://docs.volcengine.com/docs/DoubaoVoice/Billinginstructions-21
 */
export const DOUBAO_PRICE_PER_10K_CHARS = 3;

export function doubaoCostCny(billedChars: number, pricePer10kChars = DOUBAO_PRICE_PER_10K_CHARS): number {
  return (billedChars * pricePer10kChars) / 10_000;
}

/**
 * DeepSeek 语音合成刊例价 3 元/万字符，汉字算 2 个字符；限时折扣期可通过 discount 调整预算估算。
 * 价格来源 https://api-docs.deepseek.com/zh-cn/guides/tts/
 */
const DEEPSEEK_TTS_PRICE_PER_10K_CHARS = 3;

export function deepseekTtsCostCny(text: string, discount = 1): number {
  const chars = Array.from(text).reduce((sum, ch) => sum + (/\p{Script=Han}/u.test(ch) ? 2 : 1), 0);
  return (chars * DEEPSEEK_TTS_PRICE_PER_10K_CHARS * discount) / 10_000;
}

export function minimaxCostCny(model: string, billedChars: number): number {
  const tier = model.includes('hd') ? 'hd' : 'turbo';
  return (billedChars * MINIMAX_PRICE_PER_10K_CHARS[tier]!) / 10_000;
}
