/*
 * Chimera companion for PS5 - draws the TV screens on a PC for review.
 * Copyright (C) 2026 Chimera contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Writes one 1920x1080 PPM picture per screen into the folder given as the first argument. The
 * pictures come from the same drawing code the PS5 runs; only the frame layout differs. All names
 * and numbers are example data.
 */

#include "../src/screens.hpp"

#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

namespace
{
using chimera::Model;

void set(char *out, std::size_t capacity, const char *value)
{
    std::snprintf(out, capacity, "%s", value);
}

Model base()
{
    Model model;
    model.frame = chimera::opening_frames; // past the opening animation
    model.status.link = chimera::Link::ok;
    model.status.console_connected = true;
    model.status.running = 2;
    model.status.transfer_count = 2;
    set(model.status.transfers[0].label, chimera::label_size, "Astro Bot, copying to PS5");
    model.status.transfers[0].percent = 57;
    set(model.status.transfers[1].label, chimera::label_size, "PS5 RetroArch v4.0.0-beta-4");
    model.status.transfers[1].percent = 12;
    model.paired = true;
    model.seconds_since_update = 4;
    set(model.host, sizeof(model.host), "192.0.2.10");
    model.port = 1221;
    const char *games[][2] = {{"PPSA01325", "Astro Bot"}, {"PPSA01284", "Returnal"}, {"PPSA01473", "Ratchet & Clank: Rift Apart"},
                              {"PPSA01304", "Sackboy: A Big Adventure"}, {"PPSA01342", "Demon's Souls"}, {"PPSA05685", "Stray"},
                              {"PPSA02530", "Kena: Bridge of Spirits"}, {"PPSA03396", "Pok\xc3\xa9mon-achtige naam met \xc3\xa9\xc3\xab\xc3\xaf en een heel lange titel die niet past"}};
    for (const auto &game : games)
    {
        chimera::LibraryItem &item = model.library.items[model.library.count++];
        set(item.title_id, sizeof(item.title_id), game[0]);
        set(item.name, sizeof(item.name), game[1]);
    }
    model.library.items[1].build = true;
    model.library.items[1].firmware_warning = true;
    model.library.items[2].update = true;
    set(model.library.items[2].installed, sizeof(model.library.items[2].installed), "01.002");
    set(model.library.items[2].version, sizeof(model.library.items[2].version), "01.005");
    set(model.library.free, sizeof(model.library.free), "212 GB");
    model.library.items[4].build = true;
    model.library_loaded = true;
    const struct
    {
        const char *id;
        const char *name;
        const char *latest;
        chimera::AppAction action;
    } apps[] = {{"ps5-retroarch", "PS5 RetroArch", "v4.0.0-beta-4", chimera::AppAction::update},
                {"prosperoeden", "ProsperoEden", "v1.005.000", chimera::AppAction::install},
                {"mupen64plus-ps5", "Mupen64Plus PS5", "0.7.5", chimera::AppAction::install},
                {"porpoise", "Porpoise", "v4.5", chimera::AppAction::in_app},
                {"psflycast", "PSFlyCast", "v1.3.5", chimera::AppAction::current},
                {"swanstationps5", "SwanStationPS5", "1.6.2", chimera::AppAction::current},
                {"ps5x360", "PS5X360", "", chimera::AppAction::none}};
    for (const auto &app : apps)
    {
        chimera::AppItem &item = model.apps.items[model.apps.count++];
        set(item.app_id, sizeof(item.app_id), app.id);
        set(item.name, sizeof(item.name), app.name);
        set(item.latest, sizeof(item.latest), app.latest);
        item.action = app.action;
    }
    model.apps_loaded = true;
    return model;
}

// Made-up cover art: flat bands in the colours of each game, enough to judge the layout.
std::vector<std::uint8_t> sample_covers(Model &model)
{
    std::vector<std::uint8_t> pixels(chimera::max_titles * chimera::cover_bytes);
    const unsigned colours[][2] = {{0x0d4f8b, 0x1c86c9}, {0x3b1d5e, 0x7a2f6b}, {0x7a3a12, 0xc26a1e}, {0x5a4a14, 0xa8891f}, {0x1f2a33, 0x45606e}, {0x12403a, 0x1f8f7a}};
    for (std::size_t index = 0; index < model.library.count && index < 6; ++index)
    {
        model.library.items[index].cover = true;
        model.cover_ready[index] = true;
        for (int y = 0; y < chimera::cover_height; ++y)
            for (int x = 0; x < chimera::cover_width; ++x)
            {
                const bool upper = y * chimera::cover_width < (chimera::cover_height * 6 / 10) * chimera::cover_width - x * (chimera::cover_height * 4 / 10);
                const unsigned colour = colours[index][upper ? 0 : 1];
                std::uint8_t *at = pixels.data() + index * chimera::cover_bytes + (static_cast<std::size_t>(y) * chimera::cover_width + x) * 3;
                at[0] = static_cast<std::uint8_t>(colour >> 16);
                at[1] = static_cast<std::uint8_t>(colour >> 8);
                at[2] = static_cast<std::uint8_t>(colour);
            }
    }
    return pixels;
}

const std::uint8_t *art = nullptr;
const std::uint8_t *icon_art = nullptr;

// Small covers for the list rows, made from flat colour like the large ones.
std::vector<std::uint8_t> thumb_pixels(chimera::max_slots * chimera::thumb_bytes);
void sample_thumb(Model &model, const char *id, unsigned upper, unsigned lower)
{
    const std::size_t slot = chimera::claim_slot(model.thumbs, id, chimera::max_slots);
    for (int y = 0; y < chimera::thumb_height; ++y)
        for (int x = 0; x < chimera::thumb_width; ++x)
        {
            const unsigned colour = y * 10 < chimera::thumb_height * 6 - x * 6 ? upper : lower;
            std::uint8_t *at = thumb_pixels.data() + slot * chimera::thumb_bytes + (static_cast<std::size_t>(y) * chimera::thumb_width + static_cast<std::size_t>(x)) * 3;
            at[0] = static_cast<std::uint8_t>(colour >> 16);
            at[1] = static_cast<std::uint8_t>(colour >> 8);
            at[2] = static_cast<std::uint8_t>(colour);
        }
    model.thumbs.ready[slot] = true;
}

// Only screens whose name holds this text are written, when it is given (a faster review).
std::string only;

bool write(const std::string &folder, const char *name, const Model &model)
{
    if (!only.empty() && std::string(name).find(only) == std::string::npos)
        return true;
    static std::vector<std::uint32_t> frame(static_cast<std::size_t>(chimera::ui::frame_width) * chimera::ui::frame_height);
    chimera::ui::Surface surface(frame.data(), false);
    chimera::ui::draw_frame(surface, model, art, icon_art, thumb_pixels.data(), model.trophy_cover_ready ? art : nullptr, icon_art);
    const std::string path = folder + "/" + name + ".ppm";
    std::FILE *file = std::fopen(path.c_str(), "wb");
    if (file == nullptr)
        return false;
    std::fprintf(file, "P6\n%d %d\n255\n", chimera::ui::frame_width, chimera::ui::frame_height);
    for (const std::uint32_t pixel : frame)
    {
        const unsigned char rgb[3] = {static_cast<unsigned char>(pixel & 0xff), static_cast<unsigned char>((pixel >> 8) & 0xff),
                                      static_cast<unsigned char>((pixel >> 16) & 0xff)};
        std::fwrite(rgb, 1, 3, file);
    }
    return std::fclose(file) == 0;
}
} // namespace

int main(int argc, char **argv)
{
    if (argc != 2 && argc != 3)
    {
        std::printf("usage: render_screens <output folder>\n");
        return 2;
    }
    const std::string folder = argv[1];
    if (argc > 2)
        only = argv[2];
    bool ok = true;

    Model model = base();
    for (const unsigned frame : {0U, 6U, 12U, 30U})
    {
        model.frame = frame;
        ok &= write(folder, (std::string("00-opening-") + std::to_string(frame)).c_str(), model);
    }
    model.frame = chimera::opening_frames;
    const std::vector<std::uint8_t> covers = sample_covers(model);
    const Model with_covers = model;
    art = covers.data();
    ok &= write(folder, "01-home-rail", model);
    model.in_rail = false;
    ok &= write(folder, "02-home", model);

    {
        // Home after the app was closed for a while: what finished and what needs attention.
        Model back = model;
        back.since.done = 3;
        back.since.failed = 1;
        set(back.since.since, sizeof(back.since.since), "Yesterday, 21:14");
        const struct
        {
            const char *label;
            chimera::WorkKind kind;
            const char *when;
        } rows[] = {{"Install Returnal", chimera::WorkKind::failed, "Today, 07:10"},
                    {"Install Astro Bot", chimera::WorkKind::done, "Today, 06:02"},
                    {"Make a package for Ratchet & Clank: Rift Apart", chimera::WorkKind::done, "Yesterday, 23:40"}};
        for (const auto &row : rows)
        {
            chimera::WorkItem &item = back.since.items[back.since.count++];
            set(item.label, sizeof(item.label), row.label);
            item.kind = row.kind;
            set(item.when, sizeof(item.when), row.when);
        }
        ok &= write(folder, "02b-home-since-last-visit", back);
        back.status.transfer_count = 0;
        back.status.running = 0;
        back.since.failed = 0;
        back.since.items[0].kind = chimera::WorkKind::done;
        back.dutch = true;
        ok &= write(folder, "02c-home-since-last-visit-nl", back);
    }

    model = base();
    model.paired = false;
    model.library = chimera::Library{};
    model.library_loaded = false;
    model.status.transfer_count = 0;
    model.status.running = 0;
    model.in_rail = false;
    ok &= write(folder, "03-home-not-paired", model);

    model = base();
    model.status = chimera::Status{};
    model.status.link = chimera::Link::unreachable;
    model.in_rail = false;
    ok &= write(folder, "04-home-no-answer", model);

    model = with_covers;
    model.section = chimera::Section::games;
    model.in_rail = false;
    model.selected = 1;
    set(model.library.items[1].size, sizeof(model.library.items[1].size), "56.0 GB");
    set(model.library.items[1].trophies, sizeof(model.library.items[1].trophies), "14 of 31");
    set(model.library.items[1].save_copy, sizeof(model.library.items[1].save_copy), "Today, 07:10");
    ok &= write(folder, "05-games", model);
    {
        Model states = model;
        states.library = chimera::Library{};
        states.library_loaded = false;
        ok &= write(folder, "05a-games-loading", states);
        states.library_loaded = true;
        ok &= write(folder, "05b-games-empty", states);
        states.library_loaded = false;
        states.library_failed = true;
        states.library_error = 503;
        states.dutch = true;
        ok &= write(folder, "05c-games-error-nl", states);
        states.library_failed = false;
        states.status.link = chimera::Link::unreachable;
        ok &= write(folder, "05d-games-disconnected-nl", states);
    }
    model.screen = chimera::Screen::detail;
    ok &= write(folder, "06-game", model);
    {
        Model long_title = model;
        auto &game = long_title.library.items[long_title.selected];
        set(game.name, sizeof(game.name), "Northwind Observatory: A Very Long Journey Through the Forgotten Stations of the Outer Rim");
        long_title.dutch = true;
        ok &= write(folder, "06a-game-long-nl", long_title);
    }
    model.selected = 7;
    ok &= write(folder, "06b-game-no-cover", model);
    model.screen = chimera::Screen::browse;
    ok &= write(folder, "06c-games-second-row", model);
    {
        // A later page, narrowed to updates; and no updates at all.
        Model narrowed = model;
        narrowed.updates_only = true;
        narrowed.page_depth = 1;
        narrowed.library.next = -1;
        ok &= write(folder, "06f-games-updates-only", narrowed);
        narrowed.dutch = true;
        narrowed.updates_only = false;
        ok &= write(folder, "06h-games-later-page-nl", narrowed);
        narrowed.updates_only = true;
        narrowed.library = chimera::Library{};
        narrowed.page_depth = 0;
        narrowed.dutch = true;
        ok &= write(folder, "06g-games-no-updates-nl", narrowed);
        // The PS4 list and what is on this PS5: shown, nothing to start.
        Model other = model;
        other.games_tab = 1;
        set(other.library.items[0].title_id, sizeof(other.library.items[0].title_id), "CUSA00001");
        other.library.items[0].view_only = true;
        other.library.items[0].packaged = true;
        other.library.items[0].update = false;
        ok &= write(folder, "06i-games-ps4", other);
        {
            Model cup = model;
            cup.section = chimera::Section::trophies;
            cup.in_rail = false;
            cup.screen = chimera::Screen::trophy_game;
            cup.trophy_game_loaded = true;
            cup.trophy_game = chimera::parse_trophy_game("{\"game\":\"Astro Bot\",\"art\":\"PPSA00001\",\"cover\":true,\"earned\":3,\"total\":44,\"missing\":41,\"fromConsole\":true,"
                "\"platinumEarned\":0,\"platinumTotal\":1,\"goldEarned\":1,\"goldTotal\":4,\"silverEarned\":0,\"silverTotal\":12,\"bronzeEarned\":2,\"bronzeTotal\":27,\"items\":["
                "{\"trophy\":\"Astro Bot\",\"about\":\"Earn every trophy in the game\",\"grade\":\"platinum\",\"state\":\"missing\",\"when\":\"\",\"id\":0,\"icon\":true},"
                "{\"trophy\":\"Crash Site Cleared\",\"about\":\"Find every part of the ship\",\"grade\":\"gold\",\"state\":\"earned\",\"when\":\"Yesterday, 22:41\",\"id\":1,\"icon\":true},"
                "{\"trophy\":\"Hidden trophy\",\"about\":\"You see it once you have it.\",\"grade\":\"silver\",\"state\":\"missing\",\"when\":\"\"},"
                "{\"trophy\":\"First Steps\",\"about\":\"Finish the first level\",\"grade\":\"bronze\",\"state\":\"earned\",\"when\":\"12 days ago\",\"id\":3,\"icon\":true},"
                "{\"trophy\":\"Bot Collector\",\"about\":\"Rescue 100 bots\",\"grade\":\"bronze\",\"state\":\"earned\",\"when\":\"Today, 07:10\",\"id\":4,\"icon\":true},"
                "{\"trophy\":\"High Flyer\",\"about\":\"Stay in the air for a whole minute\",\"grade\":\"silver\",\"state\":\"missing\",\"when\":\"\",\"id\":5,\"icon\":true}],\"next\":20}");
            cup.trophy_cover_ready = true;
            for (std::size_t at = 0; at < cup.trophy_game.count; ++at)
                cup.trophy_icon_ready[at] = cup.trophy_game.items[at].icon;
            ok &= write(folder, "13g-trophy-game", cup);
            cup.trophy_game_selected = 2;
            cup.dutch = true;
            ok &= write(folder, "13h-trophy-game-nl", cup);
            cup.dutch = false;
            {
                // Halfway through the glide of a list that scrolls one row down.
                Model glide = cup;
                for (std::size_t index = glide.trophy_game.count; index < 10; ++index)
                    glide.trophy_game.items[index] = glide.trophy_game.items[index % 6];
                glide.trophy_game.count = 10;
                glide.trophy_game_selected = 6;
                ok &= write(folder, "17c-motion-list-before", glide);
                glide.trophy_game_selected = 7;
                glide.motion = chimera::Motion{2, false, chimera::Section::trophies};
                ok &= write(folder, "17c-motion-list-glide", glide);
            }
            cup.trophy_missing_only = true;
            cup.trophy_game.count = 0;
            ok &= write(folder, "13i-trophy-game-all-earned", cup);
            cup.trophy_game_loaded = false;
            cup.trophy_game_error = 404;
            cup.trophy_missing_only = false;
            ok &= write(folder, "13j-trophy-game-none", cup);
        }
        {
            Model lettered = model;
            lettered.games_letter = 'M';
            lettered.dutch = true;
            ok &= write(folder, "06p-games-from-letter-nl", lettered);
            lettered.library = chimera::Library{};
            lettered.library_loaded = true;
            lettered.games_letter = 'X';
            lettered.dutch = false;
            ok &= write(folder, "06q-games-no-letter", lettered);
        }
        other.screen = chimera::Screen::detail;
        other.selected = 0;
        other.dutch = true;
        ok &= write(folder, "06j-game-ps4-shown-nl", other);
        other.screen = chimera::Screen::browse;
        other.dutch = false;
        other.games_tab = 2;
        for (std::size_t index = 0; index < other.library.count; ++index)
        {
            other.library.items[index].view_only = true;
            other.library.items[index].on_console = true;
            other.library.items[index].update = false;
            other.library.items[index].packaged = index % 2 == 0;
            set(other.library.items[index].installed, sizeof(other.library.items[index].installed), "01.004.000");
        }
        ok &= write(folder, "06k-games-on-this-ps5", other);
        {
            // Updates through PatchDL, the fourth list of Games.
            Model updates = other;
            updates.games_tab = chimera::updates_tab;
            updates.game_updates = chimera::parse_updates(
                "{\"running\":true,\"reviewed\":true,\"autostart\":\"yes\",\"note\":\"\",\"updates\":["
                "{\"uid\":\"PPSA01284\",\"uname\":\"Astro Bot\",\"ufrom\":\"01.000\",\"uto\":\"01.031\",\"usize\":\"2.4 GB\",\"ustate\":\"\",\"upercent\":0,\"ucan\":true},"
                "{\"uid\":\"PPSA04609\",\"uname\":\"Marvel's Spider-Man 2\",\"ufrom\":\"01.002\",\"uto\":\"01.008\",\"usize\":\"18.1 GB\",\"ustate\":\"Downloading\",\"upercent\":42,\"ucan\":false},"
                "{\"uid\":\"PPSA07950\",\"uname\":\"Stellar Blade\",\"ufrom\":\"01.000\",\"uto\":\"01.010\",\"usize\":\"6.0 GB\",\"ustate\":\"Paused\",\"upercent\":17,\"ucan\":false}]}");
            updates.game_updates_loaded = true;
            updates.update_selected = 0;
            ok &= write(folder, "06u-games-updates", updates);
            updates.dutch = true;
            ok &= write(folder, "06v-games-updates-nl", updates);
            updates.dutch = false;
            updates.game_updates = chimera::parse_updates("{\"running\":false,\"reviewed\":false,\"autostart\":\"no\",\"note\":\"\",\"updates\":[]}");
            ok &= write(folder, "06w-games-updates-no-patchdl", updates);
        }
        other.screen = chimera::Screen::detail;
        other.selected = 1;
        other.library.items[1].can_make = true;
        ok &= write(folder, "06l-game-on-this-ps5", other);
        other.dutch = true;
        ok &= write(folder, "06n-game-on-this-ps5-make-nl", other);
        other.dutch = false;
        other.library.items[1].can_make = false;
        ok &= write(folder, "06o-game-on-this-ps5-no-make", other);
        {
            Model play = other;
            play.library.items[1].on_console = true;
            set(play.launch_title, sizeof(play.launch_title), play.library.items[1].title_id);
            play.launch_state = 2;
            ok &= write(folder, "06r-game-play-started", play);
            play.launch_state = -1;
            play.launch_error = static_cast<int>(0x80020003u);
            play.dutch = true;
            ok &= write(folder, "06s-game-play-refused-nl", play);
        }
        other.screen = chimera::Screen::browse;
        other.library = chimera::Library{};
        other.dutch = true;
        ok &= write(folder, "06m-games-on-this-ps5-none-nl", other);
    }
    {
        // A game update, and a game that is larger than the free space.
        Model newer = model;
        newer.selected = 2;
        newer.screen = chimera::Screen::detail;
        set(newer.library.items[2].size, sizeof(newer.library.items[2].size), "42.3 GB");
        ok &= write(folder, "06d-game-update", newer);
        newer.dutch = true;
        newer.library.items[2].tight = true;
        set(newer.library.free, sizeof(newer.library.free), "31 GB");
        ok &= write(folder, "06e-game-update-tight-nl", newer);
    }

    model = base();
    model.section = chimera::Section::apps;
    model.in_rail = false;
    // Made-up icons for the apps that are on the PS5; the others show their plain tile.
    std::vector<std::uint8_t> icon_pixels(chimera::max_titles * chimera::icon_bytes);
    const unsigned icon_colours[] = {0x27344f, 0, 0, 0x123e52, 0x4a3512, 0x2c2350, 0};
    const char *systems[] = {"RetroArch cores", "Switch", "N64", "GameCube, Wii", "Dreamcast, NAOMI", "PS1", "Xbox 360"};
    for (std::size_t index = 0; index < model.apps.count; ++index)
    {
        set(model.apps.items[index].systems, sizeof(model.apps.items[index].systems), systems[index]);
        if (icon_colours[index] == 0)
            continue;
        model.apps.items[index].icon = true;
        model.icon_ready[index] = true;
        for (std::size_t pixel = 0; pixel < chimera::icon_bytes / 3; ++pixel)
        {
            const bool band = (pixel / chimera::icon_size + pixel % chimera::icon_size) > 96;
            const unsigned colour = band ? icon_colours[index] * 2 : icon_colours[index];
            std::uint8_t *at = icon_pixels.data() + index * chimera::icon_bytes + pixel * 3;
            at[0] = static_cast<std::uint8_t>(colour >> 16);
            at[1] = static_cast<std::uint8_t>(colour >> 8);
            at[2] = static_cast<std::uint8_t>(colour);
        }
    }
    icon_art = icon_pixels.data();
    ok &= write(folder, "07-apps", model);
    const struct
    {
        const char *file;
        const char *version;
        const char *latest;
        bool update;
        chimera::Startup startup;
    } payloads[] = {{"etaHEN.bin", "2.2b", "2.3b", true, chimera::Startup::yes}, {"kstuff.elf", "1.6", "1.6", false, chimera::Startup::yes},
                    {"shadowmountplus.elf", "1.7 beta4", "1.7 beta4", false, chimera::Startup::yes}, {"ps5upload.elf", "1.4.1", "1.4.2", true, chimera::Startup::yes},
                    {"ftpsrv.elf", "0.12", "0.12", false, chimera::Startup::no}, {"klogsrv.elf", "", "1.1", false, chimera::Startup::no}};
    for (const auto &payload : payloads)
    {
        chimera::PayloadItem &item = model.payloads.items[model.payloads.count++];
        set(item.file, sizeof(item.file), payload.file);
        set(item.version, sizeof(item.version), payload.version);
        set(item.latest, sizeof(item.latest), payload.latest);
        item.update = payload.update;
        item.startup = payload.startup;
    }
    const char *steps[] = {"etaHEN.bin", "Wait 2.0 s", "kstuff.elf", "Wait until the PS5 is ready", "shadowmountplus.elf", "ps5upload.elf"};
    for (const char *step : steps)
    {
        chimera::StartupStep &entry = model.payloads.steps[model.payloads.step_count++];
        set(entry.label, sizeof(entry.label), step);
        entry.payload = step[0] != 'W';
    }
    model.payloads.list = chimera::StartupList::read;
    model.payloads_loaded = true;
    model.apps_tab = 1;
    ok &= write(folder, "07b-payloads", model);
    model.apps_tab = 2;
    ok &= write(folder, "07c-startup", model);
    model.payloads.list = chimera::StartupList::unknown;
    ok &= write(folder, "07d-startup-unknown", model);
    icon_art = nullptr;

    // ROMs: the systems of the ROM library, then the games of one system for one emulator.
    model.apps_tab = chimera::roms_tab;
    model.roms = chimera::Roms{};
    model.roms.available = true;
    const struct
    {
        const char *id;
        const char *label;
        int count;
    } rom_systems[] = {{"n64", "Nintendo 64", 31}, {"ps1", "PlayStation", 54}, {"snes", "SNES", 120}, {"switch", "Nintendo Switch", 70}, {"switch2", "Nintendo Switch 2", 1}};
    for (const auto &system : rom_systems)
    {
        chimera::RomSystem &item = model.roms.systems[model.roms.system_count++];
        set(item.id, sizeof(item.id), system.id);
        set(item.label, sizeof(item.label), system.label);
        item.count = system.count;
    }
    model.roms_loaded = true;
    model.rom_selected = 0;
    ok &= write(folder, "07e-roms-systems", model);
    set(model.rom_system, sizeof(model.rom_system), "n64");
    set(model.roms.chosen, sizeof(model.roms.chosen), "n64");
    set(model.roms.label, sizeof(model.roms.label), "Nintendo 64");
    set(model.roms.emulator, sizeof(model.roms.emulator), "mupen64plus-ps5");
    const char *rom_emulators[][2] = {{"mupen64plus-ps5", "Mupen64Plus PS5"}, {"soh-ps5", "Ship of Harkinian"}, {"retroarch", "RetroArch"}};
    for (const auto &emulator : rom_emulators)
    {
        chimera::RomEmulator &item = model.roms.emulators[model.roms.emulator_count++];
        set(item.id, sizeof(item.id), emulator[0]);
        set(item.name, sizeof(item.name), emulator[1]);
        item.installed = true;
    }
    const struct
    {
        const char *name;
        const char *size;
        bool here;
    } rom_games[] = {{"Banjo-Kazooie (Europe) (En,Fr,De).z64", "16 MB", true}, {"Blast Corps (Europe) (En,De).z64", "8 MB", true},
                     {"Legend of Zelda, The - Majora's Mask (USA).z64", "32 MB", false}, {"Mario Kart 64 (Europe) (Rev 1).z64", "12 MB", false},
                     {"Super Mario 64 (USA).z64", "8 MB", false}, {"Wave Race 64 - Kawasaki Jet Ski (USA) (Rev 1).z64", "8 MB", false}};
    for (const auto &game : rom_games)
    {
        chimera::RomGame &item = model.roms.games[model.roms.game_count++];
        set(item.name, sizeof(item.name), game.name);
        set(item.size, sizeof(item.size), game.size);
        set(item.key, sizeof(item.key), "0123456789abcdef");
        item.here = game.here;
    }
    model.roms.total = 31;
    model.rom_selected = 2;
    ok &= write(folder, "07f-roms-games", model);
    model.roms.emulator[0] = '\0';
    model.roms.emulator_count = 0;
    for (std::size_t index = 0; index < model.roms.game_count; ++index)
        model.roms.games[index].here = false;
    ok &= write(folder, "07g-roms-destination-unavailable", model);
    model.apps_tab = 0;

    model = base();
    model.section = chimera::Section::games;
    model.in_rail = false;
    model.selected = 1;
    model.screen = chimera::Screen::plan;
    set(model.plan.plan_id, sizeof(model.plan.plan_id), "0a0a");
    set(model.plan.title_id, sizeof(model.plan.title_id), "PPSA01284");
    model.plan.build = true;
    model.plan.firmware_warning = true;
    model.plan_left = 96;
    ok &= write(folder, "08-plan-game", model);

    model = base();
    model.section = chimera::Section::apps;
    model.in_rail = false;
    model.screen = chimera::Screen::plan;
    model.from_apps = true;
    set(model.plan.plan_id, sizeof(model.plan.plan_id), "0a0a");
    model.plan.app = true;
    model.plan.update = true;
    set(model.plan.app_name, sizeof(model.plan.app_name), "PS5 RetroArch");
    set(model.plan.release, sizeof(model.plan.release), "v4.0.0-beta-4");
    model.plan_left = 118;
    ok &= write(folder, "09-plan-app", model);

    model.plan = chimera::Plan{};
    set(model.plan_error, sizeof(model.plan_error), "NATIVE_UPDATES_ITSELF");
    ok &= write(folder, "10-plan-refused", model);

    model.screen = chimera::Screen::result;
    model.outcome.accepted = true;
    model.outcome.app = true;
    set(model.outcome_name, sizeof(model.outcome_name), "PS5 RetroArch");
    ok &= write(folder, "11-result-started", model);
    model.outcome = chimera::Outcome{};
    set(model.outcome.code, sizeof(model.outcome.code), "COMPANION_PLAN_INVALID");
    ok &= write(folder, "12-result-refused", model);
    {
        Model uncertain = model;
        uncertain.outcome = chimera::parse_confirmation("");
        set(uncertain.receipt_plan_id, sizeof(uncertain.receipt_plan_id), "0102030405060708");
        ok &= write(folder, "12a-result-unknown", uncertain);
        uncertain.dutch = true;
        ok &= write(folder, "12b-result-unknown-nl", uncertain);
    }

    model = base();
    model.section = chimera::Section::trophies;
    model.in_rail = false;
    const struct
    {
        const char *name;
        int earned;
        int total;
        bool platinum;
    } trophies[] = {{"Astro Bot", 44, 44, true}, {"Returnal", 14, 31, false}, {"Ratchet & Clank: Rift Apart", 33, 47, false},
                    {"Sackboy: A Big Adventure", 9, 46, false}, {"Stray", 25, 25, true}, {"Demon's Souls", 0, 38, false}};
    for (const auto &entry : trophies)
    {
        chimera::TrophyItem &item = model.trophies.items[model.trophies.count++];
        set(item.name, sizeof(item.name), entry.name);
        item.earned = entry.earned;
        item.total = entry.total;
        item.platinum = entry.platinum;
    }
    // Four games with a cover (one still on its way), two without.
    set(model.trophies.items[0].art, sizeof(model.trophies.items[0].art), "PPSA00001");
    set(model.trophies.items[1].art, sizeof(model.trophies.items[1].art), "PPSA00002");
    set(model.trophies.items[2].art, sizeof(model.trophies.items[2].art), "PPSA00003");
    set(model.trophies.items[4].art, sizeof(model.trophies.items[4].art), "PPSA00005");
    sample_thumb(model, "PPSA00001", 0x0d4f8b, 0x1c86c9);
    sample_thumb(model, "PPSA00002", 0x3b1d5e, 0x7a2f6b);
    sample_thumb(model, "PPSA00003", 0x7a3a12, 0xc26a1e);
    model.trophies_loaded = true;
    model.trophy_selected = 1;
    ok &= write(folder, "13a-trophies", model);

    model = base();
    model.section = chimera::Section::backups;
    model.in_rail = false;
    const char *saves[][2] = {{"Astro Bot", "Today, 07:10"}, {"Returnal", "Today, 07:10"}, {"Stray", "Yesterday, 07:10"}, {"Sackboy: A Big Adventure", "4 days ago"}, {"CUSA00002", "2026-06-01"}};
    for (const auto &entry : saves)
    {
        chimera::SaveItem &item = model.saves.items[model.saves.count++];
        set(item.name, sizeof(item.name), entry[0]);
        set(item.when, sizeof(item.when), entry[1]);
        item.state = chimera::SaveState::kept;
    }
    set(model.saves.items[0].art, sizeof(model.saves.items[0].art), "PPSA00001");
    set(model.saves.items[1].art, sizeof(model.saves.items[1].art), "PPSA00002");
    sample_thumb(model, "PPSA00001", 0x0d4f8b, 0x1c86c9);
    sample_thumb(model, "PPSA00002", 0x3b1d5e, 0x7a2f6b);
    model.saves.games = 31;
    set(model.saves.last, sizeof(model.saves.last), "Today, 07:10");
    model.saves_loaded = true;
    ok &= write(folder, "13b-backups", model);

    model = base();
    model.section = chimera::Section::console;
    model.in_rail = false;
    model.console.state = chimera::ConsoleState::ready;
    set(model.console.firmware, sizeof(model.console.firmware), "9.60");
    set(model.console.jailbreak, sizeof(model.console.jailbreak), "Active");
    set(model.console.helpers, sizeof(model.console.helpers), "All running");
    set(model.console.checked, sizeof(model.console.checked), "Today, 21:30");
    const struct
    {
        const char *name;
        const char *space;
        int percent;
    } drives[] = {{"Internal", "512 GB of 825 GB", 62}, {"M.2 drive", "680 GB of 2.0 TB", 34}, {"USB drive", "1.9 TB of 2.0 TB", 95}};
    for (const auto &entry : drives)
    {
        chimera::Drive &item = model.console.drives[model.console.drive_count++];
        set(item.name, sizeof(item.name), entry.name);
        set(item.space, sizeof(item.space), entry.space);
        item.percent = entry.percent;
    }
    model.console_loaded = true;
    ok &= write(folder, "13c-ps5", model);
    model.console.state = chimera::ConsoleState::partly;
    set(model.console.missing, sizeof(model.console.missing), "Not running: Local Save Manager, ps5upload");
    set(model.console.helpers, sizeof(model.console.helpers), "2 not running");
    ok &= write(folder, "13d-ps5-partly", model);
    model.console = chimera::ConsoleInfo{};
    model.console.state = chimera::ConsoleState::offline;
    ok &= write(folder, "13e-ps5-offline", model);

    model = base();
    model.section = chimera::Section::activity;
    model.in_rail = false;
    const struct
    {
        const char *label;
        chimera::WorkKind kind;
        int percent;
        const char *when;
        const char *note;
    } work[] = {{"Astro Bot, copying to PS5", chimera::WorkKind::running, 57, "", ""},
                {"PS5 RetroArch v4.0.0-beta-4", chimera::WorkKind::running, 12, "", ""},
                {"Returnal, making the package", chimera::WorkKind::waiting, 0, "", "Waiting for the PS5 to come back"},
                {"Demon's Souls, making the package", chimera::WorkKind::failed, 40, "Today, 21:10", "Not enough room on the Chimera server."},
                {"Stray, placed on this PS5", chimera::WorkKind::done, 100, "Today, 19:42", "Waiting for scan"},
                {"Saves copied, 31 games", chimera::WorkKind::done, 100, "Today, 07:10", ""}};
    for (const auto &entry : work)
    {
        chimera::WorkItem &item = model.activity.items[model.activity.count++];
        set(item.label, sizeof(item.label), entry.label);
        set(item.when, sizeof(item.when), entry.when);
        set(item.note, sizeof(item.note), entry.note);
        item.kind = entry.kind;
        item.percent = entry.percent;
        if (model.activity.count == 1 || model.activity.count == 3)
            set(item.art, sizeof(item.art), model.activity.count == 1 ? "PPSA00001" : "PPSA00002");
        if (model.activity.count == 1)
            sample_thumb(model, "PPSA00001", 0x0d4f8b, 0x1c86c9);
    }
    model.activity.running = 3;
    model.activity.failed = 1;
    model.activity_loaded = true;
    model.activity_selected = 3;
    ok &= write(folder, "13f-activity-work", model);
    set(model.activity.claude, sizeof(model.activity.claude), "control");
    ok &= write(folder, "13g-activity-claude-controls", model);
    model.dutch = true;
    set(model.activity.claude, sizeof(model.activity.claude), "view");
    ok &= write(folder, "13h-activity-claude-watching-nl", model);
    model.activity.next = 20;
    model.activity.items[model.activity_selected].again = true;
    ok &= write(folder, "13i-activity-paged-nl", model);
    model.activity_loaded = false;
    model.activity_offset = 20;
    ok &= write(folder, "13j-activity-loading-nl", model);
    model.dutch = false;
    model.activity.claude[0] = 0;

    model = base();
    model.section = chimera::Section::activity;
    model.in_rail = false;
    ok &= write(folder, "13-activity", model);

    model = base();
    model.section = chimera::Section::settings;
    model.in_rail = false;
    ok &= write(folder, "14-settings", model);
    model.screen = chimera::Screen::pairing;
    set(model.pairing.pairing_id, sizeof(model.pairing.pairing_id), "abc");
    set(model.pairing.code, sizeof(model.pairing.code), "042117");
    ok &= write(folder, "15-pairing", model);
    {
        chimera::Model home = base();
        home.status.app_update = true;
        ok &= write(folder, "01-home-app-update", home);
    }
    model.token_revoked = true;
    ok &= write(folder, "15-pairing-again", model);
    model.token_revoked = false;
    {
        // Why pairing did not work, one screen for each reason.
        Model failed = model;
        failed.pairing = chimera::Pairing{};
        failed.pairing_failed = true;
        failed.pairing_code = 0;
        ok &= write(folder, "15b-pairing-no-answer", failed);
        failed.pairing_code = 308;
        failed.dutch = true;
        ok &= write(folder, "15c-pairing-unknown-address-nl", failed);
        failed.pairing_code = chimera::pairing_expired;
        ok &= write(folder, "15d-pairing-ran-out-nl", failed);
    }

    model = base();
    model.configured = false;
    ok &= write(folder, "16-no-address", model);

    // Halfway through the short motions, to check that nothing is drawn out of place.
    model = base();
    model.section = chimera::Section::games;
    model.motion = chimera::Motion{3, true, chimera::Section::home};
    ok &= write(folder, "17-motion-new-part", model);
    model.in_rail = false;
    model.selected = 1;
    model.motion = chimera::Motion{2, false, chimera::Section::games};
    ok &= write(folder, "17b-motion-selection", model);

    // A list Chimera did not give in time says so, as Trophies does.
    model = base();
    model.section = chimera::Section::games;
    model.in_rail = false;
    model.library = chimera::Library{};
    model.library_loaded = false;
    model.library_failed = true;
    model.library_error = -1;
    ok &= write(folder, "05c-games-no-answer", model);

    // A small action: Chimera's own text on the plan, on the result and on a refusal.
    model = base();
    model.section = chimera::Section::apps;
    model.apps_tab = 1;
    model.in_rail = false;
    model.screen = chimera::Screen::plan;
    set(model.action, sizeof(model.action), "startup");
    set(model.plan.plan_id, sizeof(model.plan.plan_id), "0123456789abcdef");
    model.plan.action = true;
    model.plan_left = 104;
    set(model.plan.headline, sizeof(model.plan.headline), "Start klogsrv.elf with the PS5");
    set(model.plan.detail, sizeof(model.plan.detail), "Chimera puts this payload at the end of the Startup list and keeps the previous list.");
    set(model.plan.warning, sizeof(model.plan.warning), "This takes effect the next time the PS5 starts.");
    ok &= write(folder, "19-action-plan", model);
    model.plan = chimera::Plan{};
    model.screen = chimera::Screen::result;
    model.outcome.accepted = true;
    model.outcome.done = true;
    set(model.outcome.message, sizeof(model.outcome.message), "The Startup list was changed. The previous list was kept.");
    ok &= write(folder, "19b-action-done", model);
    model.outcome = chimera::Outcome{};
    model.screen = chimera::Screen::plan;
    set(model.plan_error, sizeof(model.plan_error), "STARTUP_NEEDED");
    set(model.plan_reason, sizeof(model.plan_reason), "Chimera needs kstuff.elf to reach this PS5, so it stays on the Startup list. Change it in the web app if you must.");
    ok &= write(folder, "19c-action-refused", model);

    model = base();
    model.section = chimera::Section::settings;
    model.in_rail = false;
    model.settings_selected = 2;
    ok &= write(folder, "19d-settings-cheats", model);

    // Waiting for Chimera: the mark steps, and running work stays in sight at the foot.
    model = base();
    model.section = chimera::Section::trophies;
    model.in_rail = false;
    model.working = true;
    model.pulse = 5;
    ok &= write(folder, "18-waiting", model);

    // The same screens in Dutch, to check that the longer texts fit.
    model = with_covers;
    model.dutch = true;
    model.in_rail = false;
    ok &= write(folder, "nl-01-home", model);
    model.section = chimera::Section::games;
    model.selected = 1;
    model.screen = chimera::Screen::detail;
    ok &= write(folder, "nl-02-game", model);
    model.screen = chimera::Screen::plan;
    set(model.plan.plan_id, sizeof(model.plan.plan_id), "0a0a");
    set(model.plan.title_id, sizeof(model.plan.title_id), "PPSA01284");
    model.plan.build = true;
    model.plan.firmware_warning = true;
    model.plan_left = 96;
    ok &= write(folder, "nl-03-plan", model);
    model = base();
    model.dutch = true;
    model.in_rail = false;
    model.section = chimera::Section::settings;
    model.settings_selected = 1;
    ok &= write(folder, "nl-04-settings", model);
    model.section = chimera::Section::apps;
    ok &= write(folder, "nl-05-apps", model);
    model.section = chimera::Section::console;
    model.console.state = chimera::ConsoleState::offline;
    model.console_loaded = true;
    ok &= write(folder, "nl-06-ps5-offline", model);

    std::printf(ok ? "screens written to %s\n" : "could not write to %s\n", folder.c_str());
    return ok ? 0 : 1;
}
