# 直播机运维手册

本项目运行在局域网里的一台独立 Mac（下称**直播机**）上，开发和运维在另一台 Mac（下称**本机**）上进行。
所有操作都通过本机的 `ops/live.sh`（或 `pnpm ops <子命令>`）完成，不需要手动登录直播机。

```
本机（开发机）                                   直播机
├─ ops/config.env   连接信息（不入库）          ~/deepseek-ai-live/        代码 + .env + data/
├─ ops/live.sh      部署/运维入口   ── SSH ──▶   ~/.bcdh/node/              独立 Node 运行时
├─ ~/bcdh-archive/  日志长期归档   ◀── rsync ──  data/logs/YYYY-MM-DD/      按天日志（保留 14 天）
└─ launchd：看门狗 5 分钟/次，每天拉日志           launchd：com.bcdh.live 常驻、崩溃自动拉起
```

## 首次准备（只做一次）

需要人在直播机上操作的部分（agent 无法代劳，涉及系统密码）：

1. **开启远程登录**：系统设置 → 通用 → 共享 → 远程登录，允许当前用户。
2. **授权本机公钥**：把本机 `~/.ssh/bcdh_live.pub` 的内容追加到直播机 `~/.ssh/authorized_keys`
   （或在本机执行 `ssh-copy-id -i ~/.ssh/bcdh_live.pub 用户@直播机`，输入一次直播机密码）。
3. **开启自动登录**：系统设置 → 用户与群组 → 自动登录。服务和 OBS 都依赖桌面会话，断电重启后要能自己起来。
4. **禁止休眠**：在直播机终端执行 `sudo pmset -a sleep 0 disksleep 0 displaysleep 30 autorestart 1`。
5. **固定 IP**：在路由器给直播机做 DHCP 保留，或在 `config.env` 里用 `xxx.local` 名称。
6. 防火墙若开启，首次启动后在弹窗里允许 `node` 接收传入连接（否则本机看门狗和 `/admin` 访问不到）。

本机上：

```bash
ssh-keygen -t ed25519 -N '' -C bcdh-live -f ~/.ssh/bcdh_live   # 无口令，供定时任务使用
cp ops/config.example.env ops/config.env                        # 填 REMOTE_HOST / REMOTE_USER
cp .env .env.production                                         # 直播机专用生产配置（不入库）
ops/live.sh check                                               # 逐项检查，全部通过再部署
ops/live.sh deploy --push-env --push-data                       # 首次：推 .env.production 和 data/（设置、TTS 缓存；观众记忆由直播机自己维护，不覆盖）
ops/live.sh local-agents install                                # 本机看门狗 + 每日拉日志
```

> **同一时间只能有一台机器连 B 站直播间。** 直播机 `.env` 会被改写为 `DANMAKU_SOURCE=bilibili`；
> 本机开发保持 `mock`（或用 `.claude/launch.json` 的 `server-mock`）。

## 日常操作

| 场景 | 命令 |
|---|---|
| 发布代码改动 | `ops/live.sh deploy`（同步 → 构建 → 重启 → 健康检查，失败会打印错误日志） |
| 改了直播机配置 | 编辑本机 `.env.production`，再 `ops/live.sh deploy --push-env --skip-build`（直播机旧文件备份为 `.env.bak`） |
| 看运行状态 | `ops/live.sh status`（launchd 状态、弹幕源连接、预算、今日错误数、磁盘） |
| 看日志 | `ops/live.sh logs runtime 200`、`logs events 50`、`logs stderr`、`follow` |
| 只看异常 | `ops/live.sh errors [YYYY-MM-DD]` |
| 启停服务 | `ops/live.sh start / stop / restart` |
| 上下播（OBS 推流） | `ops/live.sh obs status / start / stop`，或管理后台「控制」页的「开始推流 / 停止推流」 |
| 登录直播机 | `ops/live.sh ssh` |

画面：`http://直播机:8787/`（OBS 在直播机上用 `http://127.0.0.1:8787/`），管理后台：`http://直播机:8787/admin`。

## 上下播

OBS 跑在直播机上，用 OBS 自带的 WebSocket 服务器（OBS 28 起内置）开停推流。首次在直播机上设置一次：

1. OBS → 工具 → WebSocket 服务器设置：勾选「开启 WebSocket 服务器」，端口 4455，开启身份验证，复制密码。
2. 本机 `.env.production` 填 `OBS_WS_PASSWORD=<密码>`（`OBS_WS_URL` 默认 `ws://127.0.0.1:4455`），然后 `ops/live.sh deploy --push-env`。
3. `ops/live.sh obs status` 能显示「OBS 未推流 / 推流中」就通了。

- 服务和命令行都只连直播机本机的 127.0.0.1:4455，这个端口不对外开放；外网操作走下面的 Tailscale。
- `obs start` / `obs stop` 会等 OBS 真正切换过去（开始推流最多等 15 秒），连不上推流服务器会报错。
- 这里只管 OBS 推流这一头。B 站要求先在直播中心点开播、或推流码换了时，仍在 B 站网页或 App 上操作；换了推流码还要在 OBS 里更新（用屏幕共享）。
- 服务没起来时管理后台用不了，`ops/live.sh obs` 仍然可用（不依赖服务进程）。

## 外网操作（Tailscale）

不在直播机所在局域网时，用 [Tailscale](https://tailscale.com/download) 把本机、直播机（和手机）组成私有网络。不要在路由器上把 SSH 或 8787 端口映射到公网。

直播机（在局域网里从本机执行，不需要直播机密码）：

1. `ops/live.sh tailscale install`：本机用 Go 从官方源码编译 `tailscale` / `tailscaled`（纯 Go），传到直播机 `~/.bcdh/tailscale/`，
   以**用户空间模式**注册成 launchd 常驻服务 `com.bcdh.tailscaled`（开机登录后自动启动）。最后打印一个登录链接，在任意设备的浏览器打开、登录 Tailscale 账号。
   - 用户空间模式不需要管理员权限，也不用在直播机上点「允许系统扩展」；外网连进来的 SSH、8787、屏幕共享（5900）由 tailscaled 转给直播机本机的 127.0.0.1。
   - 直播机自己不能主动访问别的 Tailscale 设备（用不到）。
   - 升级：`ops/live.sh tailscale install --rebuild`；版本可用 `TAILSCALE_VERSION` 指定，默认 latest。
   - `ops/live.sh tailscale status` 看状态、IP；掉线要重新登录时 `ops/live.sh tailscale up` 会打印新的登录链接。
2. 在 [Tailscale 管理后台](https://login.tailscale.com/admin/machines) 给直播机（`bcdh-live`）**Disable key expiry**，否则约半年后会自动掉线、需要重新登录。
3. 屏幕共享（可选，外网操作 OBS 界面、B 站网页用）：系统设置 → 通用 → 共享 → 打开「屏幕共享」，需要直播机管理员密码。

用法：

| 想做的事 | 怎么做 |
|---|---|
| 运维命令 | `ops/live.sh status / logs / deploy / obs start …`，和局域网里完全一样 |
| 管理后台（含上下播按钮） | 浏览器或手机打开 `http://<Tailscale 地址>:8787/admin`（手机装 Tailscale App，页面已适配手机） |
| 操作 OBS 界面、B 站网页 | `ops/live.sh screen`（等于本机「屏幕共享」连 `<Tailscale 地址>`）；手机用任一 VNC 客户端 |

说明：

- 国内一般能直连；打不通时会走 Tailscale 的海外中转，命令和后台会慢一些，但不影响直播推流（推流是直播机直连 B 站）。
- 本机连着 Tailscale 时，看门狗在任何网络下都会检查直播机，连不上就告警（直播机关机、断网，或直播机的 Tailscale 掉线）。本机没连 Tailscale 时，`REMOTE_HOST` 是 Tailscale 地址就跳过检查；是局域网地址就照旧，不在局域网时跳过。
- 直播机断网时 Tailscale 也连不上，这时只能等服务自己的告警或去现场。

## 日志在哪、记了什么

直播机 `data/logs/YYYY-MM-DD/`（北京时间分天，`LOG_RETENTION_DAYS` 默认保留 14 天）：

| 文件 | 内容 |
|---|---|
| `runtime.log` | pino 运行日志（JSON，`level` 40=warn 50=error 60=fatal） |
| `events.jsonl` | 直播事件：弹幕、LLM 回复与延迟、TTS、审核、`runtime_error` 等（字段 `event`） |
| `standby.jsonl` | 无人轮播播报 |
| `summary.jsonl` | 每 15 分钟一次的聚合指标快照 |
| `../launchd-stderr.log` | 进程启动前（如 `.env` 校验失败）的错误 |

`data/reports/YYYY-MM-DD.md`：每天 `DAILY_REVIEW_AT`（23:30）AI 自动生成的复盘，同时推送到告警群。

`data/analytics/YYYY-MM-DD.json`：每天的汇总数据（观众、弹幕、回复、延迟、花费、无人轮播、音频故障），过完一天自动归档，
不随原始日志清理。管理后台「数据分析」页读这里展示趋势和单日详情；`sync-logs` 会一并拉到 `ARCHIVE_DIR/analytics/`。

## 监控与复盘

**实时**：服务自己的告警推送到 `.env` 的 `ALERT_WEBHOOK_URL`，故障和恢复各报一次：

| 告警 | 什么时候报 |
|---|---|
| 直播间下播 / 恢复开播 | B 站下播通知，或每 2 分钟巡检发现没在播；一直没开播每 3 小时再提醒 |
| 画面端全部断开 | 直播中 OBS 浏览器源断开满 3 分钟（画面可能卡住、没声音） |
| B 站弹幕连接断开 | 满 5 分钟还没重连上 |
| 大模型答不了 | 主备模型都失败，连续 2 次 |
| 主模型持续失败 | 主模型连续 3 次失败、由备用模型顶着（多半是额度用完或欠费） |
| 语音合成失败 | 连续 3 次（观众回复没声音，轮播用缓存听不出来；豆包 403 多半是欠费） |
| 画面端音频播放失败 | 1 分钟内 5 次 |
| 服务异常重启 | 上次没正常退出（崩溃、被强杀、断电），launchd 拉起后报 |
| 未捕获异常 | 30 分钟内最多报一次 |
| 预算等级变化、每日复盘 | 预算降级/用完；每天 `DAILY_REVIEW_AT` 推送复盘（生成失败也会推送） |

画面端、弹幕连接、异常重启这三项只在生产模式（`pnpm start`）开启，本地调试不往告警群发。

本机看门狗（`local-agents install` 后每 5 分钟）只补服务自己报不出的问题：直播机掉线、服务无响应。
连续 `WATCHDOG_FAIL_THRESHOLD` 次失败告警一次，恢复后再通知一次。本机不在直播机所在局域网时（按路由器 MAC 判断）跳过检查，
不算失败；本机会休眠，所以它只是补充，不能代替服务自己的告警。运行记录在本机 `~/.bcdh-ops/`。

**每天**：本机 `SYNC_LOGS_AT`（默认 00:40）把直播机日志和日报增量拉到 `ARCHIVE_DIR`，不删除，长期保存。
那时本机常常不在局域网，看门狗发现超过一天没拉成功时会自动补拉。

**每周复盘**：

```bash
ops/live.sh sync-logs        # 先拉最新
ops/live.sh report 7         # 近 7 天统计：漏斗、延迟 p50/p95、错误、审核、费用；保存到 ARCHIVE_DIR/weekly/
```

再结合 `ARCHIVE_DIR/reports/` 里每天的 AI 复盘，整理成周报：趋势（和上周比）、Top 问题、改进项。

## 故障排查

| 现象 | 处理 |
|---|---|
| `check` 报 SSH 失败 | 直播机远程登录未开、公钥未授权、IP 变了（改 `config.env`）；外网时检查两边 Tailscale 都在线 |
| `obs` 报连不上 OBS | OBS 没开，或没开启 WebSocket 服务器；报密码错误就核对 `.env.production` 的 `OBS_WS_PASSWORD` 后 `deploy --push-env` |
| `launchd 加载失败` | 直播机没有登录桌面会话 → 开启自动登录并重启 |
| 健康检查失败 | 看 deploy 打印的 stderr；常见是 `.env` 缺项（`ops/live.sh logs stderr`） |
| 看门狗报"服务无响应"但 status 正常 | 直播机防火墙拦了 node，或 `.env` 的 `HOST` 不是 `0.0.0.0` |
| 弹幕源未连接 | `ops/live.sh errors` 看 bilibili 相关报错；检查主播身份码、开播状态 |
| `pnpm install` 很慢/失败 | `config.env` 设 `NPM_REGISTRY=https://registry.npmmirror.com` 再 deploy |
| 回滚 | 直播机没有 git；在本机恢复旧代码后重新 `deploy`。`.env` 回滚：直播机 `.env.bak` |

## 给 agent 的约定

- 一切运维走 `ops/live.sh`，不要手写 ssh/rsync 命令，也不要直接改直播机上的代码（下次 deploy 会被覆盖）。
- 两份配置：`.env` 是本机开发用（mock 弹幕），`.env.production` 是直播机生产用（真实 B 站弹幕）。改直播配置只改后者，不要把两者混用。
- 不要把 `ops/config.env`、`.env`、`.env.production`、私钥内容打印到对话或日志里。看门狗读 `.env.production` 里的告警 Webhook。
- `deploy`、`restart`、`stop`、`obs start`、`obs stop`、`--push-env`、`--push-data` 会影响正在进行的直播：开播期间先问用户。
  `status`、`logs`、`errors`、`sync-logs`、`report`、`obs status` 只读，可随时执行。
- Claude Code 等带沙箱的 agent：SSH、rsync 和访问局域网需要在沙箱外执行；本机有 `ALL_PROXY` 时访问局域网地址要 `--noproxy '*'`（脚本已处理）。
