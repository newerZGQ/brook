#!/usr/bin/env bash
# Build and run Brook directly on this machine.
#
# Usage:
#   deploy/local/run.sh [start|restart|stop|status|logs|test] [options]
#
# Actions:
#   start     Build and start Brook in the background (default)
#   restart   Stop the running local process, then build and start it again
#   stop      Stop the local process (application data is preserved)
#   status    Show process, URL, app data, and health
#   logs      Follow the local process log
#   test      Run the full build and test suite (pnpm verify)
#
# Options:
#   --port N          Listen port (default: 18788, env BROOK_PORT)
#   --host HOST       Bind host (default: 127.0.0.1, env BROOK_HOST)
#   --app-data DIR    Application data directory (default: ./app-data)
#   --no-build        Reuse existing build output instead of running pnpm build
#   --foreground      Run in the foreground instead of backgrounding (start only)
#   -h, --help        Show this help
#
# Environment:
#   BROOK_PORT, BROOK_HOST, BROOK_APP_DATA, BROOK_LOCAL_STATE_DIR
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

usage() {
  cat <<'USAGE'
Build and run Brook directly on this machine.

Usage:
  deploy/local/run.sh [start|restart|stop|status|logs|test] [options]

Actions:
  start     Build and start Brook in the background (default)
  restart   Stop the running local process, then build and start it again
  stop      Stop the local process (application data is preserved)
  status    Show process, URL, app data, and health
  logs      Follow the local process log
  test      Run the full build and test suite (pnpm verify)

Options:
  --port N          Listen port (default: 18788, env BROOK_PORT)
  --host HOST       Bind host (default: 127.0.0.1, env BROOK_HOST)
  --app-data DIR    Application data directory (default: ./app-data)
  --no-build        Reuse existing build output instead of running pnpm build
  --foreground      Run in the foreground instead of backgrounding (start only)
  -h, --help        Show this help

Environment:
  BROOK_PORT, BROOK_HOST, BROOK_APP_DATA, BROOK_LOCAL_STATE_DIR
USAGE
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

ACTION="${1:-start}"
if [[ "$ACTION" == --* ]]; then
  ACTION="start"
else
  shift || true
fi

case "$ACTION" in
  start|up|restart|stop|status|logs|test) ;;
  *)
    echo "unknown action: $ACTION" >&2
    usage >&2
    exit 2
    ;;
esac
if [[ "$ACTION" == "up" ]]; then
  ACTION="start"
fi

HOST="${BROOK_HOST:-127.0.0.1}"
PORT="${BROOK_PORT:-18788}"
APP_DATA="${BROOK_APP_DATA:-$REPO_ROOT/app-data}"
NO_BUILD=0
FOREGROUND=0
STATE_DIR="${BROOK_LOCAL_STATE_DIR:-$REPO_ROOT/.local/local-run}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port)
      PORT="${2:?--port needs a value}"
      shift 2
      ;;
    --port=*)
      PORT="${1#*=}"
      shift
      ;;
    --host)
      HOST="${2:?--host needs a value}"
      shift 2
      ;;
    --host=*)
      HOST="${1#*=}"
      shift
      ;;
    --app-data)
      APP_DATA="${2:?--app-data needs a value}"
      shift 2
      ;;
    --app-data=*)
      APP_DATA="${1#*=}"
      shift
      ;;
    --no-build)
      NO_BUILD=1
      shift
      ;;
    --foreground)
      FOREGROUND=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
  echo "error: invalid port: $PORT" >&2
  exit 2
fi
PORT=$((10#$PORT))

if [[ "$APP_DATA" != /* ]]; then
  APP_DATA="$REPO_ROOT/$APP_DATA"
fi

PID_FILE="$STATE_DIR/brook.pid"
PORT_FILE="$STATE_DIR/brook.port"
HOST_FILE="$STATE_DIR/brook.host"
APP_DATA_FILE="$STATE_DIR/brook.app-data"
LOG_FILE="$STATE_DIR/brook.log"

mkdir -p "$STATE_DIR"

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

require_node() {
  command -v node >/dev/null 2>&1 || {
    echo "error: node was not found in PATH" >&2
    exit 1
  }
  if ! node -e '
    const [a, b, c] = process.versions.node.split(".").map(Number);
    process.exit(a > 24 || (a === 24 && (b > 22 || (b === 22 && c >= 3))) ? 0 : 1);
  '; then
    echo "error: Node.js 24.22.3+ is required (current: $(node --version)); the bundled DSH SDK runtime needs it" >&2
    exit 1
  fi
}

ensure_dependencies() {
  if [[ -d node_modules && -d apps/server/node_modules ]]; then
    return
  fi
  command -v pnpm >/dev/null 2>&1 || {
    echo "error: pnpm was not found in PATH" >&2
    exit 1
  }
  echo "Installing workspace dependencies..."
  pnpm install --frozen-lockfile
}

build_app() {
  if [[ "$NO_BUILD" == "1" ]]; then
    if [[ ! -f apps/server/dist/main.js || ! -f apps/web/dist/index.html ]]; then
      echo "error: build output is missing; remove --no-build or run pnpm build" >&2
      exit 1
    fi
    return
  fi
  command -v pnpm >/dev/null 2>&1 || {
    echo "error: pnpm was not found in PATH" >&2
    exit 1
  }
  echo "Building Brook..."
  pnpm build
}

is_running() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  return 0
}

running_pid() {
  cat "$PID_FILE" 2>/dev/null || true
}

stop_process() {
  if ! is_running; then
    if check_health; then
      echo "error: Brook is responding on port $PORT but its pid is not visible in this shell namespace." >&2
      echo "Stop the process or background job that started it." >&2
      exit 1
    fi
    rm -f "$PID_FILE" "$PORT_FILE" "$HOST_FILE" "$APP_DATA_FILE"
    echo "Brook local process is not running."
    return 0
  fi
  local pid
  pid="$(running_pid)"
  local cmdline=""
  cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  if [[ -n "$cmdline" && "$cmdline" != *"apps/server/dist/main.js"* ]]; then
    echo "error: pid $pid is not this Brook server; refusing to kill it" >&2
    echo "cmdline: $cmdline" >&2
    exit 1
  fi
  echo "Stopping Brook local process (pid $pid)..."
  kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 40); do
    if ! kill -0 "$pid" 2>/dev/null; then
      break
    fi
    sleep 0.25
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -KILL "$pid" 2>/dev/null || true
    sleep 0.2
  fi
  rm -f "$PID_FILE" "$PORT_FILE" "$HOST_FILE" "$APP_DATA_FILE"
  echo "Stopped Brook local process."
}

health_url() {
  local check_host="$HOST"
  if [[ "$check_host" == "0.0.0.0" || "$check_host" == "::" || "$check_host" == "[::]" ]]; then
    check_host="127.0.0.1"
  fi
  printf 'http://%s:%s/api/health' "$check_host" "$PORT"
}

check_health() {
  local url
  url="$(health_url)"
  node -e '
    fetch(process.argv[1], { signal: AbortSignal.timeout(2000) })
      .then((response) => process.exit(response.ok ? 0 : 1))
      .catch(() => process.exit(1));
  ' "$url" >/dev/null 2>&1
}

active_app_data() {
  local health
  local url
  health="$(health_url)"
  url="${health%/api/health}/api/system"
  node -e '
    fetch(process.argv[1], { signal: AbortSignal.timeout(2000) })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (data && typeof data.appDataDir === "string" && data.appDataDir) {
          console.log(data.appDataDir);
          process.exit(0);
        }
        process.exit(1);
      })
      .catch(() => process.exit(1));
  ' "$url" 2>/dev/null || true
}

wait_for_health() {
  local pid="$1"
  local url
  url="$(health_url)"
  for _ in $(seq 1 80); do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "error: Brook exited before becoming healthy" >&2
      tail -n 80 "$LOG_FILE" >&2 || true
      rm -f "$PID_FILE" "$PORT_FILE" "$HOST_FILE" "$APP_DATA_FILE"
      exit 1
    fi
    if check_health; then
      return 0
    fi
    sleep 0.25
  done
  echo "error: Brook did not become healthy at $url" >&2
  tail -n 80 "$LOG_FILE" >&2 || true
  stop_process >/dev/null 2>&1 || true
  exit 1
}

print_urls() {
  local local_url_host="$HOST"
  if [[ "$local_url_host" == "0.0.0.0" || "$local_url_host" == "::" || "$local_url_host" == "[::]" ]]; then
    local_url_host="127.0.0.1"
  fi
  echo "  Local URL: http://${local_url_host}:${PORT}/"
  if [[ "$HOST" == "0.0.0.0" || "$HOST" == "::" || "$HOST" == "[::]" ]]; then
    local host_ip=""
    host_ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
    if [[ -n "$host_ip" ]]; then
      echo "  LAN URL:   http://${host_ip}:${PORT}/"
    fi
  fi
}

run_foreground() {
  echo "Starting Brook in the foreground on ${HOST}:${PORT}"
  echo "App data: $APP_DATA"
  echo "Press Ctrl+C to stop."
  echo
  exec env \
    BROOK_APP_DATA="$APP_DATA" \
    BROOK_HOST="$HOST" \
    BROOK_PORT="$PORT" \
    BROOK_WEB_DIST="$REPO_ROOT/apps/web/dist" \
    node "$REPO_ROOT/apps/server/dist/main.js"
}

# Keep the previous run's log so a shutdown line or crash trace survives the
# next start instead of being truncated away by `> "$LOG_FILE"`.
preserve_previous_log() {
  if [[ -f "$LOG_FILE" && -s "$LOG_FILE" ]]; then
    cp -f "$LOG_FILE" "$LOG_FILE.prev" 2>/dev/null || true
  fi
}

# Launch the server in its own session and process group, print its pid.
#
# `nohup ... &` plus `disown` only ignores SIGHUP and edits the shell job table:
# the server keeps the caller's session and process group. Tools that tear down
# the command range they started (for example the DSH bash tool, which signals
# the command's whole process group once its session is disposed) then kill
# Brook as well, hours after the start command returned. `setsid` puts the
# server in a fresh session and process group, so it only ends when the server
# exits or the host stops it.
#
# setsid may fork when the caller is already a process group leader, so the
# real pid is written by the new session leader right before it execs node.
launch_detached() {
  local node_bin pid=""
  node_bin="$(command -v node)"
  if command -v setsid >/dev/null 2>&1; then
    setsid bash -c '
      pid_file="$1"; shift
      echo "$$" >"$pid_file"
      exec env "$@"
    ' _ "$PID_FILE" \
      BROOK_APP_DATA="$APP_DATA" \
      BROOK_HOST="$HOST" \
      BROOK_PORT="$PORT" \
      BROOK_WEB_DIST="$REPO_ROOT/apps/web/dist" \
      "$node_bin" "$REPO_ROOT/apps/server/dist/main.js" \
      </dev/null >"$LOG_FILE" 2>&1 &
    disown "$!" 2>/dev/null || true
    for _ in $(seq 1 100); do
      if [[ -s "$PID_FILE" ]]; then
        pid="$(tr -d '[:space:]' <"$PID_FILE" 2>/dev/null || true)"
        [[ "$pid" =~ ^[0-9]+$ ]] && break
      fi
      sleep 0.05
    done
    if [[ ! "$pid" =~ ^[0-9]+$ ]]; then
      echo "error: could not determine the launched Brook pid" >&2
      return 1
    fi
    printf '%s\n' "$pid"
    return 0
  fi
  # No setsid available: keep the previous nohup behaviour.
  nohup env \
    BROOK_APP_DATA="$APP_DATA" \
    BROOK_HOST="$HOST" \
    BROOK_PORT="$PORT" \
    BROOK_WEB_DIST="$REPO_ROOT/apps/web/dist" \
    "$node_bin" "$REPO_ROOT/apps/server/dist/main.js" \
    </dev/null >"$LOG_FILE" 2>&1 &
  pid="$!"
  disown "$pid" 2>/dev/null || true
  printf '%s\n' "$pid"
}

start_process() {
  if is_running; then
    echo "Brook local process is already running (pid $(running_pid)). Use restart or stop." >&2
    exit 1
  fi
  if check_health; then
    echo "Brook is already responding on ${HOST}:${PORT}. Use another --port or stop the existing process." >&2
    exit 1
  fi
  rm -f "$PID_FILE" "$PORT_FILE" "$HOST_FILE" "$APP_DATA_FILE"
  mkdir -p "$APP_DATA"
  preserve_previous_log
  echo "Starting Brook on ${HOST}:${PORT}..."
  echo "App data: $APP_DATA"
  echo "Log file: $LOG_FILE"
  local pid
  if ! pid="$(launch_detached)"; then
    exit 1
  fi
  echo "$pid" > "$PID_FILE"
  echo "$PORT" > "$PORT_FILE"
  echo "$HOST" > "$HOST_FILE"
  echo "$APP_DATA" > "$APP_DATA_FILE"
  wait_for_health "$pid"
  echo "Brook is running locally (pid $pid)"
  print_urls
  local active_data
  active_data="$(active_app_data)"
  echo "  App data:  ${active_data:-$APP_DATA}"
  if [[ -n "$active_data" && "$active_data" != "$APP_DATA" ]]; then
    echo "  Launch dir: $APP_DATA"
  fi
  echo "  Log file:  $LOG_FILE"
  echo "  Stop with: $0 stop"
}

show_status() {
  local port="$PORT"
  local host="$HOST"
  local app_data="$APP_DATA"
  [[ -f "$PORT_FILE" ]] && port="$(cat "$PORT_FILE")"
  [[ -f "$HOST_FILE" ]] && host="$(cat "$HOST_FILE")"
  [[ -f "$APP_DATA_FILE" ]] && app_data="$(cat "$APP_DATA_FILE")"
  PORT="$port"
  HOST="$host"
  APP_DATA="$app_data"
  local healthy=0
  if check_health; then
    healthy=1
  fi
  if is_running; then
    local pid
    pid="$(running_pid)"
    local health="unhealthy"
    if [[ "$healthy" == "1" ]]; then
      health="healthy"
    fi
    echo "Brook local process: running (pid $pid, health: $health)"
    print_urls
    local active_data=""
    if [[ "$healthy" == "1" ]]; then
      active_data="$(active_app_data)"
    fi
    echo "  App data: ${active_data:-$app_data}"
    if [[ -n "$active_data" && "$active_data" != "$app_data" ]]; then
      echo "  Launch dir: $app_data"
    fi
    echo "  Log file: $LOG_FILE"
  elif [[ "$healthy" == "1" ]]; then
    echo "Brook local process: running (health: healthy; pid is not visible in this shell namespace)"
    print_urls
    local active_data
    active_data="$(active_app_data)"
    echo "  App data: ${active_data:-$app_data}"
    if [[ -n "$active_data" && "$active_data" != "$app_data" ]]; then
      echo "  Launch dir: $app_data"
    fi
    echo "  Log file: $LOG_FILE"
  else
    echo "Brook local process: not running"
  fi
}

# ---------------------------------------------------------------------------
# Actions
# ---------------------------------------------------------------------------

case "$ACTION" in
  stop)
    stop_process
    ;;
  status)
    show_status
    ;;
  logs)
    if [[ ! -f "$LOG_FILE" ]]; then
      echo "no local log file yet: $LOG_FILE" >&2
      exit 1
    fi
    exec tail -n 100 -f "$LOG_FILE"
    ;;
  test)
    require_node
    ensure_dependencies
    pnpm verify
    ;;
  start)
    require_node
    ensure_dependencies
    build_app
    if [[ "$FOREGROUND" == "1" ]]; then
      run_foreground
    else
      start_process
    fi
    ;;
  restart)
    require_node
    ensure_dependencies
    stop_process
    build_app
    if [[ "$FOREGROUND" == "1" ]]; then
      run_foreground
    else
      start_process
    fi
    ;;
esac
