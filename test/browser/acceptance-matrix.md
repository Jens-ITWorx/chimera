# Browseracceptatie

Het harnas start een appserver met een tijdelijke database en controleert dat alleen het eigen loopback-adres bereikbaar is. Opdrachten met console-effecten werken hier met fixtureantwoorden.

| Dagelijkse flow | Uitvoerbaar bewijs |
|---|---|
| Setup zonder console, doorspringlink, zichtbare routefocus, vensterbreedtes 320, 390, 700, 701, 768 en 1280 | [Acceptatiematrix](acceptance-matrix.spec.js) |
| Bibliotheek laden, leeg resultaat, fout en herstel na offline | [Bibliotheekproef](smoke.spec.js) |
| Zoeken, toetsenbordbediening, titelcontext, terug naar dezelfde kaart | [Zoeken](ch-2224-search-behavior.spec.js), [toetsenbord](ch-2222-keyboard-search-aria.spec.js), [titelcontext](ch-2218-title-context-navigation.spec.js) |
| Vertraagde taalrespons, geweigerde opslag en opnieuw proberen | [Taal](ch-2220-language-behavior.spec.js), [Instellingen](ch-2219-settings-save-feedback.spec.js) |
| Veranderend profiel, bestemming en selectie voor een bevestigde kopie | [ROM-selectie](ch-2225-rom-selection-pagination.spec.js) |
| Ja of nee, tabvolgorde, Escape en focusherstel | [Bulkconversie](ch-2207-bulk-convert.spec.js), [installatie](ch-2226-guided-game-journey.spec.js), [dialogen](ch-2223-mobile-dialog-focus.spec.js) |
| Actiecentrum opent tijdens laden, behoudt een herstelactie en toont een onderbroken taak na herladen | [Actiecentrum](ch-2216-action-center.spec.js), [acceptatiematrix](acceptance-matrix.spec.js) |
| Axe op Home in NL bij 390 px en EN bij 1280 px | [Acceptatiematrix](acceptance-matrix.spec.js) |

CH-2238 omvat de schermlezerproef en handmatige controle van contrast op afbeeldingen en verlopen. De eigenaar legt daarvoor browser, hulpmiddel, viewport, bronrevisie en waargenomen gedrag vast.
