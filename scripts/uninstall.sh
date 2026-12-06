#!/usr/bin/env bash
# SPDX-License-Identifier: CC-BY-NC-SA-4.0
# Copyright (C) 2026 UncleJS
# =============================================================================
# uninstall.sh — Remove everything bePrepared created to build and run
# =============================================================================
#
# PURPOSE
#   Stops the prod and dev stacks and removes what was needed to build and run
#   them. Covers both stacks in one run. Safe to call repeatedly.
#
# REMOVED BY DEFAULT
#   - systemd user services (stopped, failed state cleared)
#   - containers and pods (prod + dev, including infra containers)
#   - images built by the repo (api, worker, frontend, dev) and their
#     dangling build layers
#   - base images pulled for the repo (mariadb, bun) unless a container
#     still uses them
#   - the generated per-service env files (.env.db, .env.api, .env.worker,
#     .env.frontend); the operator's .env is kept
#
# KEPT BY DEFAULT (see flags)
#   - named volumes (database data)
#   - Quadlet units in ~/.config/containers/systemd/
#
# FLAGS
#   --purge            Also delete the named volumes (DATA LOSS)
#   --remove-quadlets  Also delete the Quadlet units and run daemon-reload
#   --keep-base-images Keep the pulled base images (mariadb, bun)
#   --remove-volumes   Old name for --purge
#   --remove-images    Accepted for compatibility (images are removed by default)
#   --yes              Accepted for compatibility (the script never prompts)
#   -h, --help         Print this help and exit
#
# ENV VARS
#   JOB=<slug>         Remove only that parallel instance (names with -<slug>)
#
# EXIT CODE
#   Non-zero if anything that should be gone is still there at the end.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/common.sh
source "$SCRIPT_DIR/common.sh"

PURGE=false
REMOVE_QUADLETS=false
KEEP_BASE=false

usage() {
  cat <<EOF
Usage: ./scripts/uninstall.sh [--purge] [--remove-quadlets] [--keep-base-images]

Stops bePrepared (prod + dev) and removes its services, containers, pods,
built images, pulled base images (unless in use) and generated env files.

Options:
  --purge             Also delete the named volumes (DATA LOSS)
  --remove-quadlets   Also delete the Quadlet units from $QUADLET_DIR
  --keep-base-images  Keep the pulled base images (mariadb, bun)
  -h, --help          Show this help message

Env: JOB=<slug> removes only that parallel instance.
--purge --remove-quadlets leaves nothing of this instance behind.
EOF
}

for arg in "$@"; do
  case "$arg" in
    --purge|--remove-volumes) PURGE=true ;;
    --remove-quadlets)        REMOVE_QUADLETS=true ;;
    --keep-base-images)       KEEP_BASE=true ;;
    --remove-images|--yes)    ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $arg"; usage; exit 1 ;;
  esac
done

SERVICES=("${PROD_SERVICES[@]}" "${DEV_SERVICES[@]}"
          "beprepared-db${SUFFIX}-volume" "beprepared-dev${SUFFIX}-volume" "beprepared-dev-db${SUFFIX}-volume")
CONTAINERS=("$DB_CTR" "$API_CTR" "$WORKER_CTR" "$FRONTEND_CTR" "$DEV_CTR" "$DEV_DB_CTR")
PODS=("$POD_NAME" "$DEV_POD_NAME")
IMAGES=("$API_IMAGE" "$WORKER_IMAGE" "$FRONTEND_IMAGE" "$DEV_IMAGE")
BASE_IMAGES=("$DB_IMAGE" "$DEV_DB_IMAGE" "${OLD_DB_IMAGES[@]}" "$BUN_BASE_IMAGE" "$DEV_BASE_IMAGE")
VOLUMES=("$DB_VOLUME" "$DEV_VOLUME" "$DEV_DB_VOLUME")
mapfile -t UNIT_FILES < <(all_unit_files)

echo "==> bePrepared uninstall.sh (instance: ${JOB:-main})"

echo "==> Stopping services..."
for unit in "${SERVICES[@]}"; do
  systemctl --user stop "$unit" >/dev/null 2>&1 || true
done

echo "==> Removing containers and pods..."
for ctr in "${CONTAINERS[@]}"; do
  podman rm -f --ignore "$ctr" >/dev/null 2>&1 || true
done
for pod in "${PODS[@]}"; do
  podman pod rm -f --ignore "$pod" >/dev/null 2>&1 || true
done

echo "==> Clearing failed systemd state..."
for unit in "${SERVICES[@]}"; do
  systemctl --user reset-failed "$unit" >/dev/null 2>&1 || true
done

echo "==> Removing built images..."
for img in "${IMAGES[@]}"; do
  if podman image exists "$img"; then
    podman rmi -f "$img" >/dev/null && echo "    removed: $img"
  fi
done
# Build cache layers of these builds (every stage carries this instance's
# label). -a also removes untagged intermediate layers no image uses.
podman image prune -a -f --filter "label=app=beprepared${SUFFIX}" >/dev/null 2>&1 || true

if [[ "$KEEP_BASE" == "true" ]]; then
  echo "==> Base images kept (--keep-base-images): ${BASE_IMAGES[*]}"
else
  echo "==> Removing base images not used by any container or other installed unit..."
  for img in $(printf '%s\n' "${BASE_IMAGES[@]}" | sort -u); do
    podman image exists "$img" || continue
    # Quadlet containers vanish when stopped, so also check the installed units
    # of other instances (main or other JOB copies) that still name the image.
    other_units=""
    if [[ -d "$QUADLET_DIR" ]]; then
      other_units="$(grep -lxF "Image=$img" "$QUADLET_DIR"/*.container 2>/dev/null \
        | while read -r u; do
            n="$(basename "$u")"
            printf '%s\n' "${UNIT_FILES[@]}" | grep -qxF "$n" || echo "$n"
          done || true)"
    fi
    if [[ -n "$(podman ps -a -q --filter "ancestor=$img")" ]]; then
      echo "    kept (in use by another container): $img"
    elif [[ -n "$other_units" ]]; then
      echo "    kept (named by other installed units: $(echo $other_units)): $img"
    else
      podman rmi "$img" >/dev/null 2>&1 && echo "    removed: $img" || echo "    kept (still referenced): $img"
    fi
  done
fi

echo "==> Removing generated env files..."
for f in "${GENERATED_ENV_FILES[@]}"; do
  if [[ -f "$PROJECT_ROOT/$f" ]]; then
    rm -f "${PROJECT_ROOT:?}/$f"
    echo "    removed: $f"
  fi
done

if [[ "$PURGE" == "true" ]]; then
  echo "==> Removing named volumes (--purge)..."
  for vol in "${VOLUMES[@]}"; do
    if podman volume exists "$vol"; then
      podman volume rm -f "$vol" >/dev/null && echo "    removed: $vol"
    fi
  done
else
  echo "==> Volumes kept: ${VOLUMES[*]}"
  echo "    Pass --purge to delete them (DATA LOSS)."
fi

if [[ "$REMOVE_QUADLETS" == "true" ]]; then
  echo "==> Removing Quadlet units from $QUADLET_DIR (--remove-quadlets)..."
  for f in "${UNIT_FILES[@]}"; do
    if [[ -f "$QUADLET_DIR/$f" ]]; then
      rm -f "${QUADLET_DIR:?}/$f"
      echo "    removed: $f"
    fi
  done
  systemctl --user daemon-reload
  for unit in "${SERVICES[@]}"; do
    systemctl --user reset-failed "$unit" >/dev/null 2>&1 || true
  done
else
  echo "==> Quadlet units kept in $QUADLET_DIR."
  echo "    Pass --remove-quadlets to delete them."
fi

# ── Leftover check ────────────────────────────────────────────────────────────
echo "==> Checking for leftovers..."
left=0
report() { echo "    LEFT: $1"; left=$((left + 1)); }

for ctr in "${CONTAINERS[@]}"; do
  if podman container exists "$ctr"; then report "container $ctr"; fi
done
for pod in "${PODS[@]}"; do
  if podman pod exists "$pod"; then report "pod $pod"; fi
done
for img in "${IMAGES[@]}"; do
  if podman image exists "$img"; then report "image $img"; fi
done
while read -r id; do
  if [[ -n "$id" ]]; then report "image layer $id (label app=beprepared${SUFFIX})"; fi
done < <(podman images -a -q --filter "label=app=beprepared${SUFFIX}" 2>/dev/null | sort -u)
for unit in "${SERVICES[@]}"; do
  if systemctl --user is-active --quiet "$unit" 2>/dev/null; then report "active service $unit"; fi
  if systemctl --user is-failed --quiet "$unit" 2>/dev/null; then report "failed service $unit"; fi
done
for f in "${GENERATED_ENV_FILES[@]}"; do
  if [[ -f "$PROJECT_ROOT/$f" ]]; then report "file $f"; fi
done
if [[ "$PURGE" == "true" ]]; then
  for vol in "${VOLUMES[@]}"; do
    if podman volume exists "$vol"; then report "volume $vol"; fi
  done
fi
if [[ "$REMOVE_QUADLETS" == "true" ]]; then
  for f in "${UNIT_FILES[@]}"; do
    if [[ -e "$QUADLET_DIR/$f" ]]; then report "unit $QUADLET_DIR/$f"; fi
  done
fi
# The repo creates no networks or secrets; flag any that carry its names.
while read -r n; do
  if [[ -n "$n" ]]; then report "network $n"; fi
done < <(podman network ls --format '{{.Name}}' | grep -xE "(systemd-)?beprepared(-dev)?${SUFFIX}" || true)
while read -r s; do
  if [[ -n "$s" ]]; then report "secret $s"; fi
done < <(podman secret ls --format '{{.Name}}' | grep -xE "beprepared(-dev)?(-db|-api|-worker|-frontend)?${SUFFIX}" || true)

if [[ "$left" -gt 0 ]]; then
  echo "==> Uninstall finished with ${left} leftover(s)."
  exit 1
fi
echo "==> Uninstall complete. Nothing of instance '${JOB:-main}' is left."
