#!/usr/bin/env bash
# =============================================================================
# install.sh — First-run setup: build images, install units, start, migrate
# =============================================================================
#
# PURPOSE
#   Full first-time installation of the bePrepared prod stack. Builds all three
#   container images from the Containerfiles in deploy/, installs the Quadlet
#   unit files to the systemd user directory, starts the pod, waits for MariaDB
#   to be ready at the application level (not just the root ping), runs Drizzle
#   migrations, optionally seeds reference data, and finally runs status.sh to
#   confirm everything is healthy.
#
#   Run this once on a fresh machine. For subsequent code updates use
#   update.sh; for teardown use uninstall.sh.
#
# PREREQUISITES  (checked: rootless podman, systemd user session)
#   - Podman installed and configured for rootless operation
#   - systemd user session active (loginctl enable-linger <user> if needed)
#   - .env present at repo root (cp .env.example .env, then set all values)
#   - deploy/Containerfile.{api,worker,frontend} present
#   - deploy/quadlet/*.{container,volume,pod} present
#
# PHASES
#   1. Args          — parse --skip-seed flag; handle -h/--help
#   2. Guards        — verify .env exists; abort early with clear instructions
#   3. Build images  — podman build for api, worker, and frontend
#   4. Quadlet sync  — cp Quadlet unit files to ~/.config/containers/systemd/
#   5. systemd reload — daemon-reload so systemd sees the new units
#   6. Start         — start beprepared-pod and all member services
#   7. DB wait       — poll MariaDB with the app credentials (not just a root
#                      ping) until the app DB and app user are ready
#   8. Migrate       — delegate to db.sh migrate
#   9. Seed          — delegate to db.sh seed (skipped if --skip-seed)
#  10. Verify        — delegate to status.sh
#
# FLAGS / ENV VARS
#   --skip-seed    Build, start, and migrate but skip seeding
#   --with-demo    Also load the demo household and admin user
#   -h, --help     Print this help and exit
#
#   DB_USER        Read from .env — used to verify app-level DB connectivity
#   DB_PASSWORD    Read from .env — used to verify app-level DB connectivity
#   DB_NAME        Read from .env — used to verify app-level DB connectivity
#
# USAGE
#   ./scripts/install.sh [--skip-seed] [--with-demo]
#
# EXAMPLES
#   ./scripts/install.sh              # full install including seed data
#   ./scripts/install.sh --skip-seed  # install without loading fixtures
#
# Run from the project root.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/common.sh
source "$SCRIPT_DIR/common.sh"
SKIP_SEED=false
WITH_DEMO=false

# ── Args ──────────────────────────────────────────────────────────────────────
# Parse flags before doing any work so --help exits cleanly without side effects.

for arg in "$@"; do
  case "$arg" in
    --skip-seed) SKIP_SEED=true ;;
    --with-demo) WITH_DEMO=true ;;
    -h|--help)
      echo "Usage: ./scripts/install.sh [--skip-seed] [--with-demo]"
      echo ""
      echo "Options:"
      echo "  --skip-seed   Build and start the pod but do not seed the database"
      echo "  --with-demo   Also load the demo household and admin user"
      echo "  -h, --help    Show this help message"
      echo ""
      echo "Env: JOB=<slug> PORT_OFFSET=<n> install a parallel instance (see scripts/common.sh)."
      exit 0
      ;;
    *) echo "Unknown argument: $arg"; exit 1 ;;
  esac
done

echo "==> bePrepared install.sh"
echo "    Project root : $PROJECT_ROOT"
echo "    Quadlet dir  : $QUADLET_DIR"
echo "    Skip seed    : $SKIP_SEED"
echo "    Instance     : ${JOB:-main} (port offset ${PORT_OFFSET})"
echo "    Host ports   : frontend 127.0.0.1:${FRONTEND_HOST_PORT}, API 127.0.0.1:${API_HOST_PORT}"
echo ""

# ── Prerequisites ─────────────────────────────────────────────────────────────
if ! command -v podman >/dev/null 2>&1; then
  echo "ERROR: podman not found."; exit 1
fi
if [[ "$(podman info --format '{{.Host.Security.Rootless}}' 2>/dev/null)" != "true" ]]; then
  echo "ERROR: podman must run rootless (as your user, without sudo)."; exit 1
fi
if ! systemctl --user show-environment >/dev/null 2>&1; then
  echo "ERROR: no systemd user session (try: loginctl enable-linger \"$USER\")."; exit 1
fi

# ── Guards ────────────────────────────────────────────────────────────────────
# Verify that the repo-local .env file exists before touching anything else.
# All DB credentials are read from it during the MariaDB-wait phase.

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: $ENV_FILE not found."
  echo "  cp .env.example .env"
  echo "  Then edit .env and set all required values."
  exit 1
fi

# ── Build images ──────────────────────────────────────────────────────────────
# build.sh builds api, worker and frontend. VITE_API_URL comes from .env, or
# defaults to this instance's API host port (scripts/common.sh).

echo "==> Building container images..."
"$SCRIPT_DIR/build.sh"
echo "==> Images built."

# ── Split env ─────────────────────────────────────────────────────────────────
# Operators edit one .env; containers load service-scoped files.

echo "==> Splitting .env into per-service files..."
"$SCRIPT_DIR/split-env.sh"

# ── Quadlet sync ──────────────────────────────────────────────────────────────
# Render deploy/quadlet/* into the systemd user-unit dir: %%REPO_DIR%% becomes
# this clone's path, @..._HOST_PORT@ the host ports from common.sh,
# %%WORKER_HEALTH_MMIN%% 2x WORKER_INTERVAL_MS in minutes (minimum 30), and
# with JOB set every name gets the -<job> suffix.

echo "==> Installing Quadlet units to $QUADLET_DIR..."
install_prod_units
echo "==> Units installed."

# ── systemd reload ────────────────────────────────────────────────────────────
echo "==> Reloading systemd user daemon..."
systemctl --user daemon-reload

# ── Start DB first ────────────────────────────────────────────────────────────
# Migrate before API/worker accept traffic so the first worker tick is not
# racing an empty schema.

echo "==> Starting pod and database..."
systemctl --user start "$POD_SERVICE" "$DB_CTR"

echo "==> Waiting for MariaDB to initialise (up to 120s)..."
DB_USER="$(env_get DB_USER)"
DB_PASSWORD="$(env_get DB_PASSWORD)"
DB_NAME="$(env_get DB_NAME)"
for i in $(seq 1 120); do
  if podman exec "$DB_CTR" mariadb -u "$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" \
       -e "SELECT 1;" 2>/dev/null | grep -q 1; then
    echo "==> MariaDB ready (app user + database verified)."
    break
  fi
  if [[ "$i" -eq 120 ]]; then
    echo "ERROR: MariaDB did not become ready in time."
    echo "  Check logs: journalctl --user -u $DB_CTR -n 50"
    exit 1
  fi
  echo "    ...waiting ($i/120)"
  sleep 1
done

echo "==> Running DB migrations..."
"$SCRIPT_DIR/db.sh" migrate

if [[ "$SKIP_SEED" == "false" ]]; then
  echo "==> Running reference seed..."
  "$SCRIPT_DIR/db.sh" seed-reference
  if [[ "$WITH_DEMO" == "true" ]]; then
    echo "==> Running demo seed..."
    "$SCRIPT_DIR/db.sh" seed-demo
  fi
else
  echo "==> Skipping DB seed (--skip-seed)."
fi

echo "==> Starting API, worker, and frontend..."
systemctl --user start "$API_CTR" "$WORKER_CTR" "$FRONTEND_CTR"

echo ""
echo "==> Verifying services..."
"$SCRIPT_DIR/status.sh"

echo ""
echo "    Frontend : http://localhost:${FRONTEND_HOST_PORT}"
echo "    API      : http://localhost:${API_HOST_PORT}"
