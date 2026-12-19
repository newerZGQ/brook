#!/usr/bin/env bash
# Build and run the Brook app image on the Docker host.
#
# Usage:
#   deploy/docker/run.sh [up|build|restart|down|logs] [--port 18787]
#
# Environment overrides:
#   BROOK_IMAGE           image tag (default: brook:0.4.0)
#   BROOK_CONTAINER       container name (default: brook)
#   BROOK_PUBLISH_PORT    host port (default: 18787)
#   BROOK_DATA_VOLUME     Docker volume for app data (default: brook-data)
#   DOCKER                container CLI (default: docker; can be podman)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

ACTION="${1:-up}"
if [[ "$ACTION" == --* ]]; then
  ACTION="up"
else
  shift || true
fi

PORT="${BROOK_PUBLISH_PORT:-18787}"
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
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

DOCKER="${DOCKER:-docker}"
IMAGE="${BROOK_IMAGE:-brook:0.4.0}"
CONTAINER="${BROOK_CONTAINER:-brook}"
VOLUME="${BROOK_DATA_VOLUME:-brook-data}"

command -v "$DOCKER" >/dev/null 2>&1 || {
  echo "error: $DOCKER was not found in PATH" >&2
  exit 1
}

case "$ACTION" in
  build)
    "$DOCKER" build -t "$IMAGE" -f Dockerfile "$REPO_ROOT"
    echo "Built $IMAGE"
    ;;
  up|restart)
    "$DOCKER" build -t "$IMAGE" -f Dockerfile "$REPO_ROOT"
    "$DOCKER" rm -f "$CONTAINER" >/dev/null 2>&1 || true
    "$DOCKER" volume create "$VOLUME" >/dev/null
    "$DOCKER" run -d \
      --name "$CONTAINER" \
      --init \
      --restart unless-stopped \
      -p "${PORT}:8787" \
      -v "${VOLUME}:/data" \
      -e BROOK_APP_DATA=/data \
      -e BROOK_HOST=0.0.0.0 \
      -e BROOK_PORT=8787 \
      -e BROOK_WEB_DIST=/app/apps/web/dist \
      "$IMAGE" >/dev/null
    ready=""
    health=""
    for _ in $(seq 1 60); do
      health="$("$DOCKER" inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$CONTAINER" 2>/dev/null || true)"
      if [[ "$health" == "healthy" ]]; then
        ready=1
        break
      fi
      if [[ "$health" == "exited" || "$health" == "dead" ]]; then
        break
      fi
      sleep 1
    done
    if [[ -z "$ready" ]]; then
      echo "error: $CONTAINER did not become healthy (status: ${health:-unknown})" >&2
      "$DOCKER" logs --tail 80 "$CONTAINER" >&2 || true
      exit 1
    fi
    echo "Brook is running as container '$CONTAINER'"
    echo "  Local URL: http://127.0.0.1:${PORT}/"
    host_ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
    if [[ -n "$host_ip" ]]; then
      echo "  LAN URL:   http://${host_ip}:${PORT}/"
    fi
    echo "App data volume: $VOLUME (mounted at /data)"
    echo "Default agent profiles use the built-in fake agent. Real DSH requires a DSH"
    echo "runtime and DSH_HOME in the deployment layer; see deploy/README.md."
    ;;
  down)
    "$DOCKER" rm -f "$CONTAINER" >/dev/null 2>&1 || true
    echo "Stopped $CONTAINER (data volume $VOLUME was preserved)."
    ;;
  logs)
    exec "$DOCKER" logs -f "$CONTAINER"
    ;;
  *)
    echo "usage: $0 [up|build|restart|down|logs] [--port 18787]" >&2
    exit 2
    ;;
esac
