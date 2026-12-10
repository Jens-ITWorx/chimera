# Historical origin and current source

## 2026-11-09 — Firmware detection and backport scope

Pinned ps5upload revision1dad1cfa980c8dbb3bf211e72199c58ab7ef0330: [source metadata](https://github.com/phantomptr/ps5upload/blob/1dad1cfa980c8dbb3bf211e72199c58ab7ef0330/engine/crates/ps5upload-fpkg/src/source.rs), [executable minimum](https://github.com/phantomptr/ps5upload/blob/1dad1cfa980c8dbb3bf211e72199c58ab7ef0330/engine/crates/ps5upload-engine/src/fpkg_firmware.rs) and [SELF/ELF parameter mapping](https://github.com/phantomptr/ps5upload/blob/1dad1cfa980c8dbb3bf211e72199c58ab7ef0330/engine/crates/ps5upload-core/src/fakelibs.rs). Declared parameter minimum, executable SDK stamps and actual API/launch acceptance are separate observations. Sparse SELF reads must map the enclosing PT_LOAD; looking for only a standalone parameter entry misses valid modules.

[PS5 UltraPack README revision284f8bb956947ded4b12f59cc438d4db1b253ee2](https://github.com/knutwurst/ps5-ultrapack/blob/284f8bb956947ded4b12f59cc438d4db1b253ee2/README.md) describes target selection from user-supplied firmware libraries and dependency checks before backporting. Its public patched-library routes concern7.61/6.02; that is not a Mission9.60 compatibility guarantee. No UltraPack code, Sony libraries or new runtime payload is installed by this patch. Chimera retains exact-version overlay staging and labels the existing SDK generator's output as unverified candidates.

Chimera began from Porkfolio 1.0.9 by StonedModder. On 2026-10-01 the repository owner confirmed that the original code has been fully replaced. The baseline records below describe the historical import, not a claim that current Chimera code is unchanged upstream code. Original Chimera source is now Apache-2.0. Third-party components retain their own terms.

## Historical baseline record


- Upstream: `https://github.com/StonedModder/Porkfolio.git`
- Releasecommit: `5790cdad0bfa38234ba20f81c5d4845827609549`
- Aangeleverde ZIP: `Porkfolio-1.0.9.zip`
- ZIP SHA-256: `10514898e4fd4d2f87daab0a68d923da2d662a091a533b293154db5c37f183ff`
- Baseline-tag: `upstream-porkfolio-1.0.9`

Alle 258 bestanden in de ZIP zijn byte-voor-byte vergeleken met de releasecommit; er waren geen verschillen. De publieke repository staat als fetch-remote `upstream`; pushen naar die remote is lokaal uitgeschakeld. `origin` verwijst uitsluitend naar de private Gitea-repository.

## Bekende upstream- en integratiebeperkingen

- Consolefuncties vereisen een reeds actieve compatibele payload; Chimera levert geen jailbreak.
- Live lokale trophyreconstructie mist een versiegebonden adapter; PSN-write bestaat niet.
- Directe BAR-restore en save-extractie uit opaque backups hebben geen goedgekeurde provider.
- FFPKG/UFS2 en ExFAT-imageworkflows blijven Windows-only.
- Claims zonder primaire revisiebron blijven unknown; ontbrekende hashes zijn niet verified.

EXT-P9-001, EXT-P9-002 en EXT-P9-003 blijven blocked_external tot er een stabiel, gelicentieerd upstreamcontract is.