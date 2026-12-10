# Chimera operator-, migratie- en recoverygids

Dit is het canonieke startpunt voor de private Chimera-installatie.

## Taal en status

Engels is de standaard UI-taal. Nederlands is een volledige alternatieve catalogus. `npm run check:i18n` controleert gelijke, niet-lege keys en voorkomt waarschijnlijke Nederlandse UI-copy in English mode.

Evidence bepaalt status:

- `queued`, `uploaded` en `staged` betekenen nooit `installed`;
- lokale scans wijzigen geen console-installaties en consolescans geen lokale kopieën;
- absent-markering vereist complete scan coverage;
- versies hebben provenance, timestamp en confidence;
- externe devices behouden identiteit wanneer afgekoppeld.

## Installatie, import en recipes

Gebruik [Unraid setup](UNRAID.md) voor `1221:6967`, mounts en rechten. `scripts/setup-host.sh` maakt de master key, het bootstraptoken voor de eerste netwerkaanmelding en `.env` aan, met de geheimen buiten de checkout. Operators kiezen semantische volumes, geen raw paths. Imports worden staged, begrensd, gehasht en atomisch afgerond na pad-, type-, quota-, CRC- en manifestcontrole. Import start nooit automatisch restore of installatie. Recipes zijn inert gevalideerde data en voeren geen willekeurige code uit.

## Release en migraties

Runtime: Node 24/npm 11.

```bash
npm ci
npm run check:i18n
npm run check:docs
npm run rehearse:migrations
npm run verify
```

De rehearsal dekt een lege database, historische baselines, de vorige productieversie en heropening van het actuele schema. De registry staat op schema 33. De migratierun maakt een snapshot en herstelt die bij een fout. Push pas na groene gates en volg [deployment](DEPLOYMENT.md), met schone fast-forward, `chimera:rollback` en health rollback.

## Recovery

Het [Operations Center](OPERATIONS.md) maakt schema-2 Recovery Vault-punten met database, settings, manifest, omvang en SHA-256. Import en restore zijn gescheiden. Restore hervalideert, maakt een veiligheidssnapshot en voert `PRAGMA integrity_check` uit.

1. Stop nieuwe mutaties en bewaar logs, journal en database.
2. Classificeer applicatie-, migratie-, mount- of importfalen.
3. Verifieer snapshot, manifest en hashes.
4. Combineer image-rollback en database-restore als één versie.
5. Voer read-only post-scans uit.
6. Verwijder oud pas na hersteltest.

Packageinstallatie, storage move, save-/trophyrestore, poweractie en delete vereisen capability, preflight, exacte confirmation, audit en recovery. Releasechecks voeren die live acties nooit uit.

## Trophygrens

[Trophy scope](TROPHY_SCOPE.md) is bindend. Chimera leest alleen een geautoriseerde PSN-bron of export. Een lokaal plan bevat uitsluitend aantoonbaar behaalde trophies met exacte account-, title- en trophy-ID en historische timestamp.

Er is geen PSN-write-, sync- of uploadclient, unlock-all, vrije trophy-ID of verzonnen timestamp. Apply vereist backup, dry-run, capabilityprobe, exacte bevestiging, audit, rollback en post-scan. De live adapter blijft `blocked_external` zonder stabiel, gelicentieerd versiecontract.

## Bekende beperkingen

Zie [UPSTREAM.md](../UPSTREAM.md):

- live lokale trophy-inventory/reconstructie is niet gebonden;
- directe BAR-extractie/restore ontbreekt;
- directe save-extractie uit opaque systeembackups ontbreekt;
- bepaalde conversies blijven Windows-only;
- onbekende compatibiliteit of ontbrekende checksum blijft zichtbaar onbekend.

Een simulator bewijst nooit live functionaliteit.

## Links

- [Docker runtime](DOCKER.md)
- [HTTPS](HTTPS.md)
- [Operations](OPERATIONS.md)
- [Deployment](DEPLOYMENT.md)
- [Changelog](../CHANGELOG.md)

## Firmware en backports per lokale kopie

Schema 30 bewaart de laatste begrensde firmwareobservaties per lokale kopie en applicatieversie. Bron- en pakketscans lezen param.json of digest-gecontroleerde CNT-metadata; een nieuw geregistreerd enkelvoudig pakket wordt meteen bijgewerkt. De library vergelijkt dit bij uitlezen met het actieve consoleprofiel en vernieuwt bij bron- of profielwijzigingen. Een hogere gedeclareerde minimumfirmware betekent backport nodig; ontbrekende, onleesbare, nog niet geïnspecteerde archiefdata en offline opslag blijven onbekend. PS4-firmware op PS5 wordt zonder bewezen mapping niet vergeleken. Metadata-eisen zijn geen bewijs van een geslaagde gamestart.

De bestaande SDK-generator bereidt ongeverifieerde kandidaten voor; sommige games vereisen daarnaast passende gepatchte systeembibliotheken. Onvolledige of mislukte uitvoer wordt niet geregistreerd. Vervanging bewaart de vorige uitvoermap onder een .previous-naam; de locatie staat in de log. Alleen een eigen onveranderde werkmap wordt opgeruimd. De oorspronkelijke gamebestanden blijven behouden. Er volgt geen automatische console-installatie of gamestart.
