#!/bin/bash
# 在【直播机】上执行：安装依赖、构建、管理 launchd 常驻服务、查看日志。
# 一般不直接调用，由本机的 ops/live.sh 通过 SSH 转发。
set -euo pipefail

APP_DIR=$(cd "$(dirname "$0")/../.." && pwd)
BCDH_HOME=$HOME/.bcdh
NODE_HOME=$BCDH_HOME/node
LABEL=com.bcdh.live
PLIST=$HOME/Library/LaunchAgents/$LABEL.plist
DOMAIN=gui/$(id -u)
PORT=${SERVICE_PORT:-8787}
export PATH="$NODE_HOME/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

today() { TZ=Asia/Shanghai date +%F; }
log_dir() { echo "$APP_DIR/data/logs/${1:-$(today)}"; }
die() { echo "错误：$*" >&2; exit 1; }

# 用本机传来的 Node 官方压缩包安装到 ~/.bcdh/node（已是该版本则跳过）
cmd_install_node() {
  local tarball=$1 version=$2 dir
  dir=$BCDH_HOME/node-v$version
  if [[ ! -x $dir/bin/node ]]; then
    mkdir -p "$BCDH_HOME"
    tar -xzf "$tarball" -C "$BCDH_HOME"
    mv "$BCDH_HOME/$(basename "$tarball" .tar.gz)" "$dir"
  fi
  ln -sfn "$dir" "$NODE_HOME"
  rm -f "$tarball"
  echo "node $("$NODE_HOME/bin/node" -v)"
}

cmd_build() {
  local pnpm_version=${PNPM_VERSION:?} registry=${NPM_REGISTRY:-}
  [[ -x $NODE_HOME/bin/node ]] || die "未安装 Node，先在本机执行 ops/live.sh deploy"
  if [[ -n $registry ]]; then
    export COREPACK_NPM_REGISTRY=$registry npm_config_registry=$registry
  fi
  corepack enable pnpm
  corepack install -g "pnpm@$pnpm_version" >/dev/null
  cd "$APP_DIR"
  pnpm install --frozen-lockfile
  pnpm build
}

write_plist() {
  mkdir -p "$(dirname "$PLIST")" "$APP_DIR/data/logs"
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_HOME/bin/node</string>
    <string>$APP_DIR/server/node_modules/tsx/dist/cli.mjs</string>
    <string>src/index.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$APP_DIR/server</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_ENV</key><string>production</string>
    <key>PATH</key><string>$NODE_HOME/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>$APP_DIR/data/logs/launchd-stderr.log</string>
</dict>
</plist>
EOF
  plutil -lint "$PLIST" >/dev/null
}

is_loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

cmd_start() {
  write_plist
  if is_loaded; then
    launchctl kickstart "$DOMAIN/$LABEL"
  else
    launchctl bootstrap "$DOMAIN" "$PLIST" ||
      die "launchd 加载失败。直播机需要有登录的桌面会话（开启自动登录），SSH 单独登录无法启动 GUI 域服务"
  fi
}

cmd_stop() {
  if is_loaded; then launchctl bootout "$DOMAIN/$LABEL"; fi
  echo "已停止"
}

cmd_restart() {
  write_plist
  if is_loaded; then
    # bootout + bootstrap 让 plist 改动生效，SIGTERM 触发服务端优雅关闭（落盘日志）
    launchctl bootout "$DOMAIN/$LABEL" || true
    for _ in $(seq 1 20); do is_loaded || break; sleep 0.5; done
  fi
  cmd_start
}

http_code() { curl -s --noproxy '*' -o /dev/null -m 5 -w '%{http_code}' "http://127.0.0.1:$PORT/" || true; }

cmd_wait_healthy() {
  local code
  for _ in $(seq 1 ${1:-30}); do
    code=$(http_code)
    if [[ $code == 200 ]]; then echo "健康检查通过（HTTP 200）"; return 0; fi
    sleep 1
  done
  echo "健康检查失败（HTTP ${code:-无响应}），最近的错误输出：" >&2
  tail -n 30 "$APP_DIR/data/logs/launchd-stderr.log" 2>/dev/null >&2 || true
  tail -n 15 "$(log_dir)/runtime.log" 2>/dev/null >&2 || true
  return 1
}

cmd_status() {
  echo "== launchd"
  if is_loaded; then
    launchctl print "$DOMAIN/$LABEL" | grep -E '^\s*(state|pid|last exit code|runs) =' | sed 's/^[[:space:]]*/  /'
  else
    echo "  未加载"
  fi
  echo "== HTTP 127.0.0.1:$PORT -> $(http_code)"
  local token
  token=$(grep -E '^ADMIN_TOKEN=' "$APP_DIR/.env" | cut -d= -f2- | tr -d '"'"'" || true)
  if [[ -n $token ]]; then
    echo "== /api/admin/status"
    curl -s --noproxy '*' -m 5 -H "Authorization: Bearer $token" "http://127.0.0.1:$PORT/api/admin/status" || echo "（无响应）"
    echo
  fi
  local dir; dir=$(log_dir)
  echo "== OBS"
  echo "  $(cmd_obs status 2>&1 || true)"
  echo "== 今日日志 $(today)"
  if [[ -d $dir ]]; then
    ls -lh "$dir" | awk 'NR>1 {print "  " $5 "\t" $9}'
    echo "  runtime error/fatal 条数：$(grep -cE '"level":(50|60)' "$dir/runtime.log" 2>/dev/null || true)"
    echo "  runtime_error 事件条数：$(grep -c '"event":"runtime_error"' "$dir/events.jsonl" 2>/dev/null || true)"
  else
    echo "  暂无"
  fi
  echo "== 磁盘"
  df -h "$APP_DIR" | awk 'NR==2 {print "  可用 " $4 " / 共 " $2}'
  du -sh "$APP_DIR/data" 2>/dev/null | awk '{print "  data/ " $1}'
}

# logs [runtime|events|standby|summary|stderr] [行数] [日期]
cmd_logs() {
  local kind=${1:-runtime} n=${2:-100} date=${3:-} file
  case $kind in
    stderr) file=$APP_DIR/data/logs/launchd-stderr.log ;;
    runtime) file=$(log_dir "$date")/runtime.log ;;
    events | standby | summary) file=$(log_dir "$date")/$kind.jsonl ;;
    *) die "未知日志类型 $kind" ;;
  esac
  [[ -f $file ]] || die "没有 $file"
  tail -n "$n" "$file"
}

cmd_follow() { tail -F "$(log_dir)/runtime.log"; }

# obs [status|start|stop]：经 OBS 自带的 WebSocket（127.0.0.1:4455）查/开/停推流，服务没起来也能用
cmd_obs() {
  [[ -x $NODE_HOME/bin/node ]] || die "未安装 Node，先在本机执行 ops/live.sh deploy"
  cd "$APP_DIR/server" && "$NODE_HOME/bin/node" node_modules/tsx/dist/cli.mjs src/scripts/obs.ts "${1:-status}"
}

# errors [日期]：当天的 warn 以上运行日志和 runtime_error 事件
cmd_errors() {
  local dir; dir=$(log_dir "${1:-}")
  echo "== runtime.log（warn 及以上）"
  grep -E '"level":(40|50|60)' "$dir/runtime.log" 2>/dev/null | tail -n 50 || echo "无"
  echo "== events.jsonl runtime_error"
  grep '"event":"runtime_error"' "$dir/events.jsonl" 2>/dev/null | tail -n 50 || echo "无"
}

# ---------------------------------------------------------------- Tailscale（外网操作）
# 用户空间模式：不需要管理员密码、不用在直播机上点允许系统扩展；外网连进来的 SSH、8787、屏幕共享
# 由 tailscaled 转给本机 127.0.0.1。程序由本机 ops/live.sh 从官方源码编译后传过来
TS_HOME=$BCDH_HOME/tailscale
TS_LABEL=com.bcdh.tailscaled
TS_PLIST=$HOME/Library/LaunchAgents/$TS_LABEL.plist
ts() { "$TS_HOME/tailscale" --socket="$TS_HOME/tailscaled.sock" "$@"; }

cmd_tailscale_install() {
  local src=$1
  mkdir -p "$TS_HOME/state" "$(dirname "$TS_PLIST")"
  launchctl bootout "$DOMAIN/$TS_LABEL" 2>/dev/null || true
  install -m 755 "$src/tailscale" "$src/tailscaled" "$TS_HOME/"
  rm -rf "$src"
  cat >"$TS_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$TS_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$TS_HOME/tailscaled</string>
    <string>--tun=userspace-networking</string>
    <string>--statedir=$TS_HOME/state</string>
    <string>--socket=$TS_HOME/tailscaled.sock</string>
    <string>--port=41641</string>
    <string>--no-logs-no-support</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>$TS_HOME/tailscaled.log</string>
</dict>
</plist>
PLIST
  plutil -lint "$TS_PLIST" >/dev/null
  : >"$TS_HOME/tailscaled.log"
  launchctl bootstrap "$DOMAIN" "$TS_PLIST" || die "tailscaled 加载失败：直播机需要有登录的桌面会话"
  for _ in $(seq 1 20); do ts status --json >/dev/null 2>&1 && break; sleep 0.5; done
  echo "tailscaled 已启动（$("$TS_HOME/tailscale" version | head -n 1)）"
}

# 登录：没登录时打印登录链接（在任意设备的浏览器打开，登录自己的 Tailscale 账号）
cmd_tailscale_up() {
  [[ -x $TS_HOME/tailscale ]] || die "未安装，先在本机执行 ops/live.sh tailscale install"
  ts up --hostname="${1:-bcdh-live}" --accept-dns=false --timeout=10s >/dev/null 2>&1 || true
  cmd_tailscale_status
}

cmd_tailscale_status() {
  [[ -x $TS_HOME/tailscale ]] || { echo "Tailscale：未安装"; return 0; }
  launchctl print "$DOMAIN/$TS_LABEL" >/dev/null 2>&1 || echo "tailscaled 未运行（launchd 未加载）"
  local json state url
  json=$(ts status --json --peers=false 2>/dev/null) || {
    echo "tailscaled 无响应，最近日志："
    tail -n 5 "$TS_HOME/tailscaled.log" 2>/dev/null
    return 1
  }
  state=$(plutil -extract BackendState raw -o - - <<<"$json" 2>/dev/null)
  url=$(plutil -extract AuthURL raw -o - - <<<"$json" 2>/dev/null || true)
  echo "Tailscale：$state"
  [[ -n $url ]] && echo "登录链接：$url"
  if [[ $state == Running ]]; then
    echo "Tailscale IP：$(ts ip -4 2>/dev/null)"
    echo "MagicDNS 名：$(plutil -extract Self.DNSName raw -o - - <<<"$json" 2>/dev/null | sed 's/\.$//')"
  fi
  return 0
}

sub=${1:-}; shift || true
case $sub in
  install-node) cmd_install_node "$@" ;;
  build) cmd_build ;;
  start) cmd_start ;;
  stop) cmd_stop ;;
  restart) cmd_restart ;;
  wait-healthy) cmd_wait_healthy "$@" ;;
  status) cmd_status ;;
  logs) cmd_logs "$@" ;;
  follow) cmd_follow ;;
  errors) cmd_errors "$@" ;;
  obs) cmd_obs "$@" ;;
  tailscale-install) cmd_tailscale_install "$@" ;;
  tailscale-up) cmd_tailscale_up "$@" ;;
  tailscale-status) cmd_tailscale_status ;;
  *) die "用法：service.sh install-node|build|start|stop|restart|wait-healthy|status|logs|follow|errors|obs|tailscale-*" ;;
esac
