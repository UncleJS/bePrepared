#!/usr/bin/env bash
# Restore a gzipped MariaDB dump produced by scripts/backup.sh.
# Usage: ./scripts/restore.sh <backup.sql.gz>
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/common.sh
source "$SCRIPT_DIR/common.sh"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  echo "Usage: ./scripts/restore.sh <backup.sql.gz>"
  echo "Restores a dump made by scripts/backup.sh into the prod database."
  echo "Env: JOB=<slug> restores into that parallel instance."
  exit 0
fi

if [[ $# -lt 1 ]]; then
  echo "Usage: ./scripts/restore.sh <backup.sql.gz>"
  exit 1
fi

DUMP="$1"
if [[ ! -f "$DUMP" ]]; then
  echo "ERROR: Dump not found: $DUMP"
  exit 1
fi
if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: Missing $ENV_FILE"
  exit 1
fi

DB_USER="$(grep '^DB_USER=' "$ENV_FILE" | cut -d= -f2-)"
DB_PASSWORD="$(grep '^DB_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)"
DB_NAME="$(grep '^DB_NAME=' "$ENV_FILE" | cut -d= -f2-)"

echo "==> Stopping API and worker..."
systemctl --user stop "$API_CTR" "$WORKER_CTR"

echo "==> Restoring $DUMP into $DB_NAME..."
gunzip -c "$DUMP" | podman exec -i "$DB_CTR" mariadb \
  -u "$DB_USER" -p"$DB_PASSWORD" "$DB_NAME"

echo "==> Restarting API and worker..."
systemctl --user start "$API_CTR" "$WORKER_CTR"

echo "==> Verifying..."
"$SCRIPT_DIR/status.sh"
echo "==> Restore complete."
