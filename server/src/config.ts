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

const EnvSchema = z
  .object({
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().default(8787),
    ADMIN_TOKEN: z.string().min(16, 'ADMIN_TOKEN 至少 16 位'),
    DATA_DIR: z.string().default('data'),
    AI_NAME: z.string().default('大肥鱼'),
    DANMAKU_SOURCE: z.enum(['bilibili', 'mock']).default('mock'),
    BILI_ACCESS_KEY_ID: optionalString,
    BILI_ACCESS_KEY_SECRET: optionalString,
    BILI_APP_ID: optionalString,
    BILI_ANCHOR_CODE: optionalString,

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

    TTS_PROVIDER: z.enum(['deepseek', 'doubao', 'minimax', 'none']).default('deepseek'),
    DEEPSEEK_TTS_BASE_URL: z.string().url().default('https://api.deepseek.com'),
    DEEPSEEK_TTS_API_KEY: optionalString,
    DEEPSEEK_TTS_VOICE: z.enum(['stella', 'tide']).default('stella'),
    DEEPSEEK_TTS_DISCOUNT: z.coerce.number().gt(0).lte(1).default(1),
    DOUBAO_TTS_API_KEY: optionalString,
    DOUBAO_TTS_APP_ID: optionalString,
    DOUBAO_TTS_ACCESS_TOKEN: optionalString,
    DOUBAO_TTS_RESOURCE_ID: optionalString.transform((v) => v ?? 'seed-tts-2.0'),
    DOUBAO_TTS_SPEAKER: optionalString.transform((v) => v ?? 'saturn_zh_female_keainvsheng_tob'),
    DOUBAO_TTS_SPEECH_RATE: z.coerce.number().min(-50).max(100).default(10),
    DOUBAO_TTS_PRICE_PER_10K: z.coerce.number().positive().default(3),
    MINIMAX_BASE_URL: z.string().url().default('https://api.minimax.cn'),
    MINIMAX_API_KEY: optionalString,
    MINIMAX_MODEL: z.string().default('speech-2.8-turbo'),
    MINIMAX_VOICE_ID: z.string().default('female-shaonv'),
    TTS_CACHE_MAX_MB: z.coerce.number().min(0).max(2048).default(200),

    BUDGET_DAILY_CNY: z.coerce.number().positive().default(100),
    BUDGET_DEGRADE_RATIO: z.coerce.number().gt(0).lt(1).default(0.8),
    IDLE_TALK: z.enum(['true', 'false', '1', '0']).default('true'),
    STANDBY_AFTER_SEC: z.coerce.number().min(5).max(600).default(45),
    STANDBY_GAP_SEC: z.coerce.number().min(1).max(120).default(5),
    STANDBY_FRESH_PRESENCE_SEC: z.coerce.number().min(0).max(3600).default(300),
    STANDBY_FRESH_GAP_SEC: z.coerce.number().min(0).max(3600).default(180),
    SCENE_ROTATE_MIN: z.coerce.number().min(1).max(240).default(10),
    CODE_MODE: z.enum(['true', 'false', '1', '0']).default('true'),
    DAILY_REVIEW_AT: z.string().regex(/^\d{2}:\d{2}$/).default('23:30'),
    HANG_WATCHDOG_SEC: z.coerce.number().min(0).max(600).optional(),

    OBS_WS_URL: z.string().default('ws://127.0.0.1:4455'),
    OBS_WS_PASSWORD: optionalString,

    ALERT_WEBHOOK_KIND: z.enum(['feishu', 'wecom']).default('feishu'),
    ALERT_WEBHOOK_URL: optionalString,

    MODERATION_WORDS_FILE: optionalString,

    LOG_LLM_IO: z.enum(['true', 'false', '1', '0']).default('true'),
    LOG_RETENTION_DAYS: z.coerce.number().int().min(0).max(365).default(14),
    LOG_SUMMARY_INTERVAL_MIN: z.coerce.number().int().min(1).max(120).default(15),
  })
  .superRefine((env, ctx) => {
    if (env.DANMAKU_SOURCE === 'bilibili') {
      for (const key of ['BILI_ACCESS_KEY_ID', 'BILI_ACCESS_KEY_SECRET', 'BILI_APP_ID', 'BILI_ANCHOR_CODE'] as const) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `DANMAKU_SOURCE=bilibili 时必须配置 ${key}` });
      }
    }
    if (env.TTS_PROVIDER === 'doubao' && !env.DOUBAO_TTS_API_KEY && !(env.DOUBAO_TTS_APP_ID && env.DOUBAO_TTS_ACCESS_TOKEN)) {
      ctx.addIssue({
        code: 'custom',
        path: ['DOUBAO_TTS_API_KEY'],
        message: 'TTS_PROVIDER=doubao 时必须配置 DOUBAO_TTS_API_KEY，或同时配置 DOUBAO_TTS_APP_ID 和 DOUBAO_TTS_ACCESS_TOKEN',
      });
    }
    if (env.TTS_PROVIDER === 'minimax' && !env.MINIMAX_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['MINIMAX_API_KEY'], message: 'TTS_PROVIDER=minimax 时必须配置 MINIMAX_API_KEY' });
    }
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

type Env = ReturnType<typeof parseEnv>;

function buildTtsConfig(env: Env) {
  switch (env.TTS_PROVIDER) {
    case 'deepseek':
      return {
        provider: 'deepseek' as const,
        baseURL: env.DEEPSEEK_TTS_BASE_URL,
        apiKey: env.DEEPSEEK_TTS_API_KEY ?? env.LLM_CHAT_API_KEY,
        voiceId: env.DEEPSEEK_TTS_VOICE,
        discount: env.DEEPSEEK_TTS_DISCOUNT,
      };
    case 'doubao':
      return {
        provider: 'doubao' as const,
        auth: env.DOUBAO_TTS_API_KEY
          ? { kind: 'apiKey' as const, apiKey: env.DOUBAO_TTS_API_KEY }
          : { kind: 'appToken' as const, appId: env.DOUBAO_TTS_APP_ID!, accessToken: env.DOUBAO_TTS_ACCESS_TOKEN! },
        resourceId: env.DOUBAO_TTS_RESOURCE_ID,
        speaker: env.DOUBAO_TTS_SPEAKER,
        speechRate: env.DOUBAO_TTS_SPEECH_RATE,
        pricePer10kChars: env.DOUBAO_TTS_PRICE_PER_10K,
      };
    case 'minimax':
      return {
        provider: 'minimax' as const,
        baseURL: env.MINIMAX_BASE_URL,
        apiKey: env.MINIMAX_API_KEY!,
        model: env.MINIMAX_MODEL,
        voiceId: env.MINIMAX_VOICE_ID,
      };
    default:
      return { provider: 'none' as const };
  }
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
    danmaku:
      env.DANMAKU_SOURCE === 'bilibili'
        ? {
            source: 'bilibili' as const,
            accessKeyId: env.BILI_ACCESS_KEY_ID!,
            accessKeySecret: env.BILI_ACCESS_KEY_SECRET!,
            appId: Number(env.BILI_APP_ID),
            anchorCode: env.BILI_ANCHOR_CODE!,
          }
        : { source: 'mock' as const },
    llm: { chat, fallback, billing: env.LLM_BILLING },
    tts: buildTtsConfig(env),
    ttsCacheMaxBytes: env.TTS_CACHE_MAX_MB * 1024 * 1024,
    budget: { dailyLimitCny: env.BUDGET_DAILY_CNY, degradeRatio: env.BUDGET_DEGRADE_RATIO },
    obs: { url: env.OBS_WS_URL, password: env.OBS_WS_PASSWORD },
    alert: env.ALERT_WEBHOOK_URL ? { kind: env.ALERT_WEBHOOK_KIND, url: env.ALERT_WEBHOOK_URL } : null,
    moderation: { customWordsFile: env.MODERATION_WORDS_FILE ? resolve(ROOT_DIR, env.MODERATION_WORDS_FILE) : undefined },
    logging: {
      logLlmIo: env.LOG_LLM_IO === 'true' || env.LOG_LLM_IO === '1',
      retentionDays: env.LOG_RETENTION_DAYS,
      summaryIntervalMs: env.LOG_SUMMARY_INTERVAL_MIN * 60_000,
    },
    scene: { rotateMs: env.SCENE_ROTATE_MIN * 60_000 },
    codeMode: env.CODE_MODE === 'true' || env.CODE_MODE === '1',
    dailyReviewAt: env.DAILY_REVIEW_AT,
    hangWatchdogMs: (env.HANG_WATCHDOG_SEC ?? (process.env.NODE_ENV === 'production' ? 30 : 0)) * 1_000,
    director: {
      batchSize: 6,
      prefetchLeadMs: 4_500,
      standbyInitialDelayMs: 4_000,
      standbyAfterMs: env.STANDBY_AFTER_SEC * 1_000,
      standbyGapMs: env.STANDBY_GAP_SEC * 1_000,
      freshLessonPresenceMs: env.STANDBY_FRESH_PRESENCE_SEC * 1_000,
      freshLessonGapMs: env.STANDBY_FRESH_GAP_SEC * 1_000,
      idleTalk: env.IDLE_TALK === 'true' || env.IDLE_TALK === '1',
    },
  };
}

export type AppConfig = ReturnType<typeof buildConfig>;
export type TtsConfig = AppConfig['tts'];
export type BilibiliConfig = Extract<AppConfig['danmaku'], { source: 'bilibili' }>;
export const config: AppConfig = buildConfig();
