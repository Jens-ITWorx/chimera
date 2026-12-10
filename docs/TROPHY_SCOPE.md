# Trophy scope

Chimera implementeert **geen synchronisatie, upload of schrijfactie naar PSN**. Dat blijft niet onderhandelbaar.

Sinds D-089 (2026-10-28) mag Chimera daarnaast lokale trophy-unlocks op de eigen console uitvoeren voor eigen gebruik, ook via bestaande tools uit de homebrewscene. De stappen hieronder rond backup, dry-run, rollback en post-scan zijn sindsdien aanbevolen, niet verplicht.

Het bedoelde gedrag is uitsluitend:

1. de trophyhistoriek van de gebruiker read-only ophalen uit een door hem geautoriseerde PSN-bron of geïmporteerde snapshot;
2. die immutable bron vergelijken met een read-only inventaris van het lokale profiel op zijn jailbroken PS5;
3. een lokaal reconstructieplan maken voor uitsluitend ontbrekende trophies die in de PSN-snapshot aantoonbaar `earned=true` zijn;
4. vóór een lokale wijziging account-, titel- en trophy-ID's exact mappen, een gehashte lokale backup maken, dry-run tonen en rollback voorbereiden;
5. de lokale applyfase volledig scheiden van iedere netwerk-/PSN-provider;
6. na toepassing lokaal opnieuw scannen en het resultaat tegen het bevroren plan verifiëren.

Verboden:

- PSN-write-, sync- of uploadendpoints;
- generieke `unlock all`;
- vrije trophy-ID-invoer;
- de functie voorstellen als officiële Sony-sync.

Zolang er in de code geen lokale adapter is gekoppeld, blijft de live lokale binding status `blocked_external` tonen; dat is een implementatiestatus, geen beleidsverbod meer.
