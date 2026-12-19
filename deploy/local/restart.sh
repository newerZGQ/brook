#!/usr/bin/env bash
# Restart Brook in the background on this machine.
#
# This wrapper is safe to run from a shell that can see the real server process
# (for example the DSH agent's danger-full-access shell). Unlike run.sh restart,
# it discovers the current listener by port instead of trusting a possibly
# namespace-local PID file, and it builds before stopping the old process.
#
# Usage:
#   deploy/local/restart.sh [--no-build] [--port N] [--host HOST] [--app-data DIR]
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

STATE_DIR="${BROOK_LOCAL_STATE_DIR:-$REPO_ROOT/.local/local-run}"
PORT="${BROOK_PORT:-}"
HOST="${BROOK_HOST:-}"
APP_DATA="${BROOK_APP_DATA:-}"
NO_BUILD=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-build)
      NO_BUILD=1
      shift
      ;;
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
    -h|--help)
      sed -n '2,13p' "$0"
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

# Preserve the settings of the current local run unless explicitly overridden.
[[ -z "$PORT" && -f "$STATE_DIR/brook.port" ]] && PORT="$(cat "$STATE_DIR/brook.port")"
[[ -z "$HOST" && -f "$STATE_DIR/brook.host" ]] && HOST="$(cat "$STATE_DIR/brook.host")"
[[ -z "$APP_DATA" && -f "$STATE_DIR/brook.app-data" ]] && APP_DATA="$(cat "$STATE_DIR/brook.app-data")"
PORT="${PORT:-18788}"
HOST="${HOST:-0.0.0.0}"
APP_DATA="${APP_DATA:-$REPO_ROOT/app-data}"
if [[ "$APP_DATA" != /* ]]; then APP_DATA="$REPO_ROOT/$APP_DATA"; fi
if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
  echo "error: invalid port: $PORT" >&2
  exit 2
fi
PORT=$((10#$PORT))

health_ok() {
  local check_host="$HOST"
  if [[ "$check_host" == "0.0.0.0" || "$check_host" == "::" || "$check_host" == "[::]" ]]; then
    check_host="127.0.0.1"
  fi
  node -e '
    fetch(process.argv[1], { signal: AbortSignal.timeout(2000) })
      .then((response) => process.exit(response.ok ? 0 : 1))
      .catch(() => process.exit(1));
  ' "http://${check_host}:${PORT}/api/health" >/dev/null 2>&1
}

listener_pids() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | sort -u || true
  elif command -v ss >/dev/null 2>&1; then
    ss -ltnp "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]\+' | cut -d= -f2 | sort -u || true
  fi
}

pids="$(listener_pids)"
if [[ -z "$pids" ]] && health_ok; then
  echo "error: Brook is responding on port $PORT but its listener PID is not visible in this namespace." >&2
  echo "Run this restart with host PID visibility (DSH: danger-full-access) or from the host shell." >&2
  exit 1
fi

for pid in $pids; do
  cmd="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  case "$cmd" in
    *"apps/server/dist/main.js"*) ;;
    *)
      echo "error: refusing to stop pid $pid; it is not the Brook server" >&2
      echo "cmdline: $cmd" >&2
      exit 1
      ;;
  esac
done

if [[ "$NO_BUILD" != "1" ]]; then
  echo "Building Brook..."
  pnpm build
fi

if [[ -n "$pids" ]]; then
  for pid in $pids; do
    echo "Stopping Brook server (pid $pid)..."
    kill -TERM "$pid" 2>/dev/null || true
  done
  for _ in $(seq 1 40); do
    alive=0
    for pid in $pids; do
      if kill -0 "$pid" 2>/dev/null; then alive=1; fi
    done
    [[ "$alive" == "0" ]] && break
    sleep 0.25
  done
  for pid in $pids; do
    if kill -0 "$pid" 2>/dev/null; then
      echo "Server pid $pid did not exit after SIGTERM; sending SIGKILL."
      kill -KILL "$pid" 2>/dev/null || true
    fi
  done
fi

# The PID and port files may belong to an older PID namespace. The new
# run.sh start rewrites them, but clear stale entries first so its running
# check cannot be fooled by them.
rm -f "$STATE_DIR/brook.pid" "$STATE_DIR/brook.port" "$STATE_DIR/brook.host" "$STATE_DIR/brook.app-data"

bash "$REPO_ROOT/deploy/local/run.sh" start --no-build --port "$PORT" --host "$HOST" --app-data "$APP_DATA"

check_host="$HOST"
if [[ "$check_host" == "0.0.0.0" || "$check_host" == "::" || "$check_host" == "[::]" ]]; then
  check_host="127.0.0.1"
fi
if ! health_ok; then
  echo "error: Brook did not become healthy at http://${check_host}:${PORT}/api/health" >&2
  exit 1
fi
echo "Brook restarted successfully at http://${check_host}:${PORT}/"
