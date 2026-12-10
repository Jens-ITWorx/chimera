# Chimera for PS5

A native PS5 app that shows what Chimera is doing (whether your PS5 is connected and which copies are running) and, once paired, lets you add a game or install and update a homebrew app from the TV. It can only add and update; removing and restoring stay in the Chimera web app.

## Finding your way

A rail on the left holds the parts of the app, in the same order as the Chimera web app: Home, Games, Apps, Trophies, Savegames, PS5, Activity and Settings. Up and Down move along the rail, Cross or Right opens a part, Left or Circle returns to the rail, and Options opens Activity from any page. Button hints are words in a plain key shape; the app uses no PlayStation symbols. The left stick moves like the D-pad, and a direction that is held repeats after a short wait; the repeat stops when the press changed the place, so a held direction never walks on through the next screen.

A press that needs Chimera is sent at once. The time left on a plan follows the PS5's own clock from the moment the plan was asked for, and connecting to Chimera gives up after three seconds, so a server that is away never holds the app for long. Untried on a console (2026-11-13): the position of the stick in the pad state is taken from the public OpenOrbis headers.

The app opens with Chimera's own motion: the three parts of the crest come together once, in about a quarter of a second, and then the name appears. Each part in the rail has its own small picture, built from the same flat shapes as the crest. Lists show where the controller is, such as "2 of 8". A screen that does not change is not drawn again, so a still page costs the PS5 almost nothing.

Home shows the Chimera crest joining the server, this PS5 and your games, each with its own state, and names the next step: pairing, or the first game that is ready.

## Language

The screens are in English or Dutch. English is the default; Settings, Language switches, and the choice is kept in `/data/chimera-companion/language`. The Dutch texts are in `tools/make-strings.py`, which writes `src/generated/strings_nl.cpp`; `make strings` also fails when a screen text has no Dutch text. The app names its language with every request, so the dates and states Chimera writes for it come in the same language. Names of games, apps and payloads, and the labels of running work, are shown as Chimera has them.

## How it finds Chimera

The app talks to Chimera directly on your LAN. Chimera places a small file next to the app, `chimera-app.json`, that names its address; an address given at build time is only used when that file is missing. Chimera answers only when the request comes straight from the address of your active console profile, so there is no code to type (owner decision, 2026-11-05). Through the public domain or a proxy the route stays closed.

## Putting the app on the PS5

Chimera does this itself. Under Settings, Security, PS5 app:

1. Check the address of Chimera at home. Chimera fills it in when it can (the address in the browser, or `CHIMERA_COMPANION_ADDRESS`); you type it once otherwise. It is four numbers and a port, because the app only speaks IPv4 on the LAN.
2. Choose **Put on PS5** and confirm. Chimera stages the files on the console, checks every file by reading it back, moves the app into `/data/homebrew/PPSA19580` and keeps what was there so **Undo** can restore it.

The Chimera image builds the app without an address and carries it in `build/companion/PPSA19580`; the source goes along in `/usr/share/src/chimera-companion`. When a new Chimera carries a newer app, or the address changes, the same card offers **Update on PS5**. Chimera reports the app as placed, never as installed: whether the PS5 lists it shows on the PS5 home screen once ShadowMountPlus has registered the folder. A Chimera without the built app (the desktop app, a development checkout) says so and offers nothing.

The app is a game (`applicationCategoryType` 0, `contentBadgeType` 1 and a `gameIntent` in `sce_sys/param.json`), so the PS5 lists it among the games. It was a media app for a while; on the owner's PS5 (firmware 9.60, 2026-11-20) Remote Play then refused to stream while the app was open, so Claude control and the remote screenshots stopped working inside it, and the owner chose to put it back among the games. A PS5 that registered the media build keeps it under Media until the app is registered again.

## Adding a game from the TV

1. **Pair once.** An app that is not paired opens the pairing screen by itself the first time Chimera answers; Home offers it as the next step, and Settings has it too. When pairing does not work the screen says which it was: Chimera did not answer, Chimera does not know this PS5 by its address (the request was redirected because it did not come from the console Chimera is set to), too many tries, or a code that ran out. The TV shows a six-digit code; type it in Chimera under Settings, Security, PS5 app. The app keeps the token it receives in `/data/chimera-companion/token`; Chimera stores only its hash and can revoke it at any time.
2. **Choose.** Games shows the covers of the games that are ready to install on this PS5 right now, five to a row. Cross opens a game's page, with its cover, its size, what Chimera will do, and what Chimera knows about its trophies and its newest save copy; Cross again asks for the plan. Only routes that are partly proven on a real PS5 appear: a checked PS5 package, or a folder copy that Chimera first turns into a package. PS4 games are not offered from the TV yet.
3. **Confirm.** The TV shows what will happen in three steps and the firmware warning when it applies. Cross confirms within two minutes; Circle cancels. The app sends the plan's single-use code itself.

Chimera checks everything again on its side: the token, that the request comes straight from the active console's own address, the single-use plan, and that the route is still the one shown. It then runs its own install or package build with its usual confirmation, audit and post-scan. The app never reports a game as installed; that only happens after Chimera scans this PS5.

Games has three lists, chosen with L1 and R1:

- **PS5**: PS5 games Chimera holds a checked `.pkg` for and can put on this PS5 now. A game taken out of the library, a game whose package file is gone, and a folder that still has to become a package are not listed.
- **PS4**: PS4 games Chimera holds a `.pkg` for (a registered package set or a `.pkg` file). They are shown with what Chimera knows; installing a PS4 game is still done in the web app.
- **On this PS5**: what the last scan saw on the console Chimera is set to, PS4 and PS5 together, with the version and whether Chimera already holds a `.pkg` of it. For a PS5 game Chimera has no `.pkg` of, Cross on the game page asks Chimera to make one: Chimera copies the game from the PS5 (read-only), builds the package and registers it in the library, as one piece of work shown under Activity. The game has to be running, so start it first and return to this app; a game update is not put in the package; a PS4 game cannot be made into a `.pkg` yet. The work is planned and confirmed on the TV like every other action.

A list comes in pages of twenty. Triangle reads the next page, and on the last page starts again. Square narrows the list to games that are on this PS5 in an older version than Chimera's package, and Square again shows all games. There is no search by name, because the app has no keyboard; instead R2 starts the list at the next letter of the alphabet and L2 goes back a letter, with the whole list before A. The letter shows next to the lists, and switching lists starts without one.

## Installing and updating homebrew apps from the TV

Once paired, Apps holds the list of apps Chimera itself can place on this PS5. Chimera first looks at each app folder on the PS5, which can take half a minute. Each row says what is possible:

- **Install**: the app is not on this PS5 yet.
- **Update**: a newer release that Chimera places while keeping your app data.
- **Up to date**, **Updates itself** (open the app on the PS5 to update it) or **Nothing to do**: no action from the TV.

An app that is on this PS5 shows its own icon, which Chimera reads from the app folder; the others show a plain tile with their first letter.

Choosing an app shows its name and the release; Cross confirms within two minutes. Chimera then runs its usual app install: it checks the download, keeps recovery data and reads the result back from the PS5. Undoing an install and removing an app stay in the Chimera web app. An older Chimera without this list answers with a plain message to update Chimera.

If a confirmation reply is lost, the app checks the same plan once by reading its status. On the result screen, Triangle checks again. The server keeps an acceptance receipt for up to 24 hours for the paired app on the matching console profile. If Chimera was interrupted before it could record acceptance, check Activity or the current state before starting another plan.

## Payloads and Startup

L1 and R1 switch between the four pages of Apps: Apps, Payloads, Startup and ROMs. **Payloads** lists the payloads Chimera keeps, the version it has, the newest one it has seen, and whether each starts with the PS5. **Startup** shows what this PS5 starts by itself, in order, read from its Startup list. Both pages are for reading only. Updating a payload on the PS5 and changing the Startup list stay in the Chimera web app: a wrong Startup list can leave the PS5 without the helpers Chimera needs to reach it after a restart, and then neither the TV app nor the web app could put it right.

## ROMs

The fourth page of Apps copies games from the ROM library on your server to this PS5. It lists the systems with the number of games in each. Cross opens a system with a general-purpose emulator selected by default, preferring one Chimera sees on the PS5. You can browse the server library while the console connection is unavailable. When Chimera can check the destination folder, games already there say "On the PS5". Triangle switches to the next emulator or recomp. A recomp for a specific game, such as Ship of Harkinian, only shows compatible games. Square shows the next twenty games, and Left or Circle goes back to the systems.

Cross on a game asks Chimera for a plan: the game, the emulator, its size, and that a game already there is skipped. Cross confirms it within two minutes, as with every action from the TV. Chimera then queues the copy into the folder the emulator reads on the PS5's own storage, and Activity shows it. Copying to a drive, pointing an emulator at another folder and setting the ROM folder stay in the web app.

## Game updates

The fourth list of Games (2026-11-20), after PS5, PS4 and On this PS5, shows the games [PatchDL](https://github.com/knutwurst/ps5-patchdl) on this PS5 has an official update for: the version now, the new version, its size, and how far a running download is. PatchDL downloads and installs updates on the PS5 itself. When it is not running, Cross asks Chimera to start the version it checked (0.3.13). Cross on a game asks Chimera for a plan, and Cross confirms it as with every TV action; PatchDL then downloads and installs the update, and Activity shows it. Chimera counts the game as updated only after its next PS5 scan sees the new version. A mounted game cannot be updated this way. Putting PatchDL on the Startup list, pausing and cancelling are in the web app, under Game updates.

## Activity

For a paired app, Activity shows Chimera's own work list: what runs (with its progress), what waits and why, what failed in the last day and why, and what finished. The page follows the work by itself. Failed work that Chimera may try again can be tried again from here (Cross); pausing and cancelling stay in the web app. Unpaired, or against an older Chimera, the page shows the short list of running copies that comes with the status.

The controller keeps working while a list is being read, so you can leave a page that is still loading. It only waits while an answer decides the next screen: a plan, a confirmation or a pairing code.

Work the TV started outside Chimera's transfer queue, which today is the copy of the cheat files, is in the same list while it runs and when it ends. Chimera keeps that part in memory only, so it is gone after Chimera restarts; the audit log keeps the outcome. Installing an app and updating this app itself run through the transfer queue and were already listed.

## Updates, free space and what happened meanwhile

- **Updates.** A game that is on this PS5 in an older version than the package Chimera has is marked "Update" in Games; its page names both versions and the button says "Update on this PS5". A package older than what is on the PS5 is not offered on the TV, and a game Chimera cannot compare is shown as already on this PS5.
- **Free space.** The game page shows the most free space on one drive of this PS5, as Chimera last read it, and warns when the game is larger than that. It is advice: the install keeps its own checks, and Chimera says nothing when it has no usable reading.
- **Since your last visit.** After the start, Home lists what finished or failed while the app was closed. The app keeps a mark Chimera gave it (`/data/chimera-companion/last-visit`) and sends it back; Chimera never looks further back than two weeks, and a first start has nothing to tell.

## Small actions from the TV

Besides installing, the TV can ask Chimera for four small things. Each is planned by Chimera against the situation as it is, shown on the TV in Chimera's own words, and done only after Cross on the plan, with the same single-use confirmation as an install.

- **Startup on or off** (Apps, Payloads, Cross on a payload): put the payload at the end of the Startup list, or take it off. Chimera keeps the previous list. A payload Chimera needs to reach the PS5 (the jailbreak, the file service, the helpers) cannot be taken off from the TV, and a payload that is not in the Startup folder cannot be put on. The order is changed in the web app.
- **Previous list** (Apps, Startup, Cross): put the list back that was there before the last change. The replaced list is kept, so this can be undone the same way.
- **Try again** (Activity, Cross on failed work): only for work Chimera says it can start again.
- **This app** (Settings, This app): look for a newer version of the Chimera app and place it, through the same checked install as "Update on PS5" in the web app. Chimera refuses when this PS5 already has its build, or when the app folder was not placed by Chimera. The new version runs after the app is closed and opened again.
- **What stays in the web app** is said once, at the bottom of Settings, instead of under every page: removing and restoring games and saves, power and disc actions, pausing and cancelling work, importing trophies, and updating payloads or changing their order.
- **Cheat files** (Settings, Cheats): copy the cheat files Chimera has to the folder the cheat menu of the jailbreak reads. Turning a cheat on happens in the game, in that menu; this app does not change a running game.

## Work goes on without the app

An install, a package build or an app placement runs on the Chimera server. After the confirmation the TV says so: Chimera does the rest by itself and the app can be closed. While work runs, its first line stays at the foot of every page with its progress; Home and Activity show it in full.

When work the TV started ends, Chimera tells the PS5 with a notification ("Done: ..." or "Failed: ..." with the reason), also while you are in a game. It sends one per piece of work, through PS Notify (the notify payload must run on the PS5; turning off auto-notifications under Notifications in the web app stops them). Chimera counts work as started by the TV when it has the number the start gave, when it is about the same game, or when it was added within two minutes of the confirmation and did not exist before; it watches for six hours. The notification names the work by its own label and never says a game is installed. A notification that cannot be sent is written to the audit log and not tried again.

## Play

On the page of a game that this PS5 has (Chimera saw it there in a scan), Square starts it. The app asks the PS5 itself, the way the public ps5-payload-dev/websrv launcher does (`src/ps5/sys.c` at revision 7a057514dd5dff5ae89ea93055d2766497375e36: `sceSystemServiceLaunchApp` with a zeroed context and the user in front). Unlike that launcher, the app never closes a game that is running; when the PS5 refuses, the page shows its code. Chimera is not involved. Untried on a console (2026-11-15).

## Motion

The app moves only where something happened: the selection arrives in a few frames, a list that scrolls glides a little in the direction it moves, a new part slides in a little while the marker in the menu glides to it, the mark of a confirmed start grows once, and three marks step while a page waits for Chimera. A still screen is not drawn again. How smooth this is on a console is not measured yet.

## Trophies, Savegames and PS5

Every part is read without a button: the one in view first, then the others, each once. A part Chimera refused is not asked again until it is opened.

Trophies come from two places. What Chimera last read from the PS5 itself comes first and replaces the imported history of the same game; the scheduled task **Read trophies from the PS5** (every six hours, never during a transfer, read-only) keeps those lists current for the PS5 games on the console. PS4 games still come from the imported history only.

These three parts are for reading only.

- **Trophies** shows, per game, how many trophies are earned: first what Chimera last read from the PS5 itself, then the trophy history you imported in Chimera. Cross opens a game: every trophy with its grade (named, not only coloured), how to earn it, and when it was earned. A hidden trophy is shown as "Hidden trophy" until it is earned. Square shows only the trophies still to earn, Triangle reads the next twenty. Importing and unlock plans stay in the web app.
- **Savegames** shows the newest save copy Chimera keeps per game and when it was made. The TV says a copy is kept; it does not claim the copy was checked, because Chimera has no record of that here. Cross on a game asks for a new copy: after the confirmation Chimera copies the saves of that game from this PS5 with clearing of older copies turned off, so every older copy is kept (owner decision 2026-11-15). Close the game first. Removing, downloading and restoring copies stay in the web app.
- **PS5** gives one answer: Ready, Partly ready (with the helpers that are not running) or Not connected. The firmware is the one entered in Chimera, the jailbreak reads Active only when a helper answers, the helpers read All running or how many are not, and the drives show the space Chimera last saw. Power and disc actions stay in the web app.

## Covers

The PS5 build has no image library, so Chimera prepares each cover: `GET /api/companion/v1/cover?titleId=...` answers with plain pixels, 272 by 340, three bytes each, cut to fill the tile; `GET /api/companion/v1/app-icon?appId=...` does the same for an app icon at 96 by 96. Chimera only uses artwork it already keeps in its own cache and only for games it listed for the TV; nothing is fetched from the internet for the app. The app asks for the covers of the page on screen between other requests and keeps them in memory. A game without a cover, or a PS5 without spare memory, gets a plain Chimera tile with the first letter of the name.

Covers the Games list has shown are kept in memory by game (40 at most, the oldest makes room), so a page that returns shows them at once. Rows in Trophies, Savegames and Activity carry a small cover when Chimera keeps one for that game: Chimera names the game in the row (`art`), the app asks for the same cover as the Games list and makes the small picture itself (64 at most). A row without a cover shows a plain tile. Untried on a console (2026-11-13), like the covers themselves.

Pictures can also come packed: the app adds `packed=qoi` to its picture requests and Chimera then answers in the public QOI format (https://qoiformat.org), without loss and usually two to eight times smaller; a picture that would not get smaller, and every answer to an older app, stays plain pixels. The app unpacks it and refuses a picture that is cut off, too long or of another size. The game page and the trophy page put a soft light in the main colour of the cover around it.

The last 64 trophy icons are kept in memory too, by game and trophy number. After two minutes without a button the app asks Chimera for the status once a minute instead of every ten seconds; the Activity page keeps following work every ten seconds.

## How the screens are drawn

The app draws every frame itself, without a text or image library on the PS5. Inter and Space Grotesk, the typefaces of the Chimera web app, are baked into `src/generated/font_data.cpp` by `tools/make-font-data.py` (`make fonts`, needs Python with Pillow). That file is committed, so building the app needs no Python. Colours, type sizes and the crest follow `DESIGN.md` in the Chimera repository.

`make screens` draws every screen to `build/screens/` on a PC with the same drawing code the PS5 runs; only the frame layout differs. Use it to review a change before it goes near a console.

## Build

The Chimera image builds the app by itself (stage `companion-app-builder` in the `Dockerfile`). To build by hand, use a throwaway Docker container on a PC. An address is optional: Chimera adds it when it places the app.

```sh
make init TITLE_ID=PPSA19580 APP_NAME="Chimera"
make test-unit
make app
# or, with an address built in for a copy by hand:
make APP_DEFINITIONS="CHIMERA_IP_A=<a> CHIMERA_IP_B=<b> CHIMERA_IP_C=<c> CHIMERA_IP_D=<d> CHIMERA_PORT=<port>"
```

The build needs clang 18, lld 18, make, python3, wget, unzip and git; `tools/doctor.sh` lists what is missing. It downloads the pinned public SDK into `.deps/` after checking its hash. The app reads the controller through the PS5 pad calls directly, so no PacBrew package is needed.

The title folder appears in `dist/PPSA19580/`. Chimera places it for you (see above); copying it by hand to `/data/homebrew/PPSA19580` still works when an address was built in.

## What is proven

Nothing on a console yet. The whole app, with the new screens, builds with the PS5 toolchain in Docker without warnings (2026-11-11: `eboot.bin` of 365 KB, container integrity valid), and the runtime matches the upstream digest. The screens were reviewed as pictures drawn on a PC, and the navigation is covered by `make test-unit`; drawing speed, the tiled frame layout of the new screens and the memory for covers are untried on a PS5. Upstream verified this base on firmware 6.02 and 12.70 only.

## Licence

This folder is GPL-3.0-or-later and separate from Chimera, which stays Apache-2.0. See `NOTICE.md` and `LICENSE`.
