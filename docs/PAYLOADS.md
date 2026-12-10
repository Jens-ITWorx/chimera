# Third-party payloads

Chimera works with PS5 payloads and Windows tools written by other projects: kstuff,
shadowmount, zftpd, ftpsrv, klogsrv, ELF loaders, Sonic Loader, Payload Manager, the BD-J
payload, ps5upload, the PlayGo stub and UFS2Tool/PSFFPKG. Their redistribution rights are not
documented for every file, so this repository does not contain them.

`payloads.lock` lists each file with its SHA-256 and the revision of the private payload
repository it comes from. The files keep their usual paths (`build/garlic/…`,
`build/bdjb-template/…`, `build/y2jb-template/…`, `assets/ps5-diagnostics/…`,
`vendor/ps5-playgo-stub/…`, `UFS2Tool/`) and are ignored by Git.

## Without the payloads

Chimera builds, starts and passes its tests without them. Library, storage, backups, trophies
and the other features that only read data work normally. Actions that send one of these
payloads to a console, or build an exploit host image from the BD-J or Y2JB templates, stop with
an error because the file is missing. Tests that read a payload are skipped with that
reason.

## Fetching them

If you have access to a payload repository:

```bash
npm run payloads:fetch     # check out the pinned revision, verify and copy every file
npm run payloads:check     # verify the files already in place
```

`scripts/fetch-payloads.sh` takes its source from, in this order:

1. `CHIMERA_PAYLOADS_DIR`: a directory that already holds the files at their relative paths;
2. `CHIMERA_PAYLOADS_REPO`: the Git URL of a payload repository;
3. the `origin` remote of the checkout, with the final `chimera` replaced by `chimera-payloads`.

Every file is checked against `payloads.lock` before and after copying; a mismatch stops the
script. You can also put files from their original releases in place yourself; `payloads:check`
tells you which ones match the pinned versions.

## Deployment

`scripts/update-unraid.sh` runs the fetch before `docker compose build`. The read-only deploy
key of the server checkout needs read access to the payload repository as well. The Docker
build checks the hashes of the ps5upload diagnostics when they are present and continues
without them.

## Updating a payload

1. Add or replace the file in the payload repository and merge it.
2. Update its line in `payloads.lock` (`sha256sum <path>`) and the `# revision` line.
3. Update any hash pinned in the code or the Dockerfile, then run `npm run payloads:fetch` and
   the tests.
