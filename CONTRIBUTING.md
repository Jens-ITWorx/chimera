# Contributing to Chimera

Thanks for your interest in Chimera.

## Reporting problems

- Open an issue with the Chimera version or commit, what you did, what you expected and what happened.
- Leave out credentials, console identifiers, IP addresses, account data, packages and logs that contain personal details.
- Report security problems privately as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Pull requests

Open an issue first for larger changes, so the approach can be agreed before you spend time on it.

Before you submit:

1. Run `npm ci` and `npm run verify`; both must pass.
2. Edit generated files through their source and rebuild them (see "Development" in the [README](README.md)).
3. Add visible text in English and Dutch through the i18n catalogs.
4. Keep the safety rules intact: explicit confirmations, audit logging, backups before changes and the difference between *accepted*, *installed* and *launch verified*.
5. Do not add real console addresses, tokens, account data or third-party binaries.

By contributing you agree that your contribution is licensed under the [Apache License 2.0](LICENSE).
