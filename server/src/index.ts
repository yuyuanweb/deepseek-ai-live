import { randomUUID } from 'node:crypto';
import { estimateSpeechMs } from '@bcdh/shared';
import { config } from './config';
import { LiveLog } from './core/live-log';
import { flushLogger, logger } from './core/logger';
import { MockSource } from './danmaku/sources/mock-source';
import { createHttpServer } from './http/http-server';
import { showcaseResources } from './knowledge/catalog';
import { StageHub } from './stage/stage-hub';

async function main(): Promise<void> {
  const liveLog = new LiveLog(config.dataDir, {
    logLlmIo: config.logging.logLlmIo,
    retentionDays: config.logging.retentionDays,
  });

  const hub = new StageHub(config.aiName, showcaseResources(), { modelLabel: '待接入 DeepSeek', tokensToday: 0 }, liveLog);
  hub.setScene({ id: 'day-desk', src: '/scenes/day-desk.webp', period: 'day', label: '白天书桌' });

  const speakText = (text: string, replyTo: string[] = []) => {
    const id = randomUUID();
    hub.speak(
      {
        id,
        utteranceId: id,
        seq: 0,
        text,
        replyTo,
        action: 'talk',
        resources: [],
        at: Date.now(),
        durationMs: estimateSpeechMs(text),
      },
      null,
    );
  };

  const mockSource = new MockSource();
  await mockSource.start((event) => {
    hub.pushDanmaku({
      id: event.id,
      kind: event.kind,
      userName: event.user.name,
      text: event.text,
      valueCny: event.valueCny,
      at: event.at,
    });
    hub.setFocus([event.id]);
    speakText(`收到 @${event.user.name} 的弹幕：「${event.text}」，WebSocket 通信链路已跑通！`, [event.user.name]);
  });

  const app = await createHttpServer({
    hub,
    webDistDir: config.webDistDir,
    devWebUrl: config.devWebUrl,
    admin: {
      adminToken: config.server.adminToken,
      source: mockSource,
      mockSource,
      hub,
      liveLog,
      onSay: (text) => speakText(text),
      onClearBoard: () => hub.setBoard(null),
    },
  });

  await app.listen({ host: config.server.host, port: config.server.port });
  logger.info(
    { sessionId: liveLog.sessionId },
    `${config.aiName}直播间骨架已启动：画面 ${config.devWebUrl ?? `http://${config.server.host}:${config.server.port}`}/  管理后台 /admin`,
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, '正在关闭');
    await mockSource.stop();
    await app.close();
    await liveLog.close(signal);
    await flushLogger();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch(async (err) => {
  logger.fatal(err instanceof Error ? err.message : err);
  await flushLogger();
  process.exit(1);
});
