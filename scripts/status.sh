#!/usr/bin/env bash
# =============================================================================
# status.sh — Quick health summary for all bePrepared prod services
# =============================================================================
#
# PURPOSE
#   Fast (~2 s) health check that covers: systemd unit active state for every
#   service, the API /health endpoint (which reads the modules table), and
#   the frontend HTTP response. Results are printed to stdout AND appended to
#   logs/healthcheck.log for audit purposes. Exits non-zero if any check fails
#   so it can be used as a post-deploy gate in scripts.
#
#   For deeper diagnostics (Podman HEALTHCHECK probe output, per-container error
#   hints, and detailed fix instructions) use healthcheck.sh instead.
#
# PREREQUISITES
#   - beprepared-pod and all member containers must be running
#   - logs/ directory writable at repo root (created automatically if missing)
#   - beprepared-api and beprepared-frontend containers must have wget available
#     (present in all official bePrepared images)
#
# PHASES
#   1. Args           — handle -h/--help; reject unknown flags
#   2. Env load       — source .env to read FRONTEND_PORT / PORT overrides
#   3. Log setup      — ensure logs/ directory exists; initialise helpers
#   4. Unit checks    — systemctl is-active for each unit in UNITS[]
#   5. Endpoint checks — /health (API) and / (frontend) probed from inside
#                        their respective containers via wget
#   6. Summary        — print pass/fail count and action hints
#   7. Log flush      — append the buffered run output to healthcheck.log
#
# FLAGS / ENV VARS
#   -h, --help     Print this help and exit
#
#   Frontend container port is fixed at 9999 (scripts/common.sh)
#   PORT           API container port (default: 9995); read from .env
#
# USAGE
#   ./scripts/status.sh
#
# EXAMPLES
#   ./scripts/status.sh              # run a health check
#   ./scripts/status.sh; echo $?     # check exit code in a pipeline
#
# Run from the project root.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/common.sh
source "$SCRIPT_DIR/common.sh"
LOG_DIR="$PROJECT_ROOT/logs"
LOG_FILE="$LOG_DIR/healthcheck.log"

# ── Args ──────────────────────────────────────────────────────────────────────
# No positional arguments. Only -h/--help is accepted; anything else is a typo.

for arg in "$@"; do
  case "$arg" in
    -h|--help)
      echo "Usage: ./scripts/status.sh"
      echo ""
      echo "Checks the health of all bePrepared systemd units, the API /health"
      echo "endpoint, and the frontend. Exits non-zero if any check fails."
      echo ""
      echo "Results are also appended to logs/healthcheck.log."
      echo ""
      echo "For deeper diagnostics (Podman health states, probe logs, descriptive"
      echo "errors) run: ./scripts/healthcheck.sh"
      exit 0
      ;;
    *) echo "Unknown argument: $arg"; exit 1 ;;
  esac
done

# ── Env load ──────────────────────────────────────────────────────────────────
# Source .env so that custom FRONTEND_PORT or PORT values override the defaults.
# This mirrors the container's runtime environment and prevents false failures
# when ports are changed from the defaults.

FRONTEND_PORT="$FRONTEND_CTR_PORT"
API_PORT="$API_CTR_PORT"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
    API_PORT="${PORT:-$API_CTR_PORT}"
fi

# ── Log setup ─────────────────────────────────────────────────────────────────
# Create the log directory if it doesn't exist. All output is buffered in
# LOG_LINES[] and flushed atomically at the end so each run appears as a single
# contiguous block in the log file.

mkdir -p "$LOG_DIR"

UNITS=("${PROD_SERVICES[@]}")
failures=0
RUN_TS="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
declare -a LOG_LINES=()

say() {
  echo "$1"
  LOG_LINES+=("$1")
}

fail_line() {
  failures=$((failures + 1))
  say "$1"
}

# ── Unit checks ───────────────────────────────────────────────────────────────
# systemctl is-active returns exit 0 for active units and non-zero otherwise.
# The --quiet flag suppresses output so we control the format.

check_unit() {
  local unit="$1"
  if systemctl --user is-active --quiet "$unit"; then
    say "  [ok]   unit active   : $unit"
  else
    fail_line "  [FAIL] unit inactive : $unit"
  fi
}

# ── Endpoint checks ───────────────────────────────────────────────────────────
# Probe endpoints from inside the containers (not from the host) so the check
# works even when ports are not published. wget is the only HTTP client
# guaranteed to be present in the minimal container images.

# GET an API path from inside the API container and print "<status> <body>".
# wget prints no body on an error status, so /health's 503 reason would be
# lost; bun (always present in the API image) keeps both.
api_get() {
  podman exec "$API_CTR" bun -e '
    const r = await fetch(process.argv[1], { signal: AbortSignal.timeout(8000) });
    console.log(r.status, (await r.text()).replace(/\s+/g, " "));
  ' "http://127.0.0.1:${API_PORT}$1" 2>/dev/null || true
}

check_api_health() {
  # /live = liveness (process only, no DB). /health = readiness (DB reachable, seeded modules).
  local live ready live_code ready_code
  live="$(podman exec "$API_CTR" \
    wget -qO- "http://127.0.0.1:${API_PORT}/live" 2>/dev/null || true)"
  live_code="$(echo "$live" | grep -oP '"status"\s*:\s*"\K[^"]+' || true)"
  if [[ "$live_code" == "ok" ]]; then
    say "  [ok]   api /live     : status=ok"
  else
    fail_line "  [FAIL] api /live     : status=${live_code:-no response}"
    say "         Hint: run ./scripts/healthcheck.sh for details"
  fi

  ready="$(api_get /health)"
  ready_code="$(echo "$ready" | grep -oP '"status"\s*:\s*"\K[^"]+' || true)"
  if [[ "$ready" == 200\ * && "$ready_code" == "ok" ]]; then
    say "  [ok]   api /health   : status=ok"
  elif echo "$ready" | grep -q 'db_not_seeded'; then
    say "  [warn] api /health   : not seeded (ok if --skip-seed)"
  else
    fail_line "  [FAIL] api /health   : status=${ready_code:-no response}"
    say "         Hint: run ./scripts/healthcheck.sh for details"
  fi
}

check_frontend() {
  # GET / from inside the frontend container. Any 2xx/3xx/4xx is considered
  # healthy (5xx or no response indicates the server is down).
  local code
  code="$(podman exec "$FRONTEND_CTR" \
    wget --server-response -q -O /dev/null "http://127.0.0.1:${FRONTEND_PORT}/" 2>&1 \
    | grep -oP 'HTTP/[0-9.]+ \K[0-9]+' | head -1 || true)"
  if [[ "$code" =~ ^[234] ]]; then
    say "  [ok]   frontend      : HTTP ${code} on :${FRONTEND_PORT}"
  else
    fail_line "  [FAIL] frontend      : HTTP ${code:-no response} on :${FRONTEND_PORT}"
    say "         Hint: run ./scripts/healthcheck.sh for details"
  fi
}

say ""
say "==> bePrepared status check  [$RUN_TS]"
say ""

say "--- systemd units ---"
for unit in "${UNITS[@]}"; do
  check_unit "$unit"
done

say ""
say "--- endpoint checks ---"
check_api_health
check_frontend

# ── Summary ───────────────────────────────────────────────────────────────────
# Print a one-line verdict with action hints. The exit code at the end of the
# script reflects the failure count for use in CI pipelines.

say ""
if [[ "$failures" -eq 0 ]]; then
  say "==> All checks passed."
  say "    Frontend : http://localhost:${FRONTEND_HOST_PORT}"
  say "    API docs : http://localhost:${API_HOST_PORT}/docs"
else
  say "==> ${failures} check(s) failed."
  say "    Deep diagnostics : ./scripts/healthcheck.sh"
  say "    Logs             : ./scripts/logs.sh"
  say "    Restart          : ./scripts/restart.sh"
fi

# ── Log flush ─────────────────────────────────────────────────────────────────
# Write all buffered lines to the log file in one atomic append. A trailing
# blank line separates individual runs so the file is easy to grep or tail.

{
  for line in "${LOG_LINES[@]}"; do
    echo "$line"
  done
  echo ""
} >> "$LOG_FILE"

[[ "$failures" -eq 0 ]]
