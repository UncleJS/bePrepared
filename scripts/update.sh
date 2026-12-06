#!/usr/bin/env bash
# =============================================================================
# update.sh — Pull latest code, rebuild images, migrate, restart, verify
# =============================================================================
#
# PURPOSE
#   Standard deployment update workflow for the prod stack. Pulls the latest
#   commit from the current branch, rebuilds all three container images,
#   restarts the pod so the new images take effect, runs any pending DB
#   migrations, and finishes with a status check. Each phase can be skipped
#   independently for manual or partial rollouts.
#
# PREREQUISITES
#   - Stack already installed (./scripts/install.sh run at least once)
#   - Git remote configured and credentials/SSH key in place for git pull
#   - Podman available; systemd user session active
#   - .env present at repo root with correct values
#
# PHASES
#   1. Args      — parse --skip-pull / --skip-migrate flags; handle -h/--help
#   2. Git pull  — git pull in the repo root (skipped with --skip-pull)
#   3. Rebuild   — delegate to rebuild.sh (all three images + restart each)
#   4. Restart   — delegate to restart.sh (full pod restart)
#   5. Migrate   — delegate to db.sh migrate (skipped with --skip-migrate)
#   6. Verify    — delegate to status.sh
#   A MariaDB version change (DB_IMAGE in common.sh) also backs up the database
#   first, pulls the new image, and removes the old image after the checks pass.
#
# FLAGS / ENV VARS
#   --skip-pull      Skip `git pull` — useful when deploying a manually
#                    checked-out commit or testing rebuild in isolation
#   --skip-migrate   Skip DB migrations — use when the update contains no
#                    schema changes and you want a faster rollout
#   -h, --help       Print this help and exit
#
#   (no additional env vars — all config is read by the delegated scripts)
#
# USAGE
#   ./scripts/update.sh [--skip-pull] [--skip-migrate]
#
# EXAMPLES
#   ./scripts/update.sh                          # standard update
#   ./scripts/update.sh --skip-pull              # rebuild without pulling
#   ./scripts/update.sh --skip-migrate           # update with no schema changes
#   ./scripts/update.sh --skip-pull --skip-migrate  # rebuild + restart only
#
# Run from the project root.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/common.sh
source "$SCRIPT_DIR/common.sh"
SKIP_PULL=false
SKIP_MIGRATE=false

# ── Args ──────────────────────────────────────────────────────────────────────
# Parse flags before executing any work so --help exits cleanly and flags are
# visible in the summary banner printed before the first phase runs.

for arg in "$@"; do
  case "$arg" in
    --skip-pull)    SKIP_PULL=true ;;
    --skip-migrate) SKIP_MIGRATE=true ;;
    -h|--help)
      echo "Usage: ./scripts/update.sh [--skip-pull] [--skip-migrate]"
      echo ""
      echo "Options:"
      echo "  --skip-pull      Skip 'git pull' (useful when already on desired commit)"
      echo "  --skip-migrate   Skip stopping API/worker and running DB migrations"
      echo "  -h, --help       Show this help message"
      echo ""
      echo "Steps performed:"
      echo "  1. git pull (unless --skip-pull)"
      echo "  2. Split .env into per-service files and sync Quadlet units"
      echo "  3. Rebuild all container images (api, worker, frontend)"
      echo "  4. Stop API/worker, migrate, then restart the pod (unless --skip-migrate)"
      echo "  5. Run status checks (/live and /health)"
      echo ""
      echo "When DB_IMAGE in scripts/common.sh names a new MariaDB version, it also"
      echo "backs up the database first (backups/), pulls the new image, and removes"
      echo "the old image after the status checks pass."
      exit 0
      ;;
    *) echo "Unknown argument: $arg"; exit 1 ;;
  esac
done

echo "==> bePrepared update.sh"
echo "    Skip pull    : $SKIP_PULL"
echo "    Skip migrate : $SKIP_MIGRATE"
echo ""

# ── Git pull ──────────────────────────────────────────────────────────────────
# Pull the latest commit from the configured remote. Uses `git -C` to ensure
# the pull targets the repo root even if the script is invoked from elsewhere.

if [[ "$SKIP_PULL" == "false" ]]; then
  echo "==> Pulling latest code..."
  git -C "$(dirname "$SCRIPT_DIR")" pull
  echo "==> Pull complete."
  echo ""
  # Continue with the pulled update.sh and common.sh: the copies already
  # loaded may be older (names, image versions, unit placeholders). Bash has
  # parsed this whole if-block, so the rewrite on disk can't garble it.
  next_args=(--skip-pull)
  [[ "$SKIP_MIGRATE" == "true" ]] && next_args+=(--skip-migrate)
  exec "$SCRIPT_DIR/update.sh" "${next_args[@]}"
fi

# ── MariaDB version change ────────────────────────────────────────────────────
# When common.sh names a different MariaDB image than the running database
# uses, back up first and pull the new image now. The restart below starts the
# new version, which upgrades the data directory (MARIADB_AUTO_UPGRADE=1 in the
# unit). A newer data directory can't go back to the old version: to roll
# back, restore this backup with ./scripts/restore.sh into a fresh volume.

# The running container says which image the data directory was last opened
# with. Without one (a stopped Quadlet container no longer exists), fall back
# to the installed unit, skipping an unrendered placeholder.
DB_UNIT_FILE="$QUADLET_DIR/$(unit_file_name beprepared-db.container)"
OLD_DB_IMAGE="$(podman container inspect "$DB_CTR" --format '{{.ImageName}}' 2>/dev/null || true)"
if [[ -z "$OLD_DB_IMAGE" ]]; then
  OLD_DB_IMAGE="$(sed -n 's/^Image=//p' "$DB_UNIT_FILE" 2>/dev/null | head -1 || true)"
  [[ "$OLD_DB_IMAGE" == *@* ]] && OLD_DB_IMAGE=""
fi
if [[ -n "$OLD_DB_IMAGE" && "$OLD_DB_IMAGE" != "$DB_IMAGE" ]]; then
  echo "==> MariaDB image changes: $OLD_DB_IMAGE -> $DB_IMAGE"
  if [[ "$(podman container inspect "$DB_CTR" --format '{{.State.Running}}' 2>/dev/null)" != "true" ]]; then
    echo "ERROR: $DB_CTR is not running, so it can't be backed up before the upgrade."
    echo "       Start the stack (./scripts/start.sh), then run this again with --skip-pull."
    exit 1
  fi
  echo "==> Backing up the database before the upgrade..."
  "$SCRIPT_DIR/backup.sh"
  echo "==> Pulling $DB_IMAGE..."
  podman pull "$DB_IMAGE"
  echo ""
else
  OLD_DB_IMAGE=""
fi

# ── Rebuild ───────────────────────────────────────────────────────────────────
# Rebuild all three prod images without restarting. Migrations run before
# the new API and worker accept traffic.

echo "==> Splitting .env into per-service files..."
"$SCRIPT_DIR/split-env.sh"

echo "==> Syncing Quadlet units..."
install_prod_units
systemctl --user daemon-reload
echo ""

echo "==> Rebuilding all container images (no restart yet)..."
"$SCRIPT_DIR/rebuild.sh" --no-restart
echo ""

# ── Migrate before traffic ────────────────────────────────────────────────────
# Stop API and worker so the new images are not serving against the old schema.
# db.sh migrate uses a one-shot of the new API image when the API unit is down,
# then the pod restart brings API, worker, and frontend up together.

if [[ "$SKIP_MIGRATE" == "false" ]]; then
  echo "==> Stopping API and worker before migrations..."
  systemctl --user stop "$API_CTR" "$WORKER_CTR"
  echo "==> Running DB migrations..."
  "$SCRIPT_DIR/db.sh" migrate
  echo ""
fi

# ── Restart ───────────────────────────────────────────────────────────────────
# Perform a full pod restart to ensure all services are running the freshly
# built images and that any inter-service connections are re-established.

echo "==> Restarting full pod..."
"$SCRIPT_DIR/restart.sh"
echo ""

# ── Verify ────────────────────────────────────────────────────────────────────
# Run a quick health check to confirm all services are up and responding after
# the update. Exits non-zero if any check fails.

echo "==> Running status checks..."
"$SCRIPT_DIR/status.sh"

# The checks passed (status.sh exits non-zero otherwise), so the old MariaDB
# image is no longer needed. Keep it if another container still uses it.
if [[ -n "$OLD_DB_IMAGE" ]]; then
  echo ""
  echo "==> MariaDB now runs $(podman exec "$DB_CTR" mariadb --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+-MariaDB' || echo "$DB_IMAGE")"
  # Quadlet containers vanish when stopped, so also check other installed units.
  other_unit="$(grep -lxF "Image=$OLD_DB_IMAGE" "$QUADLET_DIR"/*.container 2>/dev/null | head -1 || true)"
  if [[ -n "$(podman ps -a -q --filter "ancestor=$OLD_DB_IMAGE")" ]]; then
    echo "==> Kept $OLD_DB_IMAGE: another container still uses it"
  elif [[ -n "$other_unit" ]]; then
    echo "==> Kept $OLD_DB_IMAGE: $(basename "$other_unit") still names it"
  else
    podman rmi "$OLD_DB_IMAGE" >/dev/null 2>&1 && echo "==> Removed the old image $OLD_DB_IMAGE" || true
  fi
fi
