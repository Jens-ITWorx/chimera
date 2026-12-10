/*
 * Chimera companion for PS5 - what the app shows and how the controller moves through it.
 * Copyright (C) 2026 Chimera contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Structure agreed with the owner on 2026-11-11: a fixed rail with the same parts as the Chimera
 * web app. No PS5 calls live here, so the navigation is tested on a PC.
 */

#pragma once

#include "companion_core.hpp"

#include <cstddef>
#include <cstdint>
#include <string_view>

namespace chimera
{
enum class Section
{
    home,
    games,
    apps,
    trophies,
    backups,
    console,
    activity,
    settings,
};
constexpr std::size_t section_count = 8;

// Where the content area is inside the chosen part.
enum class Screen
{
    browse,  // the part's own page
    detail,  // Games: one game, with its cover and its action
    pairing, // Settings: the code on the TV
    plan,    // Games and Apps: check and confirm
    result,  // Games and Apps: started or refused
    trophy_game, // Trophies: the trophies of one game
};

// One request to Chimera at a time; the app runs it and writes the answer into the model.
enum class Job
{
    none,
    status,
    pair_start,
    pair_poll,
    library,
    apps,
    payloads,
    roms,
    updates,
    activity, since,
    trophies,
    trophy_game,
    saves,
    console,
    plan,
    app_plan, action_plan,
    confirm, receipt,
};

constexpr std::size_t grid_columns = 5; // games per row
constexpr std::size_t apps_tab_count = 4; // Apps, Payloads, Startup, ROMs
constexpr std::size_t roms_tab = 3;
constexpr std::size_t games_tab_count = 4; // PS5, PS4, On this PS5, Updates
constexpr std::size_t updates_tab = 3;

constexpr std::uint32_t button_options = 0x00000008;
constexpr std::uint32_t button_up = 0x00000010;
constexpr std::uint32_t button_right = 0x00000020;
constexpr std::uint32_t button_down = 0x00000040;
constexpr std::uint32_t button_left = 0x00000080;
constexpr std::uint32_t button_l2 = 0x00000100;
constexpr std::uint32_t button_r2 = 0x00000200;
constexpr std::uint32_t button_l1 = 0x00000400;
constexpr std::uint32_t button_r1 = 0x00000800;
constexpr std::uint32_t button_triangle = 0x00001000;
constexpr std::uint32_t button_circle = 0x00002000;
constexpr std::uint32_t button_cross = 0x00004000;
constexpr std::uint32_t button_square = 0x00008000;

// Pictures kept by game ID: a small table of names, with the pixels held elsewhere. A new name takes
// the next place in turn, so the oldest picture makes room.
constexpr std::size_t max_slots = 64;
struct Slots
{
    char id[max_slots][16] = {}; // a game ID, or a game ID with a trophy number
    bool ready[max_slots] = {}; // the pixels of this place have arrived
    std::size_t next = 0;
};
// The place of this game among the first `limit` places, or -1.
[[nodiscard]] int find_slot(const Slots &slots, std::string_view id, std::size_t limit) noexcept;
// The place for this game, not ready yet: its own when it has one, else the next in turn.
std::size_t claim_slot(Slots &slots, std::string_view id, std::size_t limit) noexcept;

// The small cover in a list row, made on the PS5 from the cover Chimera gives.
constexpr int thumb_width = 40;
constexpr int thumb_height = 50;
constexpr std::size_t thumb_bytes = static_cast<std::size_t>(thumb_width) * thumb_height * 3;
void shrink_cover(const std::uint8_t *cover, std::uint8_t *thumb) noexcept;

// How often the app asks Chimera for the status: every ten seconds while someone uses it, once a
// minute after two minutes without a button, but always every ten seconds on the Activity page.
[[nodiscard]] long long status_every_ms(long long idle_ms, bool on_activity, bool active_work = false) noexcept;

// How many pages back the Games list remembers.
constexpr std::size_t max_pages = 32;

// Motion follows causality only (DESIGN.md): a change of place, a change of selection, real work.
// It lasts a few frames and then the picture is still again.
constexpr unsigned motion_frames = 9;
struct Motion
{
    unsigned frame = motion_frames; // motion_frames: at rest
    bool place = false;             // the part or the screen changed, not only the selection
    Section from = Section::home;   // where the rail's marker comes from
};

struct Model
{
    Section section = Section::home;
    bool in_rail = true; // the controller is on the rail, not in the content
    Screen screen = Screen::browse;

    Status status{};
    bool paired = false;
    char token[token_size] = {};
    Pairing pairing{};
    bool pairing_failed = false;
    // Why: the HTTP code Chimera answered, 0 for no answer, pairing_expired for a code that ran out.
    int pairing_code = 0;
    // The app shows the pairing screen by itself once, the first time Chimera answers.
    bool pair_offered = false;
    // Chimera stopped accepting this app's token (removed in Chimera, or Chimera was reset): the
    // pairing screen says why it is asked again.
    bool token_revoked = false;

    Library library{};
    unsigned library_revision = 0;
    bool library_loaded = false;
    bool library_failed = false;
    int library_error = 0; // as apps_error, when the list failed
    bool library_other_console = false; // Chimera is set to another PS5 (COMPANION_OTHER_CONSOLE)
    std::size_t selected = 0;
    int offset = 0;
    int page_starts[max_pages] = {}; // where the earlier pages began, for L1
    std::size_t page_depth = 0;
    bool updates_only = false; // Square: only games with a newer version
    std::size_t games_tab = 0; // L1 R1: PS5 games with a package, PS4 games with one, what is on this PS5
    char games_letter = 0;     // L2 R2: the list starts at this letter, 'A' to 'Z'; 0 is the whole list
    bool cover_ready[max_titles] = {}; // the pixels for this game have arrived

    Apps apps{};
    bool apps_loaded = false;
    int apps_error = 0; // 0 when the list was read, otherwise the HTTP code (-1: no answer)
    bool apps_other_console = false;
    std::size_t app_selected = 0;
    bool icon_ready[max_titles] = {}; // the pixels of this app's icon have arrived

    // Apps has three pages, switched with L1 and R1: the apps, the payloads Chimera keeps, and what
    // starts with the PS5.
    std::size_t apps_tab = 0;
    Payloads payloads{};
    bool payloads_loaded = false;
    int payloads_error = 0; // as apps_error
    std::size_t payload_selected = 0;

    // ROMs, the fourth page of Apps: first the systems of the owner's ROM library, then the games of
    // the chosen system for one emulator on this PS5. Cross on a game plans its copy.
    Roms roms{};
    bool roms_loaded = false;
    int roms_error = 0; // as apps_error
    std::size_t rom_selected = 0;
    char rom_system[16] = {};   // empty: the system list
    char rom_emulator[24] = {}; // empty: Chimera picks the first emulator on this PS5
    int rom_offset = 0;

    // Updates, the fourth page of Games: what PatchDL on this PS5 has an update for. Cross plans one.
    Updates game_updates{};
    bool game_updates_loaded = false;
    int game_updates_error = 0; // as apps_error
    std::size_t update_selected = 0;

    // Activity from Chimera's own work queue, for a paired app. Unpaired, the page shows the short
    // list that comes with the status.
    Activity activity{};
    bool activity_loaded = false;
    int activity_error = 0; // as apps_error
    std::size_t activity_selected = 0;
    int activity_offset = 0;
    // What finished or failed since this app was last opened; read once after the start.
    Activity since{};

    // Small covers for the rows of Trophies, Backups and Activity; the pixels are kept by main.cpp.
    Slots thumbs{};

    // Trophies, Backups and PS5 are for reading; each is asked for when its part is opened.
    Trophies trophies{};
    bool trophies_loaded = false;
    int trophies_error = 0; // as apps_error
    std::size_t trophy_selected = 0;
    int trophy_offset = 0;
    // The game opened in Trophies, a page at a time; Square shows only the ones still to earn.
    TrophyGame trophy_game{};
    bool trophy_game_loaded = false;
    int trophy_game_error = 0; // as apps_error
    char trophy_game_id[10] = {};
    std::size_t trophy_game_selected = 0;
    int trophy_game_offset = 0;
    bool trophy_missing_only = false;

    // Play: the app asks the PS5 itself to start a game that is on it; Chimera is not involved.
    // launch_state: 0 nothing asked, 1 asked (the controller loop starts it), 2 started, -1 refused.
    char launch_title[10] = {};
    int launch_state = 0;
    int launch_error = 0;
    bool trophy_icon_ready[max_titles] = {}; // the pixels of this row's icon have arrived
    bool trophy_cover_ready = false;         // the pixels of the game's cover have arrived
    Saves saves{};
    bool saves_loaded = false;
    int saves_error = 0;
    std::size_t save_selected = 0;
    int save_offset = 0;
    ConsoleInfo console{};
    bool console_loaded = false;
    int console_error = 0;

    bool from_apps = false; // the plan and result screens return to the list they came from
    bool from_trophy = false; // the plan to unlock one trophy returns to that game's trophy page
    Plan plan{};
    unsigned plan_left = 0;
    char plan_error[40] = {};
    char plan_reason[160] = {}; // Chimera's own sentence for a refused plan, when it gave one
    // The small action being planned: what, and for which payload or work.
    char action[20] = {};
    char action_target[130] = {};
    Outcome outcome{};
    char receipt_plan_id[33] = {};
    char outcome_name[49] = {}; // what the confirmed plan was about, kept for the result page

    std::size_t home_selected = 0;
    std::size_t settings_selected = 0; // Pairing, Language, Cheats, This app
    bool dutch = false;                // the language of the screens; English by default

    // Facts the screens show but the controller logic does not change.
    Motion motion{};
    unsigned pulse = 0;      // steps while the screen waits for Chimera; 0 when it does not
    unsigned frame = 0;      // frames since the app started, for the opening animation
    bool working = false;    // a request is running or waiting to run
    bool has_pad = true;
    bool configured = true;  // a Chimera address was built in
    int seconds_since_update = -1;
    char host[16] = {};
    unsigned port = 0;
};

// The opening animation: the three parts of the crest come together, then the name appears.
constexpr unsigned opening_frames = 54;

// Called once per frame by the frame loop: starts a short motion when the place or the selection
// differs from the picture drawn last, moves a running one on, and steps the waiting mark.
// tick counts frames. A still screen stays byte-for-byte equal, so it is not drawn again.
void follow(Model &view, const Model &drawn, unsigned tick) noexcept;

// True while the screen in view shows that it waits for Chimera.
[[nodiscard]] bool waiting_in_view(const Model &model) noexcept;

// A game the PS5 already has, so Play can be offered for it. Never a game that is only queued or
// copied: Chimera marks on_console and update from a scan of this PS5.
[[nodiscard]] bool playable(const LibraryItem &item) noexcept;

// Applies newly pressed buttons and returns the request to start, or Job::none.
Job press(Model &model, std::uint32_t pressed) noexcept;

// A late library result must never retarget the row used by detail or confirmation.
[[nodiscard]] inline bool accepts_library_result(const Model &model, unsigned revision) noexcept
{
    return model.screen == Screen::browse && model.library_revision == revision;
}

// What the app reads by itself: the part in view first, then every other part once, so nothing
// waits for a button. Job::none when all of it was read or refused, or while Chimera is away.
[[nodiscard]] Job wanted(const Model &model) noexcept;

constexpr int pairing_expired = -1;
// Not paired and Chimera answers: open the pairing screen, once, without a button. True when it did;
// the caller then asks Chimera for a code.
[[nodiscard]] bool offer_pairing(Model &model) noexcept;

// A direction that is held repeats: after a short wait, then steadily. Other buttons never repeat.
constexpr std::uint32_t button_directions = button_up | button_right | button_down | button_left;
constexpr unsigned hold_first_ms = 400;
constexpr unsigned hold_next_ms = 110;
struct Hold
{
    std::uint32_t buttons = 0;   // what was down at the last reading
    std::uint32_t direction = 0; // the directions being held
    unsigned next = 0;           // when the held direction counts again
    bool resting = false;        // no repeats until every direction is let go
};

// The left stick as a direction, or 0 near the middle. Only the stronger axis counts. Both bytes 0
// means the pad gave no stick reading.
[[nodiscard]] std::uint32_t stick_direction(std::uint8_t x, std::uint8_t y) noexcept;

// What counts as pressed at this reading: buttons that went down, and a held direction when its
// time has come. now_ms may wrap.
[[nodiscard]] std::uint32_t held(Hold &hold, std::uint32_t buttons, unsigned now_ms) noexcept;

// Stops the repeats until the directions are let go: called when a press changed the place, so a
// held direction never walks on through the next screen.
void rest(Hold &hold) noexcept;

// Whole seconds left until the deadline, rounded up; 0 once it has passed.
[[nodiscard]] unsigned seconds_left(long long deadline_ms, long long now_ms) noexcept;

// The name to show for the open plan: the game or app name when known, else the title ID.
const char *plan_name(const Model &model) noexcept;
} // namespace chimera
