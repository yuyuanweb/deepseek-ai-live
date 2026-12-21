import { config as loadDotenv } from 'dotenv';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const ROOT_DIR = fileURLToPath(new URL('../../', import.meta.url));

loadDotenv({ path: resolve(ROOT_DIR, '.env'), quiet: true });

const EnvSchema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().default(8787),
  ADMIN_TOKEN: z.string().min(16, 'ADMIN_TOKEN 至少 16 位'),
  DATA_DIR: z.string().default('data'),
  AI_NAME: z.string().default('大肥鱼'),
  DANMAKU_SOURCE: z.enum(['mock']).default('mock'),
  LOG_LLM_IO: z.enum(['true', 'false', '1', '0']).default('true'),
  LOG_RETENTION_DAYS: z.coerce.number().int().min(0).max(365).default(14),
  LOG_SUMMARY_INTERVAL_MIN: z.coerce.number().int().min(1).max(120).default(15),
});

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
  return {
    isProduction: process.env.NODE_ENV === 'production',
    /** dev 模式下前端由 vite 提供（热更新、直接读 web/public），访问服务端页面会跳过去 */
    devWebUrl: process.env.NODE_ENV === 'production' ? null : (process.env.DEV_WEB_URL ?? 'http://localhost:5173'),
    server: { host: env.HOST, port: env.PORT, adminToken: env.ADMIN_TOKEN },
    dataDir: resolve(ROOT_DIR, env.DATA_DIR),
    webDistDir: resolve(ROOT_DIR, 'web/dist'),
    aiName: env.AI_NAME,
    danmaku: { source: 'mock' as const },
    logging: {
      logLlmIo: env.LOG_LLM_IO === 'true' || env.LOG_LLM_IO === '1',
      retentionDays: env.LOG_RETENTION_DAYS,
      summaryIntervalMs: env.LOG_SUMMARY_INTERVAL_MIN * 60_000,
    },
  };
}

export type AppConfig = ReturnType<typeof buildConfig>;
export const config: AppConfig = buildConfig();
