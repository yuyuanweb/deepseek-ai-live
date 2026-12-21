import { randomUUID } from 'node:crypto';
import { isSpeechAction, type SpeechAction } from '@bcdh/shared';
import { buildBatchPrompt, buildChatSystemPrompt, parseReplyDetailed } from './agent/persona';
import { ReplyStreamParser, splitSentences } from './agent/reply-stream';
import { SpeechPipeline, type SpeechOutputModerator } from './agent/speech-pipeline';
import { Alerter } from './budget/alerter';
import { BudgetGuard } from './budget/budget-guard';
import { UsageStore } from './budget/usage-store';
import { config } from './config';
import { LiveLog } from './core/live-log';
import { flushLogger, logger } from './core/logger';
import { MockSource } from './danmaku/sources/mock-source';
import { createHttpServer } from './http/http-server';
import { isCatalogId, productLinkOf, showcaseResources } from './knowledge/catalog';
import { LlmGateway } from './llm/llm-gateway';
import { LlmHealthMonitor } from './llm/llm-health';
import { StageHub } from './stage/stage-hub';
import { createSpeechSynthesizer } from './tts/speech-synthesizer';
import { TtsDiskCache } from './tts/tts-cache';
import { TtsHealthMonitor } from './tts/tts-health';

const passThroughModerator: SpeechOutputModerator = {
  checkSpeechOutput: () => ({ ok: true }),
};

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
      { hub, tts, moderator: passThroughModerator, liveLog, clock },
      {
        turnId: randomUUID().slice(0, 8),
        source: 'admin',
        replyTo,
        action: () => action,
        ttsPriority: true,
        soundEnabled: true,
        onFirstDispatch: () => hub.setAvatarStatus('talking'),
      },
    );
    for (const seg of splitSentences(text, { softBreaks: false })) pipeline.push(seg);
    pipeline.end();
    await pipeline.done;
    hub.setAvatarStatus('idle');
  };

  let busy = false;
  const mockSource = new MockSource();
  await mockSource.start(async (event) => {
    hub.pushDanmaku({
      id: event.id,
      kind: event.kind,
      userName: event.user.name,
      text: event.text,
      valueCny: event.valueCny,
      at: event.at,
    });
    if (busy) return;
    busy = true;
    hub.setFocus([event.id]);
    hub.setAvatarStatus('thinking');

    const turnId = randomUUID().slice(0, 8);
    const parser = new ReplyStreamParser();
    let finalAction: SpeechAction | null = null;
    const pipeline = new SpeechPipeline(
      { hub, tts, moderator: passThroughModerator, liveLog, clock },
      {
        turnId,
        source: 'viewer_batch',
        replyTo: [event.user.name],
        action: () => finalAction ?? (isSpeechAction(parser.action) ? parser.action : 'talk'),
        ttsPriority: true,
        soundEnabled: true,
        onFirstDispatch: () => hub.setAvatarStatus('talking'),
      },
    );

    try {
      const userPrompt = buildBatchPrompt(
        [{ source: 'viewer', userName: event.user.name, kind: event.kind, text: event.text, valueCny: event.valueCny }],
        '现在是白天，你在书桌前直播',
      );
      const { text, meta } = await llm.streamWithMeta(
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
        { onDelta: (_delta, full) => parser.feed(full).forEach((seg) => pipeline.push(seg)) },
      );

      const { plan } = parseReplyDetailed(text);
      finalAction = plan.action;
      for (const seg of parser.finish(plan.speech)) pipeline.push(seg);
      pipeline.end();

      await pipeline.firstDispatched;
      if (plan.board) {
        const recommend = plan.resources.find(isCatalogId);
        hub.setBoard({
          id: randomUUID(),
          title: plan.board.title,
          points: plan.board.points,
          code: plan.board.code,
          question: { userName: event.user.name, text: event.text },
          link: recommend ? (productLinkOf(recommend) ?? undefined) : undefined,
          at: Date.now(),
        });
      }
      await pipeline.done;
      logger.info({ model: meta.model, firstTokenMs: meta.firstTokenMs, costCny: meta.costCny }, 'DeepSeek + TTS 播报完成');
    } catch (err) {
      logger.error({ err }, '调用大模型失败');
      if (!parser.hasEmitted) pipeline.push('呜，我的大脑暂时连不上了，检查一下 API Key 吧～');
      pipeline.end();
      await pipeline.done;
    } finally {
      hub.setAvatarStatus('idle');
      busy = false;
    }
  });

  const app = await createHttpServer({
    hub,
    webDistDir: config.webDistDir,
    devWebUrl: config.devWebUrl,
    admin: {
      adminToken: config.server.adminToken,
      source: mockSource,
      mockSource,
      budget,
      hub,
      liveLog,
      onSay: (text) => void sayLine(text),
      onClearBoard: () => hub.setBoard(null),
    },
  });

  await app.listen({ host: config.server.host, port: config.server.port });
  logger.info(
    { sessionId: liveLog.sessionId, model: config.llm.chat.model, tts: config.tts.provider },
    `${config.aiName}直播间已启动（DeepSeek + TTS 语音播报模式）：画面 ${config.devWebUrl ?? `http://${config.server.host}:${config.server.port}`}/`,
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, '正在关闭');
    await mockSource.stop();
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
