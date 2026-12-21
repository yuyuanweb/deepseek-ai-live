import type { BoardImage, ResourceView } from '@bcdh/shared';

interface CatalogEntry extends ResourceView {
  /** 给模型看的：内容简介和什么时候推荐 */
  brief: string;
  /**
   * 大肥鱼口播推荐用的台词：像朋友顺口安利，不念网址全称、不喊口号。
   * 写死的台词能命中 TTS 磁盘缓存，反复播 0 费用。
   */
  pitch: string;
}

/**
 * 直播间产品展示目录。模型只能按 id 推荐，画面上的名称和链接都以这里为准。
 * 二次开发时可直接修改本数组，替换为自己的产品、开源项目或课程链接。
 */
const CATALOG: CatalogEntry[] = [
  {
    id: 'dogyupi',
    name: '鱼皮一条龙导航',
    tagline: '学编程 · 做项目 · 找工作 · 学 AI',
    link: 'dogyupi.com',
    brief:
      '鱼皮团队所有资源的总入口：100+ 编程学习路线、1 对 1 学习规划、20+ 保姆级项目教程、10+ AI 商业级项目、简历模板、1 万+ 面试题、模拟面试、AI 工具大全、交流群。观众不知道从哪开始、想要资源合集时推荐。',
    pitch: '不知道从哪开始的话，记一个地址就够了，dogyupi 点 com，学编程、做项目、找工作、学 AI 的资源鱼皮都整理在里面啦。',
  },
  {
    id: 'codefather',
    name: '编程导航',
    tagline: '近 30 套企业级项目 · 上百条学习路线',
    link: 'codefather.cn',
    brief:
      '一站式编程学习社区（网页、APP、小程序）：上百条学习路线（后端、AI 应用开发、前端等），近 30 套企业级全栈实战项目，每套有教程、直播笔记、源码、答疑群、简历写法和面试题解，还有几百场模拟面试视频、上千篇技术文章。问做什么项目写进简历、怎么系统学编程、找人交流时推荐。',
    pitch: '想做能写进简历的项目，可以去编程导航看看，近三十套企业级项目，从零带着做，源码和简历写法都给你准备好了。',
  },
  {
    id: 'mianshiya',
    name: '面试鸭',
    tagline: '1 万+ 面试真题 · 300+ 题库',
    link: 'mianshiya.com',
    brief:
      '面试刷题神器：300+ 题库、1 万多道真题，覆盖 Java、前端、AI、Python、C++、Go、运维、测试、系统设计、场景题、公司题库、HR 面，还有企业真实面经；网页、小程序、IDE 和 VSCode 插件都能刷。很多面试官用它选题，经常遇到原题。问面试、八股文、准备 AI 岗面试时推荐。',
    pitch: '准备面试的同学，我偷偷说一句，很多面试官就是在面试鸭上挑题的，一万多道真题，刷到原题的概率真的不低哦。',
  },
  {
    id: 'mianduoduo',
    name: '面多多 AI 模拟面试',
    tagline: '1v1 语音模拟面试 · 24 小时陪练',
    link: 'ai.mianshiya.com',
    brief:
      'AI 模拟面试官：按目标岗位和简历定制题目，1v1 语音答题、智能追问，从自我介绍到项目深挖完整复刻真实面试，结束后生成复盘报告，可上传简历押题。问怎么练面试、怕紧张、想模拟面试时推荐。',
    pitch: '面试一紧张就卡壳的话，可以先找面多多练练，AI 面试官会追着你问，练完还给复盘报告，比对着镜子背靠谱多了。',
  },
  {
    id: 'laoyujianli',
    name: '老鱼简历',
    tagline: '100+ 大厂简历模板 · AI 润色',
    link: 'laoyujianli.com',
    brief: '在线简历工具：100+ 大厂简历模板，实时编辑预览；写一段简介就能让 AI 生成完整简历并优化润色；支持中英文、导出 PDF、一键脱敏分享。问简历怎么写、简历模板时推荐。',
    pitch: '简历还在用 Word 调格式吗？老鱼简历有一百多套模板，还能让 AI 帮你润色，一分钟就能出一份像样的简历。',
  },
  {
    id: 'bootcamp',
    name: 'AI 大模型全栈开发训练营',
    tagline: '后端转 AI 求职护航 · 服务到拿 Offer',
    link: 'dogyupi.com',
    brief:
      '以拿 AI 方向 Offer 为目标的全程辅导：1v1 摸底定制学习计划（AI 概念速通 → 两个企业级 Java AI 项目实战 → AI 面试通关），1v1 简历包装、模拟面试和押题复盘，打卡督学，服务持续到拿 Offer。适合想做 AI 的在校生和工作五年内想从后端转 AI 的开发者。极度谨慎推荐：观众同时满足急着找工作、有一定基础、需要系统指导时才提；完全零基础、只是随口问问、没有求职意愿时绝不推荐。',
    pitch: '如果你有点基础、想转 AI 方向又急着找工作，鱼皮团队有个 AI 大模型全栈开发训练营，导师一对一帮你定计划、包装简历、模拟面试，一直陪到拿 Offer。',
  },
  {
    id: 'getoffer',
    name: '面试通关特训营',
    tagline: '30 天搞定八股文',
    link: 'mianshiya.com/getoffer',
    brief: '30 天专属学习路线 + 打卡系统，每日更新内容，用费曼学习法理解知识点，交流群每天打卡监督和导师答疑，送写简历指南和招聘表，有结营考试。问八股文背不下来、需要人督促刷题时推荐。',
    pitch: '八股文一个人背不下去的话，可以试试面试鸭的面试通关特训营，三十天每天打卡，有人监督有人答疑。',
  },
  {
    id: 'ai-nav',
    name: '鱼皮 AI 导航',
    tagline: '1000+ AI 工具 · MCP / Skills 大全 · 资讯',
    link: 'ai.codefather.cn',
    brief: '找 AI 学 AI 用 AI 的一站式平台（月访问 40 万+）：上千个 AI 工具按场景分类，MCP 大全和 Agent Skills 大全（带一键安装命令），文本和绘图提示词大全（含图转提示词工具），最新 AI 资讯、AI 干货知识库、OpenClaw 教程、AI 交流社区。问有什么 AI 工具、MCP、Skills、提示词、AI 新闻时推荐。',
    pitch: '想找好用的 AI 工具、MCP 或者 Skills，可以去鱼皮 AI 导航逛逛，一千多个工具分好类了，MCP 和 Skills 大全还带安装命令。',
  },
  {
    id: 'vibe-coding',
    name: 'AI 编程零基础教程',
    tagline: '免费开源 · GitHub Star 破万',
    link: 'ai.codefather.cn/vibe',
    brief:
      '鱼皮免费开源的 AI 编程（Vibe Coding）文字教程，GitHub Star 破万、上千张图、几十万字：10 分钟做出第一个作品，Cursor、Claude Code、Codex 等工具专题，项目实战，对话工程、上下文管理、幻觉处理技巧，还有出海产品复盘案例。问 AI 编程、Vibe Coding、零基础做产品时推荐。',
    pitch: '零基础也想用 AI 做个自己的产品？鱼皮 AI 导航里有一套免费的 AI 编程零基础教程，十分钟就能做出第一个作品。',
  },
  {
    id: 'ai-course',
    name: '小白都能学的 AI 编程实战',
    tagline: '零基础保姆级视频课 · 5 套项目',
    link: 'ai.codefather.cn',
    brief:
      '鱼皮面向零编程基础的保姆级 AI 编程视频课：先用零代码平台几分钟做出网站，再上手 Cursor、Codex、Claude Code；至少 5 套完整项目（AI 热点监控、AI 视频下载总结器、AI 文档翻译 SaaS 等）带到部署上线，讲需求拆解、Bug 排查和变现思路，送三本速查手册和答疑群。适合学生、产品、运营、设计、自媒体等非技术背景的人。零基础看不懂文字教程、想跟视频实操、想用 AI 做副业时推荐；只想免费学就推荐 vibe-coding。',
    pitch: '完全零基础、看文字教程容易卡壳的话，鱼皮有套《小白都能学的 AI 编程实战》视频课，从装环境到项目上线全程演示，跟着做就行。',
  },
  {
    id: 'ai-model-world',
    name: 'AI 大模型世界',
    tagline: '550+ 模型排名 · 价格 · 时间线 · 免费',
    link: 'bilibili.com/toy/ai-model-world',
    brief:
      '鱼皮做的免费免登录 AI 大模型全景网站（GitHub 开源）：收录 40 家厂商 550+ 模型，每 12 小时自动同步第三方公开评测，看今日最聪明、最会编程、性价比最高、最新发布，按厂商、开源闭源筛选，80+ 细分排行榜和发布时间线。问现在哪个模型最强、最划算、某个模型价格和跑分、模型更新跟不上时推荐。',
    pitch: '模型更新太快跟不上的话，去看看鱼皮做的 AI 大模型世界，几百个模型的排名、价格和时间线一眼看完，免费也不用登录。',
  },
  {
    id: 'vibefather',
    name: 'VibeFather',
    tagline: 'AI 网站模板库 · 多模型效果对比',
    link: 'vibefather.ai',
    brief:
      '鱼皮的出海产品，专为 Vibe Coding 打造的 AI 网站模板库：270+ 模板、500+ 可在线体验的网站案例，每个模板附完整提示词和设计文档，能用 Skill、MCP、CLI 接入 AI 编程工具；还有多模型同题并排对比页，直观看 Claude、GPT、Gemini、GLM、DeepSeek 等做前端的差距。Demo 和免费模板可免费用，Pro 模板需会员。问 AI 做的网站太丑、千篇一律、太费 tokens，想比较模型前端能力，或问 AI 产品出海案例时推荐。',
    pitch: '用 AI 做的网站总是千篇一律的话，可以去 VibeFather 挑个现成模板，把设计文档丢给 AI 照着改，好看还省 tokens。',
  },
  {
    id: 'memecub',
    name: 'memecub',
    tagline: '表情包搜索引擎 · AI 自动配图',
    link: 'memecub.com',
    brief:
      '鱼皮的首个出海产品：中英文表情包搜索引擎，按情绪和角色搜图、一键复制 Markdown，网页搜图下载永久免费；AI 读完文章能自动配表情包；提供 Skill、MCP、CLI 和 API，让 Claude Code、Cursor 等 AI 工具自己找图配图，每月免费 1000 额度。问写文章配图、找表情包、给 AI Agent 加能力的例子、小工具出海案例时推荐。',
    pitch: '写文章想配表情包的话，试试鱼皮做的 memecub，按情绪就能搜图，还能让 AI 读完文章自动帮你配好。',
  },
  {
    id: 'ai-guide',
    name: '鱼皮的免费 AI 知识库',
    tagline: '最新 AI 教程和大模型动态',
    link: 'github.com/liyupi/ai-guide',
    brief: 'GitHub 开源的 AI 资源大全：AI 知识百科（Agent、RAG、MCP、Skills）、Prompt 大全、各种 AI 工具用法、Spring AI 和 LangChain 教程、AI 产品变现。问 AI 概念、想系统入门 AI 时推荐。',
    pitch: '想系统地补一补 AI 知识，GitHub 上搜鱼皮的免费 AI 知识库，开源免费，从概念到工具用法都有。',
  },
  {
    id: 'algo',
    name: '算法导航',
    tagline: '免费动画学算法',
    link: 'algo.codefather.cn',
    brief: '完全免费的交互式算法学习网站：每个算法有动画演示、步骤说明和代码高亮，可自定义输入数据可视化调试，有学习路线和多语言实现，附小测验和 LeetCode 关联题。问算法、数据结构、刷 LeetCode 时推荐。',
    pitch: '算法看不懂的话，用算法导航看动画，一步一步演示给你看，而且完全免费，比干看代码好懂太多了。',
  },
  {
    id: 'codecopy',
    name: '代码小抄',
    tagline: '高效的代码分享工具',
    link: 'codecopy.cn',
    brief: '鱼皮做的代码分享工具，快速分享代码片段。问怎么分享代码给别人看时推荐。',
    pitch: '要把代码发给别人看，可以用鱼皮做的代码小抄，贴进去就能分享，格式也不会乱。',
  },
];

const BY_ID = new Map(CATALOG.map((entry) => [entry.id, entry]));

function toView({ brief: _brief, pitch: _pitch, ...view }: CatalogEntry): ResourceView {
  return view;
}

export function resolveResources(ids: readonly string[], limit = 2): ResourceView[] {
  const picked = [...new Set(ids)].map((id) => BY_ID.get(id)).filter((e): e is CatalogEntry => e !== undefined);
  return picked.slice(0, limit).map(toView);
}

export function catalogIds(): string[] {
  return CATALOG.map((e) => e.id);
}

export function isCatalogId(id: string): boolean {
  return BY_ID.has(id);
}

/** 画面推荐区的轮播顺序 */
export function showcaseResources(): ResourceView[] {
  return resolveResources(
    ['dogyupi', 'codefather', 'mianshiya', 'ai-nav', 'mianduoduo', 'laoyujianli', 'vibe-coding', 'ai-model-world', 'vibefather', 'algo', 'bootcamp', 'codecopy'],
    20,
  );
}

/** 口播推荐：按轮播顺序取下一个产品的台词 */
export function pitchOf(id: string): string | null {
  return BY_ID.get(id)?.pitch ?? null;
}

/** 系统提示词里的产品目录，保持稳定以命中前缀缓存 */
export function describeCatalog(): string {
  return CATALOG.map((e) => `- ${e.id}：${e.name}（${e.link}）。${e.brief}`).join('\n');
}

/**
 * 黑板上能贴的图片。图片文件放在 web/public/board/ 下，没放的话画面上只显示说明文字。
 * 群二维码会过期，换图片文件即可，不用改代码。
 */
const BOARD_IMAGES: BoardImage[] = [
  { id: 'codefather-ai', src: '/board/codefather-ai.jpg', caption: '编程导航：会员畅学 10+ 套 Agent 全栈项目', wide: true },
  { id: 'join-group', src: '/board/join-group.jpg', caption: '扫码加小助手，拉你进 编程 / 求职 / AI 交流群' },
];

/** 口播这个产品时顺手在黑板上贴的券，和贴出来时说的固定句（能命中 TTS 缓存） */
const PITCH_COUPONS: Record<string, { imageId: string; line: string }> = {
  codefather: { imageId: 'codefather-coupon', line: '想开会员的话，扫黑板上这张券，能立减三十六块。' },
};

/** 直播间购物车里的商品，和口播完产品接着说的固定句。网页端不能购物，要说明用 APP；不报价格。换商品时改这里 */
const CART_LINES: Record<string, string> = {
  codefather: '想开会员的话，用 B 站 APP 点开直播间的购物车就能看到。',
  mianshiya: '想要的话，用 B 站 APP 点开直播间的购物车就能看到。',
};

export function cartLineOf(resourceId: string): string {
  return CART_LINES[resourceId] ?? '';
}

export function cartProductNames(): string[] {
  return Object.keys(CART_LINES).map((id) => BY_ID.get(id)?.name ?? id);
}

const IMAGE_BY_ID = new Map(BOARD_IMAGES.map((img) => [img.id, img]));

export function resolveBoardImage(id: string | null | undefined): BoardImage | undefined {
  return id ? IMAGE_BY_ID.get(id) : undefined;
}

export function pitchCouponOf(resourceId: string): { image: BoardImage; line: string } | null {
  const coupon = PITCH_COUPONS[resourceId];
  const image = resolveBoardImage(coupon?.imageId);
  return coupon && image ? { image, line: coupon.line } : null;
}

export function describeBoardImages(): string {
  // 产品宣传图只在口播时贴，不给模型选，免得答技术问题时乱贴广告
  return BOARD_IMAGES.filter((img) => !PRODUCT_ONLY_IMAGES.has(img.id))
    .map((img) => `- ${img.id}：${img.caption}`)
    .join('\n');
}

const PRODUCT_ONLY_IMAGES = new Set(['codefather-ai']);

/**
 * 口播产品时贴在黑板上的卡片：三条卖点 + 网址（+ 宣传图）。
 * 12-08 观众反馈：介绍产品时没说网址、也没配图，光听一句不知道去哪找。
 * say：口播最后念网址的固定句（TTS 能命中缓存）；网址太长念不清的就说「写在黑板上了」。
 * 卖点都取自上面的 brief，改产品信息时一起改。
 */
const PRODUCT_CARDS: Record<string, { points: string[]; say: string; imageId?: string }> = {
  dogyupi: {
    points: ['100+ 编程学习路线、1 对 1 学习规划', '20+ 保姆级项目教程、10+ AI 商业项目', '简历模板、1 万+ 面试题、AI 工具大全'],
    say: '网址是 dogyupi 点 com，写在黑板上了。',
  },
  codefather: {
    points: ['上百条学习路线：后端、AI 应用开发、前端', '近 30 套企业级全栈项目，教程、源码、答疑', '简历写法、面试题解、模拟面试视频'],
    say: '网址是 codefather 点 cn，写在黑板上了。',
    imageId: 'codefather-ai',
  },
  mianshiya: {
    points: ['300+ 题库、1 万多道面试真题', 'Java、前端、AI、Go、系统设计、HR 面', '网页、小程序、IDE 插件都能刷'],
    say: '网址是 mianshiya 点 com，写在黑板上了。',
  },
  mianduoduo: {
    points: ['按目标岗位和简历定制题目', '1v1 语音答题，AI 面试官会追问', '结束生成复盘报告，还能上传简历押题'],
    say: '网址写在黑板上了，ai 点 mianshiya 点 com。',
  },
  laoyujianli: {
    points: ['100+ 大厂简历模板，实时预览', '写段简介，AI 生成并润色整份简历', '中英文、导出 PDF、一键脱敏分享'],
    say: '网址是 laoyujianli 点 com，写在黑板上了。',
  },
  bootcamp: {
    points: ['1v1 摸底，定制 AI 学习计划', '两个企业级 Java AI 项目实战', '简历包装、模拟面试，服务到拿 Offer'],
    say: '入口在 dogyupi 点 com，写在黑板上了。',
  },
  'ai-nav': {
    points: ['上千个 AI 工具按场景分类', 'MCP 大全、Skills 大全，带安装命令', '提示词大全、最新 AI 资讯'],
    say: '网址是 ai 点 codefather 点 cn，写在黑板上了。',
  },
  'vibe-coding': {
    points: ['免费开源，GitHub Star 破万', '10 分钟做出第一个 AI 作品', 'Cursor、Claude Code、Codex 专题教程'],
    say: '网址写在黑板上了，在鱼皮 AI 导航里就能找到。',
  },
  'ai-model-world': {
    points: ['40 家厂商、550+ 大模型的排名和价格', '每 12 小时同步公开评测', '完全免费，不用登录'],
    say: '网址写在黑板上了，B 站就能直接打开。',
  },
  vibefather: {
    points: ['270+ AI 网站模板、500+ 在线案例', '每个模板附提示词和设计文档', '多模型同题对比，看谁做前端最好'],
    say: '网址是 vibefather 点 ai，写在黑板上了。',
  },
  algo: {
    points: ['每个算法都有动画演示和步骤说明', '自定义输入数据，可视化调试', '完全免费，附 LeetCode 关联题'],
    say: '网址是 algo 点 codefather 点 cn，写在黑板上了。',
  },
  getoffer: {
    points: ['30 天专属学习路线 + 每日打卡', '费曼学习法理解八股知识点', '导师答疑、群里监督，结营有考试'],
    say: '网址写在黑板上了，在面试鸭里就能找到。',
  },
  'ai-course': {
    points: ['零基础保姆级 AI 编程视频课', 'Cursor、Codex、Claude Code 上手', '5 套完整项目，带到部署上线'],
    say: '网址是 ai 点 codefather 点 cn，写在黑板上了。',
  },
  memecub: {
    points: ['中英文表情包搜索，按情绪和角色找图', 'AI 读完文章自动配表情包', '网页搜图下载永久免费'],
    say: '网址是 memecub 点 com，写在黑板上了。',
  },
  codecopy: {
    points: ['代码片段贴进去就能分享', '格式不乱，对方打开就能看'],
    say: '网址是 codecopy 点 cn，写在黑板上了。',
  },
  'ai-guide': {
    points: ['AI 知识百科：Agent、RAG、MCP、Skills', 'Prompt 大全、各种 AI 工具用法', 'Spring AI、LangChain 教程，开源免费'],
    say: '地址写在黑板上了，GitHub 上就能搜到。',
  },
};

export interface ProductCard {
  title: string;
  tagline: string;
  points: string[];
  link: { name: string; url: string };
  image: BoardImage;
  say: string;
}

/**
 * 产品 logo，和舞台底栏用的是同一套（web/src/stage/live/icons.ts）。
 * 介绍产品时黑板上必须有图（12-08 反馈）；没有宣传图的产品先贴 logo，有了宣传图在 PRODUCT_CARDS 里填 imageId。
 */
const CODEFATHER_LOGO = '/icons/codefather.png';
const PRODUCT_LOGOS: Record<string, string> = {
  dogyupi: CODEFATHER_LOGO,
  codefather: CODEFATHER_LOGO,
  bootcamp: CODEFATHER_LOGO,
  algo: CODEFATHER_LOGO,
  codecopy: '/icons/codecopy.ico',
  laoyujianli: '/icons/laoyujianli.png',
  mianshiya: '/icons/mianshiya.jpg',
  mianduoduo: '/icons/mianduoduo.png',
  getoffer: '/icons/mianshiya.jpg',
  'ai-nav': CODEFATHER_LOGO,
  'vibe-coding': CODEFATHER_LOGO,
  'ai-course': CODEFATHER_LOGO,
  'ai-model-world': '/icons/ai-learn.svg',
  vibefather: '/icons/vibefather.svg',
  memecub: '/icons/memecub.svg',
  'ai-guide': '/icons/github.svg',
};

/**
 * 产品网站的真实截图（12-08 反馈：只贴 logo 不够，要让观众看到产品长什么样）。
 * 在 web/public/board/products/ 下，1200 宽，用无痕浏览器打开首页截的（登录弹窗已去掉）。
 * 同一个网址的产品共用一张：训练营 → 学编程主页，AI 编程课 → AI 导航。
 */
const PRODUCT_SHOTS: Record<string, string> = {
  dogyupi: 'dogyupi',
  bootcamp: 'dogyupi',
  codefather: 'codefather',
  mianshiya: 'mianshiya',
  mianduoduo: 'mianduoduo',
  laoyujianli: 'laoyujianli',
  getoffer: 'getoffer',
  'ai-nav': 'ai-nav',
  'ai-course': 'ai-nav',
  'vibe-coding': 'vibe-coding',
  'ai-model-world': 'ai-model-world',
  vibefather: 'vibefather',
  memecub: 'memecub',
  'ai-guide': 'ai-guide',
  algo: 'algo',
  codecopy: 'codecopy',
};

/** 介绍这个产品时黑板上贴的图：宣传图 > 网站截图 > logo */
export function productImageOf(id: string): BoardImage | undefined {
  const entry = BY_ID.get(id);
  if (!entry) return undefined;
  const promo = resolveBoardImage(PRODUCT_CARDS[id]?.imageId);
  if (promo) return promo;
  const shot = PRODUCT_SHOTS[id];
  if (shot) return { id: `shot-${id}`, src: `/board/products/${shot}.jpg`, caption: entry.name, wide: true, shot: true };
  return { id: `logo-${id}`, src: PRODUCT_LOGOS[id] ?? CODEFATHER_LOGO, caption: entry.name };
}

export function productCardOf(id: string): ProductCard | null {
  const entry = BY_ID.get(id);
  const card = PRODUCT_CARDS[id];
  if (!entry || !card) return null;
  return {
    // 标题只写名字：带上标语会折成两行，挤掉卖点
    title: entry.name,
    tagline: entry.tagline,
    points: card.points,
    link: { name: entry.name, url: entry.link },
    image: productImageOf(id)!,
    say: card.say,
  };
}

/** 回复里推荐了产品，就把网址写在黑板最下面 */
export function productLinkOf(id: string): { name: string; url: string } | null {
  const entry = BY_ID.get(id);
  return entry ? { name: entry.name, url: entry.link } : null;
}
