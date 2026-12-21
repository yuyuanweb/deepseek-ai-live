import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AvatarController } from './agent/avatar-controller';
import { CodeStudio } from './agent/code-studio';
import { DailyReview } from './agent/daily-review';
import { Director } from './agent/director';
import { LiveControl } from './agent/live-control';
import { MessageScheduler } from './agent/message-scheduler';
import { ViewerIngest } from './agent/viewer-ingest';
import { ViewerMemory } from './agent/viewer-memory';
import { Alerter } from './budget/alerter';
import { SustainedAlert } from './core/sustained-alert';
import { checkUncleanExit } from './core/unclean-exit';
import { consumeHangReport, describeHang, startHangWatchdog } from './core/hang-watchdog';
import { AudioHealthMonitor } from './stage/audio-health';
import { AnalyticsStore } from './analytics/day-analytics';
import { BudgetGuard } from './budget/budget-guard';
import { UsageStore } from './budget/usage-store';
import { config, ROOT_DIR } from './config';
import { beijingDate } from './core/time';
import { LiveLog } from './core/live-log';
import { flushLogger, logger } from './core/logger';
import { SettingsStore } from './core/settings-store';
import { BilibiliSource } from './danmaku/sources/bilibili/bilibili-source';
import { MockSource } from './danmaku/sources/mock-source';
import { LiveStatusMonitor } from './danmaku/live-status-monitor';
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

function sanitizedConfigSnapshot() {
  const tts =
    config.tts.provider === 'doubao'
      ? {
          provider: config.tts.provider,
          resourceId: config.tts.resourceId,
          speaker: config.tts.speaker,
          speechRate: config.tts.speechRate,
          pricePer10kChars: config.tts.pricePer10kChars,
        }
      : config.tts.provider === 'deepseek'
        ? { provider: config.tts.provider, voiceId: config.tts.voiceId, discount: config.tts.discount }
        : config.tts.provider === 'minimax'
          ? { provider: config.tts.provider, model: config.tts.model, voiceId: config.tts.voiceId }
          : { provider: 'none' };

  return {
    aiName: config.aiName,
    modelLabel: config.modelLabel,
    danmakuSource: config.danmaku.source,
    llm: {
      chatModel: config.llm.chat.model,
      chatThinking: config.llm.chat.thinking,
      chatReasoningEffort: config.llm.chat.reasoningEffort,
      fallbackModel: config.llm.fallback?.model ?? null,
      billing: config.llm.billing,
    },
    tts,
    ttsCacheMaxMb: Math.round(config.ttsCacheMaxBytes / (1024 * 1024)),
    budget: config.budget,
    director: config.director,
    logging: config.logging,
    scene: config.scene,
    codeMode: config.codeMode,
    dailyReviewAt: config.dailyReviewAt,
  };
}

const HEALTH_CHECK_INTERVAL_MS = 30_000;
/** 部署重启时画面端几秒内就会重连，满 3 分钟还没有才算 OBS 那边出了问题 */
const STAGE_DOWN_ALERT_MS = 3 * 60_000;
/** B 站重连撞冷却期（7001）时退避最长 60 秒，满 5 分钟还连不上才告警 */
const SOURCE_DOWN_ALERT_MS = 5 * 60_000;
/** 进程在跑就有这个文件，正常退出时删掉；启动时还在说明上次是崩溃、被强杀或断电 */
const RUNNING_MARKER = '.running';
/** 未捕获异常告警的最小间隔 */
const PROCESS_ERROR_ALERT_COOLDOWN_MS = 30 * 60_000;

async function main(): Promise<void> {
  const liveLog = new LiveLog(config.dataDir, {
    logLlmIo: config.logging.logLlmIo,
    retentionDays: config.logging.retentionDays,
  });
  const usageStore = new UsageStore(config.dataDir);
  const budget = new BudgetGuard(usageStore, config.budget.dailyLimitCny, config.budget.degradeRatio);
  const alerter = new Alerter(config.alert, logger);
  const runningMarker = join(config.dataDir, RUNNING_MARKER);
  const logDir = join(config.dataDir, 'logs');
  const hang = consumeHangReport(logDir);
  const hangText = hang ? describeHang(hang) : undefined;
  if (hang) {
    logger.error({ hang }, `上次${hangText}`);
    liveLog.record('runtime_error', { component: 'process', errorType: 'hang', message: hangText, stack: hang.jsStack?.join('\n').slice(0, 600) });
  }
  // 卡死的进程被强杀后一定留下 running 标记，所以卡死告警跟着「上次没有正常退出」一起发；卡死必须报，不受冷却限制
  if (config.isProduction) checkUncleanExit(runningMarker, alerter, hang ? 0 : PROCESS_ERROR_ALERT_COOLDOWN_MS, Date.now(), hangText);
  const watchdog = config.hangWatchdogMs > 0 ? startHangWatchdog({ logDir, timeoutMs: config.hangWatchdogMs, logger }) : null;

  // 今日 token 累计落盘，重启后状态框不归零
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
    // dev 下 vite 直接读 web/public；生产只认构建产物，避免挑到没构建进去的新图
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
  const audioHealth = new AudioHealthMonitor(alerter);
  hub.onAudioError = (clientId, error) => audioHealth.onAudioError(clientId, error);
  const review = new DailyReview({ llm, liveLog, alerter, logger, dataDir: config.dataDir, at: config.dailyReviewAt });
  const analytics = new AnalyticsStore({ liveLog, dataDir: config.dataDir, logger });
  const mockSource = new MockSource();
  const sources: DanmakuSource[] =
    config.danmaku.source === 'bilibili' ? [new BilibiliSource(config.danmaku, logger, liveLog, join(config.dataDir, 'bili-game.json')), mockSource] : [mockSource];
  const primarySource = sources[0]!;

  const app = await createHttpServer({
    hub,
    webDistDir: config.webDistDir,
    devWebUrl: config.devWebUrl,
    admin: { adminToken: config.server.adminToken, source: primarySource, mockSource, director, liveControl, budget, scheduler, hub, liveLog, review, analytics, changelogFile: join(ROOT_DIR, 'docs/CHANGELOG.md'), obs: config.obs },
  });

  liveLog.record('session_start', {
    config: sanitizedConfigSnapshot(),
    initialBudget: budget.status(),
    initialSettings: { idleTalk: liveControl.idleTalk, soundEnabled: liveControl.soundEnabled },
  });
  liveLog.startPeriodicSummary(config.logging.summaryIntervalMs, () => budget.status());

  const liveWatch = new LiveStatusMonitor(alerter);
  const onLiveStatus = (status: LiveStatus, detail?: LiveStatusDetail) => {
    director.onLiveStatus(status);
    liveWatch.update(director.isOnAir, status, detail);
  };
  for (const source of sources) await source.start(ingest.handle, ingest.handleActivity, onLiveStatus);

  // 这两种故障服务照常、画面也可能照常，只有服务自己知道；只在直播机（生产）上查，本地调试不往告警群发
  let healthTimer: NodeJS.Timeout | null = null;
  if (config.isProduction) {
    const stageDown = new SustainedAlert(alerter, STAGE_DOWN_ALERT_MS, {
      down: (m) =>
        `画面端（OBS 浏览器源）已全部断开 ${m} 分钟：直播画面可能卡住或黑屏、没有声音。请在 OBS 里刷新浏览器源，或检查 OBS 是否还在运行。`,
      up: '画面端已重新连上。',
    });
    const sourceDown = new SustainedAlert(alerter, SOURCE_DOWN_ALERT_MS, {
      down: (m) => `B 站弹幕连接已断开 ${m} 分钟，收不到弹幕和进房，正在自动重连。排查：ops/live.sh errors 看 bilibili 相关报错。`,
      up: 'B 站弹幕连接已恢复。',
    });
    healthTimer = setInterval(() => {
      // 下播时 OBS 关掉是正常的，只在直播中查画面端
      stageDown.update(director.isOnAir && hub.clientCount === 0);
      sourceDown.update(!primarySource.isConnected());
    }, HEALTH_CHECK_INTERVAL_MS);
  }
  scenes.start();
  guard.start();
  review.start();
  analytics.start();
  void codeStudio?.cleanup();
  director.start();
  await app.listen({ host: config.server.host, port: config.server.port });
  logger.info(
    { sessionId: liveLog.sessionId },
    config.aiName +
      '直播间已启动：画面 ' +
      (config.devWebUrl ?? 'http://' + config.server.host + ':' + config.server.port) +
      '/  管理后台 /admin' +
      (config.devWebUrl ? '（dev 模式，前端由 vite 提供）' : ''),
  );

  // 进程不会因此退出，但可能有功能已经坏了；9 天日志里一次都没有，出现就值得看
  let lastProcessAlertAt = 0;
  const alertProcessError = (kind: string, message: string) => {
    const now = Date.now();
    if (!config.isProduction || now - lastProcessAlertAt < PROCESS_ERROR_ALERT_COOLDOWN_MS) return;
    lastProcessAlertAt = now;
    void alerter.send(`服务出现${kind}：${message.slice(0, 160)}。进程还在跑，但可能有功能不正常，排查：ops/live.sh errors`);
  };

  process.on('unhandledRejection', (reason) => {
    const message = reason instanceof Error ? reason.message : String(reason);
    alertProcessError('未处理的 Promise 错误', message);
    logger.error({ err: reason }, '未处理的 Promise Rejection');
    liveLog.record('runtime_error', {
      component: 'process',
      errorType: 'unhandledRejection',
      message,
      stack: reason instanceof Error && reason.stack ? reason.stack.slice(0, 600) : undefined,
    });
  });

  process.on('uncaughtException', (err) => {
    alertProcessError('未捕获异常', err.message);
    logger.fatal({ err }, '未捕获异常');
    liveLog.record('runtime_error', {
      component: 'process',
      errorType: 'uncaughtException',
      message: err.message,
      stack: err.stack?.slice(0, 600),
    });
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    // 先删：收到 SIGTERM 就算正常退出，关得慢被 launchd 强杀也不该报「异常重启」
    rmSync(runningMarker, { force: true });
    logger.info({ signal }, '正在关闭');
    if (healthTimer) clearInterval(healthTimer);
    watchdog?.stop();
    director.stop();
    scenes.stop();
    guard.stop();
    review.stop();
    analytics.stop();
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
