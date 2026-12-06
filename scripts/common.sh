#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 UncleJS
# =============================================================================
# common.sh — shared names and ports for every bePrepared script
# =============================================================================
#
# Source it from the other scripts:  source "$SCRIPT_DIR/common.sh"
#
# Parallel instances
#   JOB=<slug>        suffix every name with -<slug> (pod, containers, units,
#                     images, volumes), so a second copy runs next to the main
#                     install without touching it.
#   PORT_OFFSET=<n>   added to every published host port (default 0).
#   Example: JOB=demo PORT_OFFSET=1000 ./scripts/install.sh
#
# Host ports
#   Registered range (00_repoMan): 10090-10099.
#   Every host port is published by a Quadlet PublishPort= line, bound to
#   127.0.0.1. The container-side ports never change (frontend 9999, API 9995).
#   MariaDB (3306) is never published; containers reach it on 127.0.0.1:3306
#   inside the pod.
# =============================================================================

PORT_RANGE=10090-10099

JOB="${JOB:-}"
if [[ -n "$JOB" && ! "$JOB" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
  echo "ERROR: JOB must be lowercase letters, digits and dashes (got: $JOB)" >&2
  exit 1
fi
# A slug that starts with a name part (beprepared-dev + -db ...) would produce
# names of the main install or of another instance.
if [[ "$JOB" =~ ^(beprepared|pod|db|api|worker|frontend|dev|volume)(-|$) ]]; then
  echo "ERROR: JOB must not start with a bePrepared name part (got: $JOB)" >&2
  exit 1
fi
PORT_OFFSET="${PORT_OFFSET:-0}"
if [[ ! "$PORT_OFFSET" =~ ^(0|[1-9][0-9]{0,4})$ ]] || (( PORT_OFFSET > 55000 )); then
  echo "ERROR: PORT_OFFSET must be an integer from 0 to 55000 (got: $PORT_OFFSET)" >&2
  exit 1
fi
SUFFIX="${JOB:+-$JOB}"

COMMON_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$COMMON_DIR")"
QUADLET_DIR="$HOME/.config/containers/systemd"
ENV_FILE="$PROJECT_ROOT/.env"

# ── Host ports (published on 127.0.0.1) ──────────────────────────────────────
# Prod stack (deploy/quadlet/beprepared.pod)
FRONTEND_HOST_PORT=10090
FRONTEND_HOST_PORT=$((FRONTEND_HOST_PORT + PORT_OFFSET))
API_HOST_PORT=10091
API_HOST_PORT=$((API_HOST_PORT + PORT_OFFSET))
# Dev stack (.quadlet/beprepared-dev-pod.pod)
DEV_FRONTEND_HOST_PORT=10092
DEV_FRONTEND_HOST_PORT=$((DEV_FRONTEND_HOST_PORT + PORT_OFFSET))
DEV_API_HOST_PORT=10093
DEV_API_HOST_PORT=$((DEV_API_HOST_PORT + PORT_OFFSET))

# ── Container-side ports (pod-internal, never shifted) ───────────────────────
FRONTEND_CTR_PORT=9999
API_CTR_PORT=9995

# ── Prod names ────────────────────────────────────────────────────────────────
POD_NAME="beprepared${SUFFIX}"
POD_SERVICE="beprepared${SUFFIX}-pod"
DB_CTR="beprepared-db${SUFFIX}"
API_CTR="beprepared-api${SUFFIX}"
WORKER_CTR="beprepared-worker${SUFFIX}"
FRONTEND_CTR="beprepared-frontend${SUFFIX}"
DB_VOLUME="systemd-beprepared-db${SUFFIX}"
API_IMAGE="localhost/beprepared-api${SUFFIX}:latest"
WORKER_IMAGE="localhost/beprepared-worker${SUFFIX}:latest"
FRONTEND_IMAGE="localhost/beprepared-frontend${SUFFIX}:latest"
# MariaDB LTS, pinned to major.minor. render_unit rewrites the units' mariadb
# Image= line to it; update.sh backs up the database before the version changes.
DB_IMAGE="docker.io/library/mariadb:12.3"
# Earlier pins; uninstall.sh removes them too if an upgrade left them behind.
OLD_DB_IMAGES=("docker.io/library/mariadb:11.4" "docker.io/library/mariadb:11")
BUN_BASE_IMAGE="docker.io/oven/bun:1.3.8-alpine"
PROD_SERVICES=("$POD_SERVICE" "$DB_CTR" "$API_CTR" "$WORKER_CTR" "$FRONTEND_CTR")

# ── Dev names ─────────────────────────────────────────────────────────────────
DEV_POD_NAME="beprepared-dev${SUFFIX}"
DEV_POD_SERVICE="beprepared-dev-pod${SUFFIX}-pod"
DEV_CTR="beprepared-dev${SUFFIX}"
DEV_DB_CTR="beprepared-dev-db${SUFFIX}"
DEV_VOLUME="systemd-beprepared-dev${SUFFIX}"
DEV_DB_VOLUME="systemd-beprepared-dev-db${SUFFIX}"
DEV_IMAGE="localhost/beprepared-dev${SUFFIX}:latest"
DEV_DB_IMAGE="$DB_IMAGE"
DEV_BASE_IMAGE="docker.io/oven/bun:1"
DEV_SERVICES=("$DEV_POD_SERVICE" "$DEV_DB_CTR" "$DEV_CTR")

# Generated per-service env files (written by split-env.sh, read by the units)
GENERATED_ENV_FILES=(.env.db .env.api .env.worker .env.frontend)

# Every name in the repo's units that takes the job suffix: "base suffixed".
# Matched as whole tokens only (not followed or preceded by a letter, digit,
# "_" or "-"), so beprepared-dev never rewrites beprepared-dev-db.
NAME_MAP=(
  "beprepared beprepared${SUFFIX}"
  "beprepared-pod beprepared${SUFFIX}-pod"
  "beprepared-db beprepared-db${SUFFIX}"
  "beprepared-api beprepared-api${SUFFIX}"
  "beprepared-worker beprepared-worker${SUFFIX}"
  "beprepared-frontend beprepared-frontend${SUFFIX}"
  "beprepared-dev beprepared-dev${SUFFIX}"
  "beprepared-dev-db beprepared-dev-db${SUFFIX}"
  "beprepared-dev-pod beprepared-dev-pod${SUFFIX}"
  "beprepared-dev-pod-pod beprepared-dev-pod${SUFFIX}-pod"
)

# sed arguments that apply NAME_MAP (empty without JOB).
name_sed_args() {
  [[ -z "$JOB" ]] && return 0
  local pair from to
  for pair in "${NAME_MAP[@]}"; do
    from="${pair% *}"
    to="${pair#* }"
    printf '%s\n' "-e" "s/(^|[^[:alnum:]_-])${from}([^[:alnum:]_-]|\$)/\\1${to}\\2/g"
    # A second pass catches a token right after another rewritten one.
    printf '%s\n' "-e" "s/(^|[^[:alnum:]_-])${from}([^[:alnum:]_-]|\$)/\\1${to}\\2/g"
  done
}

# Unit file name for this instance: beprepared-api.container -> beprepared-api-<job>.container
unit_file_name() {
  local base="$1" stem ext
  stem="${base%.*}"
  ext="${base##*.}"
  if [[ -z "$JOB" ]]; then
    echo "$base"
    return
  fi
  local args=()
  mapfile -t args < <(name_sed_args)
  echo "$(printf '%s' "$stem" | sed -E "${args[@]}").${ext}"
}

# Render one repo unit into the systemd user dir with names, ports and paths
# filled in. Extra sed expressions can be passed after the two paths.
render_unit() {
  local src="$1" dest_dir="$2"
  shift 2
  local args=()
  mapfile -t args < <(name_sed_args)
  local dest repo_dir db_image="$DB_IMAGE"
  dest="$dest_dir/$(unit_file_name "$(basename "$src")")"
  [[ "$(basename "$src")" == *-dev-* ]] && db_image="$DEV_DB_IMAGE"
  # Names first, then the repo path, so a path part is never renamed.
  repo_dir="$(printf '%s' "$PROJECT_ROOT" | sed -e 's/[|&\\]/\\&/g')"
  { if [[ "${#args[@]}" -gt 0 ]]; then sed -E "${args[@]}" "$src"; else cat "$src"; fi; } \
    | sed -E \
        -e "s|%%REPO_DIR%%|${repo_dir}|g" \
        -e "s|@FRONTEND_HOST_PORT@|${FRONTEND_HOST_PORT}|g" \
        -e "s|@API_HOST_PORT@|${API_HOST_PORT}|g" \
        -e "s|@DEV_FRONTEND_HOST_PORT@|${DEV_FRONTEND_HOST_PORT}|g" \
        -e "s|@DEV_API_HOST_PORT@|${DEV_API_HOST_PORT}|g" \
        -e "s|^Image=docker\.io/library/mariadb:.*$|Image=${db_image}|" \
        "$@" > "$dest" || return 1
  echo "$dest"
}

# Read one KEY=value from the repo .env (empty when missing).
env_get() {
  [[ -f "$ENV_FILE" ]] || return 0
  grep -E "^${1}=" "$ENV_FILE" | head -1 | cut -d= -f2- || true
}

# Browser-facing defaults for this instance, used when .env leaves them empty.
default_vite_api_url() { echo "http://localhost:${API_HOST_PORT}"; }
default_cors_origins() { echo "http://localhost:${FRONTEND_HOST_PORT}"; }

# Warn when an explicit .env URL points at a port other than this instance's
# host port (e.g. an .env copied from an older install or another instance).
# Usage: warn_port_mismatch KEY "value" expected_port
warn_port_mismatch() {
  local key="$1" value="$2" want="$3" url urls
  [[ -z "$value" ]] && return 0
  IFS=',' read -ra urls <<< "$value"
  for url in "${urls[@]}"; do
    if [[ "$url" =~ ^https?://(localhost|127\.0\.0\.1):([0-9]+) && "${BASH_REMATCH[2]}" != "$want" ]]; then
      echo "WARNING: .env $key=$url uses port ${BASH_REMATCH[2]}, but this instance publishes $want." >&2
      echo "         Leave $key empty in .env to use http://localhost:$want." >&2
    fi
  done
}

# ── Shared steps ──────────────────────────────────────────────────────────────

# Worker health window: 2x WORKER_INTERVAL_MS in minutes, at least 30.
worker_health_mmin() {
  local ms mmin
  ms="$(env_get WORKER_INTERVAL_MS)"
  ms="${ms:-900000}"
  mmin=$(( (ms * 2 + 59999) / 60000 ))
  [[ "$mmin" -lt 30 ]] && mmin=30
  echo "$mmin"
}

# Copy deploy/quadlet/* (prod) into the systemd user dir, rendered for this instance.
install_prod_units() {
  local mmin f dest
  mmin="$(worker_health_mmin)"
  mkdir -p "$QUADLET_DIR"
  for f in "$PROJECT_ROOT/deploy/quadlet/"*.pod "$PROJECT_ROOT/deploy/quadlet/"*.container \
           "$PROJECT_ROOT/deploy/quadlet/"*.volume; do
    [[ -e "$f" ]] || continue
    dest="$(render_unit "$f" "$QUADLET_DIR" -e "s|%%WORKER_HEALTH_MMIN%%|${mmin}|g")" \
      || { echo "ERROR: could not render $f" >&2; return 1; }
    echo "    $dest"
  done
  echo "    (worker health window: ${mmin} min)"
}

# Copy .quadlet/* (dev) into the systemd user dir, rendered for this instance.
install_dev_units() {
  local f dest
  mkdir -p "$QUADLET_DIR"
  for f in "$PROJECT_ROOT/.quadlet/"*.pod "$PROJECT_ROOT/.quadlet/"*.container \
           "$PROJECT_ROOT/.quadlet/"*.volume; do
    [[ -e "$f" ]] || continue
    dest="$(render_unit "$f" "$QUADLET_DIR")" || { echo "ERROR: could not render $f" >&2; return 1; }
    echo "    $dest"
  done
}

# Unit files this instance installs (prod + dev), as names in QUADLET_DIR.
all_unit_files() {
  local f
  for f in "$PROJECT_ROOT/deploy/quadlet/"*.{pod,container,volume} \
           "$PROJECT_ROOT/.quadlet/"*.{pod,container,volume}; do
    [[ -e "$f" ]] && unit_file_name "$(basename "$f")"
  done
}

# Build one image: api | worker | frontend | dev
build_image() {
  local svc="$1" vite
  case "$svc" in
    api)    podman build --label "app=beprepared${SUFFIX}" --build-arg "APP_LABEL=beprepared${SUFFIX}" -f "$PROJECT_ROOT/deploy/Containerfile.api" -t "$API_IMAGE" "$PROJECT_ROOT" ;;
    worker) podman build --label "app=beprepared${SUFFIX}" --build-arg "APP_LABEL=beprepared${SUFFIX}" -f "$PROJECT_ROOT/deploy/Containerfile.worker" -t "$WORKER_IMAGE" "$PROJECT_ROOT" ;;
    frontend)
      # Vite bakes the browser-facing API origin into the bundle at build time.
      vite="$(env_get VITE_API_URL)"
      warn_port_mismatch VITE_API_URL "$vite" "$API_HOST_PORT"
      vite="${vite:-$(default_vite_api_url)}"
      echo "    VITE_API_URL=$vite (baked into the frontend bundle)"
      podman build --label "app=beprepared${SUFFIX}" --build-arg "APP_LABEL=beprepared${SUFFIX}" --build-arg "VITE_API_URL=$vite" \
        -f "$PROJECT_ROOT/deploy/Containerfile.frontend" -t "$FRONTEND_IMAGE" "$PROJECT_ROOT" ;;
    dev)    podman build --label "app=beprepared${SUFFIX}" --build-arg "APP_LABEL=beprepared${SUFFIX}" -f "$PROJECT_ROOT/Containerfile.dev" -t "$DEV_IMAGE" "$PROJECT_ROOT" ;;
    *) echo "ERROR: unknown image: $svc (valid: api, worker, frontend, dev)" >&2; return 1 ;;
  esac
}

# Short service name for hints: beprepared-api-<job> -> api
svc_short() {
  local n="${1#beprepared-}"
  echo "${n%"$SUFFIX"}"
}
