# Rollback-protected Unraid-deployment

De checkout gebruikt een read-only Gitea deploykey. Die heeft leestoegang tot deze repository en tot de private payloadrepository (zie [PAYLOADS.md](PAYLOADS.md)). De broncheckout staat op `/mnt/user/appdata/chimera/source`.

## Geheimen

De master key en het bootstraptoken staan buiten Git en buiten de checkout. `scripts/setup-host.sh` maakt ze één keer aan, samen met een `.env` zonder geheimen, en laat bestaande bestanden ongemoeid. De container start niet zonder leesbaar bootstraptoken van minstens 32 tekens. Een update raakt geen van beide bestanden.

## Releasegate

Gebruik Node 24/npm 11:

```bash
npm ci
npm run check:i18n
npm run check:docs
npm run rehearse:migrations
npm run verify

# Alleen na deployment: vergelijk de live buildrevision met de gemergede main-head.
npm run check:deployment -- --url https://<your-chimera-host> --revision <main-commit>
```

Push alleen een groene commit naar private Gitea `main` en maak een geverifieerd Recovery Vault-herstelpunt. Releasechecks starten nooit live PS5-, packageinstaller-, payload-, trophy- of recoverymutaties.

## Updaten

```bash
cd /mnt/user/appdata/chimera/source
./scripts/update-unraid.sh
```

Voor de rechtstreekse Unraid-checkout gebruikt de beheerder dezelfde Compose-projectnaam en het bestaande configuratiebestand buiten Git.

```bash
cd /mnt/user/appdata/chimera/direct-source
export CHIMERA_SOURCE_DIR="$PWD"
export COMPOSE_PROJECT_NAME=chimera
export COMPOSE_ENV_FILES=/mnt/user/appdata/chimera/deploy.env
docker compose config --services
./scripts/update-unraid.sh
```

Controleer vóór het uitvoeren van de update dat de checkout schoon is, dat `origin/main` de gekwalificeerde release bevat en dat er voor Chimera geen tweede uitrol actief is.

Het script weigert lokale wijzigingen, accepteert alleen fast-forward `main`, bewaart `chimera:rollback`, stempelt build-ID, repository, commit, Git-tree en buildtijd in de image, wacht maximaal 120 seconden op Docker `healthy`, vereist daarna expliciet `/health/ready` met status `ready` en herstelt bij build-, start-, health-, readiness- of provenancefalen het vorige image. Een automatische rollback telt pas als geslaagd nadat ook het oude image opnieuw Docker-healthy, application-ready en — wanneer beschikbaar — provenance-geverifieerd is. Mislukt de build voordat de container wisselt, dan zet het script de checkout terug op de draaiende commit (`git checkout --detach`, geen reset), zodat checkout en rollback-image bij een volgende run weer kloppen. Faalt de nieuwe container zelf, dan blijft de checkout voor inspectie op de nieuwe commit.

Tower heeft weinig geheugenruimte; een volledige build in één keer heeft de server eerder laten vastlopen. Het script bouwt daarom elke Dockerfile-stage apart (`docker build --target`, met `nice`) en start elke stap pas als er minstens 14 GB geheugen vrij is. Het wacht daar maximaal 10 minuten op en stopt anders zonder iets aan de live container te veranderen. Instelbaar met `CHIMERA_BUILD_MIN_MEMORY_GB`, `CHIMERA_BUILD_MEMORY_WAIT` (seconden) en `CHIMERA_STAGED_BUILD=0` om in één keer te bouwen. Staat de read-only deploy key in `/mnt/user/appdata/chimera/deploy/ssh/`, dan gebruikt het script die voor `git fetch` en de payloads, tenzij `GIT_SSH_COMMAND` al gezet is.

Er is geen automatische deploy bij een merge: de vroegere webhook-controller hing aan AppOps en staat uit. Na een merge naar `main` start de beheerder dit script. Voer het uit met `setsid nohup ... &` en volg het log, zodat een verbroken SSH-sessie de uitrol niet afbreekt.

Migraties lopen tot schema 33. Iedere run maakt een snapshot en herstelt die bij een migratiefout. Het journal bewaart de fout.

## Handmatige rollback

Alleen wanneer de nieuwe container functioneel faalt terwijl health groen bleef:

```bash
cd /mnt/user/appdata/chimera/source
docker image tag chimera:rollback chimera:local
docker compose up -d --force-recreate chimera
docker inspect -f '{{.State.Health.Status}}' Chimera
curl -fsS http://127.0.0.1:1221/health/ready
```

Bewaar vooraf `/data`. Bij schemawijziging herstel je gecoördineerd het pre-deploy Recovery Vault-punt; combineer geen oudere app blind met een nieuwere database. Bewaar mislukte data en logs als evidence.

## Verifiëren

```bash
git ls-remote --heads origin main
docker inspect -f '{{.State.Health.Status}}' Chimera
curl -fsS http://127.0.0.1:1221/health/ready
```

Health rapporteert build-ID, bronrevision en buildtijd. `check:deployment` is bewust een post-deploy gate en hoort niet in pull-requestvalidatie: vóór deployment zou de live revision per definitie nog achterlopen. De check vergelijkt zowel de gemergede commit als de exacte Git-tree met `/health/live`; een correct commitlabel met een afwijkende buildtree wordt dus geweigerd. Controleer daarna via HTTPS login, dashboard, read-only bibliotheek, Operations en Audit zonder live consolemutatie. Zie de [operatorgids](OPERATOR_GUIDE.md).

Schema 30 voegt alleen de nullable firmware_observations_json-kolom toe aan local_copies. Bestaande kopie-, volume-, package- en installatie-identiteiten blijven behouden; oude observaties blijven onbekend tot de volgende lokale scan. Bij functionele rollback gebruikt de operator de vóór migratie opgeslagen databasesnapshot samen met het vorige image. Er worden geen gamebestanden of console-instellingen gemigreerd.
