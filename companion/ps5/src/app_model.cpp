/*
 * Chimera companion for PS5 - controller navigation.
 * Copyright (C) 2026 Chimera contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#include "app_model.hpp"

#include <cstdio>
#include <string_view>

namespace chimera
{
namespace
{
Job plan_action(Model &model, std::string_view action, std::string_view target) noexcept;

bool has(std::uint32_t pressed, std::uint32_t button) noexcept
{
    return (pressed & button) != 0;
}

void put_text(char *out, std::size_t capacity, std::string_view value) noexcept
{
    const std::size_t length = value.size() < capacity ? value.size() : capacity - 1;
    for (std::size_t index = 0; index < length; ++index)
        out[index] = value[index];
    out[length] = '\0';
}

Job start_pairing(Model &model) noexcept
{
    model.section = Section::settings;
    model.in_rail = false;
    model.screen = Screen::pairing;
    model.pairing = Pairing{};
    model.pairing_failed = false;
    model.pairing_code = 0;
    model.pair_offered = true;
    return Job::pair_start;
}

// Opens a part's content and says what has to be fetched for it.
Job enter(Model &model, Section section) noexcept
{
    model.section = section;
    model.screen = Screen::browse;
    model.in_rail = false;
    if (section == Section::games && model.paired && model.games_tab == updates_tab)
        return model.game_updates_loaded ? Job::none : Job::updates;
    if (section == Section::games && model.paired && !model.library_loaded)
        return Job::library;
    if (section == Section::apps && model.paired && model.apps_tab == 0 && !model.apps_loaded)
        return Job::apps;
    if (section == Section::apps && model.paired && model.apps_tab == roms_tab && !model.roms_loaded)
        return Job::roms;
    if (section == Section::apps && model.paired && model.apps_tab != 0 && model.apps_tab != roms_tab && !model.payloads_loaded)
        return Job::payloads;
    if (section == Section::trophies && model.paired && !model.trophies_loaded)
        return Job::trophies;
    if (section == Section::backups && model.paired && !model.saves_loaded)
        return Job::saves;
    // Running work changes by itself too.
    if (section == Section::activity)
        return model.paired ? Job::activity : Job::status;
    // The state of the PS5 changes by itself, so it is asked again every time the part is opened.
    if (section == Section::console && model.paired)
        return Job::console;
    return Job::none;
}

bool can_plan_app(const Model &model) noexcept
{
    if (model.app_selected >= model.apps.count)
        return false;
    const AppAction action = model.apps.items[model.app_selected].action;
    return action == AppAction::install || action == AppAction::update;
}

Job press_rail(Model &model, std::uint32_t pressed) noexcept
{
    const auto index = static_cast<std::size_t>(model.section);
    if (has(pressed, button_down) && index + 1 < section_count)
        model.section = static_cast<Section>(index + 1);
    else if (has(pressed, button_up) && index > 0)
        model.section = static_cast<Section>(index - 1);
    else if (has(pressed, button_cross | button_right))
        return enter(model, model.section);
    else
        return Job::none;
    model.screen = Screen::browse;
    // The game list is quick to read, so it is ready before the content is entered.
    return model.section == Section::games && model.paired && model.games_tab != updates_tab && !model.library_loaded ? Job::library : Job::none;
}

Job press_browse(Model &model, std::uint32_t pressed) noexcept
{
    const bool in_grid = model.section == Section::games && model.paired && model.library.count > 0;
    if (in_grid && has(pressed, button_left) && model.selected % grid_columns != 0)
    {
        --model.selected;
        return Job::none;
    }
    // In the games of one system, Circle and Left go back to the systems first.
    if (model.section == Section::apps && model.apps_tab == roms_tab && model.rom_system[0] != '\0' && has(pressed, button_circle | button_left))
    {
        model.rom_system[0] = '\0';
        model.rom_emulator[0] = '\0';
        model.rom_offset = 0;
        model.rom_selected = 0;
        return Job::roms;
    }
    if (has(pressed, button_circle | button_left))
    {
        model.in_rail = true;
        return Job::none;
    }
    switch (model.section)
    {
    case Section::home:
        if (model.status.link != Link::ok)
            return has(pressed, button_cross | button_triangle) ? Job::status : Job::none;
        if (has(pressed, button_down) && model.home_selected == 0)
            model.home_selected = 1;
        else if (has(pressed, button_up) && model.home_selected == 1)
            model.home_selected = 0;
        else if (has(pressed, button_triangle))
            return Job::status;
        else if (has(pressed, button_cross))
        {
            if (model.home_selected == 1)
                return enter(model, Section::apps);
            return model.paired ? enter(model, Section::games) : start_pairing(model);
        }
        return Job::none;
    case Section::games:
        if (model.games_tab == updates_tab)
        {
            // Updates: a list of games PatchDL has an update for. L1 goes back to the game lists.
            if (has(pressed, button_l1) && model.paired)
            {
                model.games_tab = updates_tab - 1;
                model.offset = 0;
                model.page_depth = 0;
                model.selected = 0;
                model.library = Library{};
                model.library_loaded = false;
                return Job::library;
            }
            if (has(pressed, button_cross) && !model.paired)
                return start_pairing(model);
            if (!model.game_updates_loaded || model.game_updates_error != 0)
                return has(pressed, button_triangle) && model.paired ? Job::updates : Job::none;
            const Updates &list = model.game_updates;
            if (has(pressed, button_down) && model.update_selected + 1 < list.count)
                ++model.update_selected;
            else if (has(pressed, button_up) && model.update_selected > 0)
                --model.update_selected;
            else if (has(pressed, button_cross) && !list.running)
                return plan_action(model, "patchdl-start", ""); // Chimera refuses when it runs after all
            else if (has(pressed, button_cross) && model.update_selected < list.count && list.rows[model.update_selected].can)
                return plan_action(model, "update", list.rows[model.update_selected].id);
            else if (has(pressed, button_triangle))
                return Job::updates;
            return Job::none;
        }
        // A grid of covers: Left on the first column was handled above as "back to the rail".
        if (has(pressed, button_right) && model.selected + 1 < model.library.count && model.selected % grid_columns + 1 < grid_columns)
            ++model.selected;
        else if (has(pressed, button_down) && model.selected + grid_columns < model.library.count)
            model.selected += grid_columns;
        else if (has(pressed, button_down) && model.library.count > 0 && model.selected / grid_columns < (model.library.count - 1) / grid_columns)
            model.selected = model.library.count - 1;
        else if (has(pressed, button_up) && model.selected >= grid_columns)
            model.selected -= grid_columns;
        else if (has(pressed, button_l1 | button_r1) && model.paired)
        {
            // L1 R1 choose the list, as in Apps: PS5, PS4, or what is on this PS5.
            if (has(pressed, button_r1) && model.games_tab + 1 < games_tab_count)
                ++model.games_tab;
            else if (has(pressed, button_l1) && model.games_tab > 0)
                --model.games_tab;
            else
                return Job::none;
            model.updates_only = false;
            model.games_letter = 0;
            model.offset = 0;
            model.page_depth = 0;
            model.selected = 0;
            model.library = Library{};
            model.library_loaded = false;
            if (model.games_tab == updates_tab)
            {
                model.update_selected = 0;
                model.game_updates_loaded = false;
                model.game_updates_error = 0;
                return Job::updates;
            }
            return Job::library;
        }
        else if (has(pressed, button_l2 | button_r2) && model.paired)
        {
            // L2 R2 jump through the alphabet: R2 to the next letter, L2 back; before A is the whole list.
            if (has(pressed, button_r2) && model.games_letter < 'Z')
                model.games_letter = model.games_letter == 0 ? 'A' : static_cast<char>(model.games_letter + 1);
            else if (has(pressed, button_l2) && model.games_letter != 0)
                model.games_letter = model.games_letter == 'A' ? 0 : static_cast<char>(model.games_letter - 1);
            else
                return Job::none;
            model.offset = 0;
            model.page_depth = 0;
            model.selected = 0;
            model.library_loaded = false;
            return Job::library;
        }
        else if (has(pressed, button_triangle) && model.paired && model.library_loaded && model.library.next >= 0)
        {
            // The next page.
            if (model.page_depth < max_pages)
                model.page_starts[model.page_depth++] = model.offset;
            model.offset = model.library.next;
            model.library_loaded = false;
            return Job::library;
        }
        else if (has(pressed, button_triangle) && model.paired)
        {
            // Triangle on the last page reads the list again from the start.
            model.offset = 0;
            model.page_depth = 0;
            model.library_loaded = false;
            return Job::library;
        }
        else if (has(pressed, button_square) && model.paired && model.games_tab < 2)
        {
            // Square switches between all games and only those with a newer version.
            model.updates_only = !model.updates_only;
            model.offset = 0;
            model.page_depth = 0;
            model.library_loaded = false;
            return Job::library;
        }
        else if (has(pressed, button_cross) && !model.paired)
            return start_pairing(model);
        else if (has(pressed, button_cross) && model.library_loaded && model.selected < model.library.count)
            model.screen = Screen::detail;
        return Job::none;
    case Section::apps:
        if (has(pressed, button_l1 | button_r1) && model.paired)
        {
            if (has(pressed, button_r1) && model.apps_tab + 1 < apps_tab_count)
                ++model.apps_tab;
            else if (has(pressed, button_l1) && model.apps_tab > 0)
                --model.apps_tab;
            else
                return Job::none;
            return enter(model, Section::apps);
        }
        if (model.apps_tab == roms_tab)
        {
            if (has(pressed, button_cross) && !model.paired)
                return start_pairing(model);
            if (!model.roms_loaded || model.roms_error != 0)
                return has(pressed, button_triangle) && model.paired ? Job::roms : Job::none;
            const bool in_games = model.rom_system[0] != '\0';
            const std::size_t count = in_games ? model.roms.game_count : model.roms.system_count;
            if (has(pressed, button_down) && model.rom_selected + 1 < count)
                ++model.rom_selected;
            else if (has(pressed, button_up) && model.rom_selected > 0)
                --model.rom_selected;
            else if (!in_games && has(pressed, button_cross) && model.rom_selected < model.roms.system_count)
            {
                // A system: its games, for the first emulator Chimera finds on this PS5.
                put_text(model.rom_system, sizeof(model.rom_system), model.roms.systems[model.rom_selected].id);
                model.rom_emulator[0] = '\0';
                model.rom_offset = 0;
                model.rom_selected = 0;
                return Job::roms;
            }
            else if (in_games && has(pressed, button_triangle) && model.roms.emulator_count > 1)
            {
                // Triangle: the next emulator or recomp that plays this system.
                std::size_t at = 0;
                while (at < model.roms.emulator_count && std::string_view(model.roms.emulators[at].id) != model.roms.emulator)
                    ++at;
                const std::size_t next = at + 1 < model.roms.emulator_count ? at + 1 : 0;
                put_text(model.rom_emulator, sizeof(model.rom_emulator), model.roms.emulators[next].id);
                model.rom_offset = 0;
                model.rom_selected = 0;
                return Job::roms;
            }
            else if (in_games && has(pressed, button_square) && model.roms.total > static_cast<int>(max_rom_games))
            {
                // Square: the next page, and from the start again after the last one.
                const int next = model.roms.offset + static_cast<int>(max_rom_games);
                model.rom_offset = next < model.roms.total ? next : 0;
                model.rom_selected = 0;
                return Job::roms;
            }
            else if (in_games && has(pressed, button_cross) && model.rom_selected < model.roms.game_count && model.roms.emulator[0] != '\0')
            {
                char target[64];
                if (rom_target(target, sizeof(target), model.roms.chosen, model.roms.emulator, model.roms.games[model.rom_selected].key) == 0)
                    return Job::none;
                return plan_action(model, "rom", target);
            }
            else if (has(pressed, button_triangle) && model.paired)
                return Job::roms;
            return Job::none;
        }
        if (model.apps_tab != 0)
        {
            if (has(pressed, button_cross) && !model.paired)
                return start_pairing(model);
            // Cross on a payload asks to start it with the PS5, or to stop that; on Startup it asks for
            // the previous list. Chimera plans it and the TV confirms, as with an install.
            if (has(pressed, button_cross) && model.payloads_loaded && model.payloads_error == 0)
            {
                if (model.apps_tab == 1 && model.payload_selected < model.payloads.count)
                    return plan_action(model, "startup", model.payloads.items[model.payload_selected].file);
                if (model.apps_tab == 2)
                    return plan_action(model, "startup-previous", "");
                return Job::none;
            }
            if (model.apps_tab == 1 && has(pressed, button_down) && model.payload_selected + 1 < model.payloads.count)
                ++model.payload_selected;
            else if (model.apps_tab == 1 && has(pressed, button_up) && model.payload_selected > 0)
                --model.payload_selected;
            else if (has(pressed, button_triangle) && model.paired)
                return Job::payloads;
            return Job::none;
        }
        if (has(pressed, button_down) && model.app_selected + 1 < model.apps.count)
            ++model.app_selected;
        else if (has(pressed, button_up) && model.app_selected > 0)
            --model.app_selected;
        else if (has(pressed, button_triangle) && model.paired)
            return Job::apps;
        else if (has(pressed, button_cross) && !model.paired)
            return start_pairing(model);
        else if (has(pressed, button_cross) && can_plan_app(model))
            return Job::app_plan;
        return Job::none;
    case Section::trophies:
        if (has(pressed, button_cross) && !model.paired)
            return start_pairing(model);
        if (has(pressed, button_down) && model.trophy_selected + 1 < model.trophies.count)
            ++model.trophy_selected;
        else if (has(pressed, button_up) && model.trophy_selected > 0)
            --model.trophy_selected;
        else if (has(pressed, button_triangle) && model.paired)
        {
            model.trophy_offset = model.trophies.next >= 0 ? model.trophies.next : 0;
            return Job::trophies;
        }
        else if (has(pressed, button_cross) && model.trophy_selected < model.trophies.count && model.trophies.items[model.trophy_selected].title_id[0] != '\0')
        {
            // Cross opens the trophies of this game, from the first one.
            const TrophyItem &chosen = model.trophies.items[model.trophy_selected];
            std::size_t index = 0;
            for (; index + 1 < sizeof(model.trophy_game_id) && chosen.title_id[index] != '\0'; ++index)
                model.trophy_game_id[index] = chosen.title_id[index];
            model.trophy_game_id[index] = '\0';
            model.trophy_game = TrophyGame{};
            model.trophy_game_loaded = false;
            model.trophy_game_error = 0;
            model.trophy_game_selected = 0;
            model.trophy_game_offset = 0;
            model.trophy_missing_only = false;
            model.trophy_cover_ready = false;
            for (bool &ready : model.trophy_icon_ready)
                ready = false;
            model.screen = Screen::trophy_game;
            return Job::trophy_game;
        }
        return Job::none;
    case Section::backups:
        if (has(pressed, button_cross) && !model.paired)
            return start_pairing(model);
        if (model.saves_loaded && ((has(pressed, button_r1) && model.saves.next >= 0)
            || (has(pressed, button_l1) && model.save_offset > 0)))
        {
            model.save_offset = has(pressed, button_r1) && model.saves.next >= 0
                ? model.saves.next : model.save_offset - 20;
            model.saves_loaded = false;
            model.saves_error = 0;
            model.save_selected = 0;
            return Job::saves;
        }
        if (has(pressed, button_down) && model.save_selected + 1 < model.saves.count)
            ++model.save_selected;
        else if (has(pressed, button_up) && model.save_selected > 0)
            --model.save_selected;
        else if (has(pressed, button_triangle) && model.paired)
            return Job::saves;
        else if (has(pressed, button_cross) && model.saves_loaded && model.save_selected < model.saves.count && model.saves.items[model.save_selected].title_id[0] != '\0')
            return plan_action(model, "saves", model.saves.items[model.save_selected].title_id); // a new copy; older ones are kept
        return Job::none;
    case Section::console:
        if (has(pressed, button_cross) && !model.paired)
            return start_pairing(model);
        return has(pressed, button_triangle | button_cross) && model.paired ? Job::console : Job::none;
    case Section::activity:
        if (model.activity_loaded && ((has(pressed, button_r1) && model.activity.next >= 0)
            || (has(pressed, button_l1) && model.activity_offset > 0)))
        {
            model.activity_offset = has(pressed, button_r1) && model.activity.next >= 0
                ? model.activity.next : model.activity_offset - 20;
            model.activity_loaded = false;
            model.activity_error = 0;
            model.activity_selected = 0;
            return Job::activity;
        }
        if (has(pressed, button_down) && model.activity_selected + 1 < model.activity.count)
            ++model.activity_selected;
        else if (has(pressed, button_up) && model.activity_selected > 0)
            --model.activity_selected;
        else if (has(pressed, button_cross) && model.paired && model.activity_loaded && model.activity_selected < model.activity.count
                 && model.activity.items[model.activity_selected].again)
            return plan_action(model, "again", model.activity.items[model.activity_selected].id);
        // The stop from the couch: Square turns Claude control off. The TV can never turn it on.
        else if (has(pressed, button_square) && model.paired && model.activity_loaded && model.activity.claude[0] != '\0')
            return plan_action(model, "claude-off", "");
        else if (has(pressed, button_triangle | button_cross))
            return model.paired ? Job::activity : Job::status;
        return Job::none;
    case Section::settings:
        if (has(pressed, button_down) && model.settings_selected < 3)
            ++model.settings_selected;
        else if (has(pressed, button_up) && model.settings_selected > 0)
            --model.settings_selected;
        else if (has(pressed, button_cross) && (model.settings_selected == 0 || (model.settings_selected >= 2 && !model.paired)))
            return start_pairing(model);
        else if (has(pressed, button_cross) && model.settings_selected == 3)
            return plan_action(model, "app", ""); // this app itself; Chimera refuses when it has nothing newer
        else if (has(pressed, button_cross) && model.settings_selected == 2)
            return plan_action(model, "cheats", "");
        else if (has(pressed, button_cross))
        {
            model.dutch = !model.dutch;
            // Chimera writes dates and states as ready text, so those pages are asked for again.
            model.apps_loaded = false;
            model.payloads_loaded = false;
            model.roms_loaded = false;
            model.game_updates_loaded = false;
            model.trophies_loaded = false;
            model.library_loaded = false;
            model.activity_loaded = false;
            model.saves_loaded = false;
            model.console_loaded = false;
        }
        return Job::none;
    }
    return Job::none;
}
// Opens the plan screen for a small action; Chimera answers with what the TV will show.
Job plan_action(Model &model, std::string_view action, std::string_view target) noexcept
{
    const auto put = [](char *out, std::size_t capacity, std::string_view value) {
        const std::size_t length = value.size() < capacity ? value.size() : capacity - 1;
        for (std::size_t index = 0; index < length; ++index)
            out[index] = value[index];
        out[length] = '\0';
    };
    put(model.action, sizeof(model.action), action);
    put(model.action_target, sizeof(model.action_target), target);
    model.plan = Plan{};
    model.plan_error[0] = '\0';
    model.plan_reason[0] = '\0';
    model.from_apps = true; // Circle on the plan returns to the list, not to a game page
    model.from_trophy = false;
    model.screen = Screen::plan;
    return Job::action_plan;
}

} // namespace

bool playable(const LibraryItem &item) noexcept
{
    return (item.on_console || item.update) && item.title_id[0] != '\0';
}

long long status_every_ms(long long idle_ms, bool on_activity, bool active_work) noexcept
{
    if (active_work)
        return on_activity ? 3000 : 5000;
    return on_activity || idle_ms < 120000 ? 10000 : 60000;
}

int find_slot(const Slots &slots, std::string_view id, std::size_t limit) noexcept
{
    if (id.empty())
        return -1;
    for (std::size_t index = 0; index < limit && index < max_slots; ++index)
        if (id == slots.id[index])
            return static_cast<int>(index);
    return -1;
}

std::size_t claim_slot(Slots &slots, std::string_view id, std::size_t limit) noexcept
{
    if (limit == 0 || limit > max_slots)
        limit = max_slots;
    const int own = find_slot(slots, id, limit);
    std::size_t slot = static_cast<std::size_t>(own);
    if (own < 0)
    {
        slot = slots.next < limit ? slots.next : 0;
        slots.next = (slot + 1) % limit;
    }
    slots.ready[slot] = false;
    std::size_t length = 0;
    for (; length < id.size() && length + 1 < sizeof(slots.id[slot]); ++length)
        slots.id[slot][length] = id[length];
    for (; length < sizeof(slots.id[slot]); ++length)
        slots.id[slot][length] = '\0';
    return slot;
}

void shrink_cover(const std::uint8_t *cover, std::uint8_t *thumb) noexcept
{
    // Each small pixel is the average of the block of cover pixels it stands for.
    for (int y = 0; y < thumb_height; ++y)
    {
        const int top = y * cover_height / thumb_height;
        const int bottom = (y + 1) * cover_height / thumb_height;
        for (int x = 0; x < thumb_width; ++x)
        {
            const int left = x * cover_width / thumb_width;
            const int right = (x + 1) * cover_width / thumb_width;
            unsigned sum[3] = {};
            for (int row = top; row < bottom; ++row)
                for (int column = left; column < right; ++column)
                {
                    const std::uint8_t *at = cover + (static_cast<std::size_t>(row) * cover_width + static_cast<std::size_t>(column)) * 3;
                    sum[0] += at[0];
                    sum[1] += at[1];
                    sum[2] += at[2];
                }
            const unsigned count = static_cast<unsigned>((bottom - top) * (right - left));
            std::uint8_t *out = thumb + (static_cast<std::size_t>(y) * thumb_width + static_cast<std::size_t>(x)) * 3;
            out[0] = static_cast<std::uint8_t>(sum[0] / count);
            out[1] = static_cast<std::uint8_t>(sum[1] / count);
            out[2] = static_cast<std::uint8_t>(sum[2] / count);
        }
    }
}

std::uint32_t stick_direction(std::uint8_t x, std::uint8_t y) noexcept
{
    if (x == 0 && y == 0)
        return 0;
    const int across = static_cast<int>(x) - 128;
    const int down = static_cast<int>(y) - 128;
    const int reach = 72; // well past the middle, so a resting or drifting stick does nothing
    const int wide = across < 0 ? -across : across;
    const int tall = down < 0 ? -down : down;
    if (wide < reach && tall < reach)
        return 0;
    if (wide >= tall)
        return across < 0 ? button_left : button_right;
    return down < 0 ? button_up : button_down;
}

std::uint32_t held(Hold &hold, std::uint32_t buttons, unsigned now_ms) noexcept
{
    std::uint32_t pressed = buttons & ~hold.buttons;
    hold.buttons = buttons;
    const std::uint32_t direction = buttons & button_directions;
    if (direction == 0)
    {
        hold.direction = 0;
        hold.resting = false;
        return pressed;
    }
    if (direction != hold.direction)
    {
        hold.direction = direction;
        hold.next = now_ms + hold_first_ms;
        return pressed;
    }
    if (!hold.resting && static_cast<int>(now_ms - hold.next) >= 0)
    {
        hold.next = now_ms + hold_next_ms;
        pressed |= direction;
    }
    return pressed;
}

void rest(Hold &hold) noexcept
{
    hold.resting = true;
}

unsigned seconds_left(long long deadline_ms, long long now_ms) noexcept
{
    if (deadline_ms <= now_ms)
        return 0;
    return static_cast<unsigned>((deadline_ms - now_ms + 999) / 1000);
}

Job wanted(const Model &model) noexcept
{
    if (!model.paired || model.status.link != Link::ok || model.screen != Screen::browse)
        return Job::none;
    const Job games = !model.library_loaded && !model.library_failed ? Job::library : Job::none;
    const Job apps = !model.apps_loaded && model.apps_error == 0 ? Job::apps : Job::none;
    const Job payloads = !model.payloads_loaded && model.payloads_error == 0 ? Job::payloads : Job::none;
    const Job trophies = !model.trophies_loaded && model.trophies_error == 0 ? Job::trophies : Job::none;
    const Job saves = !model.saves_loaded && model.saves_error == 0 ? Job::saves : Job::none;
    const Job console = !model.console_loaded && model.console_error == 0 ? Job::console : Job::none;
    const Job activity = !model.activity_loaded && model.activity_error == 0 ? Job::activity : Job::none;
    Job first = Job::none;
    switch (model.section)
    {
    case Section::games:
        // Updates is read while its page is open: PatchDL on the PS5 answers for it.
        first = model.games_tab == updates_tab ? (!model.game_updates_loaded && model.game_updates_error == 0 ? Job::updates : Job::none) : games;
        break;
    case Section::apps:
        // ROMs is only read while its page is open: it asks the PS5 which games are already there.
        first = model.apps_tab == 0 ? apps : model.apps_tab == roms_tab ? (!model.roms_loaded && model.roms_error == 0 ? Job::roms : Job::none) : payloads;
        break;
    case Section::trophies:
        first = trophies;
        break;
    case Section::backups:
        first = saves;
        break;
    case Section::console:
        first = console;
        break;
    case Section::activity:
        first = activity;
        break;
    default:
        break;
    }
    for (const Job next : {first, games, trophies, saves, console, apps, payloads, activity})
        if (next != Job::none)
            return next;
    return Job::none;
}

bool offer_pairing(Model &model) noexcept
{
    if (model.paired || model.pair_offered || !model.configured || model.status.link != Link::ok || model.screen != Screen::browse)
        return false;
    // Stays on the part that was open, so Circle returns to where the app started.
    model.pair_offered = true;
    model.screen = Screen::pairing;
    model.pairing = Pairing{};
    model.pairing_failed = false;
    model.pairing_code = 0;
    return true;
}

Job press(Model &model, std::uint32_t pressed) noexcept
{
    if (pressed == 0)
        return Job::none;
    switch (model.screen)
    {
    case Screen::pairing:
        if (has(pressed, button_circle))
        {
            model.screen = Screen::browse;
            model.pairing = Pairing{};
        }
        else if (has(pressed, button_cross) && model.pairing.pairing_id[0] == '\0')
        {
            model.pairing_failed = false;
            model.pairing_code = 0;
            return Job::pair_start;
        }
        return Job::none;
    case Screen::detail:
        if (has(pressed, button_circle | button_left))
            model.screen = Screen::browse;
        else if (has(pressed, button_square) && model.selected < model.library.count && playable(model.library.items[model.selected]) && model.launch_state != 1)
        {
            const char *chosen = model.library.items[model.selected].title_id;
            std::size_t index = 0;
            for (; index + 1 < sizeof(model.launch_title) && chosen[index] != '\0'; ++index)
                model.launch_title[index] = chosen[index];
            model.launch_title[index] = '\0';
            model.launch_state = 1;
            model.launch_error = 0;
        }
        else if (has(pressed, button_cross) && model.selected < model.library.count && !model.library.items[model.selected].view_only)
            return Job::plan;
        else if (has(pressed, button_cross) && model.selected < model.library.count && model.library.items[model.selected].can_make)
            return plan_action(model, "package", model.library.items[model.selected].title_id); // Chimera refuses when the game is not running
        return Job::none;
    case Screen::plan:
        if (has(pressed, button_circle))
        {
            model.plan = Plan{};
            model.screen = model.from_trophy ? Screen::trophy_game : model.from_apps ? Screen::browse : Screen::detail;
        }
        else if (has(pressed, button_cross) && model.plan.plan_id[0] != '\0')
            return Job::confirm;
        return Job::none;
    case Screen::result:
        if (has(pressed, button_triangle) && model.outcome.unknown && model.receipt_plan_id[0] != '\0')
            return Job::receipt;
        if (has(pressed, button_cross | button_circle))
        {
            model.receipt_plan_id[0] = '\0';
            model.screen = Screen::browse;
            if (model.from_trophy)
            {
                // Back on the trophy page, read again so the trophy shows as earned.
                model.from_trophy = false;
                model.action[0] = '\0';
                model.screen = Screen::trophy_game;
                return Job::trophy_game;
            }
            if (model.action[0] != '\0')
            {
                // Back where the action was asked, with that page read again.
                model.action[0] = '\0';
                if (model.section == Section::apps)
                    return model.apps_tab == roms_tab ? Job::roms : Job::payloads;
                if (model.section == Section::games && model.games_tab == updates_tab)
                    return Job::updates;
                return model.section == Section::activity ? Job::activity : Job::none;
            }
            return !model.from_apps ? Job::library : model.apps_tab == 0 ? Job::apps : model.apps_tab == roms_tab ? Job::roms : Job::payloads;
        }
        return Job::none;
    case Screen::trophy_game:
        if (has(pressed, button_circle | button_left))
            model.screen = Screen::browse;
        else if (has(pressed, button_down) && model.trophy_game_selected + 1 < model.trophy_game.count)
            ++model.trophy_game_selected;
        else if (has(pressed, button_up) && model.trophy_game_selected > 0)
            --model.trophy_game_selected;
        else if (has(pressed, button_triangle))
        {
            // The next page, and from the start again after the last one.
            model.trophy_game_offset = model.trophy_game.next >= 0 ? model.trophy_game.next : 0;
            model.trophy_game_selected = 0;
            return Job::trophy_game;
        }
        else if (has(pressed, button_cross) && model.trophy_game_loaded && model.trophy_game_selected < model.trophy_game.count
                 && model.trophy_game.items[model.trophy_game_selected].can && model.trophy_game_id[0] != '\0')
        {
            // One exact trophy: "PPSA01234.17". Chimera reads the PS5 again and plans it; the plan screen confirms.
            char target[24];
            std::snprintf(target, sizeof(target), "%s.%d", model.trophy_game_id, model.trophy_game.items[model.trophy_game_selected].id);
            const Job job = plan_action(model, "trophy", target);
            model.from_trophy = true;
            return job;
        }
        else if (has(pressed, button_square) && model.trophy_game_loaded)
        {
            model.trophy_missing_only = !model.trophy_missing_only;
            model.trophy_game_offset = 0;
            model.trophy_game_selected = 0;
            return Job::trophy_game;
        }
        return Job::none;
    case Screen::browse:
        break;
    }
    // Options shows what is running from any page.
    if (has(pressed, button_options))
    {
        return enter(model, Section::activity);
    }
    return model.in_rail ? press_rail(model, pressed) : press_browse(model, pressed);
}

bool waiting_in_view(const Model &model) noexcept
{
    if (!model.working)
        return false;
    if (model.screen == Screen::plan)
        return model.plan.plan_id[0] == '\0' && model.plan_error[0] == '\0';
    if (model.screen == Screen::pairing)
        return model.pairing.code[0] == '\0' && !model.pairing_failed;
    if (model.screen != Screen::browse)
        return false;
    switch (model.section)
    {
    case Section::games:
        return model.games_tab == updates_tab ? !model.game_updates_loaded : !model.library_loaded;
    case Section::apps:
        return model.apps_tab == 0 ? !model.apps_loaded : model.apps_tab == roms_tab ? !model.roms_loaded : !model.payloads_loaded;
    case Section::trophies:
        return !model.trophies_loaded;
    case Section::backups:
        return !model.saves_loaded;
    case Section::console:
        return !model.console_loaded;
    case Section::activity:
        return model.paired && !model.activity_loaded;
    case Section::home:
    case Section::settings:
        break;
    }
    return false;
}

void follow(Model &view, const Model &drawn, unsigned tick) noexcept
{
    view.motion = drawn.motion;
    const bool place = view.section != drawn.section || view.screen != drawn.screen || view.apps_tab != drawn.apps_tab || view.games_tab != drawn.games_tab;
    const bool selection = view.in_rail != drawn.in_rail || view.selected != drawn.selected || view.app_selected != drawn.app_selected
                           || view.payload_selected != drawn.payload_selected || view.activity_selected != drawn.activity_selected
                           || view.rom_selected != drawn.rom_selected
                           || view.trophy_selected != drawn.trophy_selected || view.save_selected != drawn.save_selected
                           || view.home_selected != drawn.home_selected || view.settings_selected != drawn.settings_selected
                           || view.trophy_game_selected != drawn.trophy_game_selected;
    // The opening has its own motion; nothing else moves until it is over.
    if (view.frame < opening_frames || drawn.frame < opening_frames)
        view.motion = Motion{};
    else if (place || selection)
        view.motion = Motion{0, place, drawn.section};
    else if (view.motion.frame < motion_frames)
        ++view.motion.frame;
    // About ten to fifteen steps a second while the screen waits or shows live running progress.
    const bool active_progress = view.screen == Screen::browse
        && ((view.section == Section::activity && ((view.paired && view.activity_loaded && view.activity.running > 0) || (!view.activity_loaded && view.status.transfer_count > 0)))
            || (view.section == Section::home && view.status.transfer_count > 0));
    view.pulse = (waiting_in_view(view) || active_progress) ? 1 + tick / 4 % 600 : 0;
}

const char *plan_name(const Model &model) noexcept
{
    if (model.plan.app)
        return model.plan.app_name;
    if (model.selected < model.library.count
        && std::string_view(model.library.items[model.selected].title_id) == model.plan.title_id
        && model.library.items[model.selected].name[0] != '\0')
        return model.library.items[model.selected].name;
    return model.plan.title_id;
}
} // namespace chimera
