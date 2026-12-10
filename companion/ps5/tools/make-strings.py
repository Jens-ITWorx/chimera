#!/usr/bin/env python3
# Chimera companion for PS5 - the Dutch texts of the TV screens.
# Copyright (C) 2026 Chimera contributors
# SPDX-License-Identifier: GPL-3.0-or-later
#
# English is the language of the source and the default on the TV. This file holds the Dutch text
# for every English text the screens show, and writes src/generated/strings_nl.cpp from it.
# Run from companion/ps5:  python tools/make-strings.py          (writes the table)
#                          python tools/make-strings.py --check  (fails when a screen text has no
#                                                                 Dutch text, or a Dutch text is unused)
# Texts with %s, %d or %u keep the same placeholders in the same order.
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
SCREENS = HERE / "src" / "screens.cpp"
OUT = HERE / "src" / "generated" / "strings_nl.cpp"

DUTCH = {
    "Outcome unknown": "Uitkomst onbekend",
    "Check confirmation": "Controleer bevestiging",
    "Confirmation refused": "Bevestiging geweigerd",
    "Check Activity or the current state before trying again.": "Controleer Activiteit of de huidige status vóór je opnieuw probeert.",
    "Choose the game or action again to get a new plan.": "Kies de game of actie opnieuw om een nieuw plan te krijgen.",
    "Copy destination unavailable": "Kopieerbestemming niet beschikbaar",
    # The rail and the names of the parts
    "Home": "Start",
    "Games": "Games",
    "Apps": "Apps",
    "Trophies": "Trophies",
    "Savegames": "Savegames",
    "PS5": "PS5",
    "Activity": "Activiteit",
    "Claude controls this PS5": "Claude bedient deze PS5",
    "Claude is watching": "Claude kijkt mee",
    "Stop Claude": "Claude stoppen",
    "Settings": "Instellingen",
    "No contact": "Geen contact",
    "PS5 connected": "PS5 verbonden",
    "PS5 not connected": "PS5 niet verbonden",
    "No controller found": "Geen controller gevonden",
    # Button names and what they do
    "Cross": "Kruisje",
    "Circle": "Rondje",
    "Triangle": "Driehoek",
    "Square": "Vierkant",
    "Updates only": "Alleen updates",
    "All games": "Alle games",
    "No updates right now": "Nu geen updates",
    "Chimera has no newer package for a game on this PS5.": "Chimera heeft geen nieuwer pakket voor een game op deze PS5.",
    "Left": "Links",
    "Options": "Options",
    "L1 R1": "L1 R1",
    "Unlock": "Ontgrendelen",
    "Page": "Pagina",
    "L2 R2": "L2 R2",
    "Letter": "Letter",
    "From %c": "Vanaf %c",
    "Gold": "Goud",
    "Silver": "Zilver",
    "Bronze": "Brons",
    "Chimera has no trophy list of this game": "Chimera heeft geen trophylijst van deze game",
    "Open the game once on this PS5, or import your trophies in Chimera.": "Open de game één keer op deze PS5, of importeer je trophies in Chimera.",
    "Chimera did not give the trophies": "Chimera gaf de trophies niet",
    "Press Triangle to try again.": "Druk op Driehoek om opnieuw te proberen.",
    "%d still to earn": "nog %d te halen",
    "%d of %d earned": "%d van %d behaald",
    "You have every trophy of this game": "Je hebt elke trophy van deze game",
    "Press Square to see them all.": "Druk op Vierkant om ze allemaal te zien.",
    "This game has no trophies to show": "Deze game heeft geen trophies om te tonen",
    "Earned": "Behaald",
    "Still to earn": "Nog te halen",
    "All trophies": "Alle trophies",
    "From the start": "Vanaf het begin",
    "As Chimera last read them from this PS5": "Zoals Chimera ze laatst van deze PS5 las",
    "From the trophy history imported in Chimera": "Uit de trophyhistoriek die in Chimera is geïmporteerd",
    "No games from %c onwards": "Geen games vanaf %c",
    "Press L2 to go back through the alphabet.": "Druk op L2 om terug door het alfabet te gaan.",
    "Open": "Openen",
    "Choose": "Kiezen",
    "Back": "Terug",
    "Menu": "Menu",
    "Refresh": "Vernieuwen",
    "Try again": "Opnieuw",
    "More": "Meer",
    "List": "Lijst",
    "Next page": "Volgende pagina",
    # ROMs, the fourth page of Apps (2026-11-20)
    "ROMs": "ROMs",
    "Update Chimera to copy ROMs from the TV.": "Werk Chimera bij om ROMs vanaf de tv te kopiëren.",
    "Chimera has no ROM library": "Chimera heeft geen ROM-bibliotheek",
    "Set the ROM folder in Chimera on your phone or PC.": "Stel de ROM-map in Chimera in op je telefoon of pc.",
    "Your ROM library has no games yet": "Je ROM-bibliotheek heeft nog geen games",
    "Put games in the system folders of your ROM library.": "Zet games in de systeemmappen van je ROM-bibliotheek.",
    "System": "Systeem",
    "%s for %s": "%s voor %s",
    "No games for this emulator": "Geen games voor deze emulator",
    "Press Triangle for another emulator, or Left for the systems.": "Druk op Driehoek voor een andere emulator, of op Links voor de systemen.",
    "On the PS5": "Op de PS5",
    "Copy": "Kopiëren",
    "Other emulator": "Andere emulator",
    # Updates through PatchDL, the fourth list of Games
    "Updates": "Updates",
    "Asking PatchDL on this PS5": "PatchDL op deze PS5 wordt gevraagd",
    "Update Chimera to update games from the TV.": "Werk Chimera bij om games vanaf de tv bij te werken.",
    "PatchDL is not running": "PatchDL draait niet",
    "PatchDL downloads and installs official game updates on this PS5. Press Cross and Chimera starts it.": "PatchDL downloadt en installeert officiële game-updates op deze PS5. Druk op Kruisje en Chimera start het.",
    "Start PatchDL": "PatchDL starten",
    "PatchDL found no update for a game on this PS5.": "PatchDL vond geen update voor een game op deze PS5.",
    "Chimera has not checked this PatchDL": "Chimera heeft deze PatchDL niet gecontroleerd",
    "Game": "Game",
    "Version": "Versie",
    "%s to %s": "%s naar %s",
    "Systems": "Systemen",
    "On this PS5": "Op deze PS5",
    "Not on this PS5": "Niet op deze PS5",
    "On this PS5, version %s": "Op deze PS5, versie %s",
    "No PS4 game with a .pkg": "Geen PS4-game met een .pkg",
    "Chimera lists a PS4 game here once it has a .pkg file of it.": "Chimera toont hier een PS4-game zodra het er een .pkg-bestand van heeft.",
    "Chimera has not seen a game on this PS5": "Chimera heeft geen game op deze PS5 gezien",
    "Scan your PS5 in Chimera on your phone or PC, then refresh.": "Scan je PS5 in Chimera op je telefoon of pc en vernieuw daarna.",
    "Chimera lists a PS5 game here once it has a checked .pkg of it and can reach this PS5.": "Chimera toont hier een PS5-game zodra het er een gecontroleerde .pkg van heeft en deze PS5 kan bereiken.",
    "Chimera has a .pkg of this game.": "Chimera heeft een .pkg van deze game.",
    "Chimera has no .pkg of this game yet.": "Chimera heeft nog geen .pkg van deze game.",
    "Start this game, come back to this app and press Cross. Chimera then makes a .pkg of it.": "Start deze game, kom terug naar deze app en druk op Kruisje. Chimera maakt er dan een .pkg van.",
    "Chimera cannot make a .pkg of this game yet.": "Chimera kan van deze game nog geen .pkg maken.",
    "Make a .pkg": "Maak een .pkg",
    "PS4 games are installed from Chimera on your phone or PC for now.": "PS4-games installeer je voorlopig vanuit Chimera op je telefoon of pc.",
    "Cancel": "Annuleren",
    "Pair": "Koppelen",
    "New code": "Nieuwe code",
    "Back to the list": "Terug naar de lijst",
    "Change": "Wijzigen",
    "%u of %u%s": "%u van %u%s",
    # Contact with Chimera
    "Looking for Chimera": "Chimera wordt gezocht",
    "This takes a few seconds.": "Dit duurt een paar seconden.",
    "Chimera does not answer": "Chimera antwoordt niet",
    "Check that the Chimera server is on and on the same network as this PS5. Nothing was changed.":
        "Controleer of de Chimera-server aanstaat en op hetzelfde netwerk zit als deze PS5. Er is niets gewijzigd.",
    "Chimera does not know this PS5": "Chimera kent deze PS5 niet",
    "Set the address of this PS5 in Chimera, under Settings.": "Stel het adres van deze PS5 in bij Chimera, onder Instellingen.",
    "Chimera gave an answer this app cannot read": "Chimera gaf een antwoord dat deze app niet kan lezen",
    "Check the Chimera address this app was made with.": "Controleer het Chimera-adres waarmee deze app gemaakt is.",
    "This app is older than Chimera": "Deze app is ouder dan Chimera",
    "Install the newest Chimera app for PS5.": "Installeer de nieuwste Chimera-app voor PS5.",
    "This app has no Chimera address": "Deze app heeft geen Chimera-adres",
    "Chimera does the rest by itself. You can close this app.": "Chimera doet de rest zelf. Je kunt deze app sluiten.",
    "+%d more": "+%d meer",
    "Startup on or off": "Opstart aan of uit",
    "Previous list": "Vorige lijst",
    "Do it": "Doe het",
    "Done": "Gedaan",
    "Started": "Gestart",
    "Cheats": "Cheats",
    "Turn them on in the game, with your cheat menu": "Zet ze aan in het spel, met je cheatmenu",
    "Put files on this PS5": "Zet bestanden op deze PS5",
    "Put the app on this PS5 again from Chimera: Settings, Security, PS5 app.": "Zet de app opnieuw op deze PS5 vanuit Chimera: Instellingen, Beveiliging, PS5-app.",
    # Home
    "Chimera server": "Chimera-server",
    "Online": "Online",
    "Looking": "Zoeken",
    "This PS5": "Deze PS5",
    "Unknown": "Onbekend",
    "Connected": "Verbonden",
    "Not connected": "Niet verbonden",
    "Your games": "Je games",
    "%u%s ready to install": "%u%s klaar om te installeren",
    "Not read yet": "Nog niet gelezen",
    "Pair to see them": "Koppel om ze te zien",
    "Next step": "Volgende stap",
    "Install on this PS5": "Op deze PS5 installeren",
    "Update on this PS5": "Op deze PS5 bijwerken",
    "Look for a new version": "Zoek een nieuwe versie",
    "Version %s is ready. This PS5 has %s.": "Versie %s staat klaar. Deze PS5 heeft %s.",
    "A newer version is ready": "Een nieuwere versie staat klaar",
    "Already on this PS5, version %s": "Staat al op deze PS5, versie %s",
    "Already on this PS5": "Staat al op deze PS5",
    "%s free on this PS5": "%s vrij op deze PS5",
    "This PS5 may not have enough free space for this game.": "Deze PS5 heeft mogelijk te weinig vrije ruimte voor deze game.",
    "Since your last visit": "Sinds je vorige bezoek",
    "%d finished": "%d klaar",
    "%d failed": "%d mislukt",
    "%d finished, %d failed": "%d klaar, %d mislukt",
    "Pair this PS5 with Chimera": "Koppel deze PS5 aan Chimera",
    "Needed once, to install from the TV": "Eenmalig nodig, om vanaf de tv te installeren",
    "%s is ready": "%s staat klaar",
    "No game is ready right now": "Er staat nu geen game klaar",
    "Open your games": "Open je games",
    "Install and update homebrew apps": "Homebrew-apps installeren en bijwerken",
    "Running now": "Nu bezig",
    # Pairing
    "Pair this PS5 with Chimera first": "Koppel deze PS5 eerst aan Chimera",
    "Pairing is needed once. After that you can install from the TV.": "Koppelen is eenmalig nodig. Daarna kun je vanaf de tv installeren.",
    "Pair this PS5": "Deze PS5 koppelen",
    "The code ran out": "De code is verlopen",
    "Chimera did not answer": "Chimera antwoordde niet",
    "Check that Chimera is running and that this PS5 is on your home network.": "Kijk of Chimera draait en of deze PS5 op je thuisnetwerk zit.",
    "Chimera does not know this PS5 by its address": "Chimera kent deze PS5 niet aan zijn adres",
    "Open Chimera on your phone or PC and connect to this PS5 first.": "Open Chimera op je telefoon of pc en verbind eerst met deze PS5.",
    "Too many tries": "Te veel pogingen",
    "Wait a few minutes, then ask for a new code.": "Wacht een paar minuten en vraag dan een nieuwe code.",
    "Chimera refused the request": "Chimera weigerde het verzoek",
    "Nothing was changed. Ask for a new code.": "Er is niets gewijzigd. Vraag een nieuwe code.",
    "Asking Chimera for a code": "Chimera wordt om een code gevraagd",
    "Open Chimera on your phone or PC": "Open Chimera op je telefoon of pc",
    "Go to Settings, Security, PS5 app": "Ga naar Instellingen, Beveiliging, PS5-app",
    "Type this code": "Typ deze code",
    "Waiting for your approval in Chimera": "Wachten op je akkoord in Chimera",
    # Games
    "Reading your games": "Je games worden gelezen",
    "Chimera is set to another PS5": "Chimera staat op een andere PS5",
    "Choose this PS5 in Chimera first.": "Kies eerst deze PS5 in Chimera.",
    "Chimera did not give the list": "Chimera gaf de lijst niet",
    "Installing from the TV only works on the PS5 address set in Chimera.": "Installeren vanaf de tv werkt alleen op het PS5-adres dat in Chimera is ingesteld.",
    "No game is ready to install right now": "Er staat nu geen game klaar om te installeren",
    "Ready to install from your Chimera library": "Klaar om te installeren uit je Chimera-bibliotheek",
    "Chimera makes a package from your copy, then installs it on this PS5.": "Chimera maakt een pakket van je kopie en installeert dat op deze PS5.",
    "Chimera installs the checked package on this PS5.": "Chimera installeert het gecontroleerde pakket op deze PS5.",
    "Above firmware 11.60 it may not start.": "Boven firmware 11.60 start hij mogelijk niet.",
    "Makes a package first": "Maakt eerst een pakket",
    "Asks you to confirm": "Vraagt je om bevestiging",
    # Apps
    "Install": "Installeren",
    "Not on this PS5 yet. Chimera checks the download and places the app.": "Staat nog niet op deze PS5. Chimera controleert de download en plaatst de app.",
    "Update": "Bijwerken",
    "A newer release is ready. Chimera checks the download and keeps your app data.": "Er staat een nieuwere versie klaar. Chimera controleert de download en bewaart je appgegevens.",
    "Up to date": "Actueel",
    "This PS5 has the newest release.": "Deze PS5 heeft de nieuwste versie.",
    "Updates itself": "Werkt zichzelf bij",
    "Open the app on this PS5 to update it.": "Open de app op deze PS5 om hem bij te werken.",
    "Nothing to do": "Niets te doen",
    "Chimera leaves this app alone right now.": "Chimera laat deze app nu met rust.",
    "Payloads": "Payloads",
    "Startup": "Opstarten",
    "Chimera is looking at this PS5": "Chimera bekijkt deze PS5",
    "This can take half a minute.": "Dit kan een halve minuut duren.",
    "Chimera is older than this app": "Chimera is ouder dan deze app",
    "Update Chimera to install apps from the TV.": "Werk Chimera bij om apps vanaf de tv te installeren.",
    "Nothing was changed.": "Er is niets gewijzigd.",
    "No apps to show right now": "Er zijn nu geen apps om te tonen",
    "Refresh to let Chimera look again.": "Vernieuw om Chimera opnieuw te laten kijken.",
    "Asking Chimera": "Chimera wordt gevraagd",
    # Payloads and Startup
    "Update Chimera to see payloads on the TV.": "Werk Chimera bij om payloads op de tv te zien.",
    "Chimera keeps no payloads yet": "Chimera bewaart nog geen payloads",
    "Download payloads in Chimera on your phone or PC.": "Download payloads in Chimera op je telefoon of pc.",
    "Payload": "Payload",
    "Chimera has": "Chimera heeft",
    "Newest": "Nieuwste",
    "Starts with the PS5": "Start met de PS5",
    "Yes": "Ja",
    "No": "Nee",
    "The Startup list could not be read": "De opstartlijst kon niet gelezen worden",
    "Connect Chimera to this PS5, then refresh. Nothing was changed.": "Verbind Chimera met deze PS5 en vernieuw daarna. Er is niets gewijzigd.",
    "Nothing starts with this PS5": "Er start niets met deze PS5",
    "This PS5 has no Startup list.": "Deze PS5 heeft geen opstartlijst.",
    "When this PS5 starts, in this order": "Als deze PS5 start, in deze volgorde",
    # Check and confirm
    "Check and confirm": "Controleer en bevestig",
    "Chimera checks this PS5 again before it makes the plan.": "Chimera controleert deze PS5 opnieuw voordat het plan gemaakt wordt.",
    "Chimera cannot do this right now": "Chimera kan dit nu niet doen",
    "This plan ran out of time": "Dit plan is verlopen",
    "Nothing was changed. Chimera gave this reason:": "Er is niets gewijzigd. Chimera gaf deze reden:",
    "Nothing was changed. Choose it again to get a new plan.": "Er is niets gewijzigd. Kies het opnieuw voor een nieuw plan.",
    "Install %s": "%s installeren",
    "Update %s": "%s bijwerken",
    "Chimera downloads release %s and checks it": "Chimera downloadt versie %s en controleert die",
    "Chimera places the update and keeps your app data": "Chimera plaatst de update en bewaart je appgegevens",
    "Chimera places the app on this PS5": "Chimera plaatst de app op deze PS5",
    "Undo stays in the Chimera web app": "Ongedaan maken blijft in de Chimera-webapp",
    "Chimera makes a package from your copy": "Chimera maakt een pakket van je kopie",
    "Chimera takes the checked package": "Chimera neemt het gecontroleerde pakket",
    "Chimera installs it on this PS5": "Chimera installeert het op deze PS5",
    "It counts as installed after Chimera has scanned this PS5": "Het telt als geïnstalleerd nadat Chimera deze PS5 heeft gescand",
    "Valid for %u:%02u": "Geldig voor %u:%02u",
    # Result
    "Started: %s %s": "Gestart: %s %s",
    "placing": "plaatsen van",
    "making the package for": "pakket maken voor",
    "installing": "installeren van",
    "It counts as installed only after this PS5 shows the app. Follow it under Activity or in Chimera.":
        "Het telt pas als geïnstalleerd wanneer deze PS5 de app toont. Volg het onder Activiteit of in Chimera.",
    "It counts as installed only after Chimera has scanned this PS5. Follow it under Activity or in Chimera.":
        "Het telt pas als geïnstalleerd nadat Chimera deze PS5 heeft gescand. Volg het onder Activiteit of in Chimera.",
    # Reading parts
    "Chimera did not give this page": "Chimera gaf deze pagina niet",
    "A newer Chimera app is ready: Settings, This app": "Er staat een nieuwere Chimera-app klaar: Instellingen, Deze app",
    "Chimera no longer knows this app, for example because it was removed in Chimera or Chimera was reset. Pair it again; nothing else changes.":
        "Chimera kent deze app niet meer, bijvoorbeeld omdat ze in Chimera verwijderd werd of Chimera opnieuw ingesteld is. Koppel ze opnieuw; verder verandert er niets.",
    "Chimera did not answer in time": "Chimera antwoordde niet op tijd",
    "Chimera may be restarting or busy. Try again in a minute. Nothing was changed.": "Chimera start misschien opnieuw of is bezig. Probeer het over een minuut opnieuw. Er is niets gewijzigd.",
    "Too many requests at once": "Te veel verzoeken tegelijk",
    "Wait a few minutes and try again. Nothing was changed.": "Wacht enkele minuten en probeer opnieuw. Er is niets gewijzigd.",
    "Update Chimera to see trophies on the TV.": "Werk Chimera bij om trophies op de tv te zien.",
    "No trophies to show yet": "Er zijn nog geen trophies om te tonen",
    "Import your trophies in Chimera on your phone or PC.": "Importeer je trophies in Chimera op je telefoon of pc.",
    "%d of %d": "%d van %d",
    "Platinum": "Platina",
    "Update Chimera to see save copies on the TV.": "Werk Chimera bij om savekopieën op de tv te zien.",
    "Saves": "Saves",
    "Chimera keeps no save copies yet": "Chimera bewaart nog geen savekopieën",
    "Copy your saves in Chimera on your phone or PC.": "Kopieer je saves in Chimera op je telefoon of pc.",
    "%d %s with a save copy": "%d %s met een savekopie",
    "game": "game",
    "games": "games",
    "Newest copy: %s": "Nieuwste kopie: %s",
    "Checked": "Gecontroleerd",
    "Copy kept": "Kopie bewaard",
    "No copy yet": "Nog geen kopie",
    "Update Chimera to see this page on the TV.": "Werk Chimera bij om deze pagina op de tv te zien.",
    "Ready": "Klaar",
    "Partly ready": "Deels klaar",
    "Chimera can install, copy and update.": "Chimera kan installeren, kopiëren en bijwerken.",
    "Chimera cannot reach this PS5. Start FTP on it, then refresh.": "Chimera kan deze PS5 niet bereiken. Start er FTP op en vernieuw daarna.",
    "Chimera could not tell.": "Chimera kon het niet bepalen.",
    "Firmware": "Firmware",
    "Jailbreak": "Jailbreak",
    "Helpers": "Helpers",
    "Checked %s": "Gecontroleerd %s",
    # Activity
    "Nothing is running": "Er loopt niets",
    "Finished and failed work is in Chimera on your phone or PC.": "Afgerond en mislukt werk staat in Chimera op je telefoon of pc.",
    "Running: %d": "Bezig: %d",
    "Updated %d s ago": "%d s geleden bijgewerkt",
    "%d running": "%d bezig",
    "%d failed": "%d mislukt",
    "Nothing finished or failed in the last day either.": "Er is de afgelopen dag ook niets afgerond of mislukt.",
    "Failed": "Mislukt",
    "Done": "Klaar",
    "Waiting": "Wacht",
    "Save copy": "Savekopie",
    # Settings
    "Pairing": "Koppeling",
    "Paired with Chimera": "Gekoppeld aan Chimera",
    "Not paired yet": "Nog niet gekoppeld",
    "Pair again": "Opnieuw koppelen",
    "online": "online",
    "no contact": "geen contact",
    "Done in Chimera on your phone or PC": "Gebeurt in Chimera op je telefoon of pc",
    "Removing and restoring games and saves, power and disc actions, pausing and cancelling work, importing trophies, and updating payloads or changing their order.": "Games en saves verwijderen en herstellen, aan/uit- en schijfacties, werk pauzeren en annuleren, trophies importeren, en payloads bijwerken of hun volgorde wijzigen.",
    "Play": "Speel",
    "Asking the PS5 to start this game": "De PS5 wordt gevraagd deze game te starten",
    "The PS5 is starting this game": "De PS5 start deze game",
    "The PS5 did not start it (code %08X). Close the game that is running, then try again.": "De PS5 startte hem niet (code %08X). Sluit de game die draait en probeer het opnieuw.",
    "Copy now": "Kopieer nu",
    "Version %s": "Versie %s",
    "This app": "Deze app",
    "Language": "Taal",
}
# Shown as written in both languages.
SAME = {"Chimera", "English", "Nederlands"}


def literals(source):
    i, n = 0, len(source)
    while i < n:
        c = source[i]
        if source.startswith("//", i):
            i = source.find("\n", i)
            i = n if i < 0 else i
        elif source.startswith("/*", i):
            i = source.find("*/", i) + 2
        elif c == "'":
            i += 1
            while source[i] != "'":
                i += 2 if source[i] == "\\" else 1
            i += 1
        elif c == '"':
            j = i + 1
            while source[j] != '"':
                j += 2 if source[j] == "\\" else 1
            yield i, j + 1, source[i + 1:j]
            i = j + 1
        else:
            i += 1


def placeholders(text):
    return re.findall(r"%(?:\.\d+)?(?:0\d)?[sdu]", text.replace("%%", ""))


def escape(text):
    out = []
    for character in text:
        if character in '"\\':
            out.append("\\" + character)
        elif ord(character) < 128:
            out.append(character)
        else:
            out.append("".join(f"\\x{byte:02x}" for byte in character.encode("utf-8")) + '" "')
    return "".join(out)


def check():
    source = SCREENS.read_text(encoding="utf-8")
    shown = set()
    for start, end, text in literals(source):
        line = source[source.rfind("\n", 0, start) + 1:source.find("\n", start)]
        # A named text (constexpr const char *) is translated where it is used.
        if source[start - 3:start] == "tr(" or "constexpr const char *" in line:
            shown.add(text)
    problems = [f"no Dutch text for: {text}" for text in sorted(shown) if text not in DUTCH and text not in SAME]
    problems += [f"Dutch text is not used on any screen: {text}" for text in sorted(DUTCH) if text not in shown]
    problems += [f"placeholders differ: {text}" for text, dutch in DUTCH.items() if placeholders(text) != placeholders(dutch)]
    return problems


def main():
    if "--check" in sys.argv:
        problems = check()
        print("\n".join(problems) if problems else f"{len(DUTCH)} texts, all with Dutch")
        return 1 if problems else 0
    lines = [
        "// Generated by tools/make-strings.py. Do not edit; change the texts in that file.",
        "// SPDX-License-Identifier: GPL-3.0-or-later",
        '#include "../strings.hpp"',
        "",
        "#include <cstring>",
        "",
        "namespace chimera::ui",
        "{",
        "namespace",
        "{",
        "struct Pair",
        "{",
        "    const char *english;",
        "    const char *dutch;",
        "};",
        "constexpr Pair pairs[] = {",
    ]
    for english in sorted(DUTCH):
        if DUTCH[english] != english:
            lines.append(f'    {{"{escape(english)}", "{escape(DUTCH[english])}"}},')
    lines += [
        "};",
        "} // namespace",
        "",
        "const char *dutch_for(const char *english) noexcept",
        "{",
        "    for (const Pair &pair : pairs)",
        "        if (std::strcmp(pair.english, english) == 0)",
        "            return pair.dutch;",
        "    return english;",
        "}",
        "} // namespace chimera::ui",
        "",
    ]
    OUT.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    print(f"{OUT.relative_to(HERE)}: {sum(1 for text in DUTCH if DUTCH[text] != text)} Dutch texts")
    return 0


if __name__ == "__main__":
    sys.exit(main())
