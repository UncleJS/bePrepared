#!/usr/bin/env bash
# =============================================================================
# dev.sh — Rebuild and restart the bePrepared dev stack
# =============================================================================
#
# PURPOSE
#   Single-command dev loop. Syncs Quadlet unit files, rebuilds the dev
#   container image from Containerfile.dev, tears down any running dev stack,
#   starts everything back up (pod → db → workspace), then blocks until both
#   the API (host port 10093) and the frontend (host port 10092) are accepting TCP
#   connections.
#
#   This is the only script needed during day-to-day development. Never run
#   this against prod containers — see deploy/ and scripts/rebuild.sh for prod.
#
# PREREQUISITES
#   - Podman installed and configured for rootless operation
#   - systemd user session active (loginctl enable-linger <user> if needed)
#   - .env present at repo root (cp .env.example .env, then fill in values)
#   - .quadlet/ unit files present in the repo root
#
# PHASES
#   1. Guards        — verify .env exists; abort if a stale host-level env file
#                      is detected at ~/.config/containers/systemd/<name>.env
#   2. Quadlet sync  — expand %%REPO_DIR%% in each unit file and copy to
#                      ~/.config/containers/systemd/; daemon-reload
#   3. Build         — podman build Containerfile.dev → beprepared-dev:latest
#   4. Restart       — stop existing units, remove stale pod, reset failed
#                      state, then start: pod → db (sleep 5 s) → workspace
#   5. Health wait   — poll host ports 10093 and 10092 until both answer or
#                      TIMEOUT (90 s) expires
#
# FLAGS / ENV VARS
#   (no CLI flags — this script always performs a full rebuild + restart)
#
#   PROJECT_NAME   Internal variable; set to "beprepared". Change only if the
#                  project is forked under a different name.
#   STALE_ENV      Path checked for existence:
#                  ~/.config/containers/systemd/<PROJECT_NAME>.env
#                  If found the script aborts — remove it and use repo .env.
#
# USAGE
#   ./scripts/dev.sh
#
# EXAMPLES
#   ./scripts/dev.sh                  # standard dev rebuild + restart
#
# Related files
#   Containerfile.dev           Image built in phase 3
#   scripts/start-dev.sh        Container entrypoint: migrate, seed, servers
#   .quadlet/                   Quadlet unit sources synced in phase 2
#   .env                        Runtime secrets and config (never committed)
#
# Run from the project root.
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/common.sh
source "$SCRIPT_DIR/common.sh"
STALE_ENV="${QUADLET_DIR}/beprepared.env"

for arg in "$@"; do
  case "$arg" in
    -h|--help)
      echo "Usage: ./scripts/dev.sh"
      echo ""
      echo "Syncs the dev Quadlet units (.quadlet/), rebuilds the dev image and"
      echo "restarts the dev pod. Host ports (127.0.0.1):"
      echo "  frontend ${DEV_FRONTEND_HOST_PORT}, API ${DEV_API_HOST_PORT}"
      echo ""
      echo "Env: JOB=<slug> PORT_OFFSET=<n> run a parallel dev instance."
      exit 0
      ;;
    *) echo "Unknown argument: $arg"; exit 1 ;;
  esac
done

cd "$PROJECT_ROOT"

# ── Guards ────────────────────────────────────────────────────────────────────
if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: Missing repo-local .env"
  echo "  Run: cp .env.example .env  (then fill in real values)"
  exit 1
fi

if [[ -f "${STALE_ENV}" ]]; then
  echo "ERROR: Stale host env file detected: ${STALE_ENV}"
  echo "  This file shadows the repo-local .env and must be removed."
  echo "  Remove it: rm \"${STALE_ENV}\""
  exit 1
fi

# ── Quadlet sync ──────────────────────────────────────────────────────────────
echo "→ Syncing quadlet files..."
install_dev_units
systemctl --user daemon-reload

# ── Build ─────────────────────────────────────────────────────────────────────
echo "→ Building dev container image..."
build_image dev

# ── Restart ───────────────────────────────────────────────────────────────────
echo "→ Restarting dev stack (pod → db → workspace)..."
systemctl --user stop "$DEV_CTR" "$DEV_DB_CTR" "$DEV_POD_SERVICE" 2>/dev/null || true
podman pod rm -f "$DEV_POD_NAME" 2>/dev/null || true
systemctl --user reset-failed "${DEV_POD_SERVICE}.service" 2>/dev/null || true
systemctl --user start "$DEV_POD_SERVICE"
sleep 2
systemctl --user start "$DEV_DB_CTR"
sleep 5   # allow MariaDB to initialise before the workspace container connects
systemctl --user start "$DEV_CTR"

# ── Wait ──────────────────────────────────────────────────────────────────────
echo "→ Waiting for dev servers (host ports ${DEV_API_HOST_PORT} + ${DEV_FRONTEND_HOST_PORT})..."
TIMEOUT=90
ELAPSED=0
until bash -c "echo >/dev/tcp/127.0.0.1/${DEV_API_HOST_PORT}" 2>/dev/null \
   && bash -c "echo >/dev/tcp/127.0.0.1/${DEV_FRONTEND_HOST_PORT}" 2>/dev/null; do
  sleep 2
  ELAPSED=$((ELAPSED + 2))
  if [[ ${ELAPSED} -ge ${TIMEOUT} ]]; then
    echo "Servers did not respond within ${TIMEOUT}s — check logs:"
    echo "  podman logs -f ${DEV_CTR}"
    break
  fi
  echo "  ... waiting (${ELAPSED}s)"
done

echo ""
echo "Dev stack is up!"
echo ""
echo "  Frontend  → http://localhost:${DEV_FRONTEND_HOST_PORT}"
echo "  API       → http://localhost:${DEV_API_HOST_PORT}"
echo "  Swagger   → http://localhost:${DEV_API_HOST_PORT}/docs"
echo ""
echo "Useful commands:"
echo "  podman logs -f ${DEV_CTR}"
echo "  podman exec -it ${DEV_CTR} bun run db:migrate"
echo "  podman exec -it ${DEV_CTR} bun run db:seed"
echo "  podman exec -it ${DEV_CTR} bun test"
