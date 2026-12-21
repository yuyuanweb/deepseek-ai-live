#!/bin/bash
# 在【本机/开发机】执行：部署和运维局域网里的直播机。说明见 docs/OPERATIONS.md。
# 用法：ops/live.sh <子命令> [参数]   （也可以 pnpm ops <子命令>）
set -euo pipefail

OPS_DIR=$(cd "$(dirname "$0")" && pwd)
ROOT_DIR=$(cd "$OPS_DIR/.." && pwd)
CONFIG=${BCDH_OPS_CONFIG:-$OPS_DIR/config.env}
STATE_DIR=$HOME/.bcdh-ops
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"

die() { echo "错误：$*" >&2; exit 1; }
info() { echo "==> $*"; }

[[ -f $CONFIG ]] || die "缺少 $CONFIG：cp ops/config.example.env ops/config.env 后填写"
set -a
# shellcheck disable=SC1090
source "$CONFIG"
set +a
SSH_KEY=${SSH_KEY/#\~/$HOME}
ARCHIVE_DIR=${ARCHIVE_DIR/#\~/$HOME}
SERVICE_PORT=${SERVICE_PORT:-8787}
SYNC_LOGS_AT=${SYNC_LOGS_AT:-00:40}
# 直播机专用生产配置，push-env 推的是它，不是本机开发用的 .env
PROD_ENV=$ROOT_DIR/${PROD_ENV_FILE:-.env.production}
TARGET=$REMOTE_USER@$REMOTE_HOST
SSH_OPTS=(-i "$SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=8
  -o ServerAliveInterval=15 -o StrictHostKeyChecking=accept-new)
RSYNC_RSH="ssh ${SSH_OPTS[*]}"

rssh() { ssh "${SSH_OPTS[@]}" "$TARGET" "$@"; }
# 在直播机项目目录执行 service.sh 子命令
remote_service() {
  rssh "cd \"\$HOME/$REMOTE_DIR\" && SERVICE_PORT=$SERVICE_PORT PNPM_VERSION=${PNPM_VERSION:-} NPM_REGISTRY=${NPM_REGISTRY:-} bash ops/remote/service.sh $*"
}
local_env() { grep -E "^$1=" "$PROD_ENV" 2>/dev/null | tail -n 1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//'; }

# ---------------------------------------------------------------- 部署
cmd_check() {
  info "SSH $TARGET"
  [[ -f $SSH_KEY ]] || die "私钥 $SSH_KEY 不存在（见 docs/OPERATIONS.md「首次准备」）"
  rssh 'echo "  已连接：$(scutil --get ComputerName 2>/dev/null || hostname)，macOS $(sw_vers -productVersion)，$(uname -m)"' ||
    die "SSH 连接失败：检查直播机已开启远程登录且公钥已加入 ~/.ssh/authorized_keys"
  rssh '[[ -x ~/.bcdh/node/bin/node ]] && echo "  Node：$(~/.bcdh/node/bin/node -v)" || echo "  Node：未安装（deploy 时自动安装）"'
  rssh "[[ -f \$HOME/$REMOTE_DIR/.env ]] && echo '  .env：已存在' || echo '  .env：不存在（首次部署需加 --push-env）'"
  rssh 'launchctl print gui/$(id -u) >/dev/null 2>&1 && echo "  桌面会话：已登录" || echo "  桌面会话：未登录（需开启自动登录，否则服务无法常驻）"'
  rssh 'pmset -g | awk "/^ *sleep /{print \"  系统休眠：\" \$2 \" 分钟（0 为不休眠）\"}"'
  rssh '[[ -x ~/.bcdh/tailscale/tailscaled || -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]] && echo "  Tailscale：已安装（详情 ops/live.sh tailscale status）" || echo "  Tailscale：未安装（只能在局域网里操作，见 ops/live.sh tailscale install）"'
  rssh "[[ -d \$HOME/$REMOTE_DIR/server/node_modules ]]" && echo "  OBS：$(remote_service obs status 2>&1 || true)"
}

ensure_node() {
  local version=${NODE_VERSION:?} arch name url cache
  if rssh "[[ \"\$(~/.bcdh/node/bin/node -v 2>/dev/null)\" == v$version ]]"; then return; fi
  arch=$(rssh 'uname -m')
  [[ $arch == arm64 ]] || arch=x64
  name=node-v$version-darwin-$arch
  url=https://nodejs.org/dist/v$version
  cache=$OPS_DIR/.cache
  mkdir -p "$cache"
  # 在本机下载并校验后再传过去，直播机不需要访问 nodejs.org
  if [[ ! -f $cache/$name.tar.gz ]]; then
    info "下载 $name.tar.gz"
    curl -fL --retry 3 -o "$cache/$name.tar.gz.part" "$url/$name.tar.gz"
    mv "$cache/$name.tar.gz.part" "$cache/$name.tar.gz"
  fi
  curl -fsSL --retry 3 "$url/SHASUMS256.txt" | grep " $name.tar.gz\$" | (cd "$cache" && shasum -a 256 -c -) ||
    { rm -f "$cache/$name.tar.gz"; die "Node 压缩包校验失败，已删除，请重试"; }
  info "安装 Node v$version 到直播机 ~/.bcdh/node"
  scp "${SSH_OPTS[@]}" -q "$cache/$name.tar.gz" "$TARGET:/tmp/$name.tar.gz"
  remote_service install-node "/tmp/$name.tar.gz" "$version"
}

sync_code() {
  info "同步代码到 $TARGET:~/$REMOTE_DIR"
  rssh "mkdir -p \"\$HOME/$REMOTE_DIR\""
  local excludes=(--exclude node_modules --exclude .DS_Store --exclude '*.log' --exclude web/dist
    --exclude assets/scenes-raw --exclude assets/avatar/debug --exclude ops/config.env --exclude ops/.cache)
  # 只对代码目录做 --delete；data/ 和 .env 不在同步范围内，不会被覆盖或删除
  (cd "$ROOT_DIR" && rsync -a --delete -e "$RSYNC_RSH" "${excludes[@]}" \
    server shared web scripts ops assets docs "$TARGET:$REMOTE_DIR/")
  local files=() f
  for f in package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json .env.example .gitignore AGENTS.md CLAUDE.md; do
    [[ -f $ROOT_DIR/$f ]] && files+=("$f")
  done
  (cd "$ROOT_DIR" && rsync -a -e "$RSYNC_RSH" "${files[@]}" "$TARGET:$REMOTE_DIR/")
}

push_env() {
  [[ -f $PROD_ENV ]] || die "本机没有 $PROD_ENV（直播机专用配置，可先 cp .env .env.production 再改）"
  info "推送 $(basename "$PROD_ENV") 为直播机 .env（覆盖项：${REMOTE_ENV_OVERRIDES:-无}）"
  local tmp kv key
  tmp=$(mktemp)
  cp "$PROD_ENV" "$tmp"
  for kv in ${REMOTE_ENV_OVERRIDES:-}; do
    key=${kv%%=*}
    if grep -qE "^$key=" "$tmp"; then
      sed -i '' -E "s|^$key=.*|$kv|" "$tmp"
    else
      echo "$kv" >>"$tmp"
    fi
  done
  scp "${SSH_OPTS[@]}" -q "$tmp" "$TARGET:$REMOTE_DIR/.env.new"
  rm -f "$tmp"
  rssh "cd \"\$HOME/$REMOTE_DIR\" && chmod 600 .env.new && { [[ ! -f .env ]] || cp .env .env.bak; } && mv .env.new .env"
}

push_data() {
  info "推送 data/（不含 logs、analytics，不删除直播机已有文件）"
  rsync -a -e "$RSYNC_RSH" --exclude logs --exclude analytics --exclude viewers.json --exclude .DS_Store "$ROOT_DIR/data/" "$TARGET:$REMOTE_DIR/data/"
}

# deploy [--push-env] [--push-data] [--skip-build] [--no-restart]
cmd_deploy() {
  local do_env=0 do_data=0 build=1 restart=1 a
  for a in "$@"; do
    case $a in
      --push-env) do_env=1 ;;
      --push-data) do_data=1 ;;
      --skip-build) build=0 ;;
      --no-restart) restart=0 ;;
      *) die "未知参数 $a" ;;
    esac
  done
  rssh true || die "SSH 连接失败，先运行 ops/live.sh check"
  sync_code
  ensure_node
  ((do_env)) && push_env
  rssh "[[ -f \$HOME/$REMOTE_DIR/.env ]]" || die "直播机没有 .env，加 --push-env 重新部署"
  ((do_data)) && push_data
  if ((build)); then
    info "直播机安装依赖并构建"
    remote_service build
  fi
  if ((restart)); then
    info "重启服务"
    remote_service restart
    remote_service wait-healthy 40
  fi
  info "完成。画面 http://$REMOTE_HOST:$SERVICE_PORT/   后台 http://$REMOTE_HOST:$SERVICE_PORT/admin"
}

# ---------------------------------------------------------------- Tailscale（外网操作）
# tailscale install：在本机从官方源码编译（纯 Go，不用 cgo），传到直播机以用户空间模式常驻，不需要直播机管理员密码
cmd_tailscale() {
  local action=${1:-status} cache=$OPS_DIR/.cache/tailscale version=${TAILSCALE_VERSION:-latest} arch
  case $action in
    install)
      if [[ ! -x $cache/tailscaled || ${2:-} == --rebuild ]]; then
        command -v go >/dev/null || die "本机需要 Go（brew install go）来编译 Tailscale"
        arch=$(rssh uname -m)
        [[ $arch == x86_64 ]] && arch=amd64
        info "编译 Tailscale（官方源码 tailscale.com@$version，darwin/$arch）"
        rm -rf "$cache" && mkdir -p "$cache"
        local gopath; gopath=$(go env GOPATH)
        CGO_ENABLED=0 GOOS=darwin GOARCH=$arch go install "tailscale.com/cmd/tailscale@$version" "tailscale.com/cmd/tailscaled@$version"
        # 交叉编译时 go install 放在 $GOPATH/bin/darwin_<arch>/，本机同架构时直接在 $GOPATH/bin/
        local bin=$gopath/bin
        [[ -x $bin/darwin_$arch/tailscaled ]] && bin=$bin/darwin_$arch
        cp "$bin/tailscale" "$bin/tailscaled" "$cache/"
      fi
      info "安装到直播机 ~/.bcdh/tailscale（$("$cache/tailscale" version 2>/dev/null | head -n 1)）"
      rssh 'rm -rf /tmp/bcdh-tailscale && mkdir -p /tmp/bcdh-tailscale'
      scp "${SSH_OPTS[@]}" -q "$cache/tailscale" "$cache/tailscaled" "$TARGET:/tmp/bcdh-tailscale/"
      remote_service tailscale-install /tmp/bcdh-tailscale
      remote_service tailscale-up
      ;;
    up) remote_service tailscale-up "${2:-}" ;;
    status) remote_service tailscale-status ;;
    *) die "用法：ops/live.sh tailscale install [--rebuild]|up|status" ;;
  esac
}

# ---------------------------------------------------------------- 日志与监控
cmd_sync_logs() {
  mkdir -p "$ARCHIVE_DIR/logs" "$ARCHIVE_DIR/reports"
  # 不带 --delete：直播机按保留天数清理旧日志后，本机归档仍保留
  rsync -a -e "$RSYNC_RSH" "$TARGET:$REMOTE_DIR/data/logs/" "$ARCHIVE_DIR/logs/"
  rsync -a -e "$RSYNC_RSH" "$TARGET:$REMOTE_DIR/data/reports/" "$ARCHIVE_DIR/reports/" >/dev/null 2>&1 || true
  rsync -a -e "$RSYNC_RSH" "$TARGET:$REMOTE_DIR/data/analytics/" "$ARCHIVE_DIR/analytics/" >/dev/null 2>&1 || true
  date '+%F %T' >"$ARCHIVE_DIR/.last-sync"
  echo "已同步到 $ARCHIVE_DIR（$(du -sh "$ARCHIVE_DIR" | cut -f1)）"
}

# report [天数|YYYY-MM-DD|--all]：对本机归档出统计报表，并保存一份
cmd_report() {
  local arg=${1:-7} out
  [[ -d $ARCHIVE_DIR/logs ]] || die "归档为空，先运行 ops/live.sh sync-logs"
  [[ $arg =~ ^[0-9]+$ ]] && set -- --days "$arg"
  mkdir -p "$ARCHIVE_DIR/weekly"
  out=$ARCHIVE_DIR/weekly/$(TZ=Asia/Shanghai date +%F)-report.txt
  DATA_DIR=$ARCHIVE_DIR node "$ROOT_DIR/scripts/log-report.mjs" "$@" | tee "$out"
  echo
  echo "报表已保存：$out"
  echo "每日 AI 复盘：$(ls "$ARCHIVE_DIR/reports" 2>/dev/null | tail -n 7 | tr '\n' ' ')"
}

send_alert() {
  local url kind text=$1
  url=${WATCHDOG_WEBHOOK_URL:-$(local_env ALERT_WEBHOOK_URL)}
  kind=${WATCHDOG_WEBHOOK_KIND:-$(local_env ALERT_WEBHOOK_KIND)}
  [[ -n $url ]] || { echo "未配置告警 webhook：$text"; return; }
  text=${text//\\/\\\\}
  text=${text//\"/\\\"}
  local body
  if [[ $kind == wecom ]]; then
    body="{\"msgtype\":\"text\",\"text\":{\"content\":\"[AI 直播间·看门狗] $text\"}}"
  else
    body="{\"msg_type\":\"text\",\"content\":{\"text\":\"[AI 直播间·看门狗] $text\"}}"
  fi
  curl -s -m 8 -H 'Content-Type: application/json' -d "$body" "$url" >/dev/null || true
}

# watchdog：一次检查；连续失败达到阈值告警一次，恢复后再通知一次
# 本机所在网络的标识：默认网关（路由器）的 MAC 地址。取不到时为空
lan_id() {
  local gw
  gw=$(route -n get default 2>/dev/null | awk '/gateway:/{print $2}')
  [[ -n $gw ]] || return 0
  arp -n "$gw" 2>/dev/null | awk '{print $4}' | grep -E '^[0-9a-f]{1,2}(:[0-9a-f]{1,2}){5}$' || true
}

# 本机的 Tailscale 命令行：Homebrew 装的 tailscale，或官网 / App Store 版自带的
ts_cli() {
  if command -v tailscale >/dev/null 2>&1; then
    command -v tailscale
  elif [[ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]]; then
    echo /Applications/Tailscale.app/Contents/MacOS/Tailscale
  fi
}

# 本机已连上 Tailscale 且在线：这时连不上直播机就是真故障，不论本机在哪个网络
ts_online() {
  local cli json
  cli=$(ts_cli)
  [[ -n $cli ]] || return 1
  json=$("$cli" status --json --peers=false 2>/dev/null) || return 1
  [[ $(plutil -extract BackendState raw -o - - <<<"$json" 2>/dev/null) == Running &&
    $(plutil -extract Self.Online raw -o - - <<<"$json" 2>/dev/null) == true ]]
}

# REMOTE_HOST 是 Tailscale 地址（100.64.0.0/10 或 *.ts.net），本机没连 Tailscale 时根本连不上
is_tailnet_host() {
  [[ $REMOTE_HOST == *.ts.net ]] && return 0
  [[ $REMOTE_HOST =~ ^100\.([0-9]+)\. ]] && ((BASH_REMATCH[1] >= 64 && BASH_REMATCH[1] <= 127))
}

# 只查服务自己报不出来的问题：直播机掉线、服务无响应。
# 弹幕断连、画面端断开、下播等由服务自己告警（看门狗跑在会休眠、会离开局域网的笔记本上，靠不住）
cmd_watchdog() {
  mkdir -p "$STATE_DIR"
  local state=$STATE_DIR/watchdog.state lan_file=$STATE_DIR/lan.id fails=0 alerted=0 problem="" code here
  [[ -f $state ]] && read -r fails alerted <"$state"
  local now; now=$(date '+%F %T')
  code=$(curl -s --noproxy '*' -o /dev/null -m 6 -w '%{http_code}' "http://$REMOTE_HOST:$SERVICE_PORT/" || true)
  if [[ $code != 200 ]]; then
    if rssh true 2>/dev/null; then
      problem="直播机在线但服务无响应（HTTP ${code:-超时}）"
    else
      # 本机连着 Tailscale 时在哪都能连到直播机，连不上就是真故障。
      # 没连 Tailscale 时，本机不在直播机所在的局域网（带回家、连了别的网）连不上是正常的，不算故障。
      # 以前每晚都误报「直播机无法连接」，第二天早上再报「已恢复」
      if ts_online; then
        problem="直播机 $REMOTE_HOST 无法连接（本机 Tailscale 在线；直播机关机、休眠、断网或它的 Tailscale 掉线）"
      else
        here=$(lan_id)
        if is_tailnet_host; then
          echo "$now SKIP 本机没连 Tailscale，连不到 $REMOTE_HOST"
          return 0
        fi
        if [[ -f $lan_file && $here != "$(cat "$lan_file")" ]]; then
          echo "$now SKIP 本机不在直播机所在的局域网"
          return 0
        fi
        problem="直播机 $REMOTE_HOST 无法连接（关机、休眠或断网）"
      fi
    fi
  fi
  if [[ -z $problem ]]; then
    ((alerted)) && send_alert "已恢复正常（$now）"
    echo "0 0" >"$state"
    # 记下直播机所在局域网的标识；经 Tailscale 连上时本机可能在别处，不能记
    if ! is_tailnet_host; then
      here=$(lan_id)
      [[ -n $here ]] && echo "$here" >"$lan_file"
    fi
    echo "$now OK"
    # 每天定时拉日志时本机常常不在局域网（连续 3 天都失败了）：在线时发现超过一天没拉成功就补拉
    if [[ -z $(find "$ARCHIVE_DIR/.last-sync" -mmin -1440 2>/dev/null) ]]; then
      echo "$now 补拉日志"
      nohup "$OPS_DIR/live.sh" sync-logs >>"$STATE_DIR/sync-logs.log" 2>&1 &
    fi
    return 0
  fi
  fails=$((fails + 1))
  if ((fails >= ${WATCHDOG_FAIL_THRESHOLD:-2})) && ((!alerted)); then
    send_alert "$problem，已连续 $fails 次检查失败（$now）。排查：ops/live.sh status"
    alerted=1
  fi
  echo "$fails $alerted" >"$state"
  echo "$now FAIL($fails) $problem"
  return 1
}

# local-agents install|uninstall|status：本机定时任务（看门狗每 5 分钟、每天拉日志）
cmd_local_agents() {
  local action=${1:-status} dir=$HOME/Library/LaunchAgents uid
  uid=$(id -u)
  mkdir -p "$STATE_DIR" "$dir"
  local h=${SYNC_LOGS_AT%%:*} m=${SYNC_LOGS_AT##*:}
  h=$((10#${h:-0})); m=$((10#${m:-40}))
  local labels="com.bcdh.ops.watchdog com.bcdh.ops.synclogs" label
  case $action in
    install)
      write_agent com.bcdh.ops.watchdog watchdog "<key>StartInterval</key><integer>300</integer>"
      write_agent com.bcdh.ops.synclogs sync-logs \
        "<key>StartCalendarInterval</key><dict><key>Hour</key><integer>$h</integer><key>Minute</key><integer>$m</integer></dict>"
      for label in $labels; do
        launchctl bootout "gui/$uid/$label" 2>/dev/null || true
        launchctl bootstrap "gui/$uid" "$dir/$label.plist"
      done
      echo "已安装。运行记录：$STATE_DIR/*.log"
      ;;
    uninstall)
      for label in $labels; do
        launchctl bootout "gui/$uid/$label" 2>/dev/null || true
        rm -f "$dir/$label.plist"
      done
      echo "已卸载"
      ;;
    status)
      for label in $labels; do
        if launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
          echo "$label：已加载，$(launchctl print "gui/$uid/$label" | awk -F' = ' '/last exit code/{print "上次退出码 " $2; exit}')"
        else
          echo "$label：未安装"
        fi
      done
      echo "看门狗最近：$(tail -n 1 "$STATE_DIR/watchdog.log" 2>/dev/null || echo 无)"
      echo "上次拉日志：$(cat "$ARCHIVE_DIR/.last-sync" 2>/dev/null || echo 无)"
      ;;
    *) die "用法：local-agents install|uninstall|status" ;;
  esac
}

write_agent() {
  local label=$1 sub=$2 schedule=$3
  cat >"$HOME/Library/LaunchAgents/$label.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$OPS_DIR/live.sh</string><string>$sub</string></array>
  $schedule
  <key>RunAtLoad</key><false/>
  <key>StandardOutPath</key><string>$STATE_DIR/$sub.log</string>
  <key>StandardErrorPath</key><string>$STATE_DIR/$sub.log</string>
</dict>
</plist>
EOF
  plutil -lint "$HOME/Library/LaunchAgents/$label.plist" >/dev/null
}

usage() {
  cat <<'EOF'
用法：ops/live.sh <子命令>
  部署
    check                         检查 SSH、Node、.env、自动登录、休眠设置
    deploy [--push-env] [--push-data] [--skip-build] [--no-restart]
                                  同步代码 → 安装 Node → 构建 → 重启 → 健康检查
  服务
    status                        服务状态、今日错误数、磁盘
    start | stop | restart
    logs [runtime|events|standby|summary|stderr] [行数] [日期]
    follow                        实时跟踪今天的 runtime.log
    errors [日期]                 warn 以上日志和 runtime_error 事件
    ssh                           登录直播机
    screen                        用「屏幕共享」打开直播机桌面（外网经 Tailscale）
    obs [status|start|stop]       查看 / 开始 / 停止 OBS 推流（上下播；B 站那边的开播关播在 B 站操作）
    tailscale install|up|status   在直播机装 Tailscale（外网操作用，不需要直播机密码）、登录、查状态
  监控与复盘
    sync-logs                     拉取日志和每日复盘到本机归档
    report [天数|日期|--all]      对归档出统计报表（默认 7 天）
    watchdog                      做一次健康检查（异常时推送企业微信/飞书）
    local-agents install|uninstall|status
                                  本机定时任务：看门狗每 5 分钟、每天拉日志
EOF
}

sub=${1:-}; shift || true
case $sub in
  check) cmd_check ;;
  deploy) cmd_deploy "$@" ;;
  status) remote_service status ;;
  start) remote_service start && remote_service wait-healthy 40 ;;
  stop) remote_service stop ;;
  restart) remote_service restart && remote_service wait-healthy 40 ;;
  logs) remote_service logs "$@" ;;
  follow) ssh -t "${SSH_OPTS[@]}" "$TARGET" "cd \"\$HOME/$REMOTE_DIR\" && bash ops/remote/service.sh follow" ;;
  errors) remote_service errors "$@" ;;
  obs)
    case ${1:-status} in
      status | start | stop) remote_service obs "${1:-status}" ;;
      *) die "用法：ops/live.sh obs status|start|stop" ;;
    esac
    ;;
  tailscale) cmd_tailscale "$@" ;;
  screen) open "vnc://$REMOTE_USER@$REMOTE_HOST" ;;
  ssh) exec ssh "${SSH_OPTS[@]/BatchMode=yes/BatchMode=no}" "$TARGET" ;;
  sync-logs) cmd_sync_logs ;;
  report) cmd_report "$@" ;;
  watchdog) cmd_watchdog ;;
  local-agents) cmd_local_agents "$@" ;;
  -h | --help | help | "") usage ;;
  *) usage; exit 1 ;;
esac
