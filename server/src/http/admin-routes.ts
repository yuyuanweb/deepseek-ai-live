import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AdminStatus, LogsResponse } from '@bcdh/shared';
import type { MessageScheduler } from '../agent/message-scheduler';
import type { BudgetGuard } from '../budget/budget-guard';
import type { LiveLog } from '../core/live-log';
import { SlidingWindowLimiter } from '../core/rate-limiter';
import type { MockSource } from '../danmaku/sources/mock-source';
import type { DanmakuSource } from '../danmaku/types';
import type { StageHub } from '../stage/stage-hub';

export interface AdminDeps {
  adminToken: string;
  source: DanmakuSource;
  mockSource: MockSource;
  budget: BudgetGuard;
  scheduler: MessageScheduler;
  hub: StageHub;
  liveLog: LiveLog;
  onSay: (text: string) => void;
  onClearBoard: () => void;
}

const InjectSchema = z.object({
  userName: z.string().trim().min(1).max(20),
  text: z.string().trim().min(1).max(80),
  kind: z.enum(['danmaku', 'gift', 'superchat']).optional(),
  valueCny: z.number().min(0).max(10_000).optional(),
});

const SaySchema = z.object({ text: z.string().trim().min(1).max(120) });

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
        mode: deps.hub.mode,
        paused: false,
        idleTalk: false,
        soundEnabled: true,
        shopCart: false,
        budget: deps.budget.status(),
        source: { name: deps.source.name, connected: deps.source.isConnected() },
        onAir: true,
        pendingMessages: deps.scheduler.size,
      }));

      admin.post('/danmaku', async (req, reply) => {
        const body = InjectSchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        deps.liveLog.record('admin', { action: 'mock_danmaku', ...body.data });
        deps.mockSource.inject(body.data);
        return { ok: true };
      });

      admin.post('/activity', async (req, reply) => {
        const body = z.object({ kind: z.enum(['enter', 'like']), userName: z.string().trim().min(1).max(20) }).safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        deps.mockSource.injectActivity(body.data.kind, body.data.userName);
        return { ok: true };
      });

      admin.post('/live-status', async (req, reply) => {
        const body = z.object({ status: z.enum(['start', 'end']) }).safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        deps.mockSource.injectLiveStatus(body.data.status);
        return { ok: true };
      });

      admin.post('/say', async (req, reply) => {
        const body = SaySchema.safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message });
        deps.liveLog.record('admin', { action: 'say', text: body.data.text });
        deps.onSay(body.data.text);
        return { ok: true };
      });

      admin.post('/board/clear', async () => {
        deps.liveLog.record('admin', { action: 'board_clear' });
        deps.onClearBoard();
        return { ok: true };
      });

      admin.get('/logs', async (req): Promise<LogsResponse> => {
        const since = Number((req.query as { since?: string }).since ?? 0) || 0;
        return { entries: deps.liveLog.recent(since, 500), lastSeq: deps.liveLog.lastSeq };
      });
    },
    { prefix: '/api/admin' },
  );
}
