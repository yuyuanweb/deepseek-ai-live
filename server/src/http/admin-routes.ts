import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AdminStatus, AnalyticsResponse, ChangelogResponse, LogsResponse, ObsStreamStatus } from '@bcdh/shared';
import type { AnalyticsStore } from '../analytics/day-analytics';
import type { DailyReview } from '../agent/daily-review';
import type { Director } from '../agent/director';
import type { LiveControl } from '../agent/live-control';
import type { MessageScheduler } from '../agent/message-scheduler';
import type { BudgetGuard } from '../budget/budget-guard';
import type { LiveLog } from '../core/live-log';
import { SlidingWindowLimiter } from '../core/rate-limiter';
import type { MockSource } from '../danmaku/sources/mock-source';
import { getStreamStatus, setStreaming, type ObsOptions } from '../obs/obs-client';
import type { DanmakuSource } from '../danmaku/types';
import type { StageHub } from '../stage/stage-hub';

export interface AdminDeps {
  adminToken: string;
  source: DanmakuSource;
  mockSource: MockSource;
  director: Director;
  liveControl: LiveControl;
  budget: BudgetGuard;
  scheduler: MessageScheduler;
  hub: StageHub;
  liveLog: LiveLog;
  review: DailyReview;
  analytics: AnalyticsStore;
  /** docs/CHANGELOG.md 的路径 */
  changelogFile: string;
  /** 直播机 OBS 的 WebSocket 连接信息 */
  obs: ObsOptions;
}

const OpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('clear_board') }),
  z.object({ op: z.literal('scene'), value: z.string().max(20) }),
  z.object({ op: z.literal('panel'), value: z.enum(['none', 'status', 'danmaku']) }),
  z.object({ op: z.literal('recommend'), value: z.string().max(40) }),
  z.object({ op: z.literal('code'), value: z.string().trim().min(2).max(80) }),
]);

const InjectSchema = z.object({
  userName: z.string().trim().min(1).max(20),
  text: z.string().trim().min(1).max(80),
  kind: z.enum(['danmaku', 'gift', 'superchat']).optional(),
  valueCny: z.number().min(0).max(10_000).optional(),
});

const SaySchema = z.object({ text: z.string().trim().min(1).max(120) });
const SettingsSchema = z.object({ idleTalk: z.boolean(), soundEnabled: z.boolean(), shopCart: z.boolean() }).partial()
  .refine((patch) => Object.values(patch).some((v) => v !== undefined));

const AUTH_FAIL_LIMIT = 10;
const AUTH_FAIL_WINDOW_MS = 60_000;
const MAX_AUTH_FAIL_IPS = 1_000;

function isAuthorized(req: FastifyRequest, token: string): boolean {
  const provided = Buffer.from(req.headers.authorization?.replace(/^Bearer\s+/i, '') ?? '');
  const expected = Buffer.from(token);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export async function registerAdminRoutes(app: FastifyInstance, deps: AdminDeps): Promise<void> {
  const failLimiters = new Map<string, SlidingWindowLimiter>();

  const getFailLimiter = (ip: string): SlidingWindowLimiter => {
    let limiter = failLimiters.get(ip);
    if (!limiter) {
      limiter = new SlidingWindowLimiter(AUTH_FAIL_LIMIT, AUTH_FAIL_WINDOW_MS);
    } else {
      failLimiters.delete(ip);
    }
    failLimiters.set(ip, limiter);
    if (failLimiters.size > MAX_AUTH_FAIL_IPS) {
      const oldest = failLimiters.keys().next().value;
      if (oldest !== undefined) failLimiters.delete(oldest);
    }
    return limiter;
  };

  await app.register(
    async (admin) => {
      admin.addHook('onRequest', async (req, reply) => {
        const ip = req.ip || 'unknown';
        const existing = failLimiters.get(ip);
        if (existing?.isLimited()) {
          return reply.code(429).send({ error: 'too many failed attempts, try again later' });
        }
        if (isAuthorized(req, deps.adminToken)) return;
        const limiter = getFailLimiter(ip);
        if (!limiter.tryAcquire()) {
          return reply.code(429).send({ error: 'too many failed attempts, try again later' });
        }
        return reply.code(401).send({ error: 'unauthorized' });
      });

      admin.get('/status', async (): Promise<AdminStatus> => ({
        mode: deps.liveControl.mode,
        paused: deps.liveControl.isPaused,
        idleTalk: deps.liveControl.idleTalk,
        soundEnabled: deps.liveControl.soundEnabled,
        shopCart: deps.liveControl.shopCart,
        budget: deps.budget.status(),
        source: { name: deps.source.name, connected: deps.source.isConnected() },
        onAir: deps.director.isOnAir,
        pendingMessages: deps.scheduler.size,
      }));

      admin.post('/danmaku', async (req, reply) => {
        const body = InjectSchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        deps.liveLog.record('admin', { action: 'mock_danmaku', ...body.data });
        deps.mockSource.inject(body.data);
        return { ok: true };
      });

      // 测试用：模拟观众进房 / 点赞
      admin.post('/activity', async (req, reply) => {
        const body = z.object({ kind: z.enum(['enter', 'like']), userName: z.string().trim().min(1).max(20) }).safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        deps.mockSource.injectActivity(body.data.kind, body.data.userName);
        return { ok: true };
      });

      // 测试用：模拟开播 / 下播
      admin.post('/live-status', async (req, reply) => {
        const body = z.object({ status: z.enum(['start', 'end']) }).safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        deps.mockSource.injectLiveStatus(body.data.status);
        return { ok: true };
      });

      admin.post('/board/clear', async () => {
        deps.liveLog.record('admin', { action: 'board_clear' });
        deps.director.runOp({ op: 'clear_board' }, 'admin', '管理员');
        return { ok: true };
      });

      admin.post('/op', async (req, reply) => {
        const body = OpSchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        deps.liveLog.record('admin', { action: 'op', ...body.data });
        deps.director.runOp(body.data, 'admin', '管理员');
        return { ok: true };
      });

      admin.get('/logs', async (req): Promise<LogsResponse> => {
        const since = Number((req.query as { since?: string }).since ?? 0) || 0;
        return { entries: deps.liveLog.recent(since, 500), lastSeq: deps.liveLog.lastSeq };
      });

      admin.get('/reports', async () => ({ reports: await deps.review.list() }));

      admin.get('/analytics', async (req): Promise<AnalyticsResponse> => {
        const days = Math.min(Math.max(Number((req.query as { days?: string }).days ?? 14) || 14, 1), 90);
        return { days: await deps.analytics.range(days) };
      });

      admin.get('/changelog', async (): Promise<ChangelogResponse> => ({
        content: await readFile(deps.changelogFile, 'utf8').catch(() => ''),
      }));

      admin.post('/reports/run', async () => {
        deps.liveLog.record('admin', { action: 'daily_review' });
        return { report: await deps.review.run('admin') };
      });

      admin.post('/say', async (req, reply) => {
        const body = SaySchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        deps.liveLog.record('admin', { action: 'say', text: body.data.text });
        deps.director.enqueueLine(body.data.text);
        return { ok: true };
      });

      admin.post('/pause', async () => {
        deps.liveLog.record('admin', { action: 'pause' });
        deps.liveControl.setPaused(true);
        return { ok: true };
      });

      admin.post('/resume', async () => {
        deps.liveLog.record('admin', { action: 'resume' });
        deps.liveControl.setPaused(false);
        return { ok: true };
      });

      admin.get('/obs', async (): Promise<ObsStreamStatus> => getStreamStatus(deps.obs));

      // 开始/停止 OBS 推流：外网时通过 Tailscale 打开后台操作，B 站那边开播/关播仍在 B 站自己操作
      let obsBusy = false;
      admin.post('/obs/stream', async (req, reply) => {
        const body = z.object({ action: z.enum(['start', 'stop']) }).safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        if (obsBusy) return reply.code(409).send({ error: '上一个推流操作还没完成' });
        obsBusy = true;
        deps.liveLog.record('admin', { action: `obs_${body.data.action}` });
        try {
          return await setStreaming(deps.obs, body.data.action === 'start');
        } catch (err) {
          deps.liveLog.record('admin', { action: `obs_${body.data.action}_failed`, error: (err as Error).message });
          return reply.code(502).send({ error: (err as Error).message });
        } finally {
          obsBusy = false;
        }
      });

      admin.post('/settings', async (req, reply) => {
        const body = SettingsSchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        deps.liveControl.setSettings(body.data);
        deps.liveLog.record('admin', { action: 'settings', ...body.data });
        const { idleTalk, soundEnabled, shopCart } = deps.liveControl;
        return { ok: true, idleTalk, soundEnabled, shopCart };
      });
    },
    { prefix: '/api/admin' },
  );
}
