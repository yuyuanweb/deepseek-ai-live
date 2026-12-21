#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const LOGS_DIR = join(resolve(ROOT_DIR, process.env.DATA_DIR || 'data'), 'logs');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function beijingDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(date);
}

function readJsonl(file) {
  if (!existsSync(file)) return [];
  const raw = readFileSync(file, 'utf8');
  const rows = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // ignore malformed trailing line
    }
  }
  return rows;
}

function fileBytes(file) {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

function fmtBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function fmtPct(num, den) {
  if (!den) return '0.0%';
  return ((num / den) * 100).toFixed(1) + '%';
}

function fmtDuration(sec) {
  if (sec < 60) return sec + 's';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return m + 'm ' + s + 's';
  const h = Math.floor(m / 60);
  return h + 'h ' + (m % 60) + 'm';
}

function stats(arr) {
  const nums = arr.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (!nums.length) return null;
  const sum = nums.reduce((a, b) => a + b, 0);
  const at = (p) => nums[Math.min(nums.length - 1, Math.floor((nums.length - 1) * p))];
  return {
    n: nums.length,
    avg: Math.round(sum / nums.length),
    p50: Math.round(at(0.5)),
    p95: Math.round(at(0.95)),
    max: Math.round(nums[nums.length - 1]),
  };
}

function inc(map, key, by = 1) {
  map[key] = (map[key] || 0) + by;
}

function fmtMap(map) {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '无';
  return entries.map(([k, v]) => k + ':' + v).join(', ');
}

function resolveTargetDates(argv) {
  const allDirs = existsSync(LOGS_DIR)
    ? readdirSync(LOGS_DIR)
        .filter((d) => DATE_RE.test(d))
        .sort()
    : [];

  if (argv.includes('--all')) return allDirs;
  const daysIdx = argv.indexOf('--days');
  if (daysIdx >= 0 && argv[daysIdx + 1]) {
    const n = Math.max(1, Number(argv[daysIdx + 1]) || 7);
    return allDirs.slice(-n);
  }
  const explicit = argv.find((a) => DATE_RE.test(a));
  if (explicit) return [explicit];
  const today = beijingDate();
  if (allDirs.includes(today)) return [today];
  return allDirs.length ? [allDirs[allDirs.length - 1]] : [today];
}

const dates = resolveTargetDates(process.argv.slice(2));
const events = [];
const standby = [];
const summaries = [];
const sizeByFile = { events: 0, standby: 0, summary: 0, runtime: 0 };

for (const d of dates) {
  const dir = join(LOGS_DIR, d);
  const ef = join(dir, 'events.jsonl');
  const sf = join(dir, 'standby.jsonl');
  const mf = join(dir, 'summary.jsonl');
  const rf = join(dir, 'runtime.log');
  sizeByFile.events += fileBytes(ef);
  sizeByFile.standby += fileBytes(sf);
  sizeByFile.summary += fileBytes(mf);
  sizeByFile.runtime += fileBytes(rf);
  events.push(...readJsonl(ef));
  standby.push(...readJsonl(sf));
  summaries.push(...readJsonl(mf));
}

const totalBytes = sizeByFile.events + sizeByFile.standby + sizeByFile.summary + sizeByFile.runtime;
if (!events.length && !standby.length && !summaries.length) {
  console.log('未找到日志数据：' + join(LOGS_DIR, dates.join(', ')));
  process.exit(0);
}

function turnKey(event) {
  return event.turnId ? JSON.stringify([event.sessionId, event.turnId]) : null;
}

// 分句事件先于整轮结束事件写入，先建立索引也能兼容日志顺序不同的旧数据。
const segmentTurns = new Set();
const firstSegments = new Map();
for (const event of events) {
  if (event.event !== 'speech_segment') continue;
  const key = turnKey(event);
  if (!key) continue;
  segmentTurns.add(key);
  if (event.seq === 0) firstSegments.set(key, event);
}

// 索引弹幕文本，方便展示最慢对话的原始问题
const msgTextById = new Map();
const sessions = new Set();
let sessionStarts = 0;
/** 在所选日期内启动的场次；之前启动、跨天运行的场次只算所选日期内的部分 */
const sessionsStartedInRange = new Set();

const danmakuByKind = {};
let danmakuIn = 0;
let danmakuPassive = 0;
let wokeFromStandby = 0;
let nicknameSanitized = 0;
const platformLags = [];
const droppedByReason = {};
const blockedByReason = {};
const queueDropByReason = {};
const activityByKind = {};

let batchesTaken = 0;
let viewerMsgsAnswered = 0;
// 互动指令（喂饭、跳舞……）由互动台词回应，不进攒批，但也算已回复
let interactionsAnswered = 0;
let prefetchedBatches = 0;
const queueWaitSamples = [];

let llmCalls = 0;
let llmFallbacks = 0;
let llmParseFallbacks = 0;
let llmHistoryTruncations = 0;
let llmCacheHitTokens = 0;
let llmCacheMissTokens = 0;
let llmOutputTokens = 0;
let llmCostCny = 0;
const llmByModel = {};
const llmLatencySamples = [];
const llmFirstTokenSamples = [];
// 无人轮播按句统计语音缓存命中（standby.jsonl 每段只记一条，没有缓存字段）
let standbySegments = 0;
let standbySegmentCacheHits = 0;
const invalidResources = {};

let speechOut = 0;
let speechBlocked = 0;
let boardBlocked = 0;
let speechWithBoard = 0;
const ttsByOutcome = {};
let ttsBilledChars = 0;
let ttsCostCny = 0;
const ttsLatencySamples = [];

function addTts({ outcome, billedChars, costCny }) {
  inc(ttsByOutcome, outcome || 'unknown');
  ttsBilledChars += Number(billedChars) || 0;
  ttsCostCny += Number(costCny) || 0;
}

function measuredTtsMs(ms, outcome) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return undefined;
  if (!outcome && ms === 0) return undefined;
  if (outcome === 'aborted' || outcome?.startsWith('skipped_')) return undefined;
  return ms;
}
const speakWaitSamples = [];
const e2eSamples = [];
const slowTurns = [];

let sourceConnects = 0;
let sourceDisconnects = 0;
let stageConnects = 0;
let stageDisconnects = 0;
let stageBackpressure = 0;
const clientTelemetry = {};
const runtimeErrors = [];
const adminActions = {};

for (const e of events) {
  if (e.sessionId) sessions.add(e.sessionId);
  switch (e.event) {
    case 'session_start':
      sessionStarts += 1;
      sessionsStartedInRange.add(e.sessionId);
      break;
    case 'danmaku_in':
      danmakuIn += 1;
      inc(danmakuByKind, e.kind || 'danmaku');
      if (e.passive) danmakuPassive += 1;
      if (e.wokeFromStandby) wokeFromStandby += 1;
      if (typeof e.platformLagMs === 'number') platformLags.push(e.platformLagMs);
      if (e.msgId) msgTextById.set(e.msgId, (e.userName || '') + ': ' + (e.text || ''));
      break;
    case 'danmaku_dropped':
      inc(droppedByReason, e.reason || 'unknown');
      break;
    case 'danmaku_blocked':
      inc(blockedByReason, e.reason || 'unknown');
      break;
    case 'nickname_sanitized':
      nicknameSanitized += 1;
      break;
    case 'viewer_activity':
      inc(activityByKind, e.kind || 'unknown');
      break;
    case 'queue_drop':
      inc(queueDropByReason, e.reason || 'unknown');
      break;
    case 'interaction':
      if (e.throttled !== true) interactionsAnswered += 1;
      break;
    case 'batch_taken':
      batchesTaken += 1;
      viewerMsgsAnswered += Number(e.viewerCount) || 0;
      if (e.prefetched) prefetchedBatches += 1;
      queueWaitSamples.push(e.oldestWaitMs);
      break;
    case 'llm_turn':
      llmCalls += 1;
      inc(llmByModel, e.model || 'unknown');
      if (e.usedFallback) llmFallbacks += 1;
      if (e.jsonOk === false) llmParseFallbacks += 1;
      if (e.historyTruncated) llmHistoryTruncations += 1;
      llmCacheHitTokens += Number(e.cacheHitTokens) || 0;
      llmCacheMissTokens += Number(e.cacheMissTokens) || 0;
      llmOutputTokens += Number(e.outputTokens) || 0;
      llmCostCny += Number(e.costCny) || 0;
      llmLatencySamples.push(e.latencyMs);
      llmFirstTokenSamples.push(e.firstTokenMs);
      if (Array.isArray(e.invalidResources)) {
        for (const id of e.invalidResources) inc(invalidResources, String(id));
      }
      break;
    case 'speech_segment':
      addTts({ outcome: e.ttsOutcome, billedChars: e.ttsBilledChars, costCny: e.ttsCostCny });
      if (e.source === 'standby' && e.ttsOutcome) {
        standbySegments += 1;
        if (e.ttsOutcome === 'cache_hit') standbySegmentCacheHits += 1;
      }
      if (e.seq === 0) {
        if (e.ttsOutcome === 'synthesized') ttsLatencySamples.push(e.ttsMs);
        speakWaitSamples.push(e.waitMs);
      }
      break;
    case 'speech_out': {
      speechOut += 1;
      if (e.board) speechWithBoard += 1;
      e2eSamples.push(e.e2eOldestMs);
      const key = turnKey(e);
      const first = firstSegments.get(key);
      const ttsOutcome = first ? first.ttsOutcome : e.tts?.outcome;
      const ttsMs = measuredTtsMs(first ? first.ttsMs : e.ttsMs, ttsOutcome);
      const speakWaitMs = first ? first.waitMs : e.speakWaitMs;
      if (!segmentTurns.has(key)) {
        if (e.tts) addTts(e.tts);
        if (!ttsOutcome || ttsOutcome === 'synthesized') ttsLatencySamples.push(ttsMs);
        speakWaitSamples.push(speakWaitMs);
      }
      if (typeof e.e2eOldestMs === 'number') {
        const sampleMsg = Array.isArray(e.msgIds) && e.msgIds.length ? msgTextById.get(e.msgIds[0]) || '' : '';
        slowTurns.push({
          at: e.at,
          turnId: e.turnId,
          e2eMs: e.e2eOldestMs,
          queueWaitMs: e.queueWaitMs ?? 0,
          llmMs: e.llmMs ?? 0,
          ttsMs,
          speakWaitMs,
          ttsOutcome,
          question: sampleMsg.slice(0, 36),
          reply: String(e.text || '').slice(0, 40),
        });
      }
      break;
    }
    case 'speech_blocked':
      speechBlocked += 1;
      break;
    case 'board_blocked':
      boardBlocked += 1;
      break;
    case 'source_status':
      if (e.status === 'connected') sourceConnects += 1;
      if (e.status === 'disconnected') sourceDisconnects += 1;
      break;
    case 'stage_client':
      if (e.action === 'connected') stageConnects += 1;
      if (e.action === 'disconnected') stageDisconnects += 1;
      break;
    case 'stage_backpressure':
      stageBackpressure += 1;
      break;
    case 'client_telemetry':
      inc(clientTelemetry, e.kind || 'unknown');
      break;
    case 'runtime_error':
      runtimeErrors.push(e);
      break;
    case 'admin':
      inc(adminActions, e.action || 'unknown');
      break;
    default:
      break;
  }
}

let standbyClips = 0;
let standbyInterrupted = 0;
const standbyInterruptReasons = {};
const standbyPlayedRatios = [];
let likeAckTriggered = 0;
let likeAckCooldownBlocked = 0;

for (const s of standby) {
  if (s.sessionId) sessions.add(s.sessionId);
  if (s.event === 'standby_speech') {
    standbyClips += 1;
    if (s.ttsOutcome && !segmentTurns.has(turnKey(s))) {
      addTts({ outcome: s.ttsOutcome, billedChars: s.ttsBilledChars, costCny: s.ttsCostCny });
    }
  } else if (s.event === 'standby_interrupted') {
    standbyInterrupted += 1;
    inc(standbyInterruptReasons, s.reason || 'unknown');
    if (typeof s.playedRatio === 'number') standbyPlayedRatios.push(s.playedRatio);
  } else if (s.event === 'like_ack') {
    if (s.triggered) likeAckTriggered += 1;
    if (s.cooldownBlocked) likeAckCooldownBlocked += 1;
  }
}

// 从 summary 汇总活跃态 vs 无人态时长与总时长。summary 里是场次启动以来的累计值，
// 跨天运行的场次要减去所选日期内第一条 summary 的值（会少算零点到第一条之间最多 15 分钟）
const summaryRangeBySession = new Map();
for (const sm of summaries) {
  if (!sm.sessionId) continue;
  const range = summaryRangeBySession.get(sm.sessionId);
  if (range) range.last = sm;
  else summaryRangeBySession.set(sm.sessionId, { first: sm, last: sm });
}
const num = (v) => Number(v) || 0;
let totalUptimeSec = 0;
let totalStandbySec = 0;
let totalLiveSec = 0;
for (const [sid, { first, last }] of summaryRangeBySession) {
  const base = sessionsStartedInRange.has(sid) ? null : first;
  totalUptimeSec += num(last.uptimeSec) - num(base?.uptimeSec);
  totalStandbySec += num(last.session?.standby?.standbySec) - num(base?.session?.standby?.standbySec);
  totalLiveSec += num(last.session?.standby?.liveSec) - num(base?.session?.standby?.liveSec);
}

const droppedTotal = Object.values(droppedByReason).reduce((a, b) => a + b, 0);
const blockedTotal = Object.values(blockedByReason).reduce((a, b) => a + b, 0);
const totalIncoming = danmakuIn + droppedTotal + blockedTotal;
const totalPromptTokens = llmCacheHitTokens + llmCacheMissTokens;

console.log('============================================================');
console.log('AI 直播间复盘报告  日期: ' + dates.join(', '));
console.log('============================================================');

console.log('\n[1] 会话与日志体积');
console.log('  会话数: ' + Math.max(sessions.size, sessionStarts) + (totalUptimeSec ? ' | 累计时长: ' + fmtDuration(totalUptimeSec) : ''));
if (totalStandbySec + totalLiveSec > 0) {
  console.log(
    '  状态分布: 活跃态 ' +
      fmtDuration(totalLiveSec) +
      ' (' +
      fmtPct(totalLiveSec, totalStandbySec + totalLiveSec) +
      ') | 无人轮播态 ' +
      fmtDuration(totalStandbySec) +
      ' (' +
      fmtPct(totalStandbySec, totalStandbySec + totalLiveSec) +
      ')',
  );
}
console.log(
  '  日志大小: 总计 ' +
    fmtBytes(totalBytes) +
    ' (events ' +
    fmtBytes(sizeByFile.events) +
    ' | standby ' +
    fmtBytes(sizeByFile.standby) +
    ' | summary ' +
    fmtBytes(sizeByFile.summary) +
    ' | runtime ' +
    fmtBytes(sizeByFile.runtime) +
    ')',
);

console.log('\n[2] 弹幕与互动漏斗');
console.log(
  '  总接收: ' +
    totalIncoming +
    ' | 上屏入队: ' +
    danmakuIn +
    ' (' +
    fmtPct(danmakuIn, totalIncoming) +
    ') | 实际回复覆盖: ' +
    (viewerMsgsAnswered + interactionsAnswered) +
    ' (' +
    fmtPct(viewerMsgsAnswered + interactionsAnswered, danmakuIn) +
    '，其中互动指令 ' +
    interactionsAnswered +
    ')',
);
console.log('  类型分布: ' + fmtMap(danmakuByKind) + ' | 纯水弹幕: ' + danmakuPassive + ' | 唤醒无人态: ' + wokeFromStandby);
console.log('  防刷丢弃 (' + droppedTotal + '): ' + fmtMap(droppedByReason));
console.log('  审核拦截 (' + blockedTotal + '): ' + fmtMap(blockedByReason) + ' | 昵称清洗: ' + nicknameSanitized);
console.log('  队列丢失: ' + fmtMap(queueDropByReason));
console.log('  轻量互动: ' + fmtMap(activityByKind));
const lagSt = stats(platformLags);
if (lagSt) console.log('  平台接入延迟(ms): avg=' + lagSt.avg + ' p50=' + lagSt.p50 + ' p95=' + lagSt.p95 + ' max=' + lagSt.max);

console.log('\n[3] 响应延迟拆解 (ms)');
for (const [label, arr] of [
  ['端到端 E2E ', e2eSamples],
  ['排队等待   ', queueWaitSamples],
  ['LLM 首字   ', llmFirstTokenSamples],
  ['LLM 总耗时 ', llmLatencySamples],
  ['首句 TTS 合成', ttsLatencySamples],
  ['首句等前句播完', speakWaitSamples],
]) {
  const st = stats(arr);
  if (st) {
    console.log('  ' + label + ': n=' + st.n + ' avg=' + st.avg + ' p50=' + st.p50 + ' p95=' + st.p95 + ' max=' + st.max);
  }
}
if (batchesTaken > 0) {
  console.log('  攒批统计: 共 ' + batchesTaken + ' 批, 平均 ' + (viewerMsgsAnswered / batchesTaken).toFixed(2) + ' 条/批, 预取命中 ' + fmtPct(prefetchedBatches, batchesTaken));
}

if (slowTurns.length) {
  console.log('\n  最慢 Top 5 回复:');
  slowTurns
    .sort((a, b) => b.e2eMs - a.e2eMs)
    .slice(0, 5)
    .forEach((t, idx) => {
      console.log(
        '   ' +
          (idx + 1) +
          '. [' +
          t.turnId +
          '] E2E=' +
          t.e2eMs +
          'ms (queue=' +
          t.queueWaitMs +
          ' llm=' +
          t.llmMs +
          ' tts=' +
          (t.ttsMs ?? '—') +
          '[' +
          (t.ttsOutcome ?? '未记录') +
          '] wait=' +
          (t.speakWaitMs ?? '—') +
          ')',
      );
      if (t.question) console.log('      问: ' + t.question);
      console.log('      答: ' + t.reply);
    });
}

console.log('\n[4] LLM 表现与成本');
console.log('  总调用: ' + llmCalls + ' | 模型分布: ' + fmtMap(llmByModel));
console.log(
  '  质量指标: Fallback=' +
    llmFallbacks +
    ' | JSON兜底=' +
    llmParseFallbacks +
    ' | 历史截断=' +
    llmHistoryTruncations +
    ' | 黑板率=' +
    fmtPct(speechWithBoard, speechOut),
);
console.log(
  '  Token/缓存: hit=' +
    llmCacheHitTokens +
    ' miss=' +
    llmCacheMissTokens +
    ' out=' +
    llmOutputTokens +
    ' | KV-Cache命中率=' +
    fmtPct(llmCacheHitTokens, totalPromptTokens) +
    ' | 费用=¥' +
    llmCostCny.toFixed(4),
);
console.log('  输出审核: 台词拦截=' + speechBlocked + ' | 黑板拦截=' + boardBlocked + ' | 无效资源ID: ' + fmtMap(invalidResources));

console.log('\n[5] TTS 合成与缓存');
console.log('  结果分布: ' + fmtMap(ttsByOutcome));
console.log('  计费字数: ' + ttsBilledChars + ' | 费用=¥' + ttsCostCny.toFixed(4));

console.log('\n[6] 无人轮播表现');
const avgPlayed = standbyPlayedRatios.length
  ? ((standbyPlayedRatios.reduce((a, b) => a + b, 0) / standbyPlayedRatios.length) * 100).toFixed(1) + '%'
  : null;
console.log(
  '  播报次数: ' +
    standbyClips +
    ' | 语音缓存命中 ' +
    fmtPct(standbySegmentCacheHits, standbySegments) +
    '（按句，' +
    standbySegments +
    ' 句） | 被打断: ' +
    standbyInterrupted +
    (avgPlayed ? ' (平均播至 ' + avgPlayed + ')' : ''),
);
console.log('  打断原因: ' + fmtMap(standbyInterruptReasons) + ' | 点赞致谢触发=' + likeAckTriggered + ' 冷却拦截=' + likeAckCooldownBlocked);

console.log('\n[7] 连接、前端与异常健康');
console.log(
  '  B站源: 连入=' +
    sourceConnects +
    ' 断连=' +
    sourceDisconnects +
    ' | Stage画面WS: 连入=' +
    stageConnects +
    ' 断连=' +
    stageDisconnects +
    ' 背压丢帧=' +
    stageBackpressure,
);
console.log('  前端遥测: ' + fmtMap(clientTelemetry) + ' | 管理员操作: ' + fmtMap(adminActions));
console.log('  服务端异常 (' + runtimeErrors.length + '):');
if (runtimeErrors.length) {
  const errSummary = {};
  for (const er of runtimeErrors) {
    inc(errSummary, (er.component || 'unknown') + ':' + (er.errorType || er.error?.message || er.message || 'error').slice(0, 50));
  }
  for (const [k, v] of Object.entries(errSummary).sort((a, b) => b[1] - a[1]).slice(0, 10)) {
    console.log('    - ' + k + ' ×' + v);
  }
} else {
  console.log('    无');
}
console.log('============================================================');
