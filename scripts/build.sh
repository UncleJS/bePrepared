#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 UncleJS
# =============================================================================
# build.sh — Build or rebuild bePrepared container images (no restart)
# =============================================================================
#
# USAGE
#   ./scripts/build.sh [api] [worker] [frontend] [dev]
#
#   No arguments builds the three prod images (api, worker, frontend).
#   "dev" builds the dev workspace image (Containerfile.dev).
#   To build and restart in one go use ./scripts/rebuild.sh.
#
# ENV VARS
#   JOB, PORT_OFFSET   parallel instance (see scripts/common.sh)
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/common.sh
source "$SCRIPT_DIR/common.sh"

TARGETS=()
for arg in "$@"; do
  case "$arg" in
    api|worker|frontend|dev) TARGETS+=("$arg") ;;
    -h|--help)
      echo "Usage: ./scripts/build.sh [api] [worker] [frontend] [dev]"
      echo ""
      echo "Builds container images without restarting anything."
      echo "  No arguments  build api, worker and frontend (prod)"
      echo "  dev           build the dev workspace image"
      echo ""
      echo "Env: JOB=<slug> PORT_OFFSET=<n> build a parallel instance's images."
      exit 0
      ;;
    *) echo "Unknown argument: $arg (valid: api, worker, frontend, dev)"; exit 1 ;;
  esac
done
[[ "${#TARGETS[@]}" -eq 0 ]] && TARGETS=(api worker frontend)

cd "$PROJECT_ROOT"
for svc in "${TARGETS[@]}"; do
  echo "==> Building image: $svc"
  build_image "$svc"
done
echo "==> Built: ${TARGETS[*]}"
