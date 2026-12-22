# DeepSeek 大肥鱼 AI 自动直播

> 本项目为教学项目，提供完整文字教程 + 简历写法 + 面试题解 + 答疑服务，帮你提升项目能力，给简历增加亮点！
>
> ⭐️ 加入项目系列学习：[加入编程导航](https://www.codefather.cn/vip)

## 一、项目介绍

这是一套以 **DeepSeek 大模型接入 + 实时语音流式播报 + WebGL 2D 虚拟主播 + 24 小时自动直播调度** 为核心的 TypeScript 全栈项目教程，基于 pnpm monorepo + Fastify 5 + WebSocket + React 19 + 原生 WebGL + Web Audio API 开发。

整套系统经历过连续 12 天、累计超过 200 小时的 B 站真实直播实战检验。观众在直播间发送弹幕后，后端经过防刷限流、内容审核与优先级调度，通过 DeepSeek 流式输出结构化回复（动作 + 台词 + 黑板板书 + 直播间控制指令），「边想边说」按句并行合成语音并下发到 1920×1080 网页舞台，甚至能根据观众点单现场写一个小游戏并在安全沙箱里直接跑起来演示，由 OBS 浏览器源直接采集推流，真正实现全天候无人值守自动开播。

![](docs/images/live-board.webp)

### 为什么做这个项目？

1）**选题有意思、辨识度高**：AI 虚拟主播与 24 小时自动互动直播既有技术深度又直观好玩，不管是用来给开源项目或知识账号值守答疑，还是拿去求职面试展示，都能一眼抓住注意力。

2）**技术面够广够扎实**：从后端的 B 站二进制长连协议、流式 JSON 实时拆句、跨厂商模型容灾与内容审核，到前端的 WebGL 网格骨骼虚拟主播、Web Audio 原创音乐合成与三层浏览器安全沙箱，远不是增删改查或简单套壳能比的。

3）**全栈实战且上手轻巧**：一个项目同时练 TypeScript 后端、React 19 前端与 AI 实时应用工程。零数据库轻量落盘架构，本地无需安装 MySQL、PostgreSQL 或 Redis，配一个 DeepSeek API Key 就能把对话和语音全部跑起来。

### 8 大核心能力

1）**实时弹幕问答，边想边说写黑板**

观众发弹幕提问编程、AI 或求职问题，右侧弹幕区立即将正在回复的消息高亮置顶。系统无需等模型把整段内容生成完才开始合成语音，自定义流式 JSON 解析器在收到第一个分句时立即送入 TTS 流水线，大肥鱼举手开口讲解的同时左边黑板同步刷出要点和代码示例，首句开口延迟压至 2～3 秒。

![](docs/images/reply-stream-parser.webp)

2）**观众点单「现场写代码」+ 三层沙箱自检自动修复**

观众发送「帮我写个贪吃蛇」「做个粒子烟花」等弹幕，AI 会在黑板上实时滚动写出单文件可自动演示的 HTML 作品。通过服务端静态扫描禁用联网/存储/混淆 + 双层严格 CSP + 无 `allow-same-origin` 的 `iframe sandbox` 实现三层安全隔离；作品上屏 3.5 秒后注入只读探针自动检测报错与白屏，发现异常自动触发一次静默修复。

![](docs/images/live-code-snake.webp)

3）**DeepSeek 全家桶开箱跑通 + 磁盘缓存分句语音流水线**

默认对接 DeepSeek 对话模型与 DeepSeek 语音合成，只需一个 API Key 即可跑通完整链路；同时支持一键切换豆包语音 2.0、MiniMax，以及配置跨厂商备用模型实现故障 60 秒自动熔断切换。固定系统提示词保护 KV-Cache 前缀缓存，配合 SHA-256 本地磁盘音频缓存、前瞻并行合成与全局播放时钟，显著压低长期开播费用，并支持新观众进房句间插播与 `AbortSignal` 毫秒级打断。

![](docs/images/speech-pipeline.webp)

4）**24 小时无人轮播、趣味互动与整点节目单**

直播间超过 45 秒没人发弹幕时，系统自动轮播预置的 100 段 AI 与编程小课堂片单，配合磁盘缓存首轮后实现 0 LLM + 0 TTS 成本运行；一旦有真人发弹幕，立刻毫秒级打断切回问答。观众发「喂饭」「跳个舞」「摸摸头」「比心」直接触发零大模型成本的专属动作与台词；每个整点和半点自动播报预设节目单并提前预告。

![](docs/images/standby-and-interaction.webp)

5）**B 站直播开放平台原生对接与三道内容安全防线**

直接对接 B 站直播开放平台官方协议，原生实现 HMAC-SHA256 签名鉴权、16 字节大端序二进制帧与 Zlib / Brotli 递归解包，内置双层心跳、凌晨 4 点防停推重连与遗留场次清理。输入、昵称与分场景输出三道审核防线覆盖敏感词、Prompt 注入、标签逃逸、外链引流与手打假礼物识别，公网长期开播更安心。

![](docs/images/moderation-pipeline.webp)

6）**WebGL 2D 网格骨骼虚拟主播与实时口型同步**

无需购买商业 Live2D 模型或复杂 3D 绑骨。前端把 AI 生成的立绘细分到 16×24 WebGL 网格上，在着色器中实时驱动胸口呼吸、头颈延迟惯性、伪 2.5D 转头、发丝裙摆飘动与离屏透明通道自动测腿迈步；说话时通过 Web Audio `AnalyserNode` 实时采样音量驱动平滑口型，无 GPU 环境自动降级为 `<img>` 正常显示。

![](docs/images/webgl-stage-live.webp)

7）**纯代码无版权 Lo-Fi 背景音乐与语音闪避**

为避免直播播放外部音乐触发版权警告，前端直接用纯 Web Audio API 实时合成电钢琴和弦、贝斯、五声音阶旋律与轻鼓，不依赖任何外部音频文件。内置 0.4 秒硬件时钟前瞻排程与语音闪避（Ducking）曲线，大肥鱼开口说话时自动平滑压低背景音乐，说完再缓缓回升。

![](docs/images/lofi-ducking.webp)

8）**手机远程管理后台、数据分析与自动故障恢复**

内置 `/admin` 控制台（适配手机竖屏）提供「控制、可视化日志、数据分析、每日复盘、更新日志」五大面板，支持暂停/恢复 AI、Mock 弹幕注入、临时插话、近 7/14/30 天漏斗与花费图表、每日 23:30 AI 自动复盘、OBS WebSocket 一键推流控制，以及基于 `worker_threads` + `SharedArrayBuffer` 的独立线程卡死看门狗和群机器人告警。

![](docs/images/admin-panels.webp)

![](docs/images/admin-analytics.webp)

完成这套教程后，你不只能亲手搭出一套 24 小时可运行的 AI 虚拟主播系统，还能完整讲清每个关键设计背后的动机、取舍和线上踩坑，把流式解析、语音流水线、安全沙箱、WebGL 动画和生产运维思路迁移到更多 AI 实战项目中。

## 二、项目收获

本项目选题新颖、紧跟 AI 应用落地趋势，是一套覆盖后端实时通信、AI 流式交互、语音流水线、前端图形动画与安全沙箱的完整全栈应用。区别于增删改查的烂大街项目，这套教程基于 200+ 小时真实直播实战沉淀，重点把每个关键决策背后的原理、替代方案和真实踩坑讲清楚，给你的简历和求职大幅增加竞争力！

TypeScript 全栈 + DeepSeek 流式对话与语音 + B 站二进制长连协议 + WebGL 虚拟主播 + 浏览器三层安全沙箱 + OBS 自动推流与 Docker 部署，技术栈丰富扎实，玩透 AI 实时全栈项目开发~

![](docs/images/tech-stack.webp)

本项目给大家讲的是 **通用的 AI 实时应用工程方法和从 0 到上线的完整落地流程**，从这个项目中你可以学到：

- 如何用 pnpm workspace 搭建前后端共享类型的 TypeScript monorepo，并用 Zod 在启动期拦截错误配置？
- 如何设计单次结构化 JSON 人设协议与流式拆句器（`ReplyStreamParser`），实现「边想边说」把首句开口延迟压至 2～3 秒？
- 如何利用固定系统提示词与分批历史截断吃满 DeepSeek KV-Cache 前缀缓存，并做好超时、跨厂商熔断切换与每日预算硬上限？
- 如何用装饰器模式串联语音合成、SHA-256 磁盘缓存与上游监控，再通过并行流水线实现句间插播与毫秒级打断？
- 如何规避 Chromium 媒体实例上限导致的长时间直播静音故障，实现单 `<audio>` 复用与三级异常自愈？
- 如何原生对接 B 站直播开放平台二进制长连协议（Zlib / Brotli 解包），并构建多层内容审核、防刷与防 Prompt 注入防线？
- 如何设计单线程 AI 导演循环，统一编排实时问答、100 段零成本无人轮播、趣味互动、整点节目单与实景轮换？
- 如何用原生 WebGL 16×24 网格着色器驱动 2D 虚拟主播动作与口型，并用纯 Web Audio API 合成无版权 Lo-Fi 背景音乐？
- 如何结合服务端静态扫描、双层严格 CSP、无同源 `iframe sandbox` 与白屏自检探针，安全运行 AI 现场生成的代码并自动修复？
- 如何搭建零数据库按日分流日志、每日 AI 自动复盘、独立线程 `SharedArrayBuffer` 卡死看门狗，以及 OBS 推流、Docker 与 Tailscale 远程运维？

### 编程导航系列项目优势

此外，还能学会很多系统架构设计、方案取舍、线上问题排查的方法，提升独立解决复杂问题的能力。教程还附带了多平台弹幕接入、本地 RAG 知识库、实时连麦等项目扩展思路，有能力的同学可以进一步拉开和别人的区分度，无限进步！

满满的项目正反馈：

![编程导航 26 年报喜](https://pic.yupi.icu/1/%E7%BC%96%E7%A8%8B%E5%AF%BC%E8%88%AA%2026%20%E5%B9%B4%E6%8A%A5%E5%96%9C%E6%88%AA%E5%9B%BE.png)

除教程外，编程导航的项目还提供：

| 教程资料 | 求职助力 |
| --- | --- |
| 详细的文字教程 / 直播笔记 | ⭐️ 现成的简历写法，直接写满简历 |
| 完整的项目源码 | ⭐️ 项目相关面试题解和真实面经 |
| 1 对 1 答疑解惑 + 专属交流群 | ⭐️ 项目扩展思路，拉开区分度 |
| 前端 + 后端万用项目模板 | ⭐️ 从学项目到拿 Offer 一条龙 |

![](https://pic.yupi.icu/1/%E9%B1%BC%E7%9A%AE%E9%A1%B9%E7%9B%AE%E5%AE%9E%E6%88%98%E7%9A%84%E4%BC%98%E5%8A%BF%E5%A4%A7.jpeg)

## 三、更多介绍

该项目功能完整，涵盖舞台通信底座、DeepSeek 对话与流式解析、语音合成与缓存、B 站弹幕采集与审核、AI 导演轮播、WebGL 虚拟主播与音乐、现场写代码三层沙箱、后台管理与运维部署 8 大模块，覆盖了一套真实 AI 自动直播产品的核心业务场景。

![](docs/images/feature-modules.webp)

本项目采用 **pnpm workspace monorepo 全栈 TypeScript 架构**，仓库按职责拆分为 `shared`、`server`、`web` 三个包：开发时前后端分离热更新，上线时由 Fastify 后端单端口（`8787`）统一托管。所有运行日志、预算账本、TTS 音频缓存与每日复盘直接以轻量文件持久化在本地 `data/` 目录，无需额外部署数据库。

```text
deepseek-ai-live/
├── shared/          # 前后端共享的 WebSocket 协议、动作表、作品自检脚本与统计类型
├── server/          # Fastify 5 + WebSocket 后端服务（弹幕源、审核、调度、导演、LLM/TTS、OBS）
├── web/             # React 19 + Vite 8 前端（/ 为 1920×1080 直播舞台，/admin 为管理后台）
├── ops/             # 独立 Mac 直播机部署与 launchd / Tailscale 远程运维脚本
├── scripts/         # 离线日志报表统计、角色与背景素材生成脚本
├── docs/            # 保姆级本地运行指南、运维手册与公开更新日志
├── Dockerfile       # 多阶段单镜像生产部署（后端直接托管打包后的 web/dist）
└── docker-compose.yml
```

| 维度 | 核心技术栈 |
| --- | --- |
| 工程管理 | pnpm 10 workspace monorepo、全栈 TypeScript、Node.js 22 LTS |
| 服务端 | Fastify 5、`@fastify/websocket`、`@fastify/static`、Zod 4、Pino、tsx |
| 前端舞台 | React 19、Vite 8、原生 WebGL（16×24 网格骨骼）、Web Audio API（口型采样 + Lo-Fi 合成） |
| AI 与语音 | OpenAI SDK（兼容 DeepSeek / 智谱 / 百炼等）、DeepSeek TTS / 豆包语音 2.0 / MiniMax |
| 直播接入 | B 站直播开放平台二进制长连（Zlib / Brotli 解包）、OBS 浏览器源 + `obs-websocket` v5 |
| 存储与部署 | 零数据库轻量落盘（JSON / JSONL / 磁盘音频缓存）、Docker / Docker Compose、macOS `launchd` + Tailscale |

![](docs/images/system-architecture.webp)

项目的核心业务流程非常清晰，以一次实时弹幕问答的完整链路为例：观众发弹幕 → B 站开放平台二进制解包（或本地 Mock 源）→ 防刷限流、内容审核与优先级打分 → DeepSeek 流式推理并实时拆句 → 分句并行语音合成与本地磁盘缓存 → WebSocket 推给 1920×1080 网页舞台同步播报、驱动口型动作并写黑板 → OBS 采集推流到直播间。

![](docs/images/business-flow.webp)

## 四、快速运行

> 完整的保姆级安装、API Key 获取、OBS 接入与常见问题排查步骤请参考 **[保姆级本地运行指南](docs/LOCAL_SETUP.md)**。

### 前置条件

- Node.js >= 20（推荐 22 LTS）
- pnpm >= 10（执行 `corepack enable` 或 `npm install -g pnpm`）
- 一个 [DeepSeek API Key](https://platform.deepseek.com/)（✅ 必需，对话大模型与语音合成共用这一个 Key 即可）
- OBS Studio >= 28（🔧 可选，用于 1920×1080 直播画面采集与 WebSocket 推流控制）
- Docker & Docker Compose（🔧 可选，用于单容器一键部署）

Windows 用户建议全程在 **Git Bash** 中执行以下命令。

### 1. 克隆项目并安装依赖

```bash
git clone https://github.com/yuyuanweb/deepseek-ai-live.git
cd deepseek-ai-live
pnpm install
```

> 请使用 `pnpm install`（不要用 `npm install`），本项目采用 pnpm workspace 协议管理多包依赖。

### 2. 配置环境变量

```bash
cp .env.example .env
```

打开 `.env`，填入 `LLM_CHAT_API_KEY`（你的 DeepSeek API Key），其余保持默认即可（默认 `DANMAKU_SOURCE=mock`、`TTS_PROVIDER=deepseek`）。

> 第一次跑通只需要填 `LLM_CHAT_API_KEY` 这一个值；如果想先零费用看字幕和黑板效果，可将 `TTS_PROVIDER` 设为 `none`。

### 3. 启动本地开发模式

```bash
pnpm dev
```

启动成功后打开浏览器：

- 直播舞台画面：[http://localhost:5173/](http://localhost:5173/)（普通浏览器首次听声音需先点击页面任意位置解锁音频自动播放）
- 管理后台：[http://localhost:5173/admin](http://localhost:5173/admin)（使用 `.env` 中的 `ADMIN_TOKEN` 登录）

在管理后台「注入测试弹幕」中发送 `RAG 和微调有什么区别？`、`帮我写个贪吃蛇` 或 `喂饭`、`跳个舞`，切回舞台页即可体验边想边说写黑板、现场写代码沙箱运行以及趣味动作互动。

### 4. 按教程期数切换代码学习

本仓库 `main` 分支按教程进度整理好了 10 个独立可运行的递进提交，学到哪一期都可以直接切换对照学习：

| 对应期数 | 提交编号 | 核心内容 |
| --- | --- | --- |
| 第 2 期 | `841a447` | monorepo 骨架、Fastify 服务、WebSocket 舞台通信与 Mock 弹幕调试 |
| 第 3 期 | `5e1ac3d` | DeepSeek 网关、预算熔断、人设提示词与边想边说流式解析 |
| 第 4 期 | `cdaa319` | DeepSeek / 豆包 / MiniMax 语音合成、磁盘缓存与分句播报流水线 |
| 第 5 期 | `6b63adc` | B 站直播开放平台弹幕源、多层内容审核、防刷入站与优先级调度 |
| 第 6 期 | `1a20a5a` | AI 导演主循环、零成本无人轮播、整点节目单与实景轮换 |
| 第 7 期 | `fade0e3` | 1920×1080 直播网页舞台、WebGL 网格骨骼虚拟主播与 Web Audio Lo-Fi BGM |
| 第 8 期 | `5e0041e` | 观众点单现场写代码、三层沙箱隔离与前端运行自检自动修复 |
| 第 9 期 | `2ecb379` | 管理后台五大面板、数据分析归档、AI 每日复盘与独立线程卡死看门狗 |
| 第 10 期 | `2f4c366` | OBS WebSocket 推流控制、Docker 容器化与 Mac 直播机远程运维脚本 |
| 最新版本 | `main` | 完整项目代码、保姆级本地运行指南与公开更新日志 |

切换指定期数提交并运行：

```bash
git checkout <提交编号>
pnpm install
pnpm dev
```

回到最新完整代码：

```bash
git checkout main
```

### 5. 类型检查与生产单端口运行

```bash
pnpm typecheck     # 全仓库 TypeScript 类型检查
pnpm build         # 构建前端静态资源到 web/dist
pnpm start         # 生产单端口启动（http://127.0.0.1:8787/ 与 /admin）
```

### 6. 部署上线

项目提供了多阶段构建的 `Dockerfile` 与 `docker-compose.yml`，在任意安装了 Docker 的服务器上即可一键单端口部署（日志、音频缓存与每日复盘持久化在宿主机 `./data`）：

```bash
cp .env.example .env
# 生产环境必改：强随机 ADMIN_TOKEN、LLM_CHAT_API_KEY（接真实直播间将 DANMAKU_SOURCE 改为 bilibili）
docker compose up -d --build
```

部署完成后访问 `http://你的服务器IP:8787/`（舞台）与 `http://你的服务器IP:8787/admin`（后台）。如果需要用独立 Mac 直播机 24 小时挂机推流并配合 Tailscale 远程运维，请参考 **[直播机运维手册](docs/OPERATIONS.md)**。

### 7. 自定义二次开发

- **替换产品展示目录**：编辑 `server/src/knowledge/catalog.ts`，替换为你自己的项目、产品或个人主页。
- **修改主播人设与提示词**：编辑 `server/src/agent/persona.ts`。
- **更新无人轮播片单**：修改话题池后执行 `pnpm standby:gen`，批量生成并写入 `server/src/knowledge/standby-library.json`。
- **查看离线运营报表**：执行 `pnpm log:report` 或 `pnpm log:report --days 7`。

## 加入项目学习

编程导航已有 **近 30 套项目教程！** 每个项目的学习重点不同，从 0 到 1 带做，有大量完整的 **AI 应用开发 + AI 编程 + 全栈项目**，零基础也能学！

详细请见：[https://codefather.cn/course](https://codefather.cn/course)（在该页面右侧有教程推荐和学习建议）

![](https://pic.yupi.icu/1/%E9%A1%B9%E7%9B%AE%E6%95%99%E7%A8%8B.png)

欢迎加入 [编程导航](https://www.codefather.cn/vip)，加入后不仅可以全程跟学本项目，往期 **近 30 套原创项目教程** 也都可以无限回看。还能享受更多原创技术资料、学习和求职指导、上百场面试回放视频，开启你的编程起飞之旅~

🧧 助力新项目学习，给大家发放 **限时编程导航优惠券**，扫码即可领券加入。加入三天内不满意可全额退款，欢迎加入体验，名额有限，速来学习！

![](https://pic.yupi.icu/1/437345684-56411098-b60e-4267-8ba2-4ebc5d416afc.png)

1 天不到 1 块钱，绝对是对自己最值的投资！成为编程导航会员后，可以解锁近 30 套项目的教程和资料，PC 网站和 APP 都可以学习，如图：

![](https://pic.yupi.icu/1/image-20250120113756426-20250422160856746.png)
