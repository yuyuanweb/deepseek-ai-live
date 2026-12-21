import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SpeechAction } from '@bcdh/shared';
import { isCatalogId } from '../knowledge/catalog';
import type { ReplyPlan } from './persona';

/** 预生成片单（scripts/gen-standby-library.ts 生成，随代码部署） */
export const STANDBY_LIBRARY_FILE = fileURLToPath(new URL('../knowledge/standby-library.json', import.meta.url));
/** 循环里每隔几段插一次开场介绍，照顾中途进来的观众（约 15 分钟一次；以前每 8 段一次，约 5 分钟就重复） */
const INTRO_EVERY = 24;
const ACTIONS: SpeechAction[] = ['talk', 'explain', 'point', 'wave', 'cheer', 'heart', 'thumbsUp', 'shy', 'surprised'];

export interface StandbyLibraryFile {
  generatedAt: string;
  model: string;
  clips: Array<{ id: string; topic: string; plan: ReplyPlan }>;
}

export interface StandbyClip {
  id: string;
  plan: ReplyPlan;
}

/**
 * 无人态循环播报片单（0 LLM 成本；配合 TTS 本地磁盘缓存，首轮合成后永久 0 TTS 费用）。
 * 仅在直播间无人互动时循环播放，任何真人弹幕/礼物/醒目留言/点赞/管理员插话都会立刻打断。
 */
/** 开场介绍的几个版本：轮着播，避免同一段话几分钟就重复一次（12-06 因「挂机、录播」被切断，当时同一段开场白 4.5 小时播了 49 遍） */
function introSpeeches(aiName: string): string[] {
  return [
    `欢迎来到程序员鱼皮的直播间，我是${aiName}，AI 主播，专门陪大家聊编程和 AI。不管是大模型、Agent、RAG，还是学习路线、找工作，有问题直接发弹幕打断我就行，我马上在黑板上讲给你听！也可以喂我吃饭、摸摸头哦。觉得有意思就点个关注，我天天都在。`,
    `刚进来的朋友你好呀，我是${aiName}，在鱼皮直播间陪大家聊编程和 AI 的 AI 主播。想问大模型怎么用、Agent 怎么做，或者学习路线、简历面试，直接发弹幕就行，我会停下来在黑板上给你讲。喜欢的话点个关注，下次来还能找到我。`,
    `插一句自我介绍：我是${aiName}，程序员鱼皮直播间的 AI 主播。编程和 AI 的问题随便问，发条弹幕我就现场在黑板上讲；讲累了也可以喂我吃饭、摸摸头。觉得有收获就点个关注吧。`,
    `新来的小伙伴看过来！这里是程序员鱼皮的直播间，我是 AI 主播${aiName}。想学 AI、写代码卡住了、准备面试没头绪，都可以发弹幕问我，我会在黑板上一条条讲清楚。还能让我现场写个小作品，比如发「写个贪吃蛇」试试。`,
  ];
}

export function buildStandbyClips(aiName: string): StandbyClip[] {
  const intros: StandbyClip[] = introSpeeches(aiName).map((speech, i) => ({
    id: i === 0 ? 'welcome-intro' : `welcome-intro-${i + 1}`,
    plan: {
      speech,
      action: 'wave',
      answer: null,
      board: {
        title: `${aiName}教你玩 AI`,
        points: [
          '发弹幕随时打断，现场黑板讲编程和 AI 问题',
          '大模型、RAG、MCP、Agent、学习路线、求职面试都能聊',
          '说「我要加群」领交流群二维码',
        ],
      },
      resources: ['dogyupi', 'vibe-coding'],
    },
  }));
  return [
    ...intros,
    {
      id: 'lesson-token',
      plan: {
        speech:
          '趁大家还没发弹幕，我先在黑板讲个超基础但很容易搞混的概念：Token。你可以把 Token 想象成大模型阅读文字时的积木块，中文一般一两个字算一块，英文通常一个词根算一块。上下文越长、积木越多，速度越慢也越费钱，所以写提示词要精炼！有问题随时发弹幕问我哦。',
        action: 'explain',
        answer: null,
        board: {
          title: '30 秒搞懂什么是 Token',
          points: [
            '模型不按「字」计费，而是按切分后的 Token 块',
            '1 个汉字约 0.6~1.5 Token，英文词根约 1 Token',
            '提示词越精炼，响应越快、推理成本越低',
          ],
        },
        resources: ['ai-guide'],
      },
    },
    {
      id: 'lesson-rag',
      plan: {
        speech:
          '很多同学问大模型老爱胡说八道怎么办，核心解法之一就是 RAG，检索增强生成。说白了就是把闭卷考试变成开卷考试：先把你的公司文档切片存进向量库，用户提问时先把最相关的几段资料翻出来喂给模型再作答。大家工作里用过 RAG 吗？欢迎发弹幕聊聊！',
        action: 'explain',
        answer: null,
        board: {
          title: 'RAG：让大模型变成开卷考试',
          points: [
            '离线阶段：文档切片 → 向量化 → 存入向量数据库',
            '在线阶段：按问题检索 Top-K 片段拼进 Prompt',
            '优势：知识实时更新、大幅减少幻觉、无需昂贵微调',
          ],
        },
        resources: ['ai-guide', 'codefather'],
      },
    },
    {
      id: 'lesson-mcp',
      plan: {
        speech:
          '最近大家都在聊的 MCP 到底是什么？你可以把它当成 AI 世界的 Type-C 接口。以前每个大模型接数据库、接浏览器、接 GitHub 都要单独写一套胶水代码；有了 MCP 协议后，只要工具按统一标准暴露出来，任何支持 MCP 的客户端插上就能用！想看实战例子随时发弹幕。',
        action: 'explain',
        answer: null,
        board: {
          title: 'MCP：AI 工具界的 Type-C 协议',
          points: [
            '统一大模型调用外部工具、数据源与提示词的协议',
            '一次开发 MCP Server，多个 AI 客户端直接复用',
            '常见场景：查数据库、操作浏览器、读写本地工程',
          ],
        },
        resources: ['ai-nav', 'ai-guide'],
      },
    },
    {
      id: 'lesson-agent',
      plan: {
        speech:
          '普通聊天机器人和真正的 Agent 差在哪儿？聊天机器人是你问一句它答一句，只动嘴不动手；而 Agent 会先拆解目标，自己决定调用搜索、查库、跑代码等工具，看到结果不对还会反思重试，直到把任务闭环交付。想转 AI 应用开发的同学，可以发弹幕问我学习路线！',
        action: 'explain',
        answer: null,
        board: {
          title: '聊天机器人 vs AI Agent',
          points: [
            'ChatBot：单轮问答，只生成文本，无法执行动作',
            'Agent = 大模型大脑 + 记忆 + 工具调用 + 规划循环',
            '工程建议：能用确定性工作流解决的，别盲目上复杂 Agent',
          ],
        },
        resources: ['codefather', 'bootcamp'],
      },
    },
    {
      id: 'lesson-prompt',
      plan: {
        speech:
          '分享三个立竿见影的 Prompt 小技巧！第一，明确角色和输出格式，别让模型猜你要什么；第二，给一两个好坏示例，效果比写十行规矩管用得多；第三，复杂任务拆成多步做，先列提纲再写代码。平时用 AI 写代码踩过什么坑？发弹幕告诉我，我帮你一起看！',
        action: 'talk',
        answer: null,
        board: {
          title: '写好 Prompt 的 3 个实用技巧',
          points: [
            '明确目标、边界约束与期望的输出结构',
            'Few-shot 给 1~2 个正反示例，质量立刻提升',
            '复杂任务分步拆解：先规划方案，再逐步落地',
          ],
        },
        resources: ['vibe-coding', 'ai-guide'],
      },
    },
    {
      id: 'lesson-vibe-coding',
      plan: {
        speech:
          '零基础或者想快速验证点子的同学，特别推荐试试 Vibe Coding！现在借助 AI 编程工具，把需求拆成小模块，每次只改一个小功能并及时跑测试，十分钟就能做出第一个可运行的网页小作品。刚进来的朋友别客气，想做什么小项目都可以发弹幕，我帮你理思路！',
        action: 'cheer',
        answer: null,
        board: {
          title: 'Vibe Coding 高效实战心法',
          points: [
            '先写清需求文档与页面结构，再让 AI 动手写代码',
            '小步快跑：一次只改一个功能，随时验证防雪崩',
            '遇到报错把完整日志贴给 AI，别只说「跑不起来」',
          ],
        },
        resources: ['vibe-coding', 'vibefather'],
      },
    },
    {
      id: 'lesson-interview',
      plan: {
        speech:
          '准备跳槽或秋招春招的同学注意啦，现在面试 AI 岗位，面试官最爱追问三件事：你的 RAG 怎么评估召回率、Agent 死循环怎么兜底、以及线上调用成本怎么优化。把这三块讲出真实数据，简历立马脱颖而出！想练高频面试题或者改简历方向，随时发弹幕问我哦！',
        action: 'talk',
        answer: null,
        board: {
          title: 'AI 岗位面试高频追问 TOP 3',
          points: [
            'RAG 评测：召回率、重排（Rerank）与切片策略',
            '稳定性兜底：超时重试、模型降级、敏感词与注入防护',
            '成本优化：Prompt 前缀缓存、按场景路由大小模型',
          ],
        },
        resources: ['mianshiya', 'mianduoduo'],
      },
    },
  ];
}

/** 无人轮播被观众点赞打断时的 0 成本固定致谢词（不调 LLM，命中 TTS 磁盘缓存即 0 费用） */
export function buildLikeAckPlan(aiName: string): ReplyPlan {
  return {
    speech: `收到点赞啦，谢谢小伙伴支持！欢迎来到${aiName}直播间，学编程或者学 AI 遇到任何问题，都可以直接发弹幕问我哦！顺手点个关注，下次还能找到我。`,
    action: 'cheer',
    answer: null,
    board: null,
    resources: [],
  };
}

/** 读预生成片单；文件不存在或格式不对时返回空，只用内置片单 */
export function loadStandbyLibrary(file = STANDBY_LIBRARY_FILE): StandbyClip[] {
  let data: StandbyLibraryFile;
  try {
    data = JSON.parse(readFileSync(file, 'utf8')) as StandbyLibraryFile;
  } catch {
    return [];
  }
  if (!Array.isArray(data?.clips)) return [];
  const clips: StandbyClip[] = [];
  for (const raw of data.clips) {
    const plan = raw?.plan;
    if (!raw?.id || typeof plan?.speech !== 'string' || !plan.speech.trim()) continue;
    clips.push({
      id: `lib-${raw.id}`,
      plan: {
        speech: plan.speech.trim(),
        action: ACTIONS.includes(plan.action) ? plan.action : 'explain',
        answer: null,
        board: plan.board?.title && Array.isArray(plan.board.points) ? plan.board : null,
        resources: Array.isArray(plan.resources) ? plan.resources.filter(isCatalogId) : [],
      },
    });
  }
  return clips;
}

/**
 * 无人轮播顺序：开场介绍隔几段播一次（几个版本轮着播），其余内置 + 预生成片单一轮播完再开下一轮。
 * 新一轮按上一轮的播放顺序排，只在附近小范围打乱：每段大约一轮播一次，
 * 最短也隔 (n - n/8) 段。服务刚启动时没有播放记录，第一轮完全随机。
 */
export class StandbyPlaylist {
  private readonly intros: StandbyClip[];
  private readonly pool: StandbyClip[];
  private introCursor = 0;
  private order: StandbyClip[] = [];
  private cursor = 0;
  private count = 0;
  /** 片段 id → 第几次播放（只计片单，不含开场介绍） */
  private readonly playedAt = new Map<string, number>();
  private plays = 0;

  constructor(aiName: string, library: StandbyClip[] = loadStandbyLibrary()) {
    const builtins = buildStandbyClips(aiName);
    this.intros = builtins.filter((c) => c.id.startsWith('welcome-intro'));
    this.pool = [...builtins.filter((c) => !this.intros.includes(c)), ...library];
  }

  get length(): number {
    return this.pool.length + this.intros.length;
  }

  next(): StandbyClip {
    const clip = this.pick();
    this.count += 1;
    return clip;
  }

  private pick(): StandbyClip {
    if (this.intros.length > 0 && this.count % INTRO_EVERY === 0) return this.intros[this.introCursor++ % this.intros.length]!;
    if (this.cursor >= this.order.length) {
      this.order = nextRound(this.pool, this.playedAt);
      this.cursor = 0;
    }
    const clip = this.order[this.cursor++];
    if (!clip) return this.intros[0]!;
    this.playedAt.set(clip.id, this.plays++);
    return clip;
  }
}

/** 按上次播放的先后排（没播过的随机排在最前），再让每段最多往前挪 n/8 个位置 */
export function nextRound(pool: readonly StandbyClip[], playedAt: ReadonlyMap<string, number>): StandbyClip[] {
  const order = shuffle(pool).sort((a, b) => (playedAt.get(a.id) ?? -1) - (playedAt.get(b.id) ?? -1));
  const window = Math.max(1, Math.ceil(order.length / 8));
  for (let i = 0; i < order.length; i++) {
    const j = i + Math.floor(Math.random() * Math.min(window, order.length - i));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

function shuffle<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
