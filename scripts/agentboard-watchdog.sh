#!/usr/bin/env bash
# agentboard-watchdog.sh - probe the live Agentboard web server; after consecutive
# failed probes, save the hung process's thread state for diagnosis, SIGKILL it and
# restart the unit. Run by agentboard-watchdog.timer (systemd user unit).
#
# Background: Bun 1.3.14 has hung with the main thread parked in a futex wait;
# SIGTERM is not handled then and systemd still reports the unit as running.
set -u

UNIT="${AGENTBOARD_WATCHDOG_UNIT:-agentboard.service}"
HOST="${HOSTNAME:-127.0.0.1}"
PORT="${PORT:-4040}"
URL="${AGENTBOARD_WATCHDOG_URL:-http://${HOST}:${PORT}/api/auth/status}"
TIMEOUT_S="${AGENTBOARD_WATCHDOG_TIMEOUT_S:-5}"
MAX_FAILS="${AGENTBOARD_WATCHDOG_MAX_FAILS:-2}"
GRACE_S="${AGENTBOARD_WATCHDOG_GRACE_S:-60}"
STATE_DIR="${AGENTBOARD_WATCHDOG_STATE_DIR:-$HOME/.agentboard}"
STATE_FILE="$STATE_DIR/watchdog.fails"
REPORT_ROOT="$STATE_DIR/hang-reports"

mkdir -p "$STATE_DIR"

reset_fails() { echo 0 > "$STATE_FILE"; }

# Only watch a running unit; manual stops and restarts are not hangs.
if [ "$(systemctl --user is-active "$UNIT" 2>/dev/null)" != "active" ]; then
  reset_fails
  exit 0
fi

PID="$(systemctl --user show -p MainPID --value "$UNIT" 2>/dev/null)"
if [ -z "$PID" ] || [ "$PID" = "0" ] || [ ! -d "/proc/$PID" ]; then
  reset_fails
  exit 0
fi

# Give a fresh process time to boot before judging it.
started_us="$(systemctl --user show -p ActiveEnterTimestampMonotonic --value "$UNIT" 2>/dev/null)"
now_us="$(awk '{printf "%d", $1 * 1000000}' /proc/uptime)"
if [ -n "$started_us" ] && [ "$started_us" -gt 0 ] && [ $(( (now_us - started_us) / 1000000 )) -lt "$GRACE_S" ]; then
  reset_fails
  exit 0
fi

# Any HTTP status means the event loop answered.
code="$(curl -s -o /dev/null -m "$TIMEOUT_S" -w '%{http_code}' "$URL" 2>/dev/null || true)"
if [ -n "$code" ] && [ "$code" != "000" ]; then
  reset_fails
  exit 0
fi

fails="$(cat "$STATE_FILE" 2>/dev/null || echo 0)"
fails=$(( ${fails:-0} + 1 ))
echo "$fails" > "$STATE_FILE"
echo "probe failed ($fails/$MAX_FAILS): $URL did not answer within ${TIMEOUT_S}s (pid $PID)"
if [ "$fails" -lt "$MAX_FAILS" ]; then
  exit 0
fi

# Hung: keep evidence before killing.
report="$REPORT_ROOT/$(date +%Y%m%d-%H%M%S)-pid$PID"
mkdir -p "$report"
{
  echo "unit=$UNIT pid=$PID url=$URL"
  date --iso-8601=seconds
  echo "--- threads: tid state comm wchan | syscall"
  for t in /proc/"$PID"/task/*; do
    tid="${t##*/}"
    printf '%s %s %s %s | %s\n' "$tid" \
      "$(awk '{print $3}' "$t/stat" 2>/dev/null)" \
      "$(cat "$t/comm" 2>/dev/null)" \
      "$(cat "$t/wchan" 2>/dev/null)" \
      "$(cat "$t/syscall" 2>/dev/null)"
  done
} > "$report/threads.txt" 2>&1
cat "/proc/$PID/status" > "$report/status.txt" 2>&1
ps -o pid,ppid,stat,etime,args --ppid "$PID" > "$report/children.txt" 2>&1
if command -v gdb >/dev/null 2>&1; then
  timeout 30 gdb -batch -p "$PID" -ex 'thread apply all bt' > "$report/gdb-bt.txt" 2>&1
fi
journalctl --user -u "$UNIT" -n 300 --no-pager > "$report/journal-tail.txt" 2>&1

echo "hang detected: saved $report; killing pid $PID and restarting $UNIT"
systemctl --user kill -s SIGKILL --kill-whom=main "$UNIT"
sleep 1
systemctl --user restart "$UNIT"
reset_fails
