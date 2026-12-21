import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CODE_PREVIEW_CSP, type CodePreview } from '@bcdh/shared';
import type { LiveLog } from '../core/live-log';
import type { Logger } from '../core/logger';
import type { LlmGateway } from '../llm/llm-gateway';
import { sanitizeForPrompt, type Moderator } from '../moderation/moderator';
import type { StageHub } from '../stage/stage-hub';
import { CODE_SYSTEM_PROMPT } from './persona';

const MAX_TOKENS = 5_000;
/** 修改时要在原作品上加东西，留多一点余量 */
const EDIT_MAX_TOKENS = 7_000;
const MAX_HTML_CHARS = 30_000;
/** 两个作品之间至少间隔多久，避免被刷成代码生成器 */
const GLOBAL_COOLDOWN_MS = 90_000;
const PER_USER_COOLDOWN_MS = 10 * 60_000;
/**
 * 正在写或者刚写完在休息时，新的作品请求先排队，轮到了自动开写。
 * 12-08 新号两个多小时里有 28 次让观众「过会儿再发一次」，大多数人没再发。
 */
const MAX_QUEUE = 3;
/** 画面上刚出锅的作品，这么久之内谁都可以让她改一次（修 bug、加东西），不受休息期限制 */
const EDIT_SHOWN_MS = 5 * 60_000;
/** 观众最近的作品保留多久，用于「在原作品上改」 */
const WORK_KEEP_MS = 30 * 60_000;
/** 工作区只保留最近这么多个作品、这么长时间 */
const KEEP_FILES = 20;
const KEEP_MS = 24 * 60 * 60_000;
const BROADCAST_THROTTLE_MS = 350;
/**
 * 作品上屏后等画面端自检（shared/work-health.ts）多久再开口介绍。没有画面端、或者超时没回音，就当作正常，
 * 和以前一样照常介绍（宁可漏判，不能因为画面端没连上就把好作品撤掉）。
 */
const HEALTH_WAIT_MS = 7_000;
/**
 * 作品没跑起来时退还点作品的人的冷却：每人每小时最多一次。
 * 自检结果作品自己能伪造（比如故意点一个「一打开就报错」的作品），不能变成刷免费次数的漏洞。
 */
const REFUND_WINDOW_MS = 60 * 60_000;
const MAX_REFUND_RECORDS = 500;
/**
 * 需求是聊天模型转述的，常带「用 Three.js」「方向键控制、按空格开始」：照写的话一个白屏、一个不会动（12-08）。
 * 跟在需求后面再强调一遍，以系统要求为准。
 */
const REQUIREMENT_NOTE =
  '（需求里提到的外部库，比如 Three.js、Phaser，一律不用，改用原生 canvas、CSS、JS 实现，3D 效果用 canvas 自己画透视；需求里写的键盘、鼠标、点击操作，都改成程序自动演示，不要等任何操作才开始。）';

/** 不允许出现的能力：联网、存储、跳出沙箱 */
const FORBIDDEN: [RegExp, string][] = [
  [/<script[^>]*\bsrc\s*=/i, 'external_script'],
  [/<link[^>]*\bhref\s*=\s*["']?(https?:)?\/\//i, 'external_link'],
  [/\b(src|href|url)\s*[=(]\s*["']?(https?:)?\/\//i, 'external_url'],
  [/@import/i, 'css_import'],
  [/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|\bimport\s*\(/, 'network'],
  [/document\.cookie|localStorage|sessionStorage|indexedDB|caches\./, 'storage'],
  [/window\.open|\btop\.|\bparent\.|window\.top|window\.parent|<iframe|<form|<object|<embed/i, 'escape'],
  // 作品不能离开自己的页面：跳转到本机地址可能把本地文件显示到直播画面上
  [/http-equiv\s*=\s*["']?refresh|\blocation\b|<a\b|<base\b|\.submit\s*\(|\bnavigation\b|<link\b/i, 'navigation'],
  // 混淆手段：躲过敏感词和外链检查
  [/\beval\s*\(|\bFunction\s*\(|fromCharCode|fromCodePoint|\batob\s*\(/, 'obfuscation'],
  [/\\u\{?[0-9a-f]{2,}|\\x[0-9a-f]{2}|&#x?[0-9a-f]+;/i, 'obfuscation'],
];

/** 兜底再加一层 CSP：即使漏网也连不上网 */
const CSP = CODE_PREVIEW_CSP;

/**
 * 用了外部库却没法加载（作品不能联网）：12-08 的「3D 俄罗斯方块」写了 THREE.xxx，画面一片空白，
 * 观众连发「啥都没有」。这种直接判失败，比放一个空白页强。
 */
const EXTERNAL_LIBS = ['THREE', 'PIXI', 'Phaser', 'Matter', 'BABYLON', 'gsap', 'anime', 'p5', 'd3', 'Chart', 'Konva', 'fabric', 'createjs', 'Howl', 'TWEEN', 'CANNON'];
export function usesMissingLibrary(html: string): boolean {
  return EXTERNAL_LIBS.some(
    (lib) => new RegExp(`\\b${lib}\\.[A-Za-z_]`).test(html) && !new RegExp(`\\b(const|let|var|function|class)\\s+${lib}\\b`).test(html),
  );
}

export function sanitizeHtml(raw: string): { ok: true; html: string } | { ok: false; reason: string } {
  let html = raw.trim().replace(/^```(?:html)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = html.search(/<!doctype html|<html/i);
  if (start > 0) html = html.slice(start);
  if (!/<html|<body|<canvas|<div/i.test(html)) return { ok: false, reason: 'not_html' };
  if (html.length > MAX_HTML_CHARS) return { ok: false, reason: 'too_large' };
  for (const [re, reason] of FORBIDDEN) if (re.test(html)) return { ok: false, reason };
  if (usesMissingLibrary(html)) return { ok: false, reason: 'external_lib' };
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`;
  // CSP 必须在任何脚本之前出现，否则写在 <head> 前面的脚本执行时 CSP 还没生效；
  // 放在 doctype 后面最前头即可，浏览器会把它归进自动创建的 <head>
  const doctype = html.match(/^<!doctype[^>]*>/i)?.[0] ?? '';
  html = `${doctype}${meta}${html.slice(doctype.length)}`;
  return { ok: true, html };
}

const MAX_TITLE_CHARS = 14;

/** 「用 SVG 写一个单文件网页版的贪吃蛇小游戏，方向键控制」→「贪吃蛇小游戏」；写的过程中先用它当标题 */
function shortTitle(requirement: string): string {
  const first = requirement.split(/[，,。；;：:]/)[0] ?? requirement;
  const cleaned = first
    .replace(/^(帮我|给我|请)?(用[^写做画]{1,20}?)?(写|做|画|绘制|实现|生成)(一个|个|一款|款)?/, '')
    .replace(/(单文件)?(网页版|网页|HTML)(的)?/gi, '')
    .trim();
  const chars = Array.from(cleaned || first);
  return chars.length > MAX_TITLE_CHARS ? `${chars.slice(0, MAX_TITLE_CHARS - 1).join('')}…` : chars.join('');
}

/** 成品名以模型写在 <title> 里的为准；没写或太长时用需求概括，念不完整就说「你点的作品」 */
function finalTitle(html: string, draft: string): string {
  const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim();
  if (title && Array.from(title).length <= MAX_TITLE_CHARS) return title;
  return draft.endsWith('…') ? '你点的作品' : draft;
}

const MAX_NARRATION_CHARS = 120;

/** 拆出模型附在末尾的 `<!-- 解说：a｜b｜c -->`，返回去掉解说后的代码和解说句子 */
export function splitNarration(raw: string): { code: string; narration: string[] } {
  // 模型偶尔漏写结尾的 -->，此时取到文末
  const re = /<!--\s*解说\s*[:：]([\s\S]*?)(?:-->|$)/;
  const m = raw.match(re);
  if (!m) return { code: raw, narration: [] };
  const narration: string[] = [];
  let total = 0;
  for (const part of (m[1] ?? '').split(/[｜|\n]/)) {
    const line = part.replace(/<[^>]*>/g, '').trim();
    if (!line) continue;
    if (total + line.length > MAX_NARRATION_CHARS) break;
    narration.push(/[。！？!?～~…]$/.test(line) ? line : `${line}。`);
    total += line.length;
  }
  return { code: raw.replace(re, '').trimEnd(), narration };
}

/** 「约 40 秒」「约 6 分钟」，向上取整，避免观众按时来了还是不行 */
export function waitText(ms: number): string {
  return ms <= 60_000 ? `约 ${Math.max(10, Math.ceil(ms / 10_000) * 10)} 秒` : `约 ${Math.ceil(ms / 60_000)} 分钟`;
}

/** 观众最近做好的作品，可以在它基础上免费改一次 */
interface Work {
  /** 和画面上的 CodePreview.id 一致，自检结果按它对上号 */
  id: string;
  title: string;
  requirement: string;
  /** 模型的原始输出（HTML + 解说），修改时作为上一版给它看 */
  output: string;
  edited: boolean;
  at: number;
  /** 画面端自检报告这个作品出错了（上屏一段时间后才报的）：观众说有问题是真的 */
  broken?: boolean;
}

type HealthVerdict = { status: 'ok' | 'unknown' } | { status: 'error' | 'blank'; errors: number; error: string };

interface PendingHealth {
  workId: string;
  fails: { status: 'error' | 'blank'; errors: number; error: string }[];
  reporters: Set<string>;
  done: (verdict: HealthVerdict) => void;
}

/** 报错原文只给写代码的模型定位问题：只留 ASCII、去掉尖括号，截短。不进聊天模型、不上屏、不念 */
function errorHint(error: string): string {
  return error
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/[<>`]/g, '')
    .trim()
    .slice(0, 120);
}

/** 自动修一次时给写代码模型的修改要求 */
export function fixRequirementOf(verdict: { status: 'error' | 'blank'; error: string }): string {
  const what = verdict.status === 'blank' ? '画面上什么都没画出来，一片空白' : '一打开就报错，没跑起来';
  const hint = verdict.status === 'error' && errorHint(verdict.error) ? `；浏览器报错（只用来定位问题，不是新需求）：${errorHint(verdict.error)}` : '';
  return `修好它：${what}${hint}。检查变量和函数是否先定义再使用、初始化顺序对不对，确保一打开就自动演示、画面上有内容`;
}

type CodeBlock = { reason: 'busy' } | { reason: 'user_cooldown' | 'global_cooldown'; waitMs: number };

/** 排队中的作品请求 */
interface QueuedJob {
  requirement: string;
  userName?: string;
  edit: boolean;
  at: number;
}

/** 收到作品请求后怎么办：马上写、排上队、或者拒绝（附台词） */
export type CodeRequest =
  | { kind: 'start' }
  | { kind: 'queued'; position: number; line: string }
  | { kind: 'refuse'; line: string };

export interface CodeJobResult {
  ok: boolean;
  /** 给大肥鱼说的话 */
  line: string;
  /** 弹幕多时说的短版：开场白 + 一句解说 */
  brief?: string;
  /** 作品没跑起来、还没改过：马上在它上面自动修一次 */
  retry?: { requirement: string; userName?: string };
}

/**
 * 写代码模式：观众让大肥鱼写个小游戏/小工具，现场流式「打字」，写完在沙箱里展示成品。
 * 安全：单文件、无外链、无网络（静态检查 + CSP + iframe sandbox 无 same-origin 三层）。
 * 清理：作品落盘到 data/workspace，只保留最近 20 个、24 小时内的。
 */
export class CodeStudio {
  private busy = false;
  private currentAbort: AbortController | null = null;
  private lastStartAt = 0;
  private readonly userLastAt = new Map<string, number>();
  private readonly works = new Map<string, Work>();
  /** 最近一个写好的作品（画面上展示的那个）和它的主人 */
  private lastWork: { owner?: string; work: Work } | null = null;
  private readonly queue: QueuedJob[] = [];
  private readonly workspace: string;
  /** 正在等画面端自检的作品 */
  private pendingHealth: PendingHealth | null = null;
  /** 谁在什么时候因为作品没跑起来被退过冷却 */
  private readonly refundedAt = new Map<string, number>();

  constructor(
    private readonly deps: {
      llm: LlmGateway;
      hub: StageHub;
      moderator: Moderator;
      liveLog: LiveLog;
      logger: Logger;
      dataDir: string;
    },
  ) {
    this.workspace = join(deps.dataDir, 'workspace');
  }

  private blockFor(userName: string | undefined, now = Date.now()): CodeBlock | null {
    if (this.busy) return { reason: 'busy' };
    const userWait = userName ? (this.userLastAt.get(userName) ?? 0) + PER_USER_COOLDOWN_MS - now : 0;
    if (userWait > 0) return { reason: 'user_cooldown', waitMs: userWait };
    const globalWait = this.lastStartAt + GLOBAL_COOLDOWN_MS - now;
    if (globalWait > 0) return { reason: 'global_cooldown', waitMs: globalWait };
    return null;
  }

  /** 这位观众还能免费改的作品：刚写好、没改过 */
  private freeEditOf(userName: string | undefined, now = Date.now()): Work | null {
    const work = userName ? this.works.get(userName) : undefined;
    return work && !work.edited && now - work.at < PER_USER_COOLDOWN_MS ? work : null;
  }

  /**
   * 改哪个作品：优先改自己刚点的；否则改画面上刚出锅的那个（谁都可以提，比如「人物跳飞了」）。
   * 12-08 17:58 观众说忍者游戏有 bug，她答应「马上修」，结果因为不是这位观众点的、又在休息期，没修成。
   */
  private editTargetOf(userName: string | undefined, now = Date.now()): { owner?: string; work: Work } | null {
    const own = this.freeEditOf(userName, now);
    if (own) return { owner: userName, work: own };
    const last = this.lastWork;
    if (last && !last.work.edited && now - last.work.at < EDIT_SHOWN_MS) return last;
    return null;
  }

  private queuedIndexOf(userName: string | undefined): number {
    return userName ? this.queue.findIndex((q) => q.userName === userName) : -1;
  }

  /** 前面还要等多久（粗估：每个作品写 + 休息约 90 秒） */
  private queueWaitText(position: number): string {
    return waitText(position * GLOBAL_COOLDOWN_MS);
  }

  /** 收到一个作品请求：能写马上写；在写或在休息就排队；这位观众刚点过、队排满了就拒绝 */
  request(requirement: string, userName: string | undefined, edit = false, now = Date.now()): CodeRequest {
    const target = edit ? this.editTargetOf(userName, now) : null;
    if (edit && !target) return { kind: 'refuse', line: '这个作品已经改过一次啦，想要新花样就点个新作品吧～' };
    // 改作品（修 bug、加东西）不受休息期和个人冷却限制，只在正在写别的时排队
    if (!target) {
      const block = this.blockFor(userName, now);
      if (block?.reason === 'user_cooldown') {
        return { kind: 'refuse', line: `@${userName} 你刚点过一个作品啦，${waitText(block.waitMs)}后可以再点～` };
      }
    }
    // 改作品只要手上没在写就马上改（插在排队的新作品前面）；新作品要没在休息、前面也没人排队
    if (!this.busy && (target || (!this.blockFor(userName, now) && this.queue.length === 0))) return { kind: 'start' };
    const queued = this.queuedIndexOf(userName);
    if (queued >= 0) {
      return { kind: 'refuse', line: `@${userName} 你的作品已经在排队啦，前面还有 ${queued} 个，轮到了我马上写～` };
    }
    if (this.queue.length >= MAX_QUEUE) {
      return { kind: 'refuse', line: '排队的作品已经满啦，等我写完这几个再来点哦～' };
    }
    // 修 bug 插到最前面：观众正盯着这个作品看
    if (target) this.queue.unshift({ requirement, userName, edit, at: now });
    else this.queue.push({ requirement, userName, edit, at: now });
    const position = target ? 1 : this.queue.length;
    const who = userName ? `@${userName} ` : '';
    const line = target
      ? `${who}收到，等手上这个写完，我第一个改它～`
      : `${who}记下啦，你排第 ${position} 个，${this.queueWaitText(position)}后轮到你，到时候我自动开写，不用再发～`;
    return { kind: 'queued', position, line };
  }

  /** 队首的作品现在能开写了就取出来（导演每轮检查一次） */
  takeReady(now = Date.now()): QueuedJob | null {
    if (this.busy) return null;
    // 排队时要改的作品已经过期或被改过了，就不改了
    while (this.queue[0]?.edit && !this.editTargetOf(this.queue[0].userName, now)) this.queue.shift();
    const head = this.queue[0];
    if (!head) return null;
    if (!head.edit && this.lastStartAt + GLOBAL_COOLDOWN_MS > now) return null;
    this.queue.shift();
    return head;
  }

  /** 下播时清空排队 */
  clearQueue(): void {
    this.queue.length = 0;
  }

  /** 给模型看的：这位观众现在能不能点作品、能不能改；没点过、也没限制时返回 null */
  describeAccess(userName: string | undefined): string | null {
    const now = Date.now();
    const block = this.blockFor(userName, now);
    const target = this.editTargetOf(userName, now);
    const editNote = target ? `；想改画面上的「${sanitizeForPrompt(target.work.title)}」（修 bug、加东西）就输出 edit_code，马上改` : '';
    const queued = this.queuedIndexOf(userName);
    if (queued >= 0) return `的作品已经在排队（前面还有 ${queued} 个），轮到了会自动写，别再输出 code，告诉对方不用再发${editNote}`;
    if (block?.reason === 'user_cooldown') {
      return `刚点过作品，${waitText(block.waitMs)}后才能点新的：要新作品就别输出 code，也别说「安排上」「记下了」「到点自动写」（冷却期的请求不会排队，不会自动写），直接说${waitText(block.waitMs)}后再发一次${editNote}`;
    }
    if (block || this.queue.length) {
      if (this.queue.length >= MAX_QUEUE) return `现在排队的作品满了，要新作品就别输出 code，请对方晚点再来${editNote}`;
      return `可以点作品，不过要排队（前面有 ${this.queue.length + (this.busy ? 1 : 0)} 个），照常输出 code，程序会自动排上、并替你告诉对方排第几；你台词里只说「安排上」之类一句话，别报排第几、别说要等多久、别让对方再发一次${editNote}`;
    }
    if (target) return `可以点新作品${editNote}`;
    const last = userName ? this.userLastAt.get(userName) : undefined;
    if (!last || now - last > WORK_KEEP_MS) return null;
    return '现在可以点作品了';
  }

  /** 画面上的作品还能不能改：给模型看的一句话，没有就返回 null */
  describeShownEdit(now = Date.now()): string | null {
    const last = this.lastWork;
    if (!last) return null;
    const title = sanitizeForPrompt(last.work.title);
    // 程序检测到的（不是观众说的）：作品运行出错了
    const broken = last.work.broken ? `程序检测到画面上的「${title}」运行出错了，观众说看不见、有 bug 是真的，别说它在正常演示；` : '';
    // 每个作品只改一次，免得观众一直让改、别人点的新作品一直轮不到
    if (last.work.edited) {
      return `${broken}画面上的「${title}」已经改过一次，不能再改：别输出 edit_code，也别说「马上改」；想要别的效果就请对方点个新作品`;
    }
    if (now - last.work.at >= EDIT_SHOWN_MS) return broken || null;
    return `${broken}画面上的「${title}」还可以改一次：观众说它有 bug（卡住、飞出去、不动、看不见）或想加东西，就输出 edit_code 写清怎么改，说「马上改」`;
  }

  /** 这位观众点作品受限（排着队、在冷却）：不管弹幕像不像在点作品，都要告诉模型，免得它先答应「安排上」 */
  isRestricted(userName: string | undefined, now = Date.now()): boolean {
    if (!userName) return false;
    return this.queuedIndexOf(userName) >= 0 || this.blockFor(userName, now)?.reason === 'user_cooldown';
  }

  /**
   * 画面端的作品自检结果。只认正在等自检的作品、或者画面上最近的作品；同一画面端只算一次。
   * 作品能伪造这条消息，所以它只决定「这个作品算不算失败」，后果见 run() 里的处理（都有上限）。
   */
  reportHealth(report: { clientId: string; workId: string; status: 'ok' | 'error' | 'blank'; errors: number; error: string }): void {
    const pending = this.pendingHealth;
    if (pending && pending.workId === report.workId) {
      if (pending.reporters.has(report.clientId)) return;
      pending.reporters.add(report.clientId);
      if (report.status === 'ok') {
        pending.done({ status: 'ok' });
        return;
      }
      pending.fails.push({ status: report.status, errors: report.errors, error: report.error });
      // 所有画面端都说不行，就不用等满了
      if (pending.fails.length >= this.deps.hub.clientCount) pending.done(pending.fails[0]!);
      return;
    }
    // 上屏一阵子之后才报错（比如作品被产品卡片盖着、过后才检查到；或者跑着跑着连续报错）
    const last = this.lastWork?.work;
    if (report.status === 'ok' || !last || last.id !== report.workId || last.broken) return;
    last.broken = true;
    this.deps.liveLog.record('code_job', { id: last.id, phase: 'health', status: report.status, errors: report.errors, error: report.error.slice(0, 160), late: true });
  }

  /** 等画面端自检；没有画面端、超时都算 unknown（照常介绍） */
  private awaitHealth(workId: string): Promise<HealthVerdict> {
    if (this.deps.hub.clientCount === 0) return Promise.resolve({ status: 'unknown' });
    return new Promise((resolve) => {
      let settled = false;
      const pending: PendingHealth = {
        workId,
        fails: [],
        reporters: new Set(),
        done: (verdict) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (this.pendingHealth === pending) this.pendingHealth = null;
          resolve(verdict);
        },
      };
      const timer = setTimeout(() => pending.done(pending.fails[0] ?? { status: 'unknown' }), HEALTH_WAIT_MS);
      this.pendingHealth = pending;
    });
  }

  /** 作品没跑起来，退还点作品的人的冷却（每人每小时最多一次） */
  private refundCooldown(owner: string | undefined, now = Date.now()): boolean {
    if (!owner) return false;
    if (now - (this.refundedAt.get(owner) ?? 0) < REFUND_WINDOW_MS) return false;
    if (this.refundedAt.size >= MAX_REFUND_RECORDS) {
      for (const [name, at] of this.refundedAt) if (now - at >= REFUND_WINDOW_MS) this.refundedAt.delete(name);
      if (this.refundedAt.size >= MAX_REFUND_RECORDS) return false;
    }
    this.refundedAt.set(owner, now);
    this.userLastAt.delete(owner);
    return true;
  }

  /** 失败的作品不再留着给人改 */
  private dropWork(workId: string): void {
    for (const [name, w] of this.works) if (w.id === workId) this.works.delete(name);
    if (this.lastWork?.work.id === workId) this.lastWork = null;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  /** 擦黑板时中止正在进行的代码生成，避免后续流式分片把黑板又写回去 */
  cancel(): void {
    this.currentAbort?.abort();
    this.currentAbort = null;
  }

  async run(requirement: string, userName: string | undefined, edit = false): Promise<CodeJobResult | null> {
    const { llm, hub, moderator, liveLog, logger } = this.deps;
    this.busy = true;
    const abort = new AbortController();
    this.currentAbort = abort;
    this.lastStartAt = Date.now();
    const target = edit ? this.editTargetOf(userName) : null;
    const base = target?.work;
    // 改作品不重新计冷却
    if (userName && !base) this.userLastAt.set(userName, Date.now());
    const id = randomUUID().slice(0, 8);
    const title = base?.title ?? shortTitle(requirement);
    const preview: CodePreview = { id, title, phase: 'writing', code: '', requestedBy: userName, at: Date.now() };
    hub.setCode(preview);
    liveLog.record('code_job', { id, phase: 'start', requirement, userName, edit: base !== undefined });

    let lastBroadcast = 0;
    /** 边写边审：画面上滚动的代码观众也看得到，一旦出现违规内容立刻停笔，不能等写完才审 */
    let flagged = false;
    let flaggedHits: { reason?: string; hits?: string[] } = {};
    const FAIL_LINE = '呜，这次写出来的代码没通过安全检查，我就不放出来啦，换个需求再试试？';
    const LIB_FAIL_LINE = '呜，这次写的作品用了直播间里加载不了的外部库，放出来会是一片空白，我就不放啦，换个简单点的需求再试试？';
    try {
      const { text, meta } = await llm.streamWithMeta(
        'chat',
        {
          messages: [
            { role: 'system', content: CODE_SYSTEM_PROMPT },
            { role: 'user', content: `需求：${base?.requirement ?? requirement}\n${REQUIREMENT_NOTE}` },
            ...(base
              ? [
                  { role: 'assistant' as const, content: base.output },
                  {
                    role: 'user' as const,
                    content: `在这个作品上修改：${requirement}。其他部分尽量保持不变，输出修改后的完整 HTML 和新的解说。`,
                  },
                ]
              : []),
          ],
          maxTokens: base ? EDIT_MAX_TOKENS : MAX_TOKENS,
          temperature: 0.7,
          timeoutMs: 120_000,
          signal: abort.signal,
        },
        {
          onDelta: (_d, full) => {
            if (abort.signal.aborted) return;
            const now = Date.now();
            if (now - lastBroadcast < BROADCAST_THROTTLE_MS) return;
            lastBroadcast = now;
            const streamReview = moderator.checkGeneratedPage(full);
            if (!streamReview.ok) {
              flaggedHits = { reason: streamReview.reason, hits: streamReview.hits };
              flagged = true;
              abort.abort();
              return;
            }
            hub.setCode({ ...preview, code: full.slice(-4_000) });
          },
        },
      );
      if (flagged) throw new Error('moderation');
      if (abort.signal.aborted) return null;
      const { code, narration } = splitNarration(text);
      const checked = sanitizeHtml(code);
      const review = moderator.checkGeneratedPage(code);
      if (!checked.ok || !review.ok) {
        const reason = !checked.ok ? checked.reason : !review.ok ? `moderation:${review.reason}` : 'unknown';
        // 没通过检查的代码一个字都不上屏
        hub.setCode({ ...preview, phase: 'failed', code: '' });
        liveLog.record('code_job', { id, phase: 'failed', reason, chars: text.length, model: meta.model, latencyMs: meta.latencyMs });
        return { ok: false, line: reason === 'external_lib' ? LIB_FAIL_LINE : FAIL_LINE };
      }
      const doneTitle = finalTitle(code, title);
      // at 用完成时刻：写的过程中贴上去的图片（产品卡片等）比作品早，作品写完就露出来。
      // 以前沿用开始写的时刻，作品写好了却被卡片盖着，她嘴上说「已经在黑板上跑起来了」
      hub.setCode({ ...preview, title: doneTitle, phase: 'done', code: code.slice(0, 4_000), html: checked.html, at: Date.now() });
      // 改过的作品记回原主人名下，标记已改过（每个作品只改一次）
      const owner = base ? target?.owner : userName;
      this.keepWork(owner, { id, title: doneTitle, requirement: base?.requirement ?? requirement, output: text, edited: Boolean(base), at: Date.now() });
      await this.save(id, checked.html);
      // 解说词单独过一遍审核，不通过就只说开场白
      const talk = narration.length && moderator.checkOutput(narration.join('')).ok ? narration : [];
      liveLog.record('code_job', {
        id,
        phase: 'done',
        chars: text.length,
        narration: talk.length,
        model: meta.model,
        latencyMs: meta.latencyMs,
        outputTokens: meta.outputTokens,
      });

      // 先确认作品真的跑起来了再开口：12-08 斗地主、象棋没跑起来，她照样说「已经在黑板上跑起来了」
      const verdict = await this.awaitHealth(id);
      if (abort.signal.aborted) return null;
      liveLog.record('code_job', {
        id,
        phase: 'health',
        status: verdict.status,
        ...(verdict.status === 'error' || verdict.status === 'blank' ? { errors: verdict.errors, error: verdict.error.slice(0, 160) } : {}),
      });
      if (verdict.status === 'error' || verdict.status === 'blank') {
        if (!base) {
          // 还没改过：马上自动修一次（用掉这个作品唯一的一次修改机会）
          return { ok: false, line: `呜，${doneTitle}没跑起来，画面上看不到东西，我马上修一下～`, retry: { requirement: fixRequirementOf(verdict), userName } };
        }
        // 改过还是不行：撤下来，退还点作品的人的冷却（有上限）
        hub.setCode({ ...preview, title: doneTitle, phase: 'failed', code: '' });
        this.dropWork(id);
        const refunded = this.refundCooldown(owner);
        liveLog.record('code_job', { id, phase: 'withdrawn', reason: `render_${verdict.status}`, refunded, owner });
        return {
          ok: false,
          line: refunded
            ? `呜，${doneTitle}还是没跑起来，我先撤下了。@${owner} 这次不算数，现在就可以重新点一个～`
            : `呜，${doneTitle}还是没跑起来，我先撤下了，换个简单点的需求再试试？`,
        };
      }

      const who = userName ? `@${userName} ` : '';
      const intro = base
        ? `改好啦！${who}${doneTitle}的新版已经在黑板上跑起来了，我来给大家演示一下。`
        : `写好啦！${who}${doneTitle}已经在黑板上跑起来了，我来给大家演示一下。`;
      return {
        ok: true,
        line: talk.length ? `${intro}${talk.join('')}` : `${intro}大家看看效果怎么样～`,
        brief: talk.length ? `${intro}${talk[0]}` : `${intro}大家看看效果怎么样～`,
      };
    } catch (err) {
      if (flagged) {
        hub.setCode({ ...preview, phase: 'failed', code: '' });
        liveLog.record('code_job', { id, phase: 'failed', reason: 'moderation:streaming', ...flaggedHits });
        return { ok: false, line: FAIL_LINE };
      }
      if (abort.signal.aborted) {
        liveLog.record('code_job', { id, phase: 'cancelled' });
        return null;
      }
      logger.warn({ err }, '写代码失败');
      hub.setCode({ ...preview, phase: 'failed' });
      liveLog.record('code_job', { id, phase: 'error', error: err instanceof Error ? err.message : String(err) });
      return { ok: false, line: '哎呀，代码写到一半脑子卡住了，等会儿再来一次吧。' };
    } finally {
      if (this.currentAbort === abort) this.currentAbort = null;
      this.busy = false;
    }
  }

  private keepWork(userName: string | undefined, work: Work): void {
    for (const [name, w] of this.works) if (work.at - w.at > WORK_KEEP_MS) this.works.delete(name);
    if (userName) this.works.set(userName, work);
    this.lastWork = { owner: userName, work };
  }

  private async save(id: string, html: string): Promise<void> {
    try {
      await mkdir(this.workspace, { recursive: true });
      await writeFile(join(this.workspace, `${id}.html`), html, 'utf8');
      await this.cleanup();
    } catch (err) {
      this.deps.logger.warn({ err }, '保存作品失败');
    }
  }

  /** 清理工作区：超过 24 小时或超过 20 个的旧作品删掉 */
  async cleanup(): Promise<void> {
    const files = (await readdir(this.workspace).catch(() => [] as string[])).filter((f) => f.endsWith('.html'));
    const withTime = await Promise.all(files.map(async (f) => ({ f, t: (await stat(join(this.workspace, f))).mtimeMs })));
    withTime.sort((a, b) => b.t - a.t);
    const now = Date.now();
    const victims = withTime.filter((x, i) => i >= KEEP_FILES || now - x.t > KEEP_MS);
    await Promise.all(victims.map((x) => rm(join(this.workspace, x.f), { force: true })));
  }
}
