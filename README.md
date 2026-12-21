# DeepSeek 大肥鱼 AI 自动直播

> 本项目为编程导航开源实战教学项目，基于 DeepSeek 全家桶 + TypeScript 全栈打造 24 小时可无人值守运行的 AI 虚拟主播自动直播系统。
>
> ⭐️ 加入项目系列学习：[加入编程导航](https://www.codefather.cn/vip)

## 一、项目介绍

这是一套以 **DeepSeek 大模型对接、实时语音流式播报、WebGL 2D 虚拟主播与全链路自动直播调度** 为核心的 TypeScript 全栈项目（pnpm monorepo：Fastify + WebSocket + React 19 + WebGL + Web Audio）。

整套系统经历过连续 12 天、累计超过 200 小时的 B 站真实直播实战检验。观众在直播间发送弹幕后，后端经过防刷限流、内容审核与优先级调度，通过 DeepSeek 流式输出结构化回复（动作 + 台词 + 黑板板书 + 直播间控制指令），「边想边说」按句并行合成语音并下发到 1920×1080 网页舞台，由 OBS 浏览器源直接采集推流。

### 8 大核心能力

1. **DeepSeek 全家桶开箱跑通**
   默认对接 DeepSeek 对话模型与 DeepSeek 语音合成，只需配置一个 DeepSeek API Key 即可完整体验文字回答、黑板讲课与语音播报；同时支持一键切换豆包语音 2.0、MiniMax，以及配置跨厂商备用模型实现故障 60 秒自动熔断切换。

2. **边想边说：流式 JSON 拆句 + 分句并行 TTS 流水线**
   不用等大模型输出完所有文字才开始合成语音。自定义流式 JSON 解析器在收到第一个分句时立即送入语音合成，后端维护全局播放时钟按序派发，将首句开口延迟压至 2～3 秒级别。

3. **WebGL 2D 网格骨骼虚拟主播与实时口型同步**
   把单张 2D 立绘细分为 16×24 WebGL 网格，在 GPU 中实现胸口呼吸、头颈延迟惯性、伪 2.5D 转头、头发裙摆物理飘动与透明通道测距迈步；前端通过 Web Audio API `AnalyserNode` 实时采样音频音量驱动平滑口型，并在 WebGL 不可用时自动降级到 `<img>`。

4. **观众点单「现场写代码」+ 三层沙箱 + 白屏自检自动修复**
   观众发送「写个贪吃蛇」「做个粒子烟花」等弹幕，AI 在黑板上实时流式打字生成单文件可自动演示的 HTML 作品。通过静态正则禁用联网/存储/混淆 + 双层 CSP + 无 `allow-same-origin` 的 iframe 沙箱实现三层隔离；上屏 3.5 秒后注入脚本自动检测运行报错与白屏，出错时自动触发一次静默修复。

5. **低成本 24 小时无人轮播与整点节目单**
   无人发弹幕时自动切换至预生成的 100 段编程与 AI 小课堂片单，配合本地 SHA-256 磁盘音频缓存，首轮合成后 0 LLM 费用 + 0 TTS 费用持续播报；新观众进房支持句间插播欢迎语，真人发弹幕毫秒级打断。每个整点与半点自动播报「产品时间」并提前 10 分钟口头预告。

6. **B 站直播开放平台原生对接与多层内容安全**
   原生实现 B 站开放平台 HMAC-SHA256 签名、16 字节大端序二进制长连协议与 Zlib/Brotli 递归解包，内置 20 秒心跳、凌晨 4 点防停推重连与遗留场次清理。输入输出双向审核覆盖敏感词、Prompt 注入、标签逃逸、外链引流与假礼物识别。

7. **无版权原创 Lo-Fi 背景音乐**
   在浏览器端用纯 Web Audio API 实时合成电钢琴、贝斯、稀疏旋律与轻鼓，不依赖任何音频文件、无版权风险，大肥鱼开口说话时自动平滑压低音量（Ducking）。

8. **生产级管理后台、AI 每日复盘与稳定性看门狗**
   内置 `/admin` 控制台支持暂停/恢复、Mock 弹幕注入、实时事件流日志、近 7/14/30 天漏斗与成本分析、每日 23:30 AI 自动复盘、OBS WebSocket 一键推流控制，以及基于 `SharedArrayBuffer` 与 `worker_threads` 的独立线程卡死看门狗。

## 二、整体架构与技术选型

项目采用 **pnpm workspace monorepo**，由三个包组成：

```text
deepseek-ai-live/
├── shared/          # 前后端共享的 WebSocket 协议、动作表、作品自检脚本与统计类型
├── server/          # Fastify 5 + WebSocket 后端服务（弹幕源、审核、调度、导演、LLM/TTS、OBS）
├── web/             # React 19 + Vite 8 前端（/ 为 1920×1080 直播舞台，/admin 为管理后台）
├── ops/             # 独立 Mac 直播机部署与 launchd/Tailscale 远程运维脚本
├── scripts/         # 离线日志报表统计、角色与背景素材生成脚本
├── Dockerfile       # 单镜像生产部署（后端直接托管打包后的 web/dist）
└── docker-compose.yml
```

| 维度 | 核心技术栈 |
| --- | --- |
| 工程管理 | pnpm workspace monorepo、全栈 TypeScript、Node.js 22+ |
| 服务端 | Fastify 5、@fastify/websocket、@fastify/static、Zod 4、Pino、tsx |
| 前端舞台 | React 19、Vite 8、原生 WebGL（16×24 网格骨骼）、Web Audio API（口型 FFT + Lo-Fi 合成） |
| AI 与语音 | OpenAI SDK（兼容 DeepSeek / 智谱 / 百炼等）、DeepSeek TTS / 豆包语音 2.0 / MiniMax |
| 直播接入 | B 站直播开放平台长连（Zlib/Brotli 解包）、OBS 浏览器源 + obs-websocket v5 |
| 存储与部署 | 零数据库轻量落盘（JSON / JSONL / 音频磁盘缓存）、Docker / Docker Compose、macOS launchd + Tailscale |

## 三、快速运行

> 完整的保姆级安装、API Key 获取、OBS 接入与排查步骤请阅读 **[本地运行指南](docs/LOCAL_SETUP.md)**。

### 前置条件

- Node.js >= 20（推荐 22 LTS）
- pnpm >= 10（执行 `corepack enable` 或 `npm install -g pnpm`）
- 一个 [DeepSeek API Key](https://platform.deepseek.com/)（对话与语音合成共用这一个 Key 即可）

Windows 用户建议在 Git Bash 中执行以下命令。

### 1. 克隆并安装依赖

```bash
git clone <你的仓库地址>
cd deepseek-ai-live
pnpm install
```

### 2. 配置环境变量

```bash
cp .env.example .env
```

打开 `.env`，填入 `LLM_CHAT_API_KEY`（你的 DeepSeek API Key），其余保持默认（`DANMAKU_SOURCE=mock`、`TTS_PROVIDER=deepseek`）。

### 3. 启动本地开发模式

```bash
pnpm dev
```

启动成功后打开浏览器：

- 直播舞台画面：[http://localhost:5173/](http://localhost:5173/)（首次在普通浏览器听声音需点击页面任意位置解锁音频自动播放）
- 管理后台：[http://localhost:5173/admin](http://localhost:5173/admin)（使用 `.env` 里的 `ADMIN_TOKEN` 登录）

在管理后台「注入测试弹幕」输入框发送 `RAG 和微调有什么区别？` 或 `写个贪吃蛇`，切回舞台即可看到大肥鱼边想边说、写黑板并现场生成可运行的沙箱小游戏。

### 4. 按教程期数切换代码学习

本仓库 `main` 分支按教程期数整理了递进提交，执行 `git log --oneline` 可查看每期对应的提交记录。切换到某一期提交后，按顺序重新安装依赖并启动即可：

```bash
git checkout <提交编号>
pnpm install
pnpm dev
```

回到最新完整代码：

```bash
git checkout main
```

### 5. Docker 一键部署

```bash
cp .env.example .env
# 编辑 .env：填写强随机 ADMIN_TOKEN 与 LLM_CHAT_API_KEY
docker compose up -d --build
```

部署完成后访问 `http://你的服务器IP:8787/`（舞台）与 `http://你的服务器IP:8787/admin`（后台）。独立 Mac 直播机部署与远程运维请参考 [docs/OPERATIONS.md](docs/OPERATIONS.md)。

## 四、自定义二次开发

- **替换产品展示目录**：编辑 `server/src/knowledge/catalog.ts`，替换为你自己的项目、产品或个人主页。
- **修改主播人设与提示词**：编辑 `server/src/agent/persona.ts`。
- **更新无人轮播片单**：修改话题池后执行 `pnpm standby:gen`，自动批量生成并写入 `server/src/knowledge/standby-library.json`。
- **查看离线运营报表**：执行 `pnpm log:report` 或 `pnpm log:report --days 7`。
