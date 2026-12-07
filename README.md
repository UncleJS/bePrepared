# bePrepared

![License](https://img.shields.io/badge/license-CC_BY--NC--SA_4.0-lightgrey?style=flat-square)
![Monorepo](https://img.shields.io/badge/workspace-bun_monorepo-blue?style=flat-square)
![Deploy](https://img.shields.io/badge/deploy-podman_quadlet-orange?style=flat-square)

---

## Table of Contents

1. [Overview](#overview)
2. [Project Structure](#project-structure)
3. [Ports](#ports)
   - [Prod](#prod)
   - [Dev](#dev)
   - [Parallel instances](#parallel-instances)
4. [Scripts](#scripts)
5. [Documentation](#documentation)
6. [Development](#development)
7. [License](#license)

---

## Overview

bePrepared is a household preparedness platform with:

- `frontend/`: Vite + React Router SPA
- `api/`: Elysia + Drizzle backend
- `worker/`: scheduled alert processing worker
- `deploy/`: Podman/Quadlet deployment assets
- `docs/`: operator and architecture documentation set

The web UI starts in a dark theme. The sun/moon button in the top bar switches between dark and light, and the browser remembers the choice (`localStorage`). Date fields take typed `yyyy-MM-dd` values and also offer a keyboard-accessible calendar (arrow keys, PageUp/PageDown, Home/End, Escape).

[↑ Back to TOC](#table-of-contents)

---

## Project Structure

```text
api/        Backend API and data access
frontend/   Web application
worker/     Background alert worker
deploy/     Container and quadlet units
docs/       Full documentation set
scripts/    Operator automation scripts
```

[↑ Back to TOC](#table-of-contents)

---

## Ports

All host ports live in the registered range **10090–10099** (00_repoMan registry). They are set in one place, [`scripts/common.sh`](scripts/common.sh), and published only by Quadlet `PublishPort=` lines, bound to `127.0.0.1`. The ports inside the containers do not change (frontend 9999, API 9995). MariaDB (3306) is never published; the containers reach it on `127.0.0.1:3306` inside the pod.

### Prod

`deploy/quadlet/beprepared.pod`, installed by `scripts/install.sh`.

| Service                 | Host port | Container port | URL                    |
| ----------------------- | --------- | -------------- | ---------------------- |
| Frontend (Vite + React) | 10090     | 9999           | http://localhost:10090 |
| API (Elysia)            | 10091     | 9995           | http://localhost:10091 |
| MariaDB                 | —         | 3306           | pod-internal only      |

### Dev

`.quadlet/beprepared-dev-pod.pod`, installed by `scripts/dev.sh`.

| Service             | Host port | Container port | URL                         |
| ------------------- | --------- | -------------- | --------------------------- |
| Frontend (Vite dev) | 10092     | 9999           | http://localhost:10092      |
| API (Elysia)        | 10093     | 9995           | http://localhost:10093      |
| API Swagger docs    | 10093     | 9995           | http://localhost:10093/docs |
| MariaDB             | —         | 3306           | pod-internal only           |

### Parallel instances

`JOB=<slug> PORT_OFFSET=<n>` before any script runs a separate copy: every name gets the suffix `-<slug>` and `<n>` is added to each host port. For example, `JOB=demo PORT_OFFSET=1000 ./scripts/install.sh` serves its frontend on 11090 and its API on 11091. `JOB=demo ./scripts/uninstall.sh --purge --remove-quadlets` removes only that copy. The slug may not start with a name part (`dev`, `db`, `api`, `worker`, `frontend`, `pod`, `volume`, `beprepared`).

An `.env` made from an older `.env.example` may still set `VITE_API_URL=http://localhost:9995` and `CORS_ORIGINS=http://localhost:9999`. Leave both empty so they follow this instance's ports; `build.sh` and `split-env.sh` warn when they point elsewhere. Then run `./scripts/update.sh` to rebuild the frontend with the new API URL.

[↑ Back to TOC](#table-of-contents)

---

## Scripts

All scripts live in [`scripts/`](scripts/), work from any directory, support `-h`/`--help`, and only call `podman` and `systemctl --user`. Shared names and ports are in `scripts/common.sh`. More detail: [`scripts/README.md`](scripts/README.md).

| Script                                   | Does                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `install.sh`                             | Checks rootless Podman and the systemd user session, builds the prod images, renders `deploy/quadlet/*` into `~/.config/containers/systemd/`, runs `daemon-reload`, starts the pod, migrates and seeds.                                                                                                                  |
| `build.sh`                               | Builds the images (`api`, `worker`, `frontend`, or `dev`) without restarting anything.                                                                                                                                                                                                                                   |
| `start.sh`                               | Starts the prod pod and prints the URLs.                                                                                                                                                                                                                                                                                 |
| `stop.sh`                                | Stops the prod pod.                                                                                                                                                                                                                                                                                                      |
| `restart.sh`                             | `stop.sh` then `start.sh`; `restart.sh api` restarts one service.                                                                                                                                                                                                                                                        |
| `uninstall.sh`                           | Stops prod and dev and removes their services, containers, pods, built images, unused base images and generated env files. `--prod-only` / `--dev-only` limit it to one stack. Volumes and Quadlet units are kept unless `--purge` / `--remove-quadlets` is passed. Exits non-zero if anything is left.                   |
| `dev.sh`                                 | Renders `.quadlet/*`, rebuilds the dev image and restarts the dev pod.                                                                                                                                                                                                                                                   |
| `rebuild.sh`                             | Rebuilds images and restarts their services.                                                                                                                                                                                                                                                                             |
| `update.sh`                              | Pulls, re-renders units, rebuilds, migrates and restarts. When the MariaDB version changes it backs up the database first. **First deploy of the MariaDB 12.3 upgrade:** run `git pull`, then `./scripts/update.sh --skip-pull` (see [MariaDB version upgrades](docs/11-operations-podman.md#mariadb-version-upgrades)). |
| `status.sh`, `healthcheck.sh`, `logs.sh` | Health checks and logs.                                                                                                                                                                                                                                                                                                  |
| `db.sh`, `backup.sh`, `restore.sh`       | Migrations, seeds, database dump and restore.                                                                                                                                                                                                                                                                            |

[↑ Back to TOC](#table-of-contents)

---

## Documentation

Start with `docs/README.md`, then follow the numbered documents (`docs/01-...md` through `docs/20-...md`).
For Playwright setup, local seeded runs, and shard debugging, see `docs/e2e-testing.md`.

[↑ Back to TOC](#table-of-contents)

---

## Development

Everything runs in containers. Copy the env file once, then start the dev stack:

```bash
cp .env.example .env    # then set the passwords and secrets
./scripts/dev.sh        # frontend http://localhost:10092, API http://localhost:10093
```

The dev container runs migrations, the seed and all three dev servers. One-off commands run inside it:

```bash
podman exec -it beprepared-dev bun test
podman exec -it beprepared-dev bun run db:migrate
```

[↑ Back to TOC](#table-of-contents)

---

## License

Content licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).

[↑ Back to TOC](#table-of-contents)

---

_Content licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) · bePrepared Disaster Preparedness System_
