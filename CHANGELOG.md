# Changelog

## Unreleased - Chimera v3

### Added

- Evidence-based library-, console-, device-, volume-, package-, recipe- en transfermodellen.
- Begrensde staged imports en atomische finalisatie.
- Recovery Vault, migratiesnapshots, journals en hashgeverifieerde replicatie.
- Read-only trophy evidence, frozen plans, simulator en rollback zonder PSN-write.
- Operations-, audit-, expert-disclosure- en accessibilityflows.
- Migratierehearsal tot schema 19.
- Canonieke operator-, Unraid-, recovery- en upstreamdocumentatie met linkcheck.

### Security

- Expert mode vereist recente adminauth en exacte bevestiging en wordt niet client-side bewaard.
- Packagehandoff weigert symlinks, niet-reguliere bestanden en realpath-escapes.
- Live console-, installer-, payload-, trophy-, save- en recoverymutaties vallen buiten releasechecks.

### Known limitations

- Externe contracten zonder bewezen upstream-adapter blijven `blocked_external`.
- FFPKG/UFS2- en ExFAT-imageworkflows blijven Windows-only.

## 1.0.9 upstream baseline

Byte-identieke Porkfolio releasecommit `5790cdad0bfa38234ba20f81c5d4845827609549`; zie [provenance](UPSTREAM.md).
