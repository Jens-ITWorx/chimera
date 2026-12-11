# Chimera

**A self-hosted home for your PS4 and PS5 library, backups and transfers.**

Chimera keeps your game library, backup catalogue, transfer queue and console tools in one place. Run it as a protected browser app on a home server (Docker or Unraid), or as an Electron desktop app on Windows, macOS or Linux.

[Run with Docker](#quick-start) · [Explore the library](#explore-the-library) · [Operator guide](docs/OPERATOR_GUIDE.md)

![Chimera game library showing the fictional title Atlas of Echoes and filters for installed and backed-up games](docs/assets/library-demo.webp)

## Explore the library

Open **My games** to search by title or identifier and filter by platform, installation or backup state. Select a game to see its source and related records. These screenshots show the Gitea development build with a fictional title and no connected console.

<details>
<summary>See the setup and backup overview</summary>

![Chimera overview showing the server connection, game library, and backup coverage](docs/assets/overview-demo.webp)

</details>

> Chimera is an independent project. It is not affiliated with or endorsed by Sony Interactive Entertainment. Use it only with consoles, games, backups and homebrew you are allowed to manage.

## Contents

- [Features](#features)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [What works without a console](#what-works-without-a-console)
- [Safety model](#safety-model)
- [Documentation](#documentation)
- [Development](#development)
- [Project layout](#project-layout)
- [Security, contributing and license](#security-contributing-and-license)

## Features

| Area | What you get |
|---|---|
| Library | Discover PS4 and PS5 titles, keep regional variants and manual metadata, and see where every copy lives: on the console, on local storage or in a backup. |
| Backups | Catalogue backups, verify hashes, plan restores and keep rollback evidence. |
| Transfers | Durable upload, download and install queues with progress, retry, resume and provenance. |
| Console | Connect over FTP, check services, stage payloads and run console actions only after an explicit confirmation. |
| PS5 app | A companion app on the PS5 that browses the library, follows activity and confirms installs from the TV. |
| Media | Browse screenshots and clips, create previews, download media and optionally send it to a webhook. |
| Payloads and homebrew | Curated source metadata, hash checks, conflict detection and staged payload workflows. |
| Remote Play | Pair a restricted local helper that discovers, wakes, starts and monitors a native chiaki-ng session. |
| Trophies | Read-only import of your trophy history from PSN or an export, plus clearly labelled local progression plans. There is no PSN write or sync client. |
| Protection | Audit log for every changing action, scheduled maintenance, hash-verified replicas and a recovery vault. |
| Desktop tools | xAvatar, save management, package inspection and conversion helpers where their native prerequisites are installed. |

The interface is available in English (default) and Dutch.

## Quick start

> The current public source snapshot cannot start a server from a clean checkout because the console-location module is missing. The setup steps below describe a complete source checkout.

### Docker (home server)

Requirements: Docker with Compose, and an HTTPS reverse proxy for access from other devices.

```bash
git clone https://github.com/Jens-ITWorx/chimera.git
cd chimera
cp .env.example .env

# Secrets live outside the repository and outside the data folder.
mkdir -p /secure/chimera-secrets
openssl rand -base64 32 > /secure/chimera-secrets/master.key
openssl rand -base64 48 > /secure/chimera-secrets/bootstrap.token

# Edit .env: your HTTPS hostname, the two secret-file paths and your storage paths.
docker compose config
docker compose up --build -d
```

Open your HTTPS address, enter the one-time bootstrap token, create the administrator account and choose the storage folders Chimera may manage.

Chimera refuses to listen on a network address unless the HTTPS setup is complete (`CHIMERA_PUBLIC_ORIGIN`, `CHIMERA_TRUST_PROXY=1` and secure cookies). See the [operator guide](docs/OPERATOR_GUIDE.md) and [HTTPS setup](docs/HTTPS.md).

Check that it is running:

```bash
docker compose ps
curl http://127.0.0.1:1221/health/live
curl http://127.0.0.1:1221/health/ready
```

`/health/ready` returns HTTP 503 with `setup-required` until the administrator exists. Neither endpoint checks the console connection.

### Local server for evaluation

Without a reverse proxy, bind to loopback only:

```bash
npm ci
CHIMERA_DATA_DIR="$HOME/.local/share/chimera-evaluation" HOST=127.0.0.1 PORT=6967 npm run start:server
```

On Windows PowerShell:

```powershell
npm ci
$env:CHIMERA_DATA_DIR = Join-Path $env:LOCALAPPDATA "Chimera-evaluation"
$env:HOST = "127.0.0.1"
$env:PORT = "6967"
npm run start:server
```

Then open <http://127.0.0.1:6967>.

### Desktop app

```bash
npm ci
npm start
```

First steps in the app:

1. Add the console address and FTP ports under **Settings → Connection**.
2. Add one or more library or backup folders.
3. Connect from the dashboard and run a scan.
4. Review the preview and confirmation before any action that changes something.

Windows 10/11 is the main target for Windows-only helpers. FFPKG/UFS2 and exFAT image tools are unavailable on platforms without their native prerequisites.

## Configuration

All server settings come from environment variables; [.env.example](.env.example) lists them with safe example values.

| Variable | Purpose |
|---|---|
| `CHIMERA_PUBLIC_ORIGIN` | The exact HTTPS address users open. |
| `CHIMERA_ALLOWED_HOSTS` | Host names the server answers to. |
| `CHIMERA_SECRET_KEY_PATH` | 32-byte master key (base64 or hex) that encrypts stored secrets. |
| `CHIMERA_BOOTSTRAP_TOKEN_PATH` | One-time token for the first administrator login over the network. |
| `CHIMERA_DATA_PATH` | Database, settings, encrypted secrets, logs and caches. |
| `CHIMERA_*_PATH` | Mounted folders for downloads, backups, replicas, media, game libraries, payloads, imports and exports. |
| `CHIMERA_HOST_PORT` | Host port mapped to the container (default `1221`). |

Keep the data folder and the master key together in your own backups. Removing the Docker volume with `docker compose down -v` erases all state.

## What works without a console

You can try administrator setup, navigation, settings and local library features without a console. Console inventory, FTP transfers, media retrieval and console actions need a reachable console with compatible services.

Remote Play uses a separately installed native client on the paired computer; Chimera coordinates it but does not stream video in the browser.

## Safety model

Chimera treats every step of a console action as a separate state:

```text
observe → plan → confirm → stage → accepted → installed → launch verified
                         ↘ failure → rollback / recovery evidence
```

An accepted upload is not proof of installation, and an installation is not proof that the game starts. Changing actions keep their source hash, target, confirmation and rollback information. Expert server commands need a recent login and a time-limited expert grant.

See the [security policy](SECURITY.md) and [trophy scope](docs/TROPHY_SCOPE.md).

## Documentation

- [Operator guide](docs/OPERATOR_GUIDE.md) covers setup, storage, migrations and recovery.
- [HTTPS setup](docs/HTTPS.md) covers reverse-proxy configuration.
- [Deployment guide](docs/DEPLOYMENT.md) explains how to update and recover an installation.
- [Trophy scope](docs/TROPHY_SCOPE.md) describes the read-only trophy workflow.

Some operator documents are written in Dutch.

## Development

Requirements: Node.js 24 and npm 11. Docker is needed for container checks; a graphical session only for interactive Electron checks.

```bash
npm ci
npm run verify          # static checks and the full server test suite
npm run test:browser    # Playwright browser smoke tests
docker compose config
```

Tests use synthetic fixtures and never contact a real console, package installer or deployment target.

Some files are generated. Edit the source and rebuild:

| Generated | Source | Rebuild |
|---|---|---|
| `renderer/pork-web-shim.js` | `src/web-shim/pork-web-shim.js` | `npm run build:shim` |
| `renderer/styles/{pages,features,components,chimera-system}.css` | `src/styles/` | `npm run build:css` |
| Renderer modules marked *Generated from src/renderer/…* | `src/renderer/` | `npm run build:modal` |

A test fails when a generated file is out of date.

## Project layout

```text
main.js, preload.js      Electron main process and the renderer bridge
server.js                Headless server entry point
renderer/                Desktop and browser interface
src/server/              Authenticated HTTP/WebSocket server and command registry
src/services/            Library, backup, transfer, console and recovery services
src/database/            Explicit database migrations
companion/               PS5 companion app and Android client
remote-play-worker/      Restricted helper for the native Remote Play client
rp-bridge/               Optional Remote Play bridge container
docker/, compose.yaml    Hardened container runtime
tools/, vendor/          Native helpers and pinned third-party adapters
test/                    Synthetic unit and server tests
docs/                    Operator and developer documentation
```

### Third-party payloads

PS5 payloads and Windows tools from other projects (kstuff, shadowmount, zftpd, ELF loaders, ps5upload, UFS2Tool and others) are not in this repository, because their redistribution rights are not documented for every file. Chimera builds, runs and passes its tests without them; actions that need one report that it is missing. [docs/PAYLOADS.md](docs/PAYLOADS.md) explains how to fetch them with `npm run payloads:fetch`, and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists their origin.

## Security, contributing and license

- Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Never post credentials, console identifiers or exploit-sensitive details in a public issue.
- See [CONTRIBUTING.md](CONTRIBUTING.md) before opening an issue or pull request.
- Original Chimera code is licensed under the [Apache License 2.0](LICENSE); see [NOTICE](NOTICE) and [LICENSE_DECISION.md](LICENSE_DECISION.md). Third-party components keep their own licenses.

Chimera started from [Porkfolio](https://github.com/StonedModder/Porkfolio) by StonedModder; its original code has since been fully replaced. See [UPSTREAM.md](UPSTREAM.md) for the history.

Release notes are in the [changelog](CHANGELOG.md).
