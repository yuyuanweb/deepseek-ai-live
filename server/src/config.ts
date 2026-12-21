import { config as loadDotenv } from 'dotenv';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const ROOT_DIR = fileURLToPath(new URL('../../', import.meta.url));

loadDotenv({ path: resolve(ROOT_DIR, '.env'), quiet: true });

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v?.trim() ? v.trim() : undefined));

const thinkingMode = z.enum(['enabled', 'disabled', 'omit']);
const thinking = thinkingMode.default('omit');
const reasoningEffort = z.enum(['low', 'high', 'max', 'omit']).default('omit');

const EnvSchema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().default(8787),
  ADMIN_TOKEN: z.string().min(16, 'ADMIN_TOKEN 至少 16 位'),
  DATA_DIR: z.string().default('data'),
  AI_NAME: z.string().default('大肥鱼'),
  DANMAKU_SOURCE: z.enum(['mock']).default('mock'),

  LLM_CHAT_BASE_URL: z.string().url().default('https://api.deepseek.com'),
  LLM_CHAT_API_KEY: z.string().min(1, 'LLM_CHAT_API_KEY 未配置'),
  LLM_CHAT_MODEL: z.string().default('deepseek-chat'),
  LLM_CHAT_THINKING: thinkingMode.default('omit'),
  LLM_CHAT_REASONING_EFFORT: reasoningEffort,
  LLM_BILLING: z.enum(['usage', 'subscription']).default('usage'),
  AI_MODEL_LABEL: optionalString,

  LLM_FALLBACK_BASE_URL: optionalString,
  LLM_FALLBACK_API_KEY: optionalString,
  LLM_FALLBACK_MODEL: optionalString,
  LLM_FALLBACK_THINKING: thinking,
  LLM_FALLBACK_REASONING_EFFORT: reasoningEffort,

  BUDGET_DAILY_CNY: z.coerce.number().positive().default(100),
  BUDGET_DEGRADE_RATIO: z.coerce.number().gt(0).lt(1).default(0.8),

  ALERT_WEBHOOK_KIND: z.enum(['feishu', 'wecom']).default('feishu'),
  ALERT_WEBHOOK_URL: optionalString,

  LOG_LLM_IO: z.enum(['true', 'false', '1', '0']).default('true'),
  LOG_RETENTION_DAYS: z.coerce.number().int().min(0).max(365).default(14),
  LOG_SUMMARY_INTERVAL_MIN: z.coerce.number().int().min(1).max(120).default(15),
});

export type ThinkingMode = z.infer<typeof thinkingMode>;
export type ReasoningEffort = z.infer<typeof reasoningEffort>;

export interface ModelProfile {
  baseURL: string;
  apiKey: string;
  model: string;
  thinking: ThinkingMode;
  reasoningEffort: ReasoningEffort;
}

function parseEnv() {
  const result = EnvSchema.safeParse(process.env);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`环境变量配置有误（参考 .env.example）：\n${lines.join('\n')}`);
  }
  return result.data;
}

function buildConfig() {
  const env = parseEnv();

  const chat: ModelProfile = {
    baseURL: env.LLM_CHAT_BASE_URL,
    apiKey: env.LLM_CHAT_API_KEY,
    model: env.LLM_CHAT_MODEL,
    thinking: env.LLM_CHAT_THINKING,
    reasoningEffort: env.LLM_CHAT_REASONING_EFFORT,
  };

  const fallback: ModelProfile | null =
    env.LLM_FALLBACK_MODEL && env.LLM_FALLBACK_API_KEY && env.LLM_FALLBACK_BASE_URL
      ? {
          baseURL: env.LLM_FALLBACK_BASE_URL,
          apiKey: env.LLM_FALLBACK_API_KEY,
          model: env.LLM_FALLBACK_MODEL,
          thinking: env.LLM_FALLBACK_THINKING,
          reasoningEffort: env.LLM_FALLBACK_REASONING_EFFORT,
        }
      : null;

  return {
    isProduction: process.env.NODE_ENV === 'production',
    devWebUrl: process.env.NODE_ENV === 'production' ? null : (process.env.DEV_WEB_URL ?? 'http://localhost:5173'),
    server: { host: env.HOST, port: env.PORT, adminToken: env.ADMIN_TOKEN },
    dataDir: resolve(ROOT_DIR, env.DATA_DIR),
    webDistDir: resolve(ROOT_DIR, 'web/dist'),
    aiName: env.AI_NAME,
    modelLabel: env.AI_MODEL_LABEL ?? chat.model,
    danmaku: { source: 'mock' as const },
    llm: { chat, fallback, billing: env.LLM_BILLING },
    budget: { dailyLimitCny: env.BUDGET_DAILY_CNY, degradeRatio: env.BUDGET_DEGRADE_RATIO },
    alert: env.ALERT_WEBHOOK_URL ? { kind: env.ALERT_WEBHOOK_KIND, url: env.ALERT_WEBHOOK_URL } : null,
    logging: {
      logLlmIo: env.LOG_LLM_IO === 'true' || env.LOG_LLM_IO === '1',
      retentionDays: env.LOG_RETENTION_DAYS,
      summaryIntervalMs: env.LOG_SUMMARY_INTERVAL_MIN * 60_000,
    },
  };
}

export type AppConfig = ReturnType<typeof buildConfig>;
export const config: AppConfig = buildConfig();
