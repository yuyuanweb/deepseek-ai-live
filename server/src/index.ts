import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isSpeechAction, type SpeechAction } from '@bcdh/shared';
import { AvatarController } from './agent/avatar-controller';
import { interactionLine } from './agent/interactions';
import { MessageScheduler } from './agent/message-scheduler';
import { buildBatchPrompt, buildChatSystemPrompt, parseReplyDetailed } from './agent/persona';
import { ReplyStreamParser, splitSentences } from './agent/reply-stream';
import { SpeechPipeline } from './agent/speech-pipeline';
import { ViewerIngest } from './agent/viewer-ingest';
import { ViewerMemory } from './agent/viewer-memory';
import { Alerter } from './budget/alerter';
import { BudgetGuard } from './budget/budget-guard';
import { UsageStore } from './budget/usage-store';
import { config } from './config';
import { LiveLog } from './core/live-log';
import { flushLogger, logger } from './core/logger';
import { LiveStatusMonitor } from './danmaku/live-status-monitor';
import { BilibiliSource } from './danmaku/sources/bilibili/bilibili-source';
import { MockSource } from './danmaku/sources/mock-source';
import type { DanmakuSource } from './danmaku/types';
import { createHttpServer } from './http/http-server';
import { isCatalogId, productLinkOf, showcaseResources } from './knowledge/catalog';
import { LlmGateway } from './llm/llm-gateway';
import { LlmHealthMonitor } from './llm/llm-health';
import { Moderator } from './moderation/moderator';
import { StageHub } from './stage/stage-hub';
import { createSpeechSynthesizer } from './tts/speech-synthesizer';
import { TtsDiskCache } from './tts/tts-cache';
import { TtsHealthMonitor } from './tts/tts-health';

async function main(): Promise<void> {
  const liveLog = new LiveLog(config.dataDir, {
    logLlmIo: config.logging.logLlmIo,
    retentionDays: config.logging.retentionDays,
  });
  const usageStore = new UsageStore(config.dataDir);
  const budget = new BudgetGuard(usageStore, config.budget.dailyLimitCny, config.budget.degradeRatio);
  const alerter = new Alerter(config.alert, logger);

  const hub = new StageHub(config.aiName, showcaseResources(), { modelLabel: config.modelLabel, tokensToday: 0 }, liveLog);
  hub.setScene({ id: 'day-desk', src: '/scenes/day-desk.webp', period: 'day', label: '白天书桌' });
  const avatar = new AvatarController(hub);
  const scheduler = new MessageScheduler({
    batchSize: 6,
    onDrop: (reason, msg, queueSize) => {
      liveLog.record('queue_drop', { reason, msgId: msg.id, kind: msg.kind, userName: msg.userName, text: msg.text.slice(0, 80), queueSize });
    },
  });

  const llm = new LlmGateway(config.llm, budget, logger);
  const llmHealth = new LlmHealthMonitor(alerter);
  llm.onResult = (error) => llmHealth.onResult(error);
  llm.onPrimaryResult = (model, error) => llmHealth.onPrimaryResult(model, error);
  llm.onTokens((stats) => {
    const modelLabel = stats.lastUsedFallback && stats.lastModel ? `${stats.lastModel}（备用）` : config.modelLabel;
    hub.setStats({ modelLabel, tokensToday: stats.tokensToday });
  });

  const ttsCache = new TtsDiskCache(config.dataDir, config.ttsCacheMaxBytes, logger);
  const ttsHealth = new TtsHealthMonitor(alerter);
  const tts = createSpeechSynthesizer(config.tts, budget, logger, ttsCache, (error) => ttsHealth.onResult(error));
  const moderator = await Moderator.create(config.moderation.customWordsFile, logger);
  const memory = new ViewerMemory(config.dataDir, logger);

  const systemPrompt = buildChatSystemPrompt(config.aiName, config.modelLabel);
  let speechEndsAt = 0;
  const clock = {
    get speechEndsAt() {
      return speechEndsAt;
    },
    set speechEndsAt(at: number) {
      speechEndsAt = at;
    },
  };

  const sayLine = async (text: string, replyTo: string[] = [], action: SpeechAction = 'talk') => {
    const pipeline = new SpeechPipeline(
      { hub, tts, moderator, liveLog, clock },
      {
        turnId: randomUUID().slice(0, 8),
        source: 'admin',
        replyTo,
        action: () => action,
        ttsPriority: true,
        soundEnabled: true,
        onFirstDispatch: () => avatar.setStatus('talking'),
      },
    );
    for (const seg of splitSentences(text, { softBreaks: false })) pipeline.push(seg);
    pipeline.end();
    await pipeline.done;
    avatar.setStatus('idle');
  };

  const ingest = new ViewerIngest({
    moderator,
    memory,
    scheduler,
    avatar,
    hub,
    liveLog,
    onInteraction: (interaction, userName) => {
      void sayLine(interactionLine(interaction, userName), [userName], interaction.action);
    },
  });

  let running = true;
  const consumeLoop = async () => {
    while (running) {
      if (!scheduler.isBatchReady({ allowPassiveOnly: true, passiveWindowMs: Date.now() < speechEndsAt ? undefined : 0 })) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      const batch = scheduler.takeBatch();
      const focus = batch.filter((m) => m.source === 'viewer').map((m) => m.id);
      const replyTo = [...new Set(batch.filter((m) => m.source === 'viewer').map((m) => m.userName))];
      hub.setFocus(focus);
      avatar.setStatus('thinking');

      const turnId = randomUUID().slice(0, 8);
      const parser = new ReplyStreamParser();
      let finalAction: SpeechAction | null = null;
      const pipeline = new SpeechPipeline(
        { hub, tts, moderator, liveLog, clock },
        {
          turnId,
          source: 'viewer_batch',
          replyTo,
          action: () => finalAction ?? (isSpeechAction(parser.action) ? parser.action : 'talk'),
          ttsPriority: true,
          soundEnabled: true,
          onFirstDispatch: () => avatar.setStatus('talking'),
        },
      );
      try {
        const userPrompt = buildBatchPrompt(batch, '现在是白天，你在书桌前直播');
        const { text } = await llm.streamWithMeta(
          'chat',
          {
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            maxTokens: 900,
            temperature: 1,
            json: true,
            firstTokenTimeoutMs: 8_000,
          },
          { onDelta: (_d, full) => parser.feed(full).forEach((seg) => pipeline.push(seg)) },
        );
        const { plan } = parseReplyDetailed(text);
        finalAction = plan.action;
        for (const seg of parser.finish(plan.speech)) pipeline.push(seg);
        pipeline.end();
        await pipeline.firstDispatched;
        if (plan.board) {
          const answered = plan.answer ? batch[plan.answer - 1] : undefined;
          const review = moderator.checkOutput([plan.board.title, ...plan.board.points, plan.board.code ?? ''].join('\n'));
          if (review.ok) {
            const recommend = plan.resources.find(isCatalogId);
            hub.setBoard({
              id: randomUUID(),
              title: plan.board.title,
              points: plan.board.points,
              code: plan.board.code,
              question: answered?.source === 'viewer' ? { userName: answered.userName, text: answered.text } : undefined,
              link: recommend ? (productLinkOf(recommend) ?? undefined) : undefined,
              at: Date.now(),
            });
          }
        }
        await pipeline.done;
      } catch (err) {
        logger.error({ err }, '批次回复失败');
        if (!parser.hasEmitted) pipeline.push('呜，我的大脑暂时连不上了，稍等一下再试试～');
        pipeline.end();
        await pipeline.done;
      } finally {
        avatar.setStatus('idle');
        hub.setFocus([]);
      }
    }
  };

  const mockSource = new MockSource();
  const sources: DanmakuSource[] =
    config.danmaku.source === 'bilibili'
      ? [new BilibiliSource(config.danmaku, logger, liveLog, join(config.dataDir, 'bili-game.json')), mockSource]
      : [mockSource];
  const primarySource = sources[0]!;
  const liveWatch = new LiveStatusMonitor(alerter);
  for (const source of sources) {
    await source.start(ingest.handle, ingest.handleActivity, (status, detail) => liveWatch.update(status === 'start' || status === 'live', status, detail));
  }

  void consumeLoop();

  const app = await createHttpServer({
    hub,
    webDistDir: config.webDistDir,
    devWebUrl: config.devWebUrl,
    admin: {
      adminToken: config.server.adminToken,
      source: primarySource,
      mockSource,
      budget,
      scheduler,
      hub,
      liveLog,
      onSay: (text) => void sayLine(text),
      onClearBoard: () => hub.setBoard(null),
    },
  });

  await app.listen({ host: config.server.host, port: config.server.port });
  logger.info(
    { sessionId: liveLog.sessionId, source: primarySource.name },
    `${config.aiName}直播间已启动（弹幕采集 + 安全审核 + 优先级调度）：画面 ${config.devWebUrl ?? `http://${config.server.host}:${config.server.port}`}/`,
  );

  const shutdown = async (signal: string) => {
    running = false;
    logger.info({ signal }, '正在关闭');
    await Promise.allSettled(sources.map((s) => s.stop()));
    memory.flush();
    await app.close();
    await liveLog.close(signal);
    budget.close();
    usageStore.close();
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
