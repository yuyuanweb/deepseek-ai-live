# 保姆级本地运行指南

本文档带你从零在本地完整跑通「DeepSeek 大肥鱼 AI 自动直播」，并介绍如何接入 OBS 预览推流与 Docker 部署。Windows 用户建议全程使用 **Git Bash** 执行命令。

## 一、前置要求

| 工具 / 账号 | 版本要求 | 检查命令 | 安装 / 获取方式 |
| --- | --- | --- | --- |
| Node.js | >= 20（推荐 22 LTS） | `node -v` | [nodejs.org](https://nodejs.org/) 下载安装包，或使用 nvm |
| pnpm | >= 10 | `pnpm -v` | 执行 `corepack enable` 或 `npm install -g pnpm` |
| Git | 任意版本 | `git --version` | [git-scm.com](https://git-scm.com/) |
| DeepSeek API Key | 必需（✅） | — | [platform.deepseek.com](https://platform.deepseek.com/) 注册并创建 |
| OBS Studio | 推流时可选（🔧） | — | [obsproject.com](https://obsproject.com/)（建议 28 及以上，内置 WebSocket） |
| Docker | 容器部署可选（🔧） | `docker -v` | [docker.com](https://www.docker.com/) |

> 本项目采用零数据库轻量落盘架构（JSON / JSONL / 磁盘缓存），**不需要安装 MySQL、PostgreSQL 或 Redis**，装好 Node.js 和 pnpm 就能直接跑。

## 二、获取 API Key

### 1. DeepSeek API Key（✅ 必需）

本项目默认使用 DeepSeek 全家桶，**对话大模型与语音合成（TTS）共用同一个 DeepSeek API Key**，只需申请一个即可跑通全部核心流程：

1. 打开 [DeepSeek 开放平台](https://platform.deepseek.com/) 注册并登录账号。
2. 充值少量余额（实测本地开发调试一天花费通常不到 1 元）。
3. 进入左侧「API keys」菜单，点击「创建 API key」，复制生成的 `sk-...` 字符串妥善保存。

### 2. 可选扩展 Key（🔧 按需配置）

| 服务 | 用途 | 获取地址 |
| --- | --- | --- |
| 豆包语音合成 2.0 | 高并发直播推荐，汉字按 1 字符计费且支持 MP3 省带宽与调语速 | [火山引擎语音技术](https://www.volcengine.com/docs/6561/1598757) |
| 智谱 GLM / 阿里云百炼 / Kimi | 作为 `LLM_FALLBACK_*` 跨厂商备用模型，主模型故障时自动接管 | 对应厂商开放平台 |
| B 站直播开放平台 | 连接真实 B 站直播间接收弹幕、进房、点赞、礼物与醒目留言 | [open-live.bilibili.com](https://open-live.bilibili.com/) |
| 飞书 / 企业微信机器人 Webhook | 接收异常告警、预算提醒与每日 23:30 AI 自动复盘推送 | 群设置 → 群机器人 → 自定义机器人 |

## 三、克隆项目与安装依赖

```bash
git clone https://github.com/yuyuanweb/deepseek-ai-live.git
cd deepseek-ai-live
pnpm install
```

如果国内网络拉取 npm 包较慢，可以先临时切换镜像源再安装：

```bash
pnpm config set registry https://registry.npmmirror.com
pnpm install
```

> 请勿使用 `npm install`，因为本项目采用 pnpm workspace 的 `workspace:*` 协议，npm 无法识别该协议会直接报错。

## 四、配置环境变量

复制模板生成 `.env` 文件：

```bash
cp .env.example .env
```

打开 `.env` 文件，本地快速体验只需确认以下核心配置：

| 变量名 | 是否必填 | 默认值 / 推荐值 | 说明 |
| --- | --- | --- | --- |
| `HOST` | 选填 | `127.0.0.1` | 服务端监听地址；局域网/服务器部署改为 `0.0.0.0` |
| `PORT` | 选填 | `8787` | 后端 HTTP 与 WebSocket 端口 |
| `ADMIN_TOKEN` | **必填** | `至少 16 位随机字符串` | `/admin` 管理后台登录口令，上线前务必改成强随机串 |
| `DANMAKU_SOURCE` | **必填** | `mock` | 本地调试务必用 `mock`，切勿连真实直播间；正式开播改 `bilibili` |
| `LLM_CHAT_BASE_URL` | **必填** | `https://api.deepseek.com` | OpenAI 兼容接口地址 |
| `LLM_CHAT_API_KEY` | **必填** | `sk-你的Key` | DeepSeek API Key |
| `LLM_CHAT_MODEL` | **必填** | `deepseek-chat` | 推荐 `deepseek-chat` 或 `deepseek-flash` |
| `TTS_PROVIDER` | 选填 | `deepseek` | `deepseek` 自动复用 `LLM_CHAT_API_KEY`；只想先看字幕可填 `none` |
| `BUDGET_DAILY_CNY` | 选填 | `100` | 每日花费硬上限（人民币元），超限自动熔断防烧钱 |
| `CODE_MODE` | 选填 | `true` | 开启观众点单「现场写代码」沙箱模式 |

> 只想零成本先体验界面和字幕效果时，可以把 `TTS_PROVIDER` 设为 `none`，这样不会触发语音合成计费。

## 五、启动项目

在项目根目录执行一条命令同时启动后端服务与前端 Vite 开发服务器：

```bash
pnpm dev
```

看到类似下面的日志，说明前后端均已启动成功：

```text
server dev: INFO: 敏感词库已加载 {"words":66}
server dev: INFO: 大肥鱼直播间已启动：画面 http://localhost:5173/  管理后台 /admin（dev 模式，前端由 vite 提供）
web dev:    VITE v8.x.x  ready in 300 ms
web dev:    ➜  Local:   http://localhost:5173/
```

运行类型检查和前端生产构建验证：

```bash
pnpm typecheck
pnpm build
```

生产模式单进程启动（后端直接托管 `web/dist`，只需要一个端口 `8787`）：

```bash
pnpm build
pnpm start
```

## 六、快速体验完整互动流程

1. 打开直播舞台页面：[http://localhost:5173/](http://localhost:5173/)
   - **重要**：普通浏览器默认禁止网页自动播放音频，请**先用鼠标点击一下页面任意位置**解锁声音，之后就能听到原创 Lo-Fi 背景音乐与大肥鱼语音。
2. 新开一个标签页打开管理后台：[http://localhost:5173/admin](http://localhost:5173/admin)
   - 输入 `.env` 里的 `ADMIN_TOKEN` 登录。
3. 在管理后台「注入测试弹幕」中依次尝试以下玩法，然后切回舞台页观察效果：
   - **技术问答 + 写黑板**：发送 `RAG 和微调有什么区别？`，观察右侧弹幕高亮「▶ 回复中」、大肥鱼边想边说并在黑板上写出结构化要点。
   - **现场写代码 + 沙箱运行**：发送 `帮我写个贪吃蛇`，观察黑板进入实时打字状态，写完后自动在沙箱里跑起来并口播演示解说。
   - **零成本即时互动**：发送 `喂饭`、`跳个舞`、`摸摸头`，不调用大模型直接触发专属动作与音效。
   - **场控指令**：发送 `换背景`、`擦黑板`、`我要加群`，观察舞台背景切换、黑板清空或贴出二维码卡片。
   - **无人轮播体验**：开启后台「闲聊」开关并等待几秒不发弹幕，大肥鱼会自动开始循环讲 100 段 AI 小课堂，此时再发一条弹幕会立刻打断轮播回应你。
4. 体验完后切到管理后台的「可视化日志」与「数据分析」标签页，查看完整漏斗、延迟与 Token/TTS 费用拆解。

## 七、本地接入 OBS 预览与推流

1. 先执行 `pnpm build && pnpm start` 以生产单端口模式启动服务（监听 `http://127.0.0.1:8787/`）。
2. 打开 OBS Studio，在「来源」面板点击 `+` → 选择「浏览器（Browser）」：
   - URL 填 `http://127.0.0.1:8787/`
   - 宽度填 `1920`，高度填 `1080`
   - 勾选「通过 OBS 控制音频」（便于在 OBS 混音器里单独调节直播间音量）
   - 取消勾选「不可见时关闭源」，避免切场景后重连
3. 如需在 `/admin` 管理后台一键控制 OBS 开始/停止推流：
   - 在 OBS 顶部菜单打开「工具 → WebSocket 服务器设置」
   - 勾选「开启 WebSocket 服务器」，保持端口 `4455`，开启身份验证并复制密码
   - 将密码填入 `.env` 的 `OBS_WS_PASSWORD` 并重启服务

## 八、Docker 一键部署

确保已安装 Docker 与 Docker Compose，在项目根目录执行：

```bash
cp .env.example .env
# 编辑 .env，至少填好 ADMIN_TOKEN（强随机）和 LLM_CHAT_API_KEY
docker compose up -d --build
```

查看运行日志：

```bash
docker compose logs -f
```

数据文件（预算记录、TTS 音频磁盘缓存、观众记忆、结构化日志、AI 每日复盘）都会持久化保存在宿主机的 `./data` 目录中，重建容器不会丢失。

## 九、常见问题排查

1. **启动直接报错：`环境变量配置有误：ADMIN_TOKEN 至少 16 位` 或 `LLM_CHAT_API_KEY 未配置`**
   - 检查项目根目录是否已执行 `cp .env.example .env`，以及 `.env` 中 `ADMIN_TOKEN` 长度不少于 16 位、`LLM_CHAT_API_KEY` 非空。
2. **使用 `npm install` 报 `Unsupported URL Type "workspace:"`**
   - 本项目是 pnpm monorepo，必须使用 `pnpm install`，不能用 npm 或 yarn。
3. **舞台页只看到字幕，听不到任何声音**
   - 第一，确认你用鼠标点击过舞台页面任意位置（解除浏览器自动播放策略限制）；
   - 第二，检查 `.env` 中 `TTS_PROVIDER` 是否为 `none`，以及管理后台「直播声音」开关是否为「开」；
   - 第三，如果后端日志报 DeepSeek TTS 返回 401/402/404，说明当前 Key 余额不足或该账号暂未开通 DeepSeek TTS 接口，可先将 `TTS_PROVIDER` 改为 `doubao` 或 `none`。
4. **打开 `http://localhost:8787/` 自动跳到了 `http://localhost:5173/`**
   - 这是 `pnpm dev` 开发模式的正常行为，前端页面由 Vite 提供热更新；打包后执行 `pnpm start` 时，后端 `8787` 会直接托管 `web/dist`。
5. **发送弹幕后大肥鱼回复「我的大脑暂时连不上了」**
   - 查看服务端终端日志中的报错：常见原因是 `LLM_CHAT_API_KEY` 填错、余额不足、网络代理拦截，或模型名写错（DeepSeek 常用 `deepseek-chat`）。
6. **管理后台提示 401 口令错误，连续输错后提示 429**
   - 核对输入的是 `.env` 里的 `ADMIN_TOKEN`（去掉前后空格）。为防止暴力破解，同一 IP 1 分钟内输错 10 次会触发限流，等待 1 分钟后重试即可。
7. **接入 B 站开放平台时报错误码 `7001` 或 `7002`**
   - 同一主播身份码同一时间只能开启一个互动玩法场次。确认本机和服务器没有同时运行 `DANMAKU_SOURCE=bilibili`，等待约 60 秒旧场次心跳超时释放后会自动重连。
8. **OBS 里画面正常但推流一直提示「推流开着，但还没推出去」**
   - B 站要求先在主播中心点击「开始直播」获取推流码，再点 OBS 推流；如果换过推流码，需同步更新 OBS「设置 → 直播」中的串流密钥。
9. **WebGL 虚拟主播没动画或报错**
   - 部分无 GPU 的远程虚拟机不支持 WebGL，系统会自动降级为 `<img>` 静态立绘 + 离散口型切换，不影响直播主流程。
10. **想让无人轮播不花任何 LLM 费用**
    - 在 `.env` 中设置 `STANDBY_FRESH_PRESENCE_SEC=0`，系统在无人互动时只会循环播放 `server/src/knowledge/standby-library.json` 中的 100 段预置小课堂，配合磁盘缓存实现首轮后 0 成本运行。

## 十、端口汇总表

| 服务 | 默认端口 | 说明 |
| --- | --- | --- |
| Vite 前端开发服务器 | `5173` | 仅 `pnpm dev` 时使用，自动将 `/api` 和 `/ws` 代理到 `8787` |
| Fastify 后端与 WebSocket | `8787` | `/ws/stage` 舞台长连、`/api/admin/*` 后台接口；生产模式同时托管前端页面 |
| OBS WebSocket 服务器 | `4455` | 仅在直播机本机回环 `127.0.0.1:4455` 访问，无需对外开放 |
| 卡死看门狗临时调试口 | `9339` | 仅生产模式主线程卡死超阈值时临时触发 `SIGUSR1` 抓栈，几秒后随进程重启关闭 |
