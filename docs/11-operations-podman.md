# 11 — Operations: Podman

![License](https://img.shields.io/badge/license-CC_BY--NC--SA_4.0-lightgrey?style=flat-square)
![Doc Type](https://img.shields.io/badge/doc-operations-orange?style=flat-square)
![Status](https://img.shields.io/badge/status-stable-brightgreen?style=flat-square)
![Updated](https://img.shields.io/badge/updated-2026--04--14-informational?style=flat-square)

---

## Table of Contents

1. [Prerequisites](#1-prerequisites)
2. [First-Run Setup](#2-first-run-setup)
3. [Quadlet Unit Files](#3-quadlet-unit-files)
4. [Service Management](#4-service-management)
5. [Logs](#5-logs)
6. [Database Operations](#6-database-operations)
7. [Updates and Rebuilds](#7-updates-and-rebuilds)
   - [MariaDB version upgrades](#mariadb-version-upgrades)
8. [Backup and Restore](#8-backup-and-restore)
9. [Environment Variables Reference](#9-environment-variables-reference)
10. [Troubleshooting](#10-troubleshooting)

---

## 1. Prerequisites

[↑ TOC](#table-of-contents)

- Podman ≥ 4.8 (rootless)
- systemd user session (`loginctl enable-linger $USER` for boot persistence)
- Bun ≥ 1.1 (build host only — not needed inside containers)
- `~/.config/containers/systemd/` directory exists

```bash
# Verify podman
podman --version

# Enable linger (survives logout/reboot)
loginctl enable-linger $USER

# Create Quadlet directory
mkdir -p ~/.config/containers/systemd
```

---

## 2. First-Run Setup

[↑ TOC](#table-of-contents)

```bash
# 1. Clone or extract the project
cd ~/bePrepared

# 2. Copy and edit secrets (one operator file)
cp .env.example .env
# Edit .env — set DB password, ports, AUTH_SECRET, etc.
# install.sh runs scripts/split-env.sh to write .env.db / .env.api /
# .env.worker / .env.frontend so each container only sees what it needs.

# 3. Run the install script (handles steps 3–6 automatically)
./scripts/install.sh
```

`install.sh` builds all three container images, installs Quadlet unit files, starts MariaDB, migrates, seeds reference data, then starts API/worker/frontend. Pass `--skip-seed` to skip seeding on reinstalls.

To run the steps manually instead:

```bash
# Build container images
podman build -f deploy/Containerfile.api      -t beprepared-api:latest .
podman build -f deploy/Containerfile.worker   -t beprepared-worker:latest .
podman build -f deploy/Containerfile.frontend -t beprepared-frontend:latest .

./scripts/split-env.sh

# Install Quadlet units (substitute this checkout for %%REPO_DIR%%)
REPO_DIR="$(pwd)"
WORKER_HEALTH_MMIN=30
mkdir -p ~/.config/containers/systemd
for f in deploy/quadlet/*.container deploy/quadlet/*.pod deploy/quadlet/*.volume; do
  sed -e "s|%%REPO_DIR%%|${REPO_DIR}|g" \
      -e "s|%%WORKER_HEALTH_MMIN%%|${WORKER_HEALTH_MMIN}|g" \
      "$f" > ~/.config/containers/systemd/"$(basename "$f")"
done

# Reload systemd, start DB only, migrate + seed, then start app services
systemctl --user daemon-reload
systemctl --user start beprepared-pod beprepared-db
# Wait ~5s for MariaDB to initialise
podman exec beprepared-api bun run db:migrate   # uses one-shot API image if needed
podman exec beprepared-api bun run db:seed:reference
systemctl --user start beprepared-api beprepared-worker beprepared-frontend
```

---

## 3. Quadlet Unit Files

[↑ TOC](#table-of-contents)

All unit files live in `deploy/quadlet/`. After copying to `~/.config/containers/systemd/`, systemd generates `.service` files automatically on `daemon-reload`.

### `beprepared.pod`

```ini
[Pod]
PodName=beprepared
PublishPort=127.0.0.1:@FRONTEND_HOST_PORT@:9999
PublishPort=127.0.0.1:@API_HOST_PORT@:9995

[Install]
WantedBy=default.target
```

The `@FRONTEND_HOST_PORT@` and `@API_HOST_PORT@` placeholders are filled in by `scripts/install.sh` from `scripts/common.sh` (main install: `127.0.0.1:10090` for the frontend, `127.0.0.1:10091` for the API; registered range 10090–10099). With `JOB=<slug> PORT_OFFSET=<n>` every host port is shifted by `n` for a parallel instance. MariaDB (3306) is never published.

### `beprepared-db.container`

```ini
[Unit]
Description=bePrepared MariaDB
After=beprepared-pod.service

[Container]
Image=docker.io/library/mariadb:12.3
Pod=beprepared.pod
ContainerName=beprepared-db
EnvironmentFile=%%REPO_DIR%%/.env.db
Environment=MARIADB_AUTO_UPGRADE=1
Volume=beprepared-db.volume:/var/lib/mysql:Z
Environment=MARIADB_ROOT_PASSWORD=${DB_ROOT_PASSWORD}
Environment=MARIADB_DATABASE=${DB_NAME}
Environment=MARIADB_USER=${DB_USER}
Environment=MARIADB_PASSWORD=${DB_PASSWORD}

[Service]
Restart=on-failure

[Install]
WantedBy=beprepared-pod.service
```

### `beprepared-api.container`

```ini
[Unit]
Description=bePrepared API
After=beprepared-db.container

[Container]
Image=localhost/beprepared-api:latest
Pod=beprepared.pod
ContainerName=beprepared-api
EnvironmentFile=%h/0_opencode/bePrepared/.env

[Service]
Restart=on-failure

[Install]
WantedBy=beprepared-pod.service
```

### `beprepared-worker.container`

```ini
[Unit]
Description=bePrepared Worker (15 min scheduler)
After=beprepared-api.container

[Container]
Image=localhost/beprepared-worker:latest
Pod=beprepared.pod
ContainerName=beprepared-worker
EnvironmentFile=%h/0_opencode/bePrepared/.env
PodmanArgs=--read-only
PodmanArgs=--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=64m
PodmanArgs=--security-opt=no-new-privileges
PodmanArgs=--cap-drop=all

[Service]
Restart=on-failure

[Install]
WantedBy=beprepared-pod.service
```

### `beprepared-frontend.container`

```ini
[Unit]
Description=bePrepared Frontend
After=beprepared-api.container

[Container]
Image=localhost/beprepared-frontend:latest
Pod=beprepared.pod
ContainerName=beprepared-frontend
EnvironmentFile=%h/0_opencode/bePrepared/.env
PodmanArgs=--read-only
PodmanArgs=--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=64m
PodmanArgs=--security-opt=no-new-privileges
PodmanArgs=--cap-drop=all

[Service]
Restart=on-failure

[Install]
WantedBy=beprepared-pod.service
```

---

## 4. Service Management

[↑ TOC](#table-of-contents)

Use the scripts in `scripts/` for common operations, or run the underlying `systemctl` commands directly.

```bash
# Start everything
./scripts/start.sh
# or: systemctl --user start beprepared-pod

# Stop everything
./scripts/stop.sh
# or: systemctl --user stop beprepared-pod

# Restart full pod
./scripts/restart.sh
# or: systemctl --user restart beprepared-pod

# Restart one service (e.g. after rebuild)
./scripts/restart.sh api
# or: systemctl --user restart beprepared-api

# Check health (all units + API /health + frontend)
./scripts/status.sh

# Raw status of a unit
systemctl --user status beprepared-api
systemctl --user status beprepared-db
systemctl --user status beprepared-worker
systemctl --user status beprepared-frontend

# List all beprepared units
systemctl --user list-units 'beprepared*'

# Enable auto-start on boot (requires linger)
systemctl --user enable beprepared-pod
```

---

## 5. Logs

[↑ TOC](#table-of-contents)

```bash
# Follow all bePrepared unit logs (live tail)
./scripts/logs.sh

# Follow a specific service
./scripts/logs.sh api
./scripts/logs.sh worker
./scripts/logs.sh db

# Last 100 lines of API, no follow
./scripts/logs.sh api -n 100

# API logs since midnight
./scripts/logs.sh api --since today

# Raw journalctl equivalents
journalctl --user -u beprepared-api -f
journalctl --user -u beprepared-worker -f
journalctl --user -u beprepared-db -f
journalctl --user -u 'beprepared*' --since today
journalctl --user -u beprepared-api -n 100
```

---

## 6. Database Operations

[↑ TOC](#table-of-contents)

### Run migrations

```bash
./scripts/db.sh migrate
# or: podman exec -it beprepared-api bun run db:migrate
```

### Run seeds (idempotent)

```bash
./scripts/db.sh seed
# or: podman exec -it beprepared-api bun run db:seed
```

### Migrate then seed in one step

```bash
./scripts/db.sh migrate+seed
```

### Open a MariaDB shell

```bash
podman exec -it beprepared-db mariadb \
  -u $DB_USER -p$DB_PASSWORD $DB_NAME
```

### Check table row counts

```sql
SELECT table_name, table_rows
FROM information_schema.tables
WHERE table_schema = 'beprepared'
ORDER BY table_name;
```

---

## 7. Updates and Rebuilds

[↑ TOC](#table-of-contents)

```bash
# Full update: git pull → rebuild all → restart → migrate → status check
./scripts/update.sh

# Already on the right commit, skip pull
./scripts/update.sh --skip-pull

# Rebuild a single service after a targeted code change
./scripts/rebuild.sh api
./scripts/rebuild.sh worker
./scripts/rebuild.sh frontend

# Rebuild all three manually
./scripts/rebuild.sh
```

Manual steps (equivalent to `update.sh`):

```bash
# 1. Pull latest code
git pull

# 2. Rebuild images
podman build -f deploy/Containerfile.api      -t beprepared-api:latest .
podman build -f deploy/Containerfile.worker   -t beprepared-worker:latest .
podman build -f deploy/Containerfile.frontend -t beprepared-frontend:latest .

# 3. Restart affected services
systemctl --user restart beprepared-api
systemctl --user restart beprepared-worker
systemctl --user restart beprepared-frontend

# 4. Run any new migrations
podman exec -it beprepared-api bun run db:migrate

# 5. Run post-restart verification checks
./scripts/status.sh
```

Images are tagged `:latest` locally — no registry required.

### MariaDB version upgrades

The MariaDB image is pinned once, as `DB_IMAGE` in `scripts/common.sh` (currently `docker.io/library/mariadb:12.3`, the LTS release). When `update.sh` or `install.sh` copies the Quadlet units, it rewrites their MariaDB `Image=` line to that value. To move to a new version, change `DB_IMAGE`, commit, and run `./scripts/update.sh` on the server. When the database runs a different image (from `podman inspect` of `beprepared-db`, or the installed unit if the container doesn't exist), `update.sh`:

1. Stops with an error if `beprepared-db` isn't running, because it can't back up a stopped database.
2. Runs `./scripts/backup.sh`, which writes `backups/backup-<stamp>.sql.gz` from the old version.
3. Pulls the new image.
4. Restarts the stack. On its first start, the new version upgrades the data directory itself (`MARIADB_AUTO_UPGRADE=1` in the unit). It saves the system tables as `system_mysql_backup_<old-version>.sql.zst` in the volume first, then runs `mariadb-upgrade`.
5. Runs the migrations and status checks, then removes the old image if no other container uses it.

```mermaid
flowchart LR
  A[DB_IMAGE changed] --> B{beprepared-db running?}
  B -- no --> X[Stop: start the stack, rerun with --skip-pull]
  B -- yes --> C[backup.sh] --> D[podman pull] --> E[Restart: mariadb-upgrade] --> F[Migrate + status] --> G[Remove old image]
```

**First deploy of this change (11.4 → 12.3).** The `update.sh` already on the server predates the backup step, so pull by hand and let the new script run:

```bash
git pull
./scripts/update.sh --skip-pull
```

Check the result:

```bash
podman exec beprepared-db mariadb --version
podman logs beprepared-db 2>&1 | grep -E "upgrade|Backing up"
```

**Rollback.** An upgraded data directory can't be opened by the older version. To go back, set `DB_IMAGE` to the old image, stop the stack, remove the `beprepared-db` volume (this deletes the upgraded data), run `./scripts/install.sh` and `./scripts/start.sh`, then `./scripts/restore.sh backups/backup-<stamp>.sql.gz` with the backup taken before the upgrade. Changes made after the upgrade are lost.

---

## 8. Backup and Restore

[↑ TOC](#table-of-contents)

### TLS

Prod Quadlets publish the API and frontend as plain HTTP for a localhost household install. Do not expose ports 10091 or 10090 on a LAN or the internet without an external TLS reverse proxy. This repository does not terminate TLS.

### Backup (MariaDB dump)

`./scripts/backup.sh` writes a gzipped logical dump under `backups/` using `DB_USER`, `DB_PASSWORD`, and `DB_NAME` from the repo `.env`. That script is the supported backup. The database files themselves live in the named volume `beprepared-db.volume` (typically `systemd-beprepared-db` under the user Podman volume store), not in a bind mount under the repo.

```bash
./scripts/backup.sh
podman volume inspect systemd-beprepared-db
```

The manual equivalent of the script:

```bash
# Full dump
podman exec beprepared-db mariadb-dump \
  --single-transaction --quick \
  -u $DB_USER -p$DB_PASSWORD $DB_NAME \
  > backup-$(date +%Y%m%d-%H%M%S).sql

# Compress
gzip backup-*.sql
```

### Restore

Prefer the helper (stops API/worker, loads the dump, restarts, runs status):

```bash
./scripts/restore.sh backups/backup-YYYYMMDD-HHmmss.sql.gz
```

Manual equivalent:

```bash
# Stop API and worker first to prevent writes
systemctl --user stop beprepared-api beprepared-worker

# Restore dump
gunzip -c backup-YYYYMMDD-HHmmss.sql.gz | \
  podman exec -i beprepared-db mariadb \
  -u $DB_USER -p$DB_PASSWORD $DB_NAME

# Restart
systemctl --user start beprepared-api beprepared-worker
./scripts/status.sh
```

### Data volume location

MariaDB data is the named volume `beprepared-db.volume`, which Quadlet exposes as `systemd-beprepared-db`. It persists across container restarts and rebuilds. Use `./scripts/backup.sh` for a logical backup. To copy the raw volume, stop the database first and run `podman volume export systemd-beprepared-db`.

### Restore drill cadence (recommended)

Run a restore drill on a regular schedule (for example, monthly) to confirm backups are actually recoverable.

Suggested drill process:

1. Pick a recent compressed dump (`backup-*.sql.gz`) and record its filename.
2. Stop write-producing services:
   - `systemctl --user stop beprepared-api beprepared-worker`
3. Restore the selected dump using the restore command above.
4. Start services:
   - `systemctl --user start beprepared-api beprepared-worker`
5. Run verification checks:
   - `./scripts/status.sh`
6. Confirm data sanity with a small query set (example: key table counts, latest alerts/tasks rows).

Pass/fail criteria:

- Pass: restore completes without SQL errors, services are healthy, and core tables are readable.
- Fail: restore aborts, services fail checks, or critical tables are missing/inconsistent.

Record for each drill:

- dump filename and timestamp
- operator name
- duration
- result (pass/fail)
- follow-up actions for any failures

---

## 9. Environment Variables Reference

[↑ TOC](#table-of-contents)

Copy `.env.example` to `.env` and fill in values. `scripts/split-env.sh` (run by install/update) writes `.env.db`, `.env.api`, `.env.worker`, and `.env.frontend` from that file — edit only `.env`.

| Variable                             | Required | Default                  | Notes                                                                     |
| ------------------------------------ | -------- | ------------------------ | ------------------------------------------------------------------------- |
| `DB_HOST`                            | yes      | `127.0.0.1`              | Inside pod: use `127.0.0.1` (shared pod network)                          |
| `DB_PORT`                            | no       | `3306`                   |                                                                           |
| `DB_NAME`                            | yes      | `beprepared`             |                                                                           |
| `DB_USER`                            | yes      | —                        |                                                                           |
| `DB_PASSWORD`                        | yes      | —                        |                                                                           |
| `DB_ROOT_PASSWORD`                   | yes      | —                        | MariaDB container only                                                    |
| `DATABASE_URL`                       | yes      | —                        | `mysql://user:pass@host:3306/dbname`                                      |
| `PORT`                               | no       | `9995`                   | API listen port (internal)                                                |
| `VITE_API_URL`                       | no       | `http://localhost:10091` | Browser API base URL (baked at Vite build time); empty = instance default |
| `CORS_ORIGINS`                       | no       | `http://localhost:10090` | Comma-separated allowed browser origins; empty = instance default         |
| `ALLOW_LOCALHOST_CORS_IN_PRODUCTION` | no       | `true`                   | Localhost install default; set false for a public origin                  |
| `AUTH_SECRET`                        | yes      | —                        | Random secret for JWT signing; `openssl rand -base64 32`                  |
| `AUTH_ENABLED`                       | no       | `true`                   | Set `false` only for local dev (never in production)                      |
| `WORKER_INTERVAL_MS`                 | no       | `900000`                 | Alert worker interval (ms); default 15 min; max ~6 hours                  |
| `NODE_ENV`                           | no       | `production`             |                                                                           |

---

## 10. Troubleshooting

[↑ TOC](#table-of-contents)

### Degraded mode recovery runbook

Use this sequence when one or more services are unhealthy after restart, deploy, or host reboot.

```bash
# 1) Snapshot current status
systemctl --user list-units 'beprepared*'

# 2) Recover DB first (base dependency)
systemctl --user restart beprepared-db
journalctl --user -u beprepared-db -n 50

# 3) Recover API after DB is ready
systemctl --user restart beprepared-api
journalctl --user -u beprepared-api -n 50

# 4) Recover worker and frontend
systemctl --user restart beprepared-worker beprepared-frontend

# 5) Run post-restart checks
./scripts/status.sh
```

If checks fail repeatedly:

- Re-run migrations: `podman exec beprepared-api bun run db:migrate`
- Restart full pod: `systemctl --user restart beprepared-pod`
- Restore from latest validated backup (section 8) if data integrity is suspected

### API won't start — "Can't connect to DB"

```bash
# Check DB is up
systemctl --user status beprepared-db
# Wait for "ready for connections" in DB logs
journalctl --user -u beprepared-db -n 30
# Restart API after DB is ready
systemctl --user restart beprepared-api
```

### Port 10090 already in use

```bash
# Find conflicting process
ss -tlnp | grep 10090
# Host ports are set in scripts/common.sh; run a second copy on shifted ports with
# JOB=<slug> PORT_OFFSET=<n> ./scripts/install.sh, or free the port and restart
./scripts/restart.sh
```

### Quadlet units not found by systemd

```bash
# Verify files are in the right place
ls ~/.config/containers/systemd/
# Reload and check for parse errors
systemctl --user daemon-reload
systemctl --user status beprepared-pod
```

### Worker not generating alerts

```bash
# Check worker logs
journalctl --user -u beprepared-worker -n 50
# Worker runs at startup then every 15 minutes by default — restart to trigger immediately
systemctl --user restart beprepared-worker
```

### Container image outdated after code change

```bash
# Rebuild the specific image
podman build -f deploy/Containerfile.api -t beprepared-api:latest .
systemctl --user restart beprepared-api
```

---

_Content licensed under CC BY-NC-SA 4.0_
