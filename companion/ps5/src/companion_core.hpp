/*
 * Chimera companion for PS5 - platform-free core.
 * Copyright (C) 2026 Chimera contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Builds the status request and reads Chimera's answer. No PS5 calls live here, so the same
 * code is tested on an ordinary computer. The PS5 build has no full C++ library, so only
 * fixed buffers and string_view are used.
 */

#pragma once

#include <cstddef>
#include <cstdint>
#include <string_view>

namespace chimera
{
constexpr std::size_t max_transfers = 5;
constexpr std::size_t label_size = 64;

struct Transfer
{
    char label[label_size] = {};
    int percent = 0;
};

enum class Link
{
    waiting,     // nothing asked yet
    ok,          // Chimera answered and recognised this PS5
    unreachable, // no answer from the address built into the app
    refused,     // Chimera answered but did not recognise this PS5
    malformed,   // an answer that could not be read
    outdated,    // Chimera speaks a newer companion protocol than this app
};

// The companion protocol this app understands. A Chimera without the field is treated as 1.
constexpr int protocol_version = 1;

struct Status
{
    Link link = Link::waiting;
    int protocol = 1;
    bool console_connected = false;
    bool app_update = false; // Chimera holds a newer build of this app
    int running = 0;
    Transfer transfers[max_transfers] = {};
    std::size_t transfer_count = 0;
};

// Writes the exact request into out; returns its length, or 0 when it does not fit.
std::size_t status_request(char *out, std::size_t capacity, std::string_view host, unsigned port);

// Reads a complete HTTP/1.1 response with Connection: close.
Status parse_response(std::string_view response);

// The font knows A-Z, 0-9, space and a few signs; everything is upper-cased and the rest becomes
// a space. Always writes a terminated string.
void display_text(std::string_view value, char *out, std::size_t capacity);

// ---- Pairing and TV actions (owner decisions 2026-11-05 and 2026-11-06) ----
// The app pairs once: the TV shows a code, the owner approves it in the Chimera web app and the app
// keeps the token it receives. With that token it may list installable games, ask for a plan and
// confirm it with Cross. Chimera repeats every check itself; the app never says something is installed.

constexpr std::size_t max_titles = 20;
// A cover arrives from Chimera as plain pixels in exactly this size, three bytes each (red, green,
// blue), because the PS5 build has no image library.
constexpr int cover_width = 272;
constexpr int cover_height = 340;
constexpr std::size_t cover_bytes = static_cast<std::size_t>(cover_width) * cover_height * 3;
constexpr std::size_t token_size = 129;

// Exact HTTP/1.1 request; bearer and body may be empty. Returns its length, or 0 when it does not fit
// or when the bearer contains anything but [A-Za-z0-9_-].
// language: empty, or two lower-case letters sent as Accept-Language so Chimera writes its ready
// texts (dates, states) in the language of the screens.
std::size_t api_request(char *out, std::size_t capacity, std::string_view method, std::string_view path,
                        std::string_view host, unsigned port, std::string_view bearer, std::string_view body,
                        std::string_view language = {});

int http_code(std::string_view response);
std::string_view http_body(std::string_view response);

struct Pairing
{
    char pairing_id[40] = {};
    char code[8] = {};
    char poll_secret[token_size] = {};
};
bool parse_pairing(std::string_view body, Pairing &out);

// "waiting", "approved" (token filled) or anything else as expired.
enum class PollState
{
    waiting,
    approved,
    expired,
};
PollState parse_poll(std::string_view body, char *token, std::size_t capacity);
std::size_t poll_body(char *out, std::size_t capacity, const Pairing &pairing);

struct LibraryItem
{
    char title_id[10] = {};
    char name[97] = {};
    bool build = false;            // a .pkg is made first, then installed
    bool firmware_warning = false; // above 11.60 a fake package may not start
    bool cover = false;            // Chimera has a cover for this game
    char size[12] = {};            // "48.2 GB", empty when unknown
    char trophies[17] = {};        // "14 of 31", empty when Chimera has no trophy history for it
    char save_copy[33] = {};       // when the newest save copy was made, empty when there is none
    bool update = false;           // on this PS5 in an older version than Chimera's package
    bool on_console = false;       // on this PS5 already, in a version Chimera cannot compare
    char installed[13] = {};       // the version the scan of this PS5 saw, when it is on the PS5
    char version[13] = {};         // the version of Chimera's package, empty when unknown
    bool tight = false;            // larger than the free space Chimera last read on this PS5
    bool view_only = false;        // shown, but nothing can be started for it from the TV
    bool packaged = false;         // Chimera holds a .pkg of this game
    bool can_make = false;         // Chimera can make a .pkg of it from this PS5, while the game is running
};
struct Library
{
    LibraryItem items[max_titles] = {};
    std::size_t count = 0;
    int next = -1;
    char free[12] = {}; // "212 GB": the most free space on one drive of this PS5, empty when unknown
};
Library parse_library(std::string_view body);

// ---- Homebrew apps: install and update only ----
enum class AppAction
{
    none,    // Chimera leaves this app alone right now
    install, // not on this PS5 yet
    update,  // a newer release that Chimera places
    current, // already the newest release
    in_app,  // the app updates itself; open it on the PS5
};
// An app's own icon arrives like a cover: plain pixels, icon_size by icon_size, three bytes each.
constexpr int icon_size = 96;
constexpr std::size_t icon_bytes = static_cast<std::size_t>(icon_size) * icon_size * 3;

// A picture arrives as plain pixels (exactly width * height * 3 bytes) or packed without loss in the
// public QOI format (https://qoiformat.org). Writes width * height * 3 bytes to out and returns true
// only for a complete picture of that size; anything short, too long or of another size is refused.
bool unpack_picture(std::string_view data, int width, int height, std::uint8_t *out) noexcept;

struct AppItem
{
    char app_id[41] = {};
    char name[49] = {};
    char latest[25] = {};
    char systems[41] = {}; // what it plays, e.g. "GameCube, Wii"
    AppAction action = AppAction::none;
    bool icon = false; // the app is on this PS5, so Chimera can read its icon
};
struct Apps
{
    AppItem items[max_titles] = {};
    std::size_t count = 0;
};
Apps parse_apps(std::string_view body);

// ---- Payloads and the Startup list: reading only ----
// Updating a payload on the PS5 and changing what starts with it stay in the Chimera web app: a
// wrong Startup list can lock Chimera out of the PS5 after a restart.
enum class Startup
{
    unknown, // the list could not be read
    yes,
    no,
};
struct PayloadItem
{
    char file[49] = {};
    char version[25] = {};
    char latest[25] = {};
    bool update = false; // Chimera has seen a newer release than its own copy
    Startup startup = Startup::unknown;
};
struct StartupStep
{
    char label[49] = {};
    bool payload = false; // a payload file; otherwise a wait or a line Chimera does not know
};
enum class StartupList
{
    unknown, // not read: the PS5 is not connected or did not answer
    read,
    none, // this PS5 has no Startup list
};
struct Payloads
{
    PayloadItem items[max_titles] = {};
    std::size_t count = 0;
    StartupStep steps[max_titles] = {};
    std::size_t step_count = 0;
    StartupList list = StartupList::unknown;
};
Payloads parse_payloads(std::string_view body);

// ---- ROMs: games from the owner's ROM library on the server (2026-11-20) ----
// Without a chosen system the answer holds the systems; with one, also that system's emulators on
// this PS5 and a page of its games. Copying one is a plan like every other TV action.
constexpr std::size_t max_rom_systems = 24;
constexpr std::size_t max_rom_emulators = 8;
constexpr std::size_t max_rom_games = 20;
struct RomSystem
{
    char id[16] = {};
    char label[49] = {};
    int count = 0;
};
struct RomEmulator
{
    char id[24] = {};
    char name[49] = {};
    bool installed = false;
};
struct RomGame
{
    char name[96] = {};
    char size[16] = {};
    char key[17] = {};   // what the plan names the game by
    bool here = false;   // already in the chosen emulator's folder on this PS5
};
struct Roms
{
    bool available = false; // Chimera has a ROM library
    RomSystem systems[max_rom_systems] = {};
    std::size_t system_count = 0;
    char chosen[16] = {}; // the system the games belong to; empty for the system list
    char label[49] = {};
    char emulator[24] = {}; // the emulator the games are checked against
    RomEmulator emulators[max_rom_emulators] = {};
    std::size_t emulator_count = 0;
    RomGame games[max_rom_games] = {};
    std::size_t game_count = 0;
    int total = 0;  // games of this system for this emulator
    int offset = 0; // where this page starts
};
Roms parse_roms(std::string_view body);
// The path that asks Chimera for the ROM list. An empty system asks for the systems. 0 when an id
// holds other characters than letters, digits, dash and underscore, or the path does not fit.
std::size_t roms_path(char *out, std::size_t capacity, std::string_view system, std::string_view emulator, int offset);
// The plan target for one game: "<system>.<emulator>.<key>"; 0 when it does not fit.
std::size_t rom_target(char *out, std::size_t capacity, std::string_view system, std::string_view emulator, std::string_view key);

// Game updates through PatchDL on this PS5 (2026-11-20): whether it runs and the games it has an
// update for. Cross on a game plans its update; PatchDL downloads and installs it on the PS5.
constexpr std::size_t max_updates = 20;
struct UpdateRow
{
    char id[10] = {};     // the title ID, also the plan target
    char name[49] = {};
    char from[10] = {};
    char to[10] = {};
    char size[16] = {};
    char state[32] = {};  // empty, or how far PatchDL is, in ready text
    int percent = 0;
    bool can = false;     // an update can be started now
};
struct Updates
{
    bool running = false;  // PatchDL answers on this PS5
    bool reviewed = false; // and it is the version Chimera checked
    bool autostart = false;
    char note[96] = {};    // why the list is empty, in ready text
    UpdateRow rows[max_updates] = {};
    std::size_t count = 0;
};
Updates parse_updates(std::string_view body);

// ---- Activity: what Chimera is doing, what failed and what finished. Reading only. ----
enum class WorkKind
{
    running,
    waiting, // queued, or waiting to try again
    failed,
    done,
};
struct WorkItem
{
    char label[64] = {};
    char when[33] = {}; // when it ended; empty while it runs
    char note[97] = {}; // why it waits, or why it failed
    char id[41] = {};   // Chimera's name for this work; empty when it has none
    char art[10] = {};  // the game whose cover Chimera can give, else empty
    bool again = false; // failed work that Chimera can try again
    WorkKind kind = WorkKind::waiting;
    int percent = 0;
};
struct Activity
{
    WorkItem items[max_titles] = {};
    std::size_t count = 0;
    int offset = 0;
    int next = -1;
    int running = 0;
    int failed = 0;
    // Only in the answer to "since your last visit": how much finished, and since when.
    int done = 0;
    char since[33] = {};
    // Whether a Claude session may watch ("view") or press buttons ("control"); empty when off.
    char claude[8] = {};
};
Activity parse_activity(std::string_view body);

// The mark Chimera gives with "since your last visit"; the app keeps it and sends it back next time.
// False unless it is 1 to 15 digits.
constexpr std::size_t mark_size = 16;
bool parse_mark(std::string_view body, char *out, std::size_t capacity);
bool is_mark(std::string_view value) noexcept;

// ---- Trophies, save copies and this PS5: reading only ----
// Chimera writes every date and size as ready text; the app has no clock or number formatting.
struct TrophyItem
{
    char name[49] = {};
    int earned = 0;
    int total = 0;
    bool platinum = false;
    char art[10] = {}; // the game whose cover Chimera can give, else empty
    char title_id[10] = {}; // the game, so its trophies can be opened; empty when Chimera did not say
};
struct Trophies
{
    TrophyItem items[max_titles] = {};
    std::size_t count = 0;
    int next = -1;
};
Trophies parse_trophies(std::string_view body);

// The trophies of one game, a page at a time.
enum class TrophyGrade
{
    bronze,
    silver,
    gold,
    platinum,
};
enum class TrophyState
{
    unknown,
    earned,
    missing,
};
struct TrophyEntry
{
    char name[49] = {};
    char about[97] = {}; // how to earn it; for a hidden trophy a sentence that keeps the secret
    char when[33] = {};  // "Today, 07:10" when earned and Chimera knows when
    TrophyGrade grade = TrophyGrade::bronze;
    TrophyState state = TrophyState::unknown;
    int id = -1;       // the trophy's number in its game
    bool icon = false; // Chimera can give its own icon (never for a hidden trophy not yet earned)
    bool can = false;  // Chimera offers to unlock it from the TV: locked, read from this PS5, not the platinum
};
struct TrophyGame
{
    char game[49] = {};
    char art[10] = {};
    int earned = 0;
    int total = 0;
    int missing = 0;
    bool from_console = false; // read from this PS5 rather than from the imported history
    bool cover = false;        // Chimera can give the game's cover
    int grade_earned[4] = {};  // per grade, bronze to platinum
    int grade_total[4] = {};
    TrophyEntry items[max_titles] = {};
    std::size_t count = 0;
    int next = -1;
};
TrophyGame parse_trophy_game(std::string_view body);

enum class SaveState
{
    unknown,
    checked, // the newest copy was checked against what Chimera stored
    kept,    // Chimera keeps a copy
    none,    // no copy yet
};
struct SaveItem
{
    char name[49] = {};
    char when[33] = {}; // "Today, 07:10"
    SaveState state = SaveState::unknown;
    char art[10] = {}; // the game whose cover Chimera can give, else empty
    char title_id[10] = {}; // the game, so a new copy can be asked from the TV
};
struct Saves
{
    SaveItem items[max_titles] = {};
    std::size_t count = 0;
    int offset = 0;
    int next = -1;
    int games = 0;       // games with at least one copy
    char last[33] = {};  // when the newest copy was made
};
Saves parse_saves(std::string_view body);

enum class ConsoleState
{
    unknown,
    ready,   // Chimera can install, copy and update
    partly,  // connected, but something Chimera needs is missing
    offline, // Chimera cannot reach this PS5
};
struct Drive
{
    char name[25] = {};
    char space[33] = {}; // "512 of 825 GB"
    int percent = 0;     // used
    bool connected = true;
};
struct ConsoleInfo
{
    ConsoleState state = ConsoleState::unknown;
    char firmware[17] = {};  // empty when Chimera has not seen it
    char jailbreak[17] = {}; // a short word from Chimera, e.g. "Active"
    char helpers[25] = {};   // e.g. "3 of 3 running"
    char missing[65] = {};   // what is missing when partly ready
    char checked[33] = {};   // when Chimera looked
    Drive drives[8] = {};
    std::size_t drive_count = 0;
};
ConsoleInfo parse_console(std::string_view body);

struct Plan
{
    char plan_id[33] = {};
    char plan_token[65] = {};
    char confirm_code[5] = {};
    char title_id[10] = {};
    bool build = false;
    bool firmware_warning = false;
    // An app plan has no title ID: it names the app and the release instead.
    bool app = false;
    bool update = false;
    char app_name[49] = {};
    char release[25] = {};
    // A small action (Startup list, try again, cheat files): Chimera writes what the TV shows.
    bool action = false;
    char headline[80] = {};
    char detail[160] = {};
    char warning[160] = {};
};
bool parse_plan(std::string_view body, Plan &out, std::string_view expected_title = {});
bool parse_app_plan(std::string_view body, Plan &out);
bool parse_action_plan(std::string_view body, Plan &out);

// {"action":"startup","target":"kstuff.elf"}; 0 unless both are plain names ([A-Za-z0-9._-]).
std::size_t action_plan_body(char *out, std::size_t capacity, std::string_view action, std::string_view target);

// {"appId":"ps5-retroarch"}; 0 unless the ID is made of [A-Za-z0-9_-] only.
std::size_t app_plan_body(char *out, std::size_t capacity, std::string_view app_id);

// {"titleId":"PPSA01234"}; 0 unless the ID is a PS5 title ID.
std::size_t plan_body(char *out, std::size_t capacity, std::string_view title_id);
std::size_t confirm_body(char *out, std::size_t capacity, const Plan &plan);

struct Outcome
{
    bool accepted = false;
    bool unknown = false; // Confirmation may have reached Chimera before the reply was lost.
    bool build = false;
    bool install = false;
    bool app = false;   // a homebrew app is being placed
    bool done = false;  // a small action that is finished, not only started
    char message[160] = {}; // Chimera's own sentence: what was done, or why it was refused
    char code[40] = {}; // Chimera's refusal code, e.g. COMPANION_PLAN_INVALID
};
Outcome parse_outcome(std::string_view response);
Outcome parse_confirmation(std::string_view response);

bool is_ps5_title(std::string_view value);
// A game ID as Chimera names covers by: four capital letters and five digits.
bool is_game_id(std::string_view value);

// Where Chimera is on the home network. Chimera writes it next to the app when it places the app:
// {"server":"192.0.2.10:1221"}. Anything but four numbers and a port leaves it invalid.
struct ServerAddress
{
    bool valid = false;
    char host[16] = {};
    unsigned port = 0;
};
ServerAddress parse_server_file(std::string_view json);
} // namespace chimera
