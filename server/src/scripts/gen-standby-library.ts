/**
 * 预生成无人轮播片单：用 LLM 按话题池批量写小课堂，存到 src/knowledge/standby-library.json，随代码部署。
 * 直播时没人在看就循环播这些片段：LLM 0 成本，TTS 每段只在第一次播时合成一次，之后命中磁盘缓存。
 *
 * 用法（在仓库根目录）：
 *   pnpm standby:gen                 # 生成缺的话题（已有的保留，不重复花钱）
 *   pnpm standby:gen -- --fresh      # 全部重新生成
 *   pnpm standby:gen -- --variants 2 # 每个话题生成 2 个版本
 *
 * 花费记在临时目录里，不占用本机 data/budget.json 的当日预算。
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../config';
import { logger } from '../core/logger';
import { BudgetGuard } from '../budget/budget-guard';
import { UsageStore } from '../budget/usage-store';
import { buildChatSystemPrompt, buildIdlePrompt, parseReplyDetailed, type ReplyPlan } from '../agent/persona';
import { TOPIC_GROUPS } from '../agent/idle-topics';
import { STANDBY_LIBRARY_FILE, type StandbyLibraryFile } from '../agent/standby-playlist';
import { showcaseResources } from '../knowledge/catalog';
import { LlmGateway } from '../llm/llm-gateway';
import { Moderator } from '../moderation/moderator';

/** 在冷场话题池之外补充的片单话题（只用于预生成，不影响现编） */
const EXTRA_TOPICS = [
  '讲讲大模型的「上下文窗口」是什么、为什么不是越长越好，写在黑板上',
  '讲讲 Temperature 参数是干嘛的、写代码和写文案该怎么设，写在黑板上',
  '讲讲大模型为什么会「幻觉」，写在黑板上',
  '讲讲 Function Calling（工具调用）的工作流程，写在黑板上',
  '讲讲 Embedding 向量是什么，用生活例子解释，写在黑板上',
  '讲讲微调（Fine-tuning）和 RAG 怎么选，写在黑板上',
  '讲讲 Prompt 注入攻击是什么、怎么防，写在黑板上',
  '讲讲多模态大模型能做什么，写在黑板上',
  '讲讲推理模型（会「思考」的模型）和普通模型的区别，写在黑板上',
  '讲讲 Prompt 缓存（前缀缓存）怎么帮你省钱，写在黑板上',
  '讲讲调用大模型 API 怎么控制成本，写在黑板上',
  '讲讲大模型输出 JSON 结构化数据的技巧，写在黑板上',
  '讲讲 RAG 里文档切片（Chunking）的常见策略，写在黑板上',
  '讲讲 RAG 里的重排序（Rerank）是干嘛的，写在黑板上',
  '讲讲怎么评估一个 RAG 系统好不好，写在黑板上',
  '讲讲 Agent 的记忆怎么设计（短期记忆和长期记忆），写在黑板上',
  '讲讲多 Agent 协作是什么、什么时候才需要，写在黑板上',
  '讲讲 Agent 陷入死循环怎么兜底，写在黑板上',
  '讲讲工作流（Workflow）和 Agent 的区别，写在黑板上',
  '讲讲 AI 编程工具里的「规则文件」怎么写，写在黑板上',
  '讲讲用 AI 读懂一个陌生项目代码的方法，写在黑板上',
  '讲讲用 AI 写单元测试的技巧，写在黑板上',
  '讲讲用 AI 排查报错的正确姿势，写在黑板上',
  '讲讲用 AI 做代码审查（Code Review）要注意什么，写在黑板上',
  '讲讲 Spring AI 是什么，Java 程序员怎么用它接大模型，写在黑板上',
  '讲讲 LangChain 这类框架解决什么问题，写在黑板上',
  '讲讲开源模型本地部署要考虑什么，写在黑板上',
  '讲讲大模型应用上线后要监控哪些指标，写在黑板上',
  '讲讲大模型的流式输出为什么体验更好，写在黑板上',
  '讲讲做一个 AI 知识库问答产品的基本架构，写在黑板上',
  '讲讲 AI 客服机器人怎么避免乱答，写在黑板上',
  '讲讲什么是 AI 原生应用，写在黑板上',
  '讲讲 Token 计费怎么估算一个功能的成本，写在黑板上',
  '讲讲大模型的知识截止日期是什么意思，写在黑板上',
  '讲讲 AI 生成内容怎么做安全审核，写在黑板上',
  '聊聊应届生怎么准备 AI 应用开发岗位的面试',
  '聊聊做什么样的 AI 项目放进简历最加分',
  '聊聊程序员怎么用 AI 提升日常工作效率',
  '聊聊零基础学编程，第一门语言怎么选',
  '聊聊学算法和刷题在 AI 时代还有没有用',
  '聊聊前端程序员怎么转 AI 应用开发',
  '聊聊用 AI 做个人副业小产品的思路',
  '聊聊怎么高效跟上 AI 圈每天的新东西又不焦虑',
  '聊聊 AI 会不会取代程序员',
  '聊聊面试时被问「你怎么看大模型」该怎么回答',
  '聊聊准备技术面试时怎么用 AI 模拟面试',
  // 12-07 扩库：12-06 因「挂机、录播」被切断，片单太少、几十分钟就循环一遍，补一批新话题
  '讲讲 Git 里 merge 和 rebase 的区别，写在黑板上',
  '讲讲 HTTP 和 HTTPS 的区别，写在黑板上',
  '讲讲浏览器输入网址之后发生了什么，写在黑板上',
  '讲讲数据库索引为什么能让查询变快，写在黑板上',
  '讲讲 Redis 缓存穿透、击穿、雪崩分别是什么，写在黑板上',
  '讲讲进程和线程的区别，用生活例子解释，写在黑板上',
  '讲讲 Docker 容器是什么、解决什么问题，写在黑板上',
  '讲讲设计 RESTful 接口的几个好习惯，写在黑板上',
  '讲讲时间复杂度 O(n) 和 O(log n) 的直观理解，写在黑板上',
  '讲讲二分查找为什么特别容易写错，写在黑板上',
  '讲讲消息队列能解决什么问题，写在黑板上',
  '讲讲 JWT 登录和 Session 登录的区别，写在黑板上',
  '讲讲 SQL 注入是什么、怎么防，写在黑板上',
  '讲讲前端跨域（CORS）是怎么回事，写在黑板上',
  '讲讲写代码时怎么给变量起个好名字，写在黑板上',
  '讲讲怎么给项目写一份好的 README，写在黑板上',
  '讲讲大模型的「涌现」能力是什么意思，写在黑板上',
  '讲讲 Transformer 里注意力机制的直观理解，写在黑板上',
  '讲讲大模型预训练、微调、对齐三个阶段分别在做什么，写在黑板上',
  '讲讲 AI 画图的扩散模型大概是怎么工作的，写在黑板上',
  '讲讲语音合成（TTS）是怎么让 AI 开口说话的，写在黑板上',
  '讲讲模型量化是什么、为什么能让大模型变小，写在黑板上',
  '讲讲思维链（Chain of Thought）提示是什么，写在黑板上',
  '讲讲 Agent 里常见的 ReAct 模式，写在黑板上',
  '讲讲让 AI 帮你写正则表达式的技巧，写在黑板上',
  '讲讲让 AI 帮你写 SQL 要注意什么，写在黑板上',
  '聊聊程序员第一份工作最该学会的三件事',
  '聊聊为什么值得写技术博客、怎么开始写',
  '聊聊实习面试时项目经历怎么讲才清楚',
  '聊聊程序员怎么照顾颈椎和眼睛，再把话题拉回编程',
  '聊聊大学四年怎么规划学编程',
  '聊聊遇到不会的技术问题，怎么搜索和提问更高效',
  '聊聊想参与开源项目该怎么起步',
  '聊聊自学编程最容易放弃的时刻和怎么撑过去',
];

interface Args {
  fresh: boolean;
  variants: number;
  concurrency: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { fresh: false, variants: 1, concurrency: 2 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fresh') args.fresh = true;
    else if (a === '--variants') args.variants = Math.max(1, Number(argv[++i]) || 1);
    else if (a === '--concurrency') args.concurrency = Math.max(1, Number(argv[++i]) || 2);
  }
  return args;
}

function loadExisting(): StandbyLibraryFile['clips'] {
  if (!existsSync(STANDBY_LIBRARY_FILE)) return [];
  try {
    return (JSON.parse(readFileSync(STANDBY_LIBRARY_FILE, 'utf8')) as StandbyLibraryFile).clips ?? [];
  } catch {
    return [];
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const budget = new BudgetGuard(new UsageStore(mkdtempSync(join(tmpdir(), 'bcdh-standby-gen-'))), 50, 0.99);
  const llm = new LlmGateway(config.llm, budget, logger);
  const moderator = await Moderator.create(config.moderation.customWordsFile, logger);
  const systemPrompt = buildChatSystemPrompt(config.aiName, config.modelLabel);
  const showcase = showcaseResources();

  const topics = [...new Set([...TOPIC_GROUPS.flat(), ...EXTRA_TOPICS])];
  const existing = args.fresh ? [] : loadExisting();
  const done = new Set(existing.map((c) => c.id));
  const jobs: Array<{ id: string; topic: string; resourceIdx: number }> = [];
  topics.forEach((topic, t) => {
    for (let v = 0; v < args.variants; v++) {
      const id = `t${String(t).padStart(3, '0')}-v${v}`;
      if (!done.has(id)) jobs.push({ id, topic, resourceIdx: t + v });
    }
  });

  console.log(`话题 ${topics.length} 个 × ${args.variants} 版本，已有 ${existing.length} 段，待生成 ${jobs.length} 段`);
  const clips = [...existing];
  let failed = 0;
  let cost = 0;
  let model = config.llm.chat.model;

  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const resource = showcase[job.resourceIdx % showcase.length]!;
      const prompt = `${buildIdlePrompt('直播间暂时没人发弹幕', job.topic, resource.id, resource.name)}
补充：这段会录下来在冷场时循环播放，台下可能正有观众在看。开头不要说「没人发弹幕」「没人说话」之类，直接用一句有意思的话切入话题（提问、场景、反常识都行），不要套固定开场白。`;
      try {
        const res = await llm.completeWithMeta('chat', {
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          maxTokens: 900,
          temperature: 1,
          json: true,
        });
        cost += res.meta.costCny ?? 0;
        model = res.meta.model;
        const parsed = parseReplyDetailed(res.text);
        const plan: ReplyPlan = { ...parsed.plan, answer: null, image: null, ops: [] };
        const text = [plan.speech, plan.board?.title ?? '', ...(plan.board?.points ?? []), plan.board?.code ?? ''].join('\n');
        const review = moderator.checkOutput(text);
        if (!parsed.jsonOk || !review.ok) {
          failed++;
          console.warn(`✗ ${job.id} ${!parsed.jsonOk ? 'JSON 解析失败' : `审核未过：${review.ok ? '' : review.reason}`}`);
          continue;
        }
        clips.push({ id: job.id, topic: job.topic, plan });
        console.log(`✓ ${job.id} ${plan.board?.title ?? job.topic.slice(0, 20)}`);
      } catch (err) {
        failed++;
        console.warn(`✗ ${job.id} ${(err as Error).message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: args.concurrency }, worker));

  clips.sort((a, b) => a.id.localeCompare(b.id));
  const out: StandbyLibraryFile = { generatedAt: new Date().toISOString(), model, clips };
  writeFileSync(STANDBY_LIBRARY_FILE, `${JSON.stringify(out, null, 2)}\n`);
  const chars = clips.reduce((n, c) => n + Array.from(c.plan.speech).length, 0);
  console.log(`\n共 ${clips.length} 段（失败 ${failed}），本次 LLM 花费约 ¥${cost.toFixed(3)}`);
  console.log(`台词总字数 ${chars}：直播机首次把整轮播完时会合成一次 TTS，之后走缓存`);
  console.log(`已写入 ${STANDBY_LIBRARY_FILE}`);
  budget.close();
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
