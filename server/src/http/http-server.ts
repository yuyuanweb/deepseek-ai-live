import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import type { StageHub } from '../stage/stage-hub';
import { registerAdminRoutes, type AdminDeps } from './admin-routes';

interface HttpServerDeps {
  hub: StageHub;
  admin: AdminDeps;
  webDistDir: string;
  /** dev 模式下的 vite 地址；为 null 时托管 webDistDir 里的构建产物 */
  devWebUrl: string | null;
}

export async function createHttpServer(deps: HttpServerDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024 });

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('Permissions-Policy', 'microphone=()');
  });

  await app.register(fastifyWebsocket);
  app.get('/ws/stage', { websocket: true }, (socket) => deps.hub.attach(socket));

  await registerAdminRoutes(app, deps.admin);

  // dev 模式：页面交给 vite（热更新、直接读 web/public），这里只负责跳转，避免看到过期的构建产物
  const devWebUrl = deps.devWebUrl;
  if (devWebUrl) {
    app.setNotFoundHandler((req, reply) => {
      if (req.method !== 'GET' || req.url.startsWith('/api/') || req.url.startsWith('/ws/')) return reply.code(404).send({ error: 'not found' });
      // 只拼路径，不能用 new URL(req.url, base)：`//evil.com`、`/\evil.com` 会被当成外站地址（开放重定向）
      const path = req.url.replace(/^[/\\]+/, '');
      return reply.redirect(`${devWebUrl.replace(/\/+$/, '')}/${path}`);
    });
  } else if (existsSync(deps.webDistDir)) {
    // 生产环境由服务端直接托管前端产物，OBS 浏览器源只需访问本机地址
    await app.register(fastifyStatic, { root: deps.webDistDir });
    app.setNotFoundHandler((req, reply) => {
      if (req.method !== 'GET' || req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
      return reply.sendFile('index.html');
    });
  }

  return app;
}
