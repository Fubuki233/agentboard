#!/usr/bin/env bash
# graceful-restart.sh - Redeploys Agentboard with zero interruption to running ACP chats.
#
# Modes:
#   default        : Builds client + restarts only agentboard.service (ACP chats & tmux keep running!)
#   --frontend-only: Builds client only (0 restarts, 0 interruption)
#   --rollout-acp  : Starts a new frozen ACP daemon generation and drains old active chats cleanly
#   --with-acp     : Waits until all ACP turns are idle, then restarts agentboard-acp.service + agentboard.service
set -euo pipefail

export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

FRONTEND_ONLY=0
ROLLOUT_ACP=0
WITH_ACP=0
FORCE_ACP=0
WAIT_TIMEOUT=180
POLL_INTERVAL=2
ACP_SOCKET="${AGENTBOARD_ACP_SOCKET:-$HOME/.agentboard/acp.sock}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --frontend-only)
      FRONTEND_ONLY=1
      shift
      ;;
    --rollout-acp)
      ROLLOUT_ACP=1
      shift
      ;;
    --with-acp)
      WITH_ACP=1
      shift
      ;;
    --force-acp)
      WITH_ACP=1
      FORCE_ACP=1
      shift
      ;;
    --timeout)
      WAIT_TIMEOUT="$2"
      shift 2
      ;;
    *)
      echo "Usage: $0 [--frontend-only] [--rollout-acp] [--with-acp] [--force-acp] [--timeout seconds]" >&2
      exit 1
      ;;
  esac
done

cd /shared/agentboard
echo "[deploy] Building production client bundle..."
bun run build

if [[ "$FRONTEND_ONLY" -eq 1 ]]; then
  echo "[deploy] Frontend-only build complete. No service restart required."
  exit 0
fi

if [[ "$ROLLOUT_ACP" -eq 1 ]]; then
  echo "[deploy] Rolling out new versioned ACP generation (existing active chats stay on old version)..."
  bun scripts/rollout-acp.ts
elif [[ "$WITH_ACP" -eq 1 ]]; then
  start_ts=$(date +%s)
  while [[ -S "$ACP_SOCKET" && "$FORCE_ACP" -eq 0 ]]; do
    read -r active bg <<< "$(
      curl -fsS --max-time 2 --unix-socket "$ACP_SOCKET" "http://localhost/health" 2>/dev/null \
        | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('activeTurns', 0), d.get('backgroundTasks', 0))" 2>/dev/null \
        || echo "-1 0"
    )"
    if [[ "$active" == "-1" || ( "$active" == "0" && "$bg" == "0" ) ]]; then
      break
    fi
    now_ts=$(date +%s)
    elapsed=$((now_ts - start_ts))
    if (( elapsed >= WAIT_TIMEOUT )); then
      echo "[deploy] Timed out after ${WAIT_TIMEOUT}s waiting for ${active} active turn(s) and ${bg} background task(s); aborting ACP restart." >&2
      exit 2
    fi
    echo "[deploy] Waiting for ${active} active turn(s) and ${bg} background task(s) to finish (${elapsed}s/${WAIT_TIMEOUT}s)..."
    sleep "$POLL_INTERVAL"
  done
  echo "[deploy] Restarting agentboard-acp.service..."
  systemctl --user restart agentboard-acp.service
fi

echo "[deploy] Restarting agentboard.service (ACP chats stay alive in agentboard-acp.service)..."
systemctl --user restart agentboard.service
echo "[deploy] Deploy complete."
