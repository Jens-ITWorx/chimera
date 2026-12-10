# PS5 `verifyImage` observability payload

This source-pinned diagnostic closes Chimera's remaining PS5 package evidence gap without modifying Sony's mailbox response or registering fake keys.

## Scope

- Upstream: EchoStretch/kstuff-lite `v1.10`, commit `3b2ab4a16ba43c8ab38daf7ec83cc297014e0e47`.
- Target evidence environment: owned PS5 on firmware 9.60.
- Capture: unhandled mailbox calls observed while `nmount` is active, including the return address, checked request pointer, RDI/RSI/RCX and eight request words.
- Excluded: raw `IMAGE_KEY` bytes, derived keys, response mutation, handle injection and automatic loading.

The patch deliberately does not use the declared but undefined `sceSblServiceMailbox_lr_verifyImage` symbol. It classifies the call dynamically inside the already active mailbox breakpoint, so there is no guessed firmware offset.

## Reproduction

1. Check out the pinned commit and initialize its submodules.
2. Apply `verify-image-observability.patch`.
3. Build `ps5-kstuff/payload.bin` and `ps5-kstuff/debug-reader.elf` with `KSTUFF_OBS=1` and the PS5 payload SDK.
4. Download the official v1.10 `kstuff.elf` and verify its exact size and SHA-256 from `verify-image-observability.json`.
5. Build the diagnostic loader in full from the pinned source with `tools/ps5-kstuff-diagnostics/minimal-loader.c`. The observability payload is larger than the official release's 282496-byte embedded image span, so it must never be spliced into the release ELF.

A loader is only usable when its payload fits the exact upstream image span. The V17 observability payload does not, so it is never spliced into the release ELF.

The former in-place V17 loader hash recorded in the manifest is invalidated and must not be loaded again. A new source-built artifact is accepted only after its embedded payload, program segments and complete SHA-256 have been verified. These artifacts are diagnostics, not a persistent replacement and not launch-compatibility evidence.

## Evidence flow

After the user explicitly loads the diagnostic loader and reader on the owned console, one controlled launch attempt is sufficient. The reader writes `mailbox-capture[...]` records to `/data/kstuff_debug.log`; keep that log offline for analysis.

Do not build or install another package variant until the captured request explains the `verifyImage`/`IMAGE_KEY` selection and invalid-handle result.
