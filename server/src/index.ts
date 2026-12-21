import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AvatarController } from './agent/avatar-controller';
import { CodeStudio } from './agent/code-studio';
import { Director } from './agent/director';
import { LiveControl } from './agent/live-control';
import { MessageScheduler } from './agent/message-scheduler';
import { ViewerIngest } from './agent/viewer-ingest';
import { ViewerMemory } from './agent/viewer-memory';
import { Alerter } from './budget/alerter';
import { BudgetGuard } from './budget/budget-guard';
import { UsageStore } from './budget/usage-store';
import { config, ROOT_DIR } from './config';
import { LiveLog } from './core/live-log';
import { flushLogger, logger } from './core/logger';
import { SettingsStore } from './core/settings-store';
import { beijingDate } from './core/time';
import { LiveStatusMonitor } from './danmaku/live-status-monitor';
import { BilibiliSource } from './danmaku/sources/bilibili/bilibili-source';
import { MockSource } from './danmaku/sources/mock-source';
import type { DanmakuSource, LiveStatus, LiveStatusDetail } from './danmaku/types';
import { createHttpServer } from './http/http-server';
import { showcaseResources } from './knowledge/catalog';
import { LlmGateway } from './llm/llm-gateway';
import { LlmHealthMonitor } from './llm/llm-health';
import { Moderator } from './moderation/moderator';
import { LayoutGuard } from './stage/layout-guard';
import { SceneDirector } from './stage/scene-director';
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

  const tokenFile = join(config.dataDir, 'tokens.json');
  let tokensToday = 0;
  try {
    const saved = JSON.parse(readFileSync(tokenFile, 'utf8')) as { date: string; tokensToday: number };
    if (saved.date === beijingDate()) tokensToday = saved.tokensToday;
  } catch {
    // 首次启动没有文件
  }

  const hub = new StageHub(config.aiName, showcaseResources(), { modelLabel: config.modelLabel, tokensToday }, liveLog);
  const settings = new SettingsStore(config.dataDir, { idleTalk: config.director.idleTalk, soundEnabled: true, shopCart: false });
  const liveControl = new LiveControl(hub, budget, settings, alerter, liveLog);
  const avatar = new AvatarController(hub);
  const scheduler = new MessageScheduler({
    batchSize: config.director.batchSize,
    onDrop: (reason, msg, queueSize) => {
      liveLog.record('queue_drop', {
        reason,
        msgId: msg.id,
        kind: msg.kind,
        userName: msg.userName,
        text: msg.text.slice(0, 80),
        ageMs: Math.max(0, Date.now() - msg.at),
        boost: msg.boost,
        passive: Boolean(msg.passive),
        queueSize,
      });
    },
  });

  const llm = new LlmGateway(config.llm, budget, logger, tokensToday);
  const llmHealth = new LlmHealthMonitor(alerter);
  llm.onResult = (error) => llmHealth.onResult(error);
  llm.onPrimaryResult = (model, error) => llmHealth.onPrimaryResult(model, error);
  let tokenWriteTimer: NodeJS.Timeout | null = null;
  llm.onTokens((stats) => {
    const modelLabel = stats.lastUsedFallback && stats.lastModel ? `${stats.lastModel}（备用）` : config.modelLabel;
    hub.setStats({ modelLabel, tokensToday: stats.tokensToday });
    tokenWriteTimer ??= setTimeout(() => {
      tokenWriteTimer = null;
      try {
        writeFileSync(tokenFile, JSON.stringify({ date: stats.date, tokensToday: stats.tokensToday }));
      } catch {
        // 写失败不影响直播
      }
    }, 5_000);
  });

  const ttsCache = new TtsDiskCache(config.dataDir, config.ttsCacheMaxBytes, logger);
  const ttsHealth = new TtsHealthMonitor(alerter);
  const tts = createSpeechSynthesizer(config.tts, budget, logger, ttsCache, (error) => ttsHealth.onResult(error));
  const moderator = await Moderator.create(config.moderation.customWordsFile, logger);

  const scenes = new SceneDirector(
    hub,
    liveLog,
    config.isProduction ? [config.webDistDir] : [resolve(ROOT_DIR, 'web/public')],
    config.scene.rotateMs,
  );
  const codeStudio = config.codeMode ? new CodeStudio({ llm, hub, moderator, liveLog, logger, dataDir: config.dataDir }) : null;
  hub.onWorkHealth = (report) => codeStudio?.reportHealth(report);

  const director = new Director({
    scenes,
    code: codeStudio,
    aiName: config.aiName,
    modelLabel: config.modelLabel,
    llm,
    tts,
    moderator,
    hub,
    avatar,
    scheduler,
    liveControl,
    liveLog,
    logger,
    options: config.director,
  });

  const memory = new ViewerMemory(config.dataDir, logger);
  const ingest = new ViewerIngest({
    moderator,
    memory,
    scheduler,
    avatar,
    hub,
    liveLog,
    onViewerEvent: () => director.onViewerEvent(),
    onViewerActivity: (activity) => director.onViewerActivity(activity),
    onInteraction: (interaction, userName) => director.onInteraction(interaction, userName),
  });
  const guard = new LayoutGuard(hub, liveLog, () => director.isSpeaking);

  const mockSource = new MockSource();
  const sources: DanmakuSource[] =
    config.danmaku.source === 'bilibili'
      ? [new BilibiliSource(config.danmaku, logger, liveLog, join(config.dataDir, 'bili-game.json')), mockSource]
      : [mockSource];
  const primarySource = sources[0]!;

  const app = await createHttpServer({
    hub,
    webDistDir: config.webDistDir,
    devWebUrl: config.devWebUrl,
    admin: {
      adminToken: config.server.adminToken,
      source: primarySource,
      mockSource,
      director,
      liveControl,
      budget,
      scheduler,
      hub,
      liveLog,
    },
  });

  liveLog.startPeriodicSummary(config.logging.summaryIntervalMs, () => budget.status());
  const liveWatch = new LiveStatusMonitor(alerter);
  const onLiveStatus = (status: LiveStatus, detail?: LiveStatusDetail) => {
    director.onLiveStatus(status);
    liveWatch.update(director.isOnAir, status, detail);
  };
  for (const source of sources) await source.start(ingest.handle, ingest.handleActivity, onLiveStatus);

  scenes.start();
  guard.start();
  void codeStudio?.cleanup();
  director.start();

  await app.listen({ host: config.server.host, port: config.server.port });
  logger.info(
    { sessionId: liveLog.sessionId },
    `${config.aiName}直播间已启动：画面 ${config.devWebUrl ?? `http://${config.server.host}:${config.server.port}`}/  管理后台 /admin`,
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, '正在关闭');
    director.stop();
    scenes.stop();
    guard.stop();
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
