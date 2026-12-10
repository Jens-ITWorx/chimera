# Third-party notices

De upstreamcode bevat externe payloads en hulpmiddelen zonder één overkoepelende projectlicentie. Chimera claimt daar geen aanvullende rechten op.

Deze bestanden staan niet in deze repository. Ze worden per SHA-256 gepind in `payloads.lock` en apart opgehaald; zie [docs/PAYLOADS.md](docs/PAYLOADS.md). Het gaat om 35 bestanden onder `build/garlic`, `build/bdjb-template`, `build/y2jb-template`, `assets/ps5-diagnostics`, `vendor/ps5-playgo-stub` en `UFS2Tool`. Namen verwijzen onder meer naar Sonic Loader, zftpd, ftpsrv, klogsrv, kstuff, shadowmount, Garlic Save Manager, System State Manager, Payload Manager, ELF-loaders, kexp, PSFFPKG en UFS2Tool. Exacte herkomst, versie en redistributierechten zijn niet voor elk bestand aantoonbaar in upstream gedocumenteerd; status: **onbekend/nader te verifiëren**.

De exploit-hostbronnen in `build/bdjb-template/src` en `build/y2jb-template/*.js` zijn eveneens code van derden; hun herkomst en licentie zijn nog niet per bestand vastgelegd.

JavaScriptdependencies en versies staan reproduceerbaar in `package-lock.json`; hun eigen licenties blijven van toepassing.

## Built from source in the container image

- **LibProsperoPkg** (`SvenGDK/LibProsperoPkg`, revision `9084c0e`, GPL-3.0-or-later) with Chimera's
  streaming patch; source shipped at `/usr/share/src/LibProsperoPkg-9084c0e-streaming`.
- **ps5upload-fpkg** (`phantomptr/ps5upload` v7.1.13, revision `1dad1cf`, GPL-3.0-or-later), wrapped by
  `tools/chimera-fpkg-cli` (GPL-3.0-or-later). The crate embeds publicly known PS5 debug key material
  that its maintainer documents as a deliberate exception. Source shipped at
  `/usr/share/src/ps5upload-fpkg-1dad1cf`; dependency versions are pinned in
  `tools/chimera-fpkg-cli/Cargo.lock`.

## Other components in the runtime image

Licences below were checked at the pinned revision on 2026-10-22.

- **ps5-payload-sdk** (`ps5-payload-dev/sdk` release v0.41, SHA-256-pinned in the Dockerfile),
  GPL-3.0 (`LICENSE` at tag v0.41). Used to build `payloads/chimera-beacon`.
- **bdj-sdk** (`john-tornblom/bdj-sdk`, revision `9c48049`): no licence file at this revision;
  redistribution terms are **unverified**. Copied to `/opt/bdj-sdk` with an OpenJDK 8 runtime.
- **OpenJDK 8** (Ubuntu `openjdk-8-jdk-headless`), GPL-2.0 with the Classpath Exception.
- **ps5-pup-unpacker** (`zecoxao/ps5-pup-unpacker`, revision `005cccc`): no licence file at this
  revision; redistribution terms are **unverified**.
- **FFmpeg** (Debian `ffmpeg` package), LGPL-2.1-or-later with GPL components as packaged by Debian.
- **vendor/ps5-trophy-adapter**: first-party code from the owner's `chimera-ps5-trophy-adapter`
  project, hash-pinned by the services that load it.
- **vendor/ps5-playgo-stub/libScePlayGo.sprx**, fetched separately (`drakmor/pgo_stub` release 0.6, revision
  `c95dec7`, GPL-3.0; SHA-256 `f5fdb0ed…d213`, pinned in `src/services/ps5-playgo-stub.js`). Prebuilt
  fake-signed release asset; its source is the tagged revision at
  https://github.com/drakmor/pgo_stub/tree/c95dec77756342fc150d4aec76bcf1d48c913b2b. Copied into
  the staged package of a PS5 game that imports `libScePlayGo` and ships no stub of its own.
- **tools/ps5-kstuff-diagnostics**: build recipe and patch for diagnostic payloads; not part of the
  runtime image.

## Payloads fetched separately

`assets/ps5-diagnostics/a10/ps5upload.elf` and `ps5upload-engine` are prebuilt GPL-3.0 artifacts
from `phantomptr/ps5upload`; their exact source revision is not recorded, so they are fetched
separately (see `payloads.lock`). The three `assets/ps5-controls/*` packages are Chimera-built
control packages and stay in the repository.
