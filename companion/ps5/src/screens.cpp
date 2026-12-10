/*
 * Chimera companion for PS5 - the TV screens.
 * Copyright (C) 2026 Chimera contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Colours, type and the crest follow DESIGN.md ("console blue"). Button hints are words in a
 * plain key shape: Chimera never borrows PlayStation symbols.
 */

#include "screens.hpp"

#include "strings.hpp"

#include <cstdio>
#include <string_view>

namespace chimera::ui
{
namespace
{
// The language of the frame being drawn; set once at the top of draw_frame.
bool dutch = false;

// Every text a screen shows goes through here.
const char *tr(const char *english) noexcept
{
    return dutch ? dutch_for(english) : english;
}

constexpr Rgb canvas = 0x070b14;
constexpr Rgb workbench = 0x0f1626;
constexpr Rgb raised = 0x142035;
constexpr Rgb strong = 0x1a2840;
constexpr Rgb control_edge = 0x586d93;
constexpr Rgb accent = 0x6aa8ff;
constexpr Rgb accent_mid = 0x3d86ea;
constexpr Rgb accent_fill = 0x1963cb;
constexpr Rgb live = 0x22c7e8;
constexpr Rgb good = 0x2ed39a;
constexpr Rgb attention = 0xe4ad55;
constexpr Rgb blocked = 0xee6d75;
constexpr Rgb unknown = 0x7d869c;
constexpr Rgb ink = 0xf4f1ea;
constexpr Rgb muted = 0xa9b0c8;

constexpr int rail_width = 316;
constexpr int content_left = 374;
int left = content_left; // content starts here; a new page slides in from a little to the right
// How far the short motion is, 0 to 1, eased so it starts fast and settles gently. focus is for the
// selection, place for a new part or screen; both are 1 on a still screen.
float focus_t = 1;
float place_t = 1;
unsigned pulse_now = 0;
constexpr int right = 1862; // and ends here
constexpr int top = 150;
constexpr int hint_line = 1004;

struct Hint
{
    const char *key;
    const char *label;
};

// The Chimera crest from renderer/assets/chimera-crest.svg, on a 64 by 64 grid.
constexpr Point crest_left[] = {{5, 13}, {18, 7}, {32, 27}, {24, 36}};
constexpr Point crest_right[] = {{59, 13}, {46, 7}, {32, 27}, {40, 36}};
constexpr Point crest_base[] = {{24, 36}, {32, 27}, {40, 36}, {32, 58}};
constexpr Point crest_core[] = {{32, 27}, {26.8F, 34.1F}, {32, 42}, {37.2F, 34.1F}};

// spread: how far, on the 64 grid, each of the three parts still is from its place.
void crest(Surface &surface, int x, int y, int size, Rgb background, float spread = 0) noexcept
{
    Point scaled[4][4];
    const Point *source[4] = {crest_left, crest_right, crest_base, crest_core};
    const Rgb colors[4] = {accent, accent_mid, accent_fill, canvas};
    Shape list[4];
    const float scale = static_cast<float>(size) / 64.0F;
    for (int shape = 0; shape < 4; ++shape)
    {
        // Left part from the upper left, right part from the upper right, base from below.
        const float dx = shape == 0 ? -spread : shape == 1 ? spread : 0;
        const float dy = shape == 2 ? spread : shape == 3 ? 0 : -spread * 0.5F;
        for (int index = 0; index < 4; ++index)
            scaled[shape][index] = {static_cast<float>(x) + (source[shape][index].x + dx) * scale, static_cast<float>(y) + (source[shape][index].y + dy) * scale};
        list[shape] = {scaled[shape], 4, colors[shape]};
    }
    // While the parts are apart there is no enclosed centre to keep open.
    surface.shapes(list, spread > 0.5F ? 3 : 4, background);
}

void dot(Surface &surface, int center_x, int center_y, int radius, Rgb color, Rgb background) noexcept
{
    // Twenty-four sides, from one quarter turn of unit points.
    constexpr float quarter[6][2] = {{1, 0}, {0.9659F, 0.2588F}, {0.866F, 0.5F}, {0.7071F, 0.7071F}, {0.5F, 0.866F}, {0.2588F, 0.9659F}};
    Point points[24];
    for (int index = 0; index < 24; ++index)
    {
        const float c = quarter[index % 6][0];
        const float s = quarter[index % 6][1];
        const int turn = index / 6;
        const float ux = turn == 0 ? c : turn == 1 ? -s : turn == 2 ? -c : s;
        const float uy = turn == 0 ? s : turn == 1 ? c : turn == 2 ? -s : -c;
        points[index] = {static_cast<float>(center_x) + ux * static_cast<float>(radius), static_cast<float>(center_y) + uy * static_cast<float>(radius)};
    }
    const Shape shape{points, 24, color};
    surface.shapes(&shape, 1, background);
}

void line(Surface &surface, float x1, float y1, float x2, float y2, Rgb color, Rgb background) noexcept
{
    // A thin four-cornered shape; the lines here are never close to horizontal and vertical at once.
    const bool steep = (y2 - y1 > 0 ? y2 - y1 : y1 - y2) > (x2 - x1 > 0 ? x2 - x1 : x1 - x2);
    const float dx = steep ? 1.5F : 0;
    const float dy = steep ? 0 : 1.5F;
    const Point points[4] = {{x1 - dx, y1 - dy}, {x1 + dx, y1 + dy}, {x2 + dx, y2 + dy}, {x2 - dx, y2 - dy}};
    const Shape shape{points, 4, color};
    surface.shapes(&shape, 1, background);
}

void centered(Surface &surface, int center_x, int y, std::string_view value, const Font &font, Rgb color, Rgb background) noexcept
{
    surface.text(center_x - Surface::measure(value, font) / 2, y, value, font, color, background);
}

void right_aligned(Surface &surface, int right_x, int y, std::string_view value, const Font &font, Rgb color, Rgb background) noexcept
{
    surface.text(right_x - Surface::measure(value, font), y, value, font, color, background);
}

// Breaks text at spaces so it stays left of max_right; returns the y below the last line.
int paragraph(Surface &surface, int x, int y, std::string_view value, const Font &font, Rgb color, Rgb background, int max_right) noexcept
{
    const int step = font.size + font.size / 3;
    while (!value.empty())
    {
        std::size_t take = 0;
        for (std::size_t at = 0; at <= value.size(); ++at)
        {
            if (at != value.size() && value[at] != ' ')
                continue;
            if (take != 0 && x + Surface::measure(value.substr(0, at), font) > max_right)
                break;
            take = at;
        }
        surface.text(x, y, value.substr(0, take), font, color, background, max_right);
        value.remove_prefix(take < value.size() ? take + 1 : take);
        y += step;
    }
    return y;
}

// Where the button hints may begin: right of the running-work strip when that is on screen. Set by
// draw_frame.
int hint_floor = 0;

void hints(Surface &surface, const Hint *list, std::size_t count) noexcept
{
    const auto wide = [](const Hint &hint) { return Surface::measure(hint.key, inter_26) + 28 + 12 + Surface::measure(hint.label, inter_26) + 44; };
    int width = 0;
    for (std::size_t index = 0; index < count; ++index)
        width += wide(list[index]);
    // When a language makes the row too long, the first hints give way: lists name the least needed first.
    while (count > 1 && right - width + 44 < hint_floor)
    {
        width -= wide(*list);
        ++list;
        --count;
    }
    int x = right - width + 44;
    for (std::size_t index = 0; index < count; ++index)
    {
        const int key_width = Surface::measure(list[index].key, inter_26) + 28;
        surface.fill(x, hint_line - 4, key_width, 42, control_edge);
        surface.fill(x + 2, hint_line - 2, key_width - 4, 38, canvas);
        surface.text(x + 14, hint_line, list[index].key, inter_26, ink, canvas);
        x = surface.text(x + key_width + 12, hint_line, list[index].label, inter_26, muted, canvas) + 44;
    }
}

void title(Surface &surface, std::string_view value) noexcept
{
    surface.text(left, 48, value, grotesk_52, ink, canvas);
}

// "3 of 12" at the top right, so a long list shows how much there is and where the controller is.
void position(Surface &surface, std::size_t chosen, std::size_t count, bool more) noexcept
{
    if (count < 2)
        return;
    char text[40];
    std::snprintf(text, sizeof(text), tr("%u of %u%s"), static_cast<unsigned>(chosen + 1), static_cast<unsigned>(count), more ? "+" : "");
    right_aligned(surface, right, 72, text, inter_26, muted, canvas);
}

// A row or card that can hold the controller: blue with a white edge when it does.
Rgb focus_box(Surface &surface, int x, int y, int width, int height, bool chosen, Rgb resting) noexcept
{
    // The colour and the white edge arrive with the selection instead of jumping.
    const Rgb fill = chosen ? mix(resting, accent_fill, static_cast<unsigned>(focus_t * 255.0F)) : resting;
    surface.fill(x, y, width, height, fill);
    if (chosen)
        surface.fill(x, y, 1 + static_cast<int>(focus_t * 6.0F), height, 0xffffff);
    return fill;
}

void animated_bar(Surface &surface, int x, int y, int width, int height, int percent, Rgb track, Rgb color, Rgb sheen) noexcept
{
    const int bounded = percent < 0 ? 0 : percent > 100 ? 100 : percent;
    surface.fill(x, y, width, height, track);
    if (bounded > 0)
    {
        const int fill_w = width * bounded / 100;
        surface.fill(x, y, fill_w, height, color);
        if (pulse_now > 0 && bounded < 100 && fill_w > 14)
        {
            const int sheen_w = fill_w < 96 ? fill_w / 3 : 64;
            const int span = fill_w + sheen_w;
            const int offset = static_cast<int>((pulse_now * 10) % static_cast<unsigned>(span)) - sheen_w;
            const int left_edge = offset < 0 ? 0 : offset;
            const int right_edge = offset + sheen_w > fill_w ? fill_w : offset + sheen_w;
            if (right_edge > left_edge)
                surface.fill(x + left_edge, y, right_edge - left_edge, height, sheen);
        }
    }
    else if (pulse_now > 0 && width > 40)
    {
        // Indeterminate gentle glide when at 0% (e.g. scanning console or preparing install).
        const int seg_w = width / 5;
        const int span = width + seg_w;
        const int offset = static_cast<int>((pulse_now * 14) % static_cast<unsigned>(span)) - seg_w;
        const int left_edge = offset < 0 ? 0 : offset;
        const int right_edge = offset + seg_w > width ? width : offset + seg_w;
        if (right_edge > left_edge)
            surface.fill(x + left_edge, y, right_edge - left_edge, height, color);
    }
}

void bar(Surface &surface, int x, int y, int width, int percent, Rgb color) noexcept
{
    animated_bar(surface, x, y, width, 10, percent, strong, color, 0x8be9ff);
}

// Three marks that step while the screen waits for Chimera: real work, shown as work.
void waiting_mark(Surface &surface, int x, int y) noexcept
{
    if (pulse_now == 0)
        return;
    for (unsigned index = 0; index < 3; ++index)
        surface.fill(x + static_cast<int>(index) * 26, y, 16, 6, index == pulse_now % 3 ? live : strong);
}

void message(Surface &surface, std::string_view headline, Rgb color, std::string_view advice) noexcept
{
    waiting_mark(surface, left, top + 12);
    surface.text(left, top + 40, headline, grotesk_40, color, canvas, right);
    paragraph(surface, left, top + 110, advice, inter_30, muted, canvas, left + 1100);
}

struct LinkText
{
    const char *headline;
    const char *advice;
    Rgb color;
};

LinkText link_text(Link link) noexcept
{
    switch (link)
    {
    case Link::waiting:
        return {tr("Looking for Chimera"), tr("This takes a few seconds."), muted};
    case Link::unreachable:
        return {tr("Chimera does not answer"), tr("Check that the Chimera server is on and on the same network as this PS5. Nothing was changed."), blocked};
    case Link::refused:
        return {tr("Chimera does not know this PS5"), tr("Set the address of this PS5 in Chimera, under Settings."), attention};
    case Link::malformed:
        return {tr("Chimera gave an answer this app cannot read"), tr("Check the Chimera address this app was made with."), blocked};
    case Link::outdated:
        return {tr("This app is older than Chimera"), tr("Install the newest Chimera app for PS5."), attention};
    case Link::ok:
        break;
    }
    return {"", "", ink};
}

const char *section_name(Section section) noexcept
{
    switch (section)
    {
    case Section::home:
        return tr("Home");
    case Section::games:
        return tr("Games");
    case Section::apps:
        return tr("Apps");
    case Section::trophies:
        return tr("Trophies");
    case Section::backups:
        return tr("Savegames");
    case Section::console:
        return tr("PS5");
    case Section::activity:
        return tr("Activity");
    case Section::settings:
        return tr("Settings");
    }
    return "";
}

// One small picture per part, 28 by 28, in plain geometric shapes. No borrowed symbols.
void part_icon(Surface &surface, Section section, int x, int y, Rgb color, Rgb background) noexcept
{
    const auto fx = static_cast<float>(x);
    const auto fy = static_cast<float>(y);
    const auto poly = [&](const Point *points, std::size_t count, Rgb fill) {
        const Shape shape{points, count, fill};
        surface.shapes(&shape, 1, fill == background ? color : background);
    };
    switch (section)
    {
    case Section::home:
    {
        const Point roof[3] = {{fx + 14, fy + 1}, {fx + 28, fy + 14}, {fx, fy + 14}};
        poly(roof, 3, color);
        surface.fill(x + 4, y + 14, 20, 13, color);
        surface.fill(x + 11, y + 18, 6, 9, background);
        break;
    }
    case Section::games:
    {
        // A cover with the slanted band of the Chimera tile.
        surface.fill(x + 4, y, 20, 28, color);
        const Point band[4] = {{fx + 4, fy + 18}, {fx + 24, fy + 8}, {fx + 24, fy + 13}, {fx + 4, fy + 23}};
        poly(band, 4, background);
        break;
    }
    case Section::apps:
        surface.fill(x + 1, y + 1, 11, 11, color);
        surface.fill(x + 16, y + 1, 11, 11, color);
        surface.fill(x + 1, y + 16, 11, 11, color);
        surface.fill(x + 16, y + 16, 11, 11, color);
        break;
    case Section::trophies:
    {
        const Point cup[4] = {{fx + 4, fy + 1}, {fx + 24, fy + 1}, {fx + 19, fy + 16}, {fx + 9, fy + 16}};
        poly(cup, 4, color);
        surface.fill(x + 12, y + 16, 4, 7, color);
        surface.fill(x + 6, y + 23, 16, 4, color);
        break;
    }
    case Section::backups:
    {
        const Point shield[5] = {{fx + 3, fy + 2}, {fx + 25, fy + 2}, {fx + 25, fy + 15}, {fx + 14, fy + 27}, {fx + 3, fy + 15}};
        poly(shield, 5, color);
        const Point tick[6] = {{fx + 8, fy + 12}, {fx + 10.5F, fy + 9.5F}, {fx + 13, fy + 12.5F}, {fx + 18, fy + 7}, {fx + 20.5F, fy + 9.5F}, {fx + 13, fy + 17.5F}};
        poly(tick, 6, background);
        break;
    }
    case Section::console:
        // The console standing upright, with its base.
        surface.fill(x + 8, y, 12, 23, color);
        surface.fill(x + 12, y + 3, 4, 10, background);
        surface.fill(x + 3, y + 24, 22, 4, color);
        break;
    case Section::activity:
        surface.fill(x + 2, y + 16, 6, 11, color);
        surface.fill(x + 11, y + 8, 6, 19, color);
        surface.fill(x + 20, y + 1, 6, 26, color);
        break;
    case Section::settings:
        // Three sliders, each with its knob in a different place.
        for (int row = 0; row < 3; ++row)
        {
            surface.fill(x + 1, y + 3 + row * 10, 26, 3, color);
            surface.fill(x + (row == 0 ? 17 : row == 1 ? 5 : 12), y + row * 10, 6, 9, color);
        }
        break;
    }
}

void rail(Surface &surface, const Model &model) noexcept
{
    surface.fill(0, 0, rail_width, frame_height, workbench);
    crest(surface, 34, 40, 60, workbench);
    surface.text(106, 46, "Chimera", grotesk_40, ink, workbench);
    // The marker glides from the part it left to the part it reached; the names are drawn over it.
    const int to = 160 + static_cast<int>(model.section) * 68;
    const int from = 160 + static_cast<int>(model.motion.from) * 68;
    const int marker = model.motion.place ? from + static_cast<int>(static_cast<float>(to - from) * place_t) : to;
    const Rgb marked = model.in_rail ? accent_fill : strong;
    surface.fill(22, marker, rail_width - 44, 58, marked);
    surface.fill(22, marker, 7, 58, model.in_rail ? 0xffffff : accent);
    for (std::size_t index = 0; index < section_count; ++index)
    {
        const auto section = static_cast<Section>(index);
        const int y = 160 + static_cast<int>(index) * 68;
        const bool current = section == model.section;
        Rgb background = workbench;
        if (current && marker == y)
            background = marked;
        part_icon(surface, section, 50, y + 15, current ? ink : muted, background);
        surface.text(98, y + 9, section_name(section), current ? inter_30_strong : inter_30, current ? ink : muted, background);
        if (section == Section::activity && model.status.running > 0)
        {
            char count[16];
            std::snprintf(count, sizeof(count), "%d", model.status.running);
            right_aligned(surface, rail_width - 44, y + 9, count, inter_30, current ? ink : live, background);
        }
    }
    const bool known = model.status.link == Link::ok;
    dot(surface, 46, 1018, 8, !known ? unknown : model.status.console_connected ? good : attention, workbench);
    surface.text(66, 1000, !known ? tr("No contact") : model.status.console_connected ? tr("PS5 connected") : tr("PS5 not connected"), inter_26, muted, workbench);
}

void transfers(Surface &surface, const Model &model, int x, int y, int max_right, std::size_t most) noexcept
{
    for (std::size_t index = 0; index < model.status.transfer_count && index < most; ++index)
    {
        const Transfer &transfer = model.status.transfers[index];
        char percent[16];
        std::snprintf(percent, sizeof(percent), "%d%%", transfer.percent < 0 ? 0 : transfer.percent > 100 ? 100 : transfer.percent);
        surface.text(x, y, transfer.label, inter_30, ink, canvas, max_right - 110);
        right_aligned(surface, max_right, y, percent, inter_30, ink, canvas);
        bar(surface, x, y + 48, max_right - x, transfer.percent, live);
        y += 92;
    }
}

void node(Surface &surface, int x, int y, bool above, std::string_view name, std::string_view state, Rgb color) noexcept
{
    dot(surface, x, y, 11, color, canvas);
    centered(surface, x, above ? y - 100 : y + 26, name, inter_30_strong, ink, canvas);
    centered(surface, x, above ? y - 60 : y + 66, state, inter_26, muted, canvas);
}

void home(Surface &surface, const Model &model, const std::uint8_t *covers) noexcept
{
    title(surface, tr("Home"));
    const bool online = model.status.link == Link::ok;
    // The crest joins the three things Chimera keeps together: the server, this PS5 and the library.
    constexpr int cx = 680;
    constexpr int cy = 520;
    line(surface, cx - 82, cy - 84, 500, 330, strong, canvas);
    line(surface, cx + 82, cy - 84, 860, 330, strong, canvas);
    line(surface, cx, cy + 104, cx, 800, strong, canvas);
    crest(surface, cx - 105, cy - 105, 210, canvas);
    const LinkText state = link_text(model.status.link);
    node(surface, 500, 330, true, tr("Chimera server"), online ? tr("Online") : model.status.link == Link::waiting ? tr("Looking") : tr("No contact"),
         online ? good : model.status.link == Link::waiting ? unknown : state.color);
    node(surface, 860, 330, true, tr("This PS5"), !online ? tr("Unknown") : model.status.console_connected ? tr("Connected") : tr("Not connected"),
         !online ? unknown : model.status.console_connected ? good : attention);
    char ready[40];
    std::snprintf(ready, sizeof(ready), tr("%u%s ready to install"), static_cast<unsigned>(model.library.count), model.library.next >= 0 ? "+" : "");
    const bool listed = online && model.paired && model.library_loaded;
    node(surface, cx, 800, false, tr("Your games"), listed ? ready : !online ? tr("Unknown") : model.paired ? tr("Not read yet") : tr("Pair to see them"), listed ? good : unknown);

    constexpr int column = 1060;
    if (!online)
    {
        surface.text(column, top + 40, state.headline, grotesk_40, state.color, canvas, right);
        paragraph(surface, column, top + 110, state.advice, inter_30, muted, canvas, right);
        const Hint list[] = {{tr("Cross"), tr("Try again")}, {tr("Left"), tr("Menu")}};
        hints(surface, list, model.status.link == Link::waiting ? 0 : 2);
        return;
    }
    surface.text(column, top, tr("Next step"), inter_26, muted, canvas);
    const bool in_content = !model.in_rail;
    char headline[80];
    const char *detail = tr("Install on this PS5");
    if (!model.paired)
    {
        std::snprintf(headline, sizeof(headline), "%s", tr("Pair this PS5 with Chimera"));
        detail = tr("Needed once, to install from the TV");
    }
    else if (model.library.count > 0)
        std::snprintf(headline, sizeof(headline), tr("%s is ready"), model.library.items[0].name);
    else
    {
        std::snprintf(headline, sizeof(headline), "%s", model.library_loaded ? tr("No game is ready right now") : tr("Games"));
        detail = tr("Open your games");
    }
    Rgb fill = focus_box(surface, column, top + 46, right - column, 150, in_content && model.home_selected == 0, raised);
    const bool art = covers != nullptr && model.paired && model.library.count > 0 && model.cover_ready[0];
    if (art)
        surface.image(column + 30, top + 58, covers, cover_width, cover_height, 101, 126);
    const int text_x = column + (art ? 160 : 34);
    surface.text(text_x, top + 72, headline, grotesk_40, ink, fill, right - 30);
    surface.text(text_x, top + 132, detail, inter_30, fill == raised ? muted : ink, fill, right - 30);
    fill = focus_box(surface, column, top + 216, right - column, 150, in_content && model.home_selected == 1, raised);
    surface.text(column + 34, top + 242, tr("Apps"), grotesk_40, ink, fill);
    surface.text(column + 34, top + 302, tr("Install and update homebrew apps"), inter_30, fill == raised ? muted : ink, fill, right - 30);
    // What finished or failed while the app was closed; it stays until the app closes again.
    const bool news = model.paired && model.since.done + model.since.failed > 0;
    int y = top + 410;
    if (model.status.app_update)
    {
        dot(surface, column + 9, y + 16, 7, attention, canvas);
        surface.text(column + 34, y, tr("A newer Chimera app is ready: Settings, This app"), inter_26, attention, canvas, right);
        y += 50;
    }
    if (model.status.transfer_count > 0)
    {
        const std::size_t most = news ? 1 : 3;
        surface.text(column, y, tr("Running now"), inter_26, muted, canvas);
        transfers(surface, model, column, y + 46, right, most);
        y += 46 + 92 * static_cast<int>(model.status.transfer_count < most ? model.status.transfer_count : most) + 14;
    }
    if (news)
    {
        char counts[64];
        if (model.since.failed == 0)
            std::snprintf(counts, sizeof(counts), tr("%d finished"), model.since.done);
        else if (model.since.done == 0)
            std::snprintf(counts, sizeof(counts), tr("%d failed"), model.since.failed);
        else
            std::snprintf(counts, sizeof(counts), tr("%d finished, %d failed"), model.since.done, model.since.failed);
        surface.text(column, y, tr("Since your last visit"), inter_26, muted, canvas);
        right_aligned(surface, right, y, counts, inter_26, model.since.failed > 0 ? attention : muted, canvas);
        y += 50;
        for (std::size_t index = 0; index < model.since.count && index < 3; ++index)
        {
            const WorkItem &work = model.since.items[index];
            dot(surface, column + 9, y + 20, 7, work.kind == WorkKind::failed ? blocked : good, canvas);
            surface.text(column + 34, y, work.label, inter_30, ink, canvas, right - 250);
            right_aligned(surface, right, y + 3, work.when, inter_26, muted, canvas);
            y += 52;
        }
    }
    const Hint list[] = {{tr("Cross"), tr("Open")}, {tr("Triangle"), tr("Refresh")}, {tr("Options"), tr("Activity")}};
    hints(surface, list, 3);
}

// Shown in Games and Apps while the app is not paired.
void pair_first(Surface &surface) noexcept
{
    message(surface, tr("Pair this PS5 with Chimera first"), ink, tr("Pairing is needed once. After that you can install from the TV."));
    const Hint list[] = {{tr("Cross"), tr("Pair")}, {tr("Left"), tr("Menu")}};
    hints(surface, list, 2);
}

void side_panel(Surface &surface, std::string_view name, std::string_view text, std::string_view warning) noexcept
{
    constexpr int x = 1330;
    surface.fill(x, top, right - x, 420, workbench);
    surface.text(x + 32, top + 30, name, grotesk_40, ink, workbench, right - 28);
    const int y = paragraph(surface, x + 32, top + 104, text, inter_30, muted, workbench, right - 28);
    if (!warning.empty())
        paragraph(surface, x + 32, y + 16, warning, inter_30, attention, workbench, right - 28);
}

// The cover of a listed game, or a plain Chimera tile with its first letter while there is none.
// A soft light in the main colour of a cover, around the place where it is drawn, the way a game
// page on the PS5 takes its colour from the game. It fades to the canvas within `reach` pixels and
// stays out of the cover itself; nothing that is drawn later depends on it.
void glow(Surface &surface, const std::uint8_t *rgb, int x, int y, int width, int height, int reach) noexcept
{
    if (rgb == nullptr || reach <= 0)
        return;
    unsigned long sum[3] = {};
    unsigned long samples = 0;
    for (int sy = 4; sy < cover_height; sy += 8)
        for (int sx = 4; sx < cover_width; sx += 8)
        {
            const std::uint8_t *at = rgb + (static_cast<std::size_t>(sy) * cover_width + static_cast<std::size_t>(sx)) * 3;
            sum[0] += at[0];
            sum[1] += at[1];
            sum[2] += at[2];
            ++samples;
        }
    unsigned channel[3] = {static_cast<unsigned>(sum[0] / samples), static_cast<unsigned>(sum[1] / samples), static_cast<unsigned>(sum[2] / samples)};
    // A dark cover still gives a colour: lift the brightest channel to at least 176.
    const unsigned brightest = channel[0] > channel[1] ? (channel[0] > channel[2] ? channel[0] : channel[2]) : (channel[1] > channel[2] ? channel[1] : channel[2]);
    if (brightest > 0 && brightest < 176)
        for (unsigned &value : channel)
            value = value * 176 / brightest;
    const Rgb colour = (channel[0] << 16) | (channel[1] << 8) | channel[2];
    const int limit = reach * reach; // squared distances: no square root needed on the PS5
    for (int py = y - reach; py < y + height + reach; ++py)
        for (int px = x - reach; px < x + width + reach; ++px)
        {
            const int dx = px < x ? x - px : (px >= x + width ? px - (x + width - 1) : 0);
            const int dy = py < y ? y - py : (py >= y + height ? py - (y + height - 1) : 0);
            if (dx == 0 && dy == 0)
            {
                px = x + width - 1; // skip the cover itself
                continue;
            }
            const int distance = dx * dx + dy * dy;
            if (distance >= limit)
                continue;
            const float fade = 1.0F - static_cast<float>(distance) / static_cast<float>(limit);
            surface.fill(px, py, 1, 1, mix(canvas, colour, static_cast<unsigned>(80.0F * fade * fade * fade)));
        }
}

// A list that scrolls glides a little in the direction it moves, so a new row is seen coming in
// (DESIGN.md: motion only follows a button). At rest, and for a list that did not scroll, it is 0.
enum GlideList : std::size_t { glide_apps, glide_payloads, glide_roms, glide_updates, glide_trophies, glide_trophy_game, glide_saves, glide_activity, glide_lists };
std::size_t glide_first[glide_lists] = {};
int glide_way[glide_lists] = {};
int glide(GlideList list, std::size_t first) noexcept
{
    if (first != glide_first[list])
    {
        glide_way[list] = first > glide_first[list] ? 1 : -1;
        glide_first[list] = first;
    }
    if (focus_t >= 1.0F)
    {
        glide_way[list] = 0;
        return 0;
    }
    return static_cast<int>(static_cast<float>(glide_way[list]) * 28.0F * (1.0F - focus_t));
}

void cover(Surface &surface, const Model &model, const std::uint8_t *covers, std::size_t index, int x, int y, int width, int height) noexcept
{
    if (covers != nullptr && index < model.library.count && model.cover_ready[index])
        return surface.image(x, y, covers + index * cover_bytes, cover_width, cover_height, width, height);
    surface.fill(x, y, width, height, raised);
    const auto fx = static_cast<float>(x);
    const auto fy = static_cast<float>(y);
    const auto fw = static_cast<float>(width);
    const auto fh = static_cast<float>(height);
    const Point facet[4] = {{fx, fy + fh * 0.62F}, {fx + fw, fy + fh * 0.2F}, {fx + fw, fy + fh}, {fx, fy + fh}};
    const Shape shape{facet, 4, strong};
    surface.shapes(&shape, 1, raised);
    if (index < model.library.count)
    {
        // The first character of the name, which may be more than one byte.
        const std::string_view name = model.library.items[index].name;
        std::size_t length = name.empty() ? 0 : 1;
        while (length < name.size() && (static_cast<unsigned char>(name[length]) & 0xc0U) == 0x80U)
            ++length;
        const Font &font = width >= 300 ? grotesk_64 : grotesk_52;
        surface.text(x + width / 12, y + height - font.size - height / 12, name.substr(0, length), font, muted, strong);
    }
}

// The three lists of Games, chosen with L1 R1 like the tabs of Apps.
// A list Chimera did not give: no answer and too many requests say so, as on Trophies; otherwise the
// page's own sentence.
void list_refused(Surface &surface, int error, std::string_view advice) noexcept
{
    if (error == -1)
        message(surface, tr("Chimera did not answer in time"), blocked, tr("Chimera may be restarting or busy. Try again in a minute. Nothing was changed."));
    else if (error == 429)
        message(surface, tr("Too many requests at once"), attention, tr("Wait a few minutes and try again. Nothing was changed."));
    else
        message(surface, tr("Chimera did not give the list"), blocked, advice);
}

void games_tabs(Surface &surface, const Model &model) noexcept
{
    const char *names[games_tab_count] = {"PS5", "PS4", tr("On this PS5"), tr("Updates")};
    int x = left + 250;
    for (std::size_t index = 0; index < games_tab_count; ++index)
    {
        const bool chosen = index == model.games_tab;
        const int width = Surface::measure(names[index], inter_30) + 48;
        if (chosen)
            surface.fill(x, 58, width, 54, accent_fill);
        surface.text(x + 24, 66, names[index], chosen ? inter_30_strong : inter_30, chosen ? ink : muted, chosen ? accent_fill : canvas);
        x += width + 8;
    }
    if (model.updates_only)
    {
        surface.text(x + 24, 66, tr("Updates only"), inter_30, muted, canvas);
        x += Surface::measure(tr("Updates only"), inter_30) + 24;
    }
    if (model.games_letter != 0)
    {
        char letter[32];
        std::snprintf(letter, sizeof(letter), tr("From %c"), model.games_letter);
        surface.text(x + 24, 66, letter, inter_30, muted, canvas);
    }
}

// Updates, the fourth list of Games: what PatchDL on this PS5 has an update for (2026-11-20).
void update_list(Surface &surface, const Model &model) noexcept
{
    const Updates &list = model.game_updates;
    const bool failed = model.game_updates_error != 0;
    if (model.working && !model.game_updates_loaded)
        message(surface, tr("Asking PatchDL on this PS5"), muted, tr("This takes a few seconds."));
    else if (model.game_updates_error == 404)
        message(surface, tr("Chimera is older than this app"), attention, tr("Update Chimera to update games from the TV."));
    else if (failed)
        list_refused(surface, model.game_updates_error, tr("Nothing was changed."));
    if (failed || !model.game_updates_loaded)
    {
        const Hint again[] = {{tr("Triangle"), tr("Try again")}, {tr("L1 R1"), tr("List")}, {tr("Left"), tr("Menu")}};
        return hints(surface, again, 3);
    }
    if (!list.running)
    {
        message(surface, tr("PatchDL is not running"), attention, tr("PatchDL downloads and installs official game updates on this PS5. Press Cross and Chimera starts it."));
        const Hint start[] = {{tr("Triangle"), tr("Refresh")}, {tr("L1 R1"), tr("List")}, {tr("Left"), tr("Menu")}, {tr("Cross"), tr("Start PatchDL")}};
        return hints(surface, start, 4);
    }
    if (list.count == 0)
    {
        if (list.note[0] != '\0')
            message(surface, tr("Updates"), list.reviewed ? ink : attention, list.note);
        else if (list.reviewed)
            message(surface, tr("No updates right now"), ink, tr("PatchDL found no update for a game on this PS5."));
        else
            message(surface, tr("Chimera has not checked this PatchDL"), attention, tr("Try again"));
        const Hint none[] = {{tr("Triangle"), tr("Refresh")}, {tr("L1 R1"), tr("List")}, {tr("Left"), tr("Menu")}};
        return hints(surface, none, 3);
    }
    constexpr std::size_t rows = 11;
    position(surface, model.update_selected, list.count, false);
    surface.text(left + 28, top, tr("Game"), inter_26, muted, canvas);
    surface.text(right - 600, top, tr("Version"), inter_26, muted, canvas);
    const std::size_t first = model.update_selected >= rows ? model.update_selected - rows + 1 : 0;
    int y = top + 48 + glide(glide_updates, first);
    for (std::size_t index = first; index < list.count && index < first + rows; ++index)
    {
        const UpdateRow &item = list.rows[index];
        const bool chosen = index == model.update_selected;
        const Rgb fill = focus_box(surface, left, y, right - left, 60, chosen && !model.in_rail, chosen ? strong : canvas);
        const Rgb soft = fill == accent_fill ? ink : muted;
        surface.text(left + 28, y + 10, item.name, chosen ? inter_30_strong : inter_30, ink, fill, right - 620);
        char version[48];
        if (item.from[0] != '\0')
            std::snprintf(version, sizeof(version), tr("%s to %s"), item.from, item.to);
        else
            std::snprintf(version, sizeof(version), "%s", item.to);
        surface.text(right - 600, y + 12, version, inter_26, soft, fill, right - 330);
        // While PatchDL works on a game, how far it is takes the place of the size.
        if (item.state[0] == '\0')
            surface.text(right - 310, y + 12, item.size, inter_26, soft, fill, right - 24);
        else
        {
            char state[48];
            if (item.percent > 0 && item.percent < 100)
                std::snprintf(state, sizeof(state), "%s %d%%", item.state, item.percent);
            else
                std::snprintf(state, sizeof(state), "%s", item.state);
            right_aligned(surface, right - 24, y + 12, state, inter_26, fill == accent_fill ? ink : live, fill);
        }
        y += 64;
    }
    // The first hints give way when the row is too long, so Cross comes last.
    const Hint list_hints[] = {{tr("Triangle"), tr("Refresh")}, {tr("L1 R1"), tr("List")}, {tr("Left"), tr("Menu")}, {tr("Cross"), tr("Update")}};
    hints(surface, list_hints, 4);
}

void games(Surface &surface, const Model &model, const std::uint8_t *covers) noexcept
{
    title(surface, tr("Games"));
    if (!model.paired)
        return pair_first(surface);
    games_tabs(surface, model);
    if (model.games_tab == updates_tab)
        return update_list(surface, model);
    if (!model.library_loaded && model.status.link != Link::ok)
    {
        const LinkText state = link_text(model.status.link);
        message(surface, state.headline, state.color, state.advice);
        const Hint list[] = {{tr("Left"), tr("Menu")}};
        return hints(surface, list, 1);
    }
    if (!model.library_loaded && (model.working || !model.library_failed))
        return message(surface, tr("Reading your games"), muted, tr("This takes a few seconds."));
    if (model.library_failed)
    {
        if (model.library_other_console)
            message(surface, tr("Chimera is set to another PS5"), attention, tr("Choose this PS5 in Chimera first."));
        else
            list_refused(surface, model.library_error, tr("Installing from the TV only works on the PS5 address set in Chimera."));
        const Hint list[] = {{tr("Triangle"), tr("Try again")}, {tr("Left"), tr("Menu")}};
        return hints(surface, list, 2);
    }
    if (model.library.count == 0 && model.games_letter != 0)
    {
        char none[64];
        std::snprintf(none, sizeof(none), tr("No games from %c onwards"), model.games_letter);
        message(surface, none, ink, tr("Press L2 to go back through the alphabet."));
        const Hint list[] = {{tr("L2 R2"), tr("Letter")}, {tr("L1 R1"), tr("List")}, {tr("Left"), tr("Menu")}};
        return hints(surface, list, 3);
    }
    if (model.library.count == 0 && model.updates_only)
    {
        message(surface, tr("No updates right now"), ink, tr("Chimera has no newer package for a game on this PS5."));
        const Hint list[] = {{tr("L1 R1"), tr("List")}, {tr("Square"), tr("All games")}, {tr("Left"), tr("Menu")}};
        return hints(surface, list, 3);
    }
    if (model.library.count == 0 && model.games_tab != 0)
    {
        if (model.games_tab == 1)
            message(surface, tr("No PS4 game with a .pkg"), ink, tr("Chimera lists a PS4 game here once it has a .pkg file of it."));
        else
            message(surface, tr("Chimera has not seen a game on this PS5"), ink, tr("Scan your PS5 in Chimera on your phone or PC, then refresh."));
        const Hint list[] = {{tr("L1 R1"), tr("List")}, {tr("Triangle"), tr("Refresh")}, {tr("Left"), tr("Menu")}};
        return hints(surface, list, 3);
    }
    if (model.library.count == 0)
    {
        message(surface, tr("No game is ready to install right now"), ink, tr("Chimera lists a PS5 game here once it has a checked .pkg of it and can reach this PS5."));
        const Hint list[] = {{tr("L1 R1"), tr("List")}, {tr("Triangle"), tr("Refresh")}, {tr("Left"), tr("Menu")}};
        return hints(surface, list, 3);
    }
    position(surface, model.selected, model.library.count, model.library.next >= 0);
    // Two rows of five covers; the rows follow the chosen game.
    constexpr int gap = 32;
    constexpr int row_step = cover_height + 62;
    const std::size_t chosen_row = model.selected / grid_columns;
    const std::size_t first = (chosen_row >= 2 ? chosen_row - 1 : 0) * grid_columns;
    for (std::size_t index = first; index < model.library.count && index < first + 2 * grid_columns; ++index)
    {
        const int x = left + static_cast<int>(index % grid_columns) * (cover_width + gap);
        const int y = top + static_cast<int>((index - first) / grid_columns) * row_step;
        const bool chosen = index == model.selected && !model.in_rail;
        if (chosen)
        {
            const int edge = 1 + static_cast<int>(focus_t * 5.0F);
            surface.fill(x - edge, y - edge, cover_width + 2 * edge, cover_height + 2 * edge, 0xffffff);
        }
        cover(surface, model, covers, index, x, y, cover_width, cover_height);
        if (model.library.items[index].update)
        {
            surface.fill(x, y + cover_height - 46, cover_width, 46, raised);
            dot(surface, x + 22, y + cover_height - 23, 7, accent, raised);
            surface.text(x + 40, y + cover_height - 40, tr("Update"), inter_26, ink, raised, x + cover_width - 8);
        }
        surface.text(x, y + cover_height + 14, model.library.items[index].name, chosen ? inter_30_strong : inter_26, chosen ? ink : muted, canvas, x + cover_width);
    }
    const char *other = model.updates_only ? tr("All games") : tr("Updates only");
    const char *again = model.library.next >= 0 ? tr("Next page") : tr("Refresh");
    if (model.games_tab == 2)
    {
        const Hint list[] = {{tr("L2 R2"), tr("Letter")}, {tr("Triangle"), again}, {tr("L1 R1"), tr("List")}, {tr("Cross"), tr("Open")}};
        hints(surface, list, 4);
    }
    else
    {
        const Hint list[] = {{tr("Square"), other}, {tr("L2 R2"), tr("Letter")}, {tr("Triangle"), again}, {tr("L1 R1"), tr("List")}, {tr("Cross"), tr("Open")}};
        hints(surface, list, 5);
    }
}

// What became of Play for this game: asked, started or refused. Nothing when it was not asked.
void play_note(Surface &surface, const Model &model, const LibraryItem &item) noexcept
{
    if (model.launch_state == 0 || std::string_view(model.launch_title) != item.title_id)
        return;
    char note[160];
    if (model.launch_state == 1)
        std::snprintf(note, sizeof(note), "%s", tr("Asking the PS5 to start this game"));
    else if (model.launch_state == 2)
        std::snprintf(note, sizeof(note), "%s", tr("The PS5 is starting this game"));
    else
        std::snprintf(note, sizeof(note), tr("The PS5 did not start it (code %08X). Close the game that is running, then try again."), static_cast<unsigned>(model.launch_error));
    surface.text(left, hint_line - 60, note, inter_26, model.launch_state < 0 ? blocked : muted, canvas, right);
}

void detail(Surface &surface, const Model &model, const std::uint8_t *covers) noexcept
{
    if (model.selected >= model.library.count)
        return games(surface, model, covers);
    const LibraryItem &item = model.library.items[model.selected];
    constexpr int art_width = cover_width * 3 / 2;
    constexpr int art_height = cover_height * 3 / 2;
    if (covers != nullptr && model.cover_ready[model.selected])
        glow(surface, covers + model.selected * cover_bytes, left, top - 40, art_width, art_height, 56);
    cover(surface, model, covers, model.selected, left, top - 40, art_width, art_height);
    const int x = left + art_width + 64;
    surface.text(x, top - 40, tr("Games"), inter_26, muted, canvas);
    const Font &game_font = x + Surface::measure(item.name, grotesk_64) <= right ? grotesk_64 : grotesk_40;
    const int title_end = paragraph(surface, x, top, item.name, game_font, ink, canvas, right);
    const int facts_y = title_end + 6 > top + 92 ? title_end + 6 : top + 92;
    char facts[72];
    std::snprintf(facts, sizeof(facts), "%s · %s%s%s", item.title_id, is_ps5_title(item.title_id) ? "PS5" : "PS4", item.size[0] != '\0' ? ", " : "", item.size);
    surface.text(x, facts_y, facts, inter_30, muted, canvas);
    if (model.library.free[0] != '\0')
    {
        char space[48];
        std::snprintf(space, sizeof(space), tr("%s free on this PS5"), model.library.free);
        right_aligned(surface, right, facts_y, space, inter_30, item.tight ? attention : muted, canvas);
    }
    const int state_y = facts_y + 66 > top + 158 ? facts_y + 66 : top + 158;
    if (item.view_only)
    {
        // Shown only: what Chimera knows about it, and where the rest is done.
        char seen[96];
        if (item.on_console && item.installed[0] != '\0')
            std::snprintf(seen, sizeof(seen), tr("On this PS5, version %s"), item.installed);
        else
            std::snprintf(seen, sizeof(seen), "%s", item.on_console ? tr("On this PS5") : tr("Not on this PS5"));
        dot(surface, x + 9, state_y + 20, 9, item.on_console ? good : unknown, canvas);
        surface.text(x + 34, state_y, seen, inter_30, ink, canvas, right);
        int line = paragraph(surface, x, state_y + 62, item.packaged ? tr("Chimera has a .pkg of this game.") : tr("Chimera has no .pkg of this game yet."), inter_30, muted, canvas, right);
        if (item.can_make)
            line = paragraph(surface, x, line + 8, tr("Start this game, come back to this app and press Cross. Chimera then makes a .pkg of it."), inter_30, ink, canvas, right);
        else if (model.games_tab != 2)
            line = paragraph(surface, x, line + 8, tr("PS4 games are installed from Chimera on your phone or PC for now."), inter_30, muted, canvas, right);
        else if (!item.packaged)
            line = paragraph(surface, x, line + 8, tr("Chimera cannot make a .pkg of this game yet."), inter_30, muted, canvas, right);
        line += 36;
        if (item.trophies[0] != '\0')
        {
            surface.text(x, line, tr("Trophies"), inter_30, ink, canvas);
            right_aligned(surface, right - 28, line, item.trophies, inter_30, muted, canvas);
            line += 52;
        }
        surface.text(x, line, tr("Save copy"), inter_30, ink, canvas);
        right_aligned(surface, right - 28, line, item.save_copy[0] != '\0' ? item.save_copy : tr("No copy yet"), inter_30, muted, canvas);
        play_note(surface, model, item);
        if (playable(item))
        {
            const Hint play[] = {{tr("Cross"), tr("Make a .pkg")}, {tr("Square"), tr("Play")}, {tr("Circle"), tr("Back")}};
            return item.can_make ? hints(surface, play, 3) : hints(surface, play + 1, 2);
        }
        const Hint make[] = {{tr("Cross"), tr("Make a .pkg")}, {tr("Circle"), tr("Back")}};
        return item.can_make ? hints(surface, make, 2) : hints(surface, make + 1, 1);
    }
    char ready[96];
    if (item.update && item.version[0] != '\0' && item.installed[0] != '\0')
        std::snprintf(ready, sizeof(ready), tr("Version %s is ready. This PS5 has %s."), item.version, item.installed);
    else if (item.update)
        std::snprintf(ready, sizeof(ready), "%s", tr("A newer version is ready"));
    else if (item.on_console && item.installed[0] != '\0')
        std::snprintf(ready, sizeof(ready), tr("Already on this PS5, version %s"), item.installed);
    else
        std::snprintf(ready, sizeof(ready), "%s", item.on_console ? tr("Already on this PS5") : tr("Ready to install from your Chimera library"));
    dot(surface, x + 9, state_y + 20, 9, item.on_console ? unknown : good, canvas);
    surface.text(x + 34, state_y, ready, inter_30, ink, canvas, right);
    int y = paragraph(surface, x, state_y + 62, item.build ? tr("Chimera makes a package from your copy, then installs it on this PS5.")
                                                           : tr("Chimera installs the checked package on this PS5."),
                      inter_30, muted, canvas, right);
    if (item.firmware_warning)
        y = paragraph(surface, x, y + 8, tr("Above firmware 11.60 it may not start."), inter_30, attention, canvas, right);
    if (item.tight)
        y = paragraph(surface, x, y + 8, tr("This PS5 may not have enough free space for this game."), inter_30, attention, canvas, right);
    y += 36;
    const Rgb fill = focus_box(surface, x, y, right - x, 76, true, raised);
    surface.text(x + 32, y + 18, item.update ? tr("Update on this PS5") : tr("Install on this PS5"), inter_30_strong, ink, fill);
    right_aligned(surface, right - 28, y + 20, item.build ? tr("Makes a package first") : tr("Asks you to confirm"), inter_26, ink, fill);
    y += 100;
    if (item.trophies[0] != '\0')
    {
        surface.text(x + 32, y, tr("Trophies"), inter_30, ink, canvas);
        right_aligned(surface, right - 28, y, item.trophies, inter_30, muted, canvas);
        y += 52;
    }
    surface.text(x + 32, y, tr("Save copy"), inter_30, ink, canvas);
    right_aligned(surface, right - 28, y, item.save_copy[0] != '\0' ? item.save_copy : tr("No copy yet"), inter_30, muted, canvas);
    play_note(surface, model, item);
    if (playable(item))
    {
        const Hint play[] = {{tr("Cross"), tr("Choose")}, {tr("Square"), tr("Play")}, {tr("Circle"), tr("Back")}};
        return hints(surface, play, 3);
    }
    const Hint list[] = {{tr("Cross"), tr("Choose")}, {tr("Circle"), tr("Back")}};
    hints(surface, list, 2);
}

struct AppText
{
    const char *state;
    const char *explanation;
};

AppText app_text(AppAction action) noexcept
{
    switch (action)
    {
    case AppAction::install:
        return {tr("Install"), tr("Not on this PS5 yet. Chimera checks the download and places the app.")};
    case AppAction::update:
        return {tr("Update"), tr("A newer release is ready. Chimera checks the download and keeps your app data.")};
    case AppAction::current:
        return {tr("Up to date"), tr("This PS5 has the newest release.")};
    case AppAction::in_app:
        return {tr("Updates itself"), tr("Open the app on this PS5 to update it.")};
    case AppAction::none:
        break;
    }
    return {tr("Nothing to do"), tr("Chimera leaves this app alone right now.")};
}

// The three pages of Apps; the chosen one is filled.
void apps_tabs(Surface &surface, const Model &model) noexcept
{
    const char *names[apps_tab_count] = {tr("Apps"), tr("Payloads"), tr("Startup"), tr("ROMs")};
    int x = left + 200;
    for (std::size_t index = 0; index < apps_tab_count; ++index)
    {
        const bool chosen = index == model.apps_tab;
        const int width = Surface::measure(names[index], inter_30) + 48;
        if (chosen)
            surface.fill(x, 58, width, 54, accent_fill);
        surface.text(x + 24, 66, names[index], chosen ? inter_30_strong : inter_30, chosen ? ink : muted, chosen ? accent_fill : canvas);
        x += width + 8;
    }
}

void app_list(Surface &surface, const Model &model, const std::uint8_t *icons) noexcept
{
    if (model.working && model.apps.count == 0)
        return message(surface, tr("Chimera is looking at this PS5"), muted, tr("This can take half a minute."));
    if (model.apps_error != 0)
    {
        if (model.apps_other_console)
            message(surface, tr("Chimera is set to another PS5"), attention, tr("Choose this PS5 in Chimera first."));
        else if (model.apps_error == 404)
            message(surface, tr("Chimera is older than this app"), attention, tr("Update Chimera to install apps from the TV."));
        else
            list_refused(surface, model.apps_error, tr("Nothing was changed."));
        const Hint list[] = {{tr("Triangle"), tr("Try again")}, {tr("L1 R1"), tr("Page")}, {tr("Left"), tr("Menu")}};
        return hints(surface, list, 3);
    }
    if (model.apps.count == 0)
    {
        message(surface, tr("No apps to show right now"), ink, tr("Refresh to let Chimera look again."));
        const Hint list[] = {{tr("Triangle"), tr("Refresh")}, {tr("L1 R1"), tr("Page")}, {tr("Left"), tr("Menu")}};
        return hints(surface, list, 3);
    }
    constexpr std::size_t rows = 9;
    constexpr int list_right = 1290;
    constexpr int shown = 64; // the icon on screen
    position(surface, model.app_selected, model.apps.count, false);
    const std::size_t first = model.app_selected >= rows ? model.app_selected - rows + 1 : 0;
    int y = top + glide(glide_apps, first);
    for (std::size_t index = first; index < model.apps.count && index < first + rows; ++index)
    {
        const AppItem &item = model.apps.items[index];
        const bool chosen = index == model.app_selected;
        const bool offered = item.action == AppAction::install || item.action == AppAction::update;
        const Rgb fill = focus_box(surface, left, y, list_right - left, 84, chosen && !model.in_rail, chosen ? strong : canvas);
        if (icons != nullptr && model.icon_ready[index])
            surface.image(left + 24, y + 10, icons + index * icon_bytes, icon_size, icon_size, shown, shown);
        else
        {
            // No icon yet, or the app is not on this PS5: a plain tile with its first letter.
            surface.fill(left + 24, y + 10, shown, shown, raised);
            centered(surface, left + 24 + shown / 2, y + 22, std::string_view(item.name).substr(0, 1), inter_30_strong, muted, raised);
        }
        const int text_x = left + 24 + shown + 24;
        surface.text(text_x, y + 8, item.name, chosen ? inter_30_strong : inter_30, ink, fill, left + 490);
        surface.text(text_x, y + 46, item.systems, inter_26, fill == accent_fill ? ink : muted, fill, left + 490);
        surface.text(left + 506, y + 26, item.latest, inter_26, fill == accent_fill ? ink : muted, fill, list_right - 190);
        right_aligned(surface, list_right - 24, y + 26, app_text(item.action).state, inter_26, fill == accent_fill ? ink : offered ? live : muted, fill);
        y += 88;
    }
    const AppItem &item = model.apps.items[model.app_selected < model.apps.count ? model.app_selected : 0];
    side_panel(surface, item.name, app_text(item.action).explanation, "");
    const bool offered = item.action == AppAction::install || item.action == AppAction::update;
    if (model.working)
        right_aligned(surface, right, hint_line, tr("Asking Chimera"), inter_26, ink, canvas);
    else if (offered)
    {
        const Hint list[] = {{tr("Cross"), tr("Choose")}, {tr("Triangle"), tr("Refresh")}, {tr("L1 R1"), tr("Page")}, {tr("Left"), tr("Menu")}};
        hints(surface, list, 4);
    }
    else
    {
        const Hint list[] = {{tr("Triangle"), tr("Refresh")}, {tr("L1 R1"), tr("Page")}, {tr("Left"), tr("Menu")}};
        hints(surface, list, 3);
    }
}

// Shared by Payloads and Startup: true when the page was drawn as a message instead of a list.
bool payloads_unavailable(Surface &surface, const Model &model) noexcept
{
    if (model.working && !model.payloads_loaded)
        message(surface, tr("Asking Chimera"), muted, tr("This takes a few seconds."));
    else if (model.payloads_error == 404)
        message(surface, tr("Chimera is older than this app"), attention, tr("Update Chimera to see payloads on the TV."));
    else if (model.payloads_error != 0)
        list_refused(surface, model.payloads_error, tr("Nothing was changed."));
    else
        return false;
    const Hint list[] = {{tr("Triangle"), tr("Try again")}, {tr("L1 R1"), tr("Page")}, {tr("Left"), tr("Menu")}};
    hints(surface, list, 3);
    return true;
}

void payload_list(Surface &surface, const Model &model) noexcept
{
    if (payloads_unavailable(surface, model))
        return;
    if (model.payloads.count == 0)
        message(surface, tr("Chimera keeps no payloads yet"), ink, tr("Download payloads in Chimera on your phone or PC."));
    else
    {
        const int version_x = left + 620;
        position(surface, model.payload_selected, model.payloads.count, false);
        const int state_x = left + 900;
        surface.text(left + 28, top, tr("Payload"), inter_26, muted, canvas);
        surface.text(version_x, top, tr("Chimera has"), inter_26, muted, canvas);
        surface.text(state_x, top, tr("Newest"), inter_26, muted, canvas);
        right_aligned(surface, right - 24, top, tr("Starts with the PS5"), inter_26, muted, canvas);
        constexpr std::size_t rows = 11;
        const std::size_t first = model.payload_selected >= rows ? model.payload_selected - rows + 1 : 0;
        int y = top + 48 + glide(glide_payloads, first);
        for (std::size_t index = first; index < model.payloads.count && index < first + rows; ++index)
        {
            const PayloadItem &item = model.payloads.items[index];
            const bool chosen = index == model.payload_selected;
            const Rgb fill = focus_box(surface, left, y, right - left, 60, chosen && !model.in_rail, chosen ? strong : canvas);
            const Rgb quiet = fill == accent_fill ? ink : muted;
            surface.text(left + 28, y + 10, item.file, chosen ? inter_30_strong : inter_30, ink, fill, version_x - 24);
            surface.text(version_x, y + 12, item.version[0] != '\0' ? item.version : tr("Unknown"), inter_26, quiet, fill, state_x - 24);
            // Without a known version of its own copy, Chimera cannot call it up to date.
            surface.text(state_x, y + 12, item.update || item.version[0] == '\0' ? item.latest : tr("Up to date"), inter_26, fill == accent_fill ? ink : item.update ? live : muted, fill, right - 300);
            right_aligned(surface, right - 24, y + 12, item.startup == Startup::yes ? tr("Yes") : item.startup == Startup::no ? tr("No") : tr("Unknown"), inter_26,
                          fill == accent_fill || item.startup == Startup::yes ? ink : muted, fill);
            y += 64;
        }
    }
    const Hint list[] = {{tr("Cross"), tr("Startup on or off")}, {tr("Triangle"), tr("Refresh")}, {tr("L1 R1"), tr("Page")}, {tr("Left"), tr("Menu")}};
    hints(surface, list, 4);
}

void startup_list(Surface &surface, const Model &model) noexcept
{
    if (payloads_unavailable(surface, model))
        return;
    if (model.payloads.list == StartupList::unknown)
        message(surface, tr("The Startup list could not be read"), attention, tr("Connect Chimera to this PS5, then refresh. Nothing was changed."));
    else if (model.payloads.list == StartupList::none || model.payloads.step_count == 0)
        message(surface, tr("Nothing starts with this PS5"), ink, tr("This PS5 has no Startup list."));
    else
    {
        surface.text(left, top, tr("When this PS5 starts, in this order"), inter_26, muted, canvas);
        int y = top + 52;
        for (std::size_t index = 0; index < model.payloads.step_count && index < 13; ++index)
        {
            const StartupStep &entry = model.payloads.steps[index];
            char number[8];
            std::snprintf(number, sizeof(number), "%u", static_cast<unsigned>(index + 1));
            surface.text(left, y, number, inter_30, muted, canvas);
            surface.text(left + 64, y, entry.label, entry.payload ? inter_30_strong : inter_30, entry.payload ? ink : muted, canvas, right);
            y += 56;
        }
    }
    const Hint list[] = {{tr("Cross"), tr("Previous list")}, {tr("Triangle"), tr("Refresh")}, {tr("L1 R1"), tr("Page")}, {tr("Left"), tr("Menu")}};
    hints(surface, list, 4);
}

// ROMs: first the systems of the owner's ROM library, then one system's games for one emulator.
void rom_list(Surface &surface, const Model &model) noexcept
{
    const bool failed = model.roms_error != 0 || (model.roms_loaded && !model.roms.available);
    if (model.working && !model.roms_loaded)
        message(surface, tr("Asking Chimera"), muted, tr("This takes a few seconds."));
    else if (model.roms_error == 404)
        message(surface, tr("Chimera is older than this app"), attention, tr("Update Chimera to copy ROMs from the TV."));
    else if (model.roms_error != 0)
        list_refused(surface, model.roms_error, tr("Nothing was changed."));
    else if (model.roms_loaded && !model.roms.available)
        message(surface, tr("Chimera has no ROM library"), attention, tr("Set the ROM folder in Chimera on your phone or PC."));
    if (failed || (model.working && !model.roms_loaded))
    {
        const Hint list[] = {{tr("Triangle"), tr("Try again")}, {tr("L1 R1"), tr("Page")}, {tr("Left"), tr("Menu")}};
        return hints(surface, list, 3);
    }
    constexpr std::size_t rows = 11;
    if (model.rom_system[0] == '\0')
    {
        if (model.roms.system_count == 0)
            message(surface, tr("Your ROM library has no games yet"), ink, tr("Put games in the system folders of your ROM library."));
        else
        {
            position(surface, model.rom_selected, model.roms.system_count, false);
            surface.text(left + 28, top, tr("System"), inter_26, muted, canvas);
            right_aligned(surface, right - 24, top, tr("Games"), inter_26, muted, canvas);
            const std::size_t first = model.rom_selected >= rows ? model.rom_selected - rows + 1 : 0;
            int y = top + 48 + glide(glide_roms, first);
            for (std::size_t index = first; index < model.roms.system_count && index < first + rows; ++index)
            {
                const RomSystem &item = model.roms.systems[index];
                const bool chosen = index == model.rom_selected;
                const Rgb fill = focus_box(surface, left, y, right - left, 60, chosen && !model.in_rail, chosen ? strong : canvas);
                surface.text(left + 28, y + 10, item.label, chosen ? inter_30_strong : inter_30, ink, fill, right - 200);
                char count[12];
                std::snprintf(count, sizeof(count), "%d", item.count);
                right_aligned(surface, right - 24, y + 12, count, inter_26, fill == accent_fill ? ink : muted, fill);
                y += 64;
            }
        }
        // The first hints give way when the row is too long, so Cross comes last.
        const Hint list[] = {{tr("Triangle"), tr("Refresh")}, {tr("L1 R1"), tr("Page")}, {tr("Left"), tr("Menu")}, {tr("Cross"), tr("Choose")}};
        return hints(surface, list, 4);
    }
    // The games of one system, checked against one emulator.
    const char *emulator = model.roms.emulator;
    for (std::size_t index = 0; index < model.roms.emulator_count; ++index)
        if (std::string_view(model.roms.emulators[index].id) == model.roms.emulator)
            emulator = model.roms.emulators[index].name;
    char heading[128];
    if (*emulator != '\0')
        std::snprintf(heading, sizeof(heading), tr("%s for %s"), model.roms.label, emulator);
    else
        std::snprintf(heading, sizeof(heading), "%s", model.roms.label);
    surface.text(left + 28, top, heading, inter_26, muted, canvas, right - 200);
    if (*emulator == '\0')
        right_aligned(surface, right - 24, top, tr("Copy destination unavailable"), inter_26, attention, canvas);
    if (model.roms.game_count == 0)
    {
        if (*emulator == '\0')
            message(surface, tr("Your ROM library has no games yet"), ink, tr("Put games in the system folders of your ROM library."));
        else
            message(surface, tr("No games for this emulator"), ink, tr("Press Triangle for another emulator, or Left for the systems."));
    }
    else
    {
        position(surface, model.rom_selected, model.roms.game_count, model.roms.offset + static_cast<int>(model.roms.game_count) < model.roms.total);
        const std::size_t first = model.rom_selected >= rows ? model.rom_selected - rows + 1 : 0;
        int y = top + 48 + glide(glide_roms, first);
        for (std::size_t index = first; index < model.roms.game_count && index < first + rows; ++index)
        {
            const RomGame &item = model.roms.games[index];
            const bool chosen = index == model.rom_selected;
            const Rgb fill = focus_box(surface, left, y, right - left, 60, chosen && !model.in_rail, chosen ? strong : canvas);
            surface.text(left + 28, y + 10, item.name, chosen ? inter_30_strong : inter_30, ink, fill, right - 330);
            surface.text(right - 310, y + 12, item.size, inter_26, fill == accent_fill ? ink : muted, fill, right - 180);
            right_aligned(surface, right - 24, y + 12, item.here ? tr("On the PS5") : "", inter_26, fill == accent_fill ? ink : live, fill);
            y += 64;
        }
    }
    const bool more_pages = model.roms.total > static_cast<int>(max_rom_games);
    if (*emulator == '\0')
    {
        const Hint list[] = {{tr("Left"), tr("Systems")}, {tr("Triangle"), tr("Refresh")}, {tr("Square"), tr("Next page")}};
        return hints(surface, list, more_pages ? 3 : 2);
    }
    if (more_pages)
    {
        const Hint list[] = {{tr("Square"), tr("Next page")}, {tr("Left"), tr("Systems")}, {tr("Triangle"), tr("Other emulator")}, {tr("Cross"), tr("Copy")}};
        return hints(surface, list, 4);
    }
    const Hint list[] = {{tr("Left"), tr("Systems")}, {tr("Triangle"), tr("Other emulator")}, {tr("Cross"), tr("Copy")}};
    hints(surface, list, 3);
}

void apps(Surface &surface, const Model &model, const std::uint8_t *icons) noexcept
{
    title(surface, tr("Apps"));
    if (!model.paired)
        return pair_first(surface);
    apps_tabs(surface, model);
    if (model.apps_tab == roms_tab)
        return rom_list(surface, model);
    if (model.apps_tab == 1)
        return payload_list(surface, model);
    if (model.apps_tab == 2)
        return startup_list(surface, model);
    app_list(surface, model, icons);
}

void step(Surface &surface, int y, const char *number, std::string_view text) noexcept
{
    surface.text(left, y, number, inter_30, muted, canvas);
    surface.text(left + 44, y, text, inter_30, ink, canvas, right);
}

void plan(Surface &surface, const Model &model) noexcept
{
    surface.text(left, 60, tr("Check and confirm"), inter_30, muted, canvas);
    if (model.working && model.plan.plan_id[0] == '\0')
        return message(surface, tr("Asking Chimera"), muted, tr("Chimera checks this PS5 again before it makes the plan."));
    if (model.plan.plan_id[0] == '\0')
    {
        message(surface, model.plan_error[0] != '\0' ? tr("Chimera cannot do this right now") : tr("This plan ran out of time"), blocked,
                model.plan_error[0] != '\0' ? tr("Nothing was changed. Chimera gave this reason:") : tr("Nothing was changed. Choose it again to get a new plan."));
        // Chimera's own sentence when it gave one, else its short code.
        if (model.plan_reason[0] != '\0')
            paragraph(surface, left, top + 170, model.plan_reason, inter_30, ink, canvas, left + 1200);
        else
            surface.text(left, top + 170, model.plan_error, inter_26, muted, canvas, right);
        const Hint list[] = {{tr("Circle"), tr("Back")}};
        return hints(surface, list, 1);
    }
    const Plan &open = model.plan;
    if (open.action)
    {
        // A small action: Chimera wrote what it will do, in the language of the screens.
        surface.text(left, 120, open.headline, grotesk_52, ink, canvas, right);
        int line = paragraph(surface, left, 230, open.detail, inter_30, ink, canvas, left + 1200);
        if (open.warning[0] != '\0')
            line = paragraph(surface, left, line + 14, open.warning, inter_30, attention, canvas, left + 1200);
        constexpr int button_y = 560;
        const char *yes = tr("Do it");
        const int yes_width = Surface::measure(yes, inter_30_strong) + 96;
        const Rgb yes_fill = focus_box(surface, left, button_y, yes_width, 72, true, raised);
        surface.text(left + 48, button_y + 16, yes, inter_30_strong, ink, yes_fill);
        surface.fill(left + yes_width + 24, button_y, 200, 72, raised);
        centered(surface, left + yes_width + 124, button_y + 16, tr("Cancel"), inter_30, ink, raised);
        char time_left[48];
        std::snprintf(time_left, sizeof(time_left), tr("Valid for %u:%02u"), model.plan_left / 60, model.plan_left % 60);
        surface.text(left, button_y + 120, time_left, inter_26, muted, canvas);
        bar(surface, left, button_y + 164, 520, static_cast<int>(model.plan_left * 100 / 120), accent);
        const Hint action_hints[] = {{tr("Cross"), yes}, {tr("Circle"), tr("Cancel")}};
        return hints(surface, action_hints, 2);
    }
    char headline[96];
    std::snprintf(headline, sizeof(headline), open.update ? tr("Update %s") : tr("Install %s"), plan_name(model));
    surface.text(left, 120, headline, grotesk_64, ink, canvas, right);
    int y = 250;
    if (open.app)
    {
        char release[96];
        std::snprintf(release, sizeof(release), tr("Chimera downloads release %s and checks it"), open.release);
        step(surface, y, "1", release);
        step(surface, y + 56, "2", open.update ? tr("Chimera places the update and keeps your app data") : tr("Chimera places the app on this PS5"));
        step(surface, y + 112, "3", tr("Undo stays in the Chimera web app"));
    }
    else
    {
        step(surface, y, "1", open.build ? tr("Chimera makes a package from your copy") : tr("Chimera takes the checked package"));
        step(surface, y + 56, "2", tr("Chimera installs it on this PS5"));
        step(surface, y + 112, "3", tr("It counts as installed after Chimera has scanned this PS5"));
        if (open.firmware_warning)
            surface.text(left, y + 186, tr("Above firmware 11.60 it may not start."), inter_30, attention, canvas);
    }
    y = 560;
    const char *go = open.update ? tr("Update") : tr("Install");
    const int go_width = Surface::measure(go, inter_30_strong) + 96;
    const Rgb fill = focus_box(surface, left, y, go_width, 72, true, raised);
    surface.text(left + 48, y + 16, go, inter_30_strong, ink, fill);
    surface.fill(left + go_width + 24, y, 200, 72, raised);
    centered(surface, left + go_width + 124, y + 16, tr("Cancel"), inter_30, ink, raised);
    char valid[48];
    std::snprintf(valid, sizeof(valid), tr("Valid for %u:%02u"), model.plan_left / 60, model.plan_left % 60);
    surface.text(left, y + 120, valid, inter_26, muted, canvas);
    bar(surface, left, y + 164, 520, static_cast<int>(model.plan_left * 100 / 120), accent);
    const Hint list[] = {{tr("Cross"), go}, {tr("Circle"), tr("Cancel")}};
    hints(surface, list, 2);
}

void result(Surface &surface, const Model &model) noexcept
{
    constexpr int y = 330;
    if (model.outcome.accepted)
    {
        // The mark grows once when the answer arrives: a confirmed start, shown as one.
        dot(surface, left + 44, y + 44, 20 + static_cast<int>(place_t * 24.0F), good, canvas);
        const Point tick[6] = {{left + 22.0F, y + 44.0F}, {left + 30.0F, y + 36.0F}, {left + 40.0F, y + 46.0F},
                               {left + 60.0F, y + 26.0F}, {left + 68.0F, y + 34.0F}, {left + 40.0F, y + 62.0F}};
        const Shape shape{tick, 6, canvas};
        surface.shapes(&shape, 1, good);
        if (model.outcome.message[0] != '\0')
        {
            // A small action: Chimera's own sentence says what happened.
            surface.text(left + 120, y + 8, model.outcome.done ? tr("Done") : tr("Started"), grotesk_52, ink, canvas, right);
            paragraph(surface, left, y + 130, model.outcome.message, inter_30, ink, canvas, left + 1100);
            const Hint back[] = {{tr("Cross"), tr("Back to the list")}};
            return hints(surface, back, 1);
        }
        if (!model.outcome.app && !model.outcome.build && !model.outcome.install)
        {
            surface.text(left + 120, y + 8, model.outcome.done ? tr("Done") : tr("Started"), grotesk_52, ink, canvas, right);
            const Hint back[] = {{tr("Cross"), tr("Back to the list")}};
            return hints(surface, back, 1);
        }
        char headline[96];
        std::snprintf(headline, sizeof(headline), tr("Started: %s %s"), model.outcome.app ? tr("placing") : model.outcome.build ? tr("making the package for") : tr("installing"),
                      model.outcome_name);
        surface.text(left + 120, y + 8, headline, grotesk_52, ink, canvas, right);
        const int below = paragraph(surface, left, y + 130, tr("Chimera does the rest by itself. You can close this app."), inter_30, ink, canvas, left + 1100);
        paragraph(surface, left, below + 14, model.outcome.app ? tr("It counts as installed only after this PS5 shows the app. Follow it under Activity or in Chimera.")
                                                               : tr("It counts as installed only after Chimera has scanned this PS5. Follow it under Activity or in Chimera."),
                  inter_30, muted, canvas, left + 1100);
    }
    else
    {
        dot(surface, left + 44, y + 44, 44, blocked, canvas);
        surface.fill(left + 39, y + 20, 10, 30, canvas);
        surface.fill(left + 39, y + 58, 10, 10, canvas);
        surface.text(left + 120, y + 8, model.outcome.unknown ? tr("Outcome unknown") : tr("Confirmation refused"), grotesk_52, ink, canvas);
        const int reason_y = paragraph(surface, left, y + 130, model.outcome.unknown ? tr("Check Activity or the current state before trying again.") : tr("Choose the game or action again to get a new plan."), inter_30, muted, canvas, left + 1100);
        if (model.outcome.message[0] != '\0')
            paragraph(surface, left, reason_y + 14, model.outcome.message, inter_30, ink, canvas, left + 1100);
        else
            surface.text(left, reason_y + 14, model.outcome.code, inter_26, muted, canvas, right);
    }
    const Hint list[] = {{tr("Cross"), tr("Back to the list")}, {tr("Triangle"), tr("Check confirmation")}};
    hints(surface, list, model.outcome.unknown && model.receipt_plan_id[0] != '\0' ? 2 : 1);
}

// Shared by the three reading parts: true when a message was drawn instead of the page.
bool reading_unavailable(Surface &surface, const Model &model, bool loaded, int error, std::string_view older, std::string_view reason = {}) noexcept
{
    if (!model.paired)
    {
        pair_first(surface);
        return true;
    }
    if (model.working && !loaded)
        message(surface, tr("Asking Chimera"), muted, tr("This takes a few seconds."));
    else if (error == 404)
        message(surface, tr("Chimera is older than this app"), attention, older);
    else if (error == -1)
        message(surface, tr("Chimera did not answer in time"), blocked, tr("Chimera may be restarting or busy. Try again in a minute. Nothing was changed."));
    else if (error == 429)
        message(surface, tr("Too many requests at once"), attention, tr("Wait a few minutes and try again. Nothing was changed."));
    else if (error != 0)
        message(surface, tr("Chimera did not give this page"), blocked, reason.empty() ? std::string_view(tr("Nothing was changed.")) : reason);
    else if (!loaded)
        message(surface, tr("Asking Chimera"), muted, tr("This takes a few seconds."));
    else
        return false;
    const Hint list[] = {{tr("Triangle"), tr("Try again")}, {tr("Left"), tr("Menu")}};
    hints(surface, list, model.in_rail || (model.working && !loaded) ? 0 : 2);
    return true;
}

void footnote(Surface &surface, std::string_view text) noexcept
{
    surface.text(left, hint_line - 60, text, inter_26, muted, canvas, right);
}

// The small covers of this frame; set by draw_frame.
const std::uint8_t *thumb_art = nullptr;

// The small cover of a game in a list row, or a plain tile while there is none.
void thumb(Surface &surface, const Model &model, std::string_view art, int x, int y) noexcept
{
    const int slot = find_slot(model.thumbs, art, max_slots);
    if (thumb_art != nullptr && slot >= 0 && model.thumbs.ready[slot])
        return surface.image(x, y, thumb_art + static_cast<std::size_t>(slot) * thumb_bytes, thumb_width, thumb_height, thumb_width, thumb_height);
    surface.fill(x, y, thumb_width, thumb_height, raised);
}

void trophies(Surface &surface, const Model &model) noexcept
{
    title(surface, tr("Trophies"));
    if (reading_unavailable(surface, model, model.trophies_loaded, model.trophies_error, tr("Update Chimera to see trophies on the TV.")))
        return;
    if (model.trophies.count == 0)
        message(surface, tr("No trophies to show yet"), ink, tr("Import your trophies in Chimera on your phone or PC."));
    constexpr std::size_t rows = 11;
    position(surface, model.trophy_selected, model.trophies.count, model.trophies.next >= 0);
    const std::size_t first = model.trophy_selected >= rows ? model.trophy_selected - rows + 1 : 0;
    int y = top + glide(glide_trophies, first);
    for (std::size_t index = first; index < model.trophies.count && index < first + rows; ++index)
    {
        const TrophyItem &item = model.trophies.items[index];
        const bool chosen = index == model.trophy_selected;
        const Rgb fill = focus_box(surface, left, y, right - left, 60, chosen && !model.in_rail, chosen ? strong : canvas);
        const Rgb quiet = fill == accent_fill ? ink : muted;
        thumb(surface, model, item.art, left + 12, y + 5);
        surface.text(left + 68, y + 10, item.name, chosen ? inter_30_strong : inter_30, ink, fill, left + 640);
        const int percent = item.total > 0 ? item.earned * 100 / item.total : 0;
        surface.fill(left + 680, y + 26, 420, 10, fill == accent_fill ? 0x0f3f86 : strong);
        surface.fill(left + 680, y + 26, 420 * percent / 100, 10, fill == accent_fill ? 0xffffff : accent);
        char count[32];
        std::snprintf(count, sizeof(count), tr("%d of %d"), item.earned, item.total);
        surface.text(left + 1130, y + 12, count, inter_26, fill == accent_fill ? ink : quiet, fill);
        if (item.platinum)
            right_aligned(surface, right - 24, y + 12, tr("Platinum"), inter_26, fill == accent_fill ? ink : accent, fill);
        y += 64;
    }
    const Hint list[] = {{tr("Cross"), tr("Open")}, {tr("Triangle"), model.trophies.next >= 0 ? tr("More") : tr("Refresh")}, {tr("Left"), tr("Menu")}};
    hints(surface, list, 3);
}

// The four grades, each with its own colour and always with its name: colour alone says nothing.
Rgb grade_colour(TrophyGrade grade) noexcept
{
    return grade == TrophyGrade::platinum ? 0xd9e6f5 : grade == TrophyGrade::gold ? 0xe4b955 : grade == TrophyGrade::silver ? 0xb7bfcd : 0xc58a55;
}
const char *grade_name(TrophyGrade grade) noexcept
{
    return grade == TrophyGrade::platinum ? tr("Platinum") : grade == TrophyGrade::gold ? tr("Gold") : grade == TrophyGrade::silver ? tr("Silver") : tr("Bronze");
}

// The pictures of the game open in Trophies; set by draw_frame.
const std::uint8_t *trophy_cover_art = nullptr;
const std::uint8_t *trophy_icon_art = nullptr;

// One game opened from Trophies, laid out like the trophy list of the PS5 in Chimera's own style:
// the cover with the progress per grade on the left, every trophy with its own icon on the right.
void trophy_game(Surface &surface, const Model &model) noexcept
{
    const TrophyGame &game = model.trophy_game;
    if (!model.trophy_game_loaded)
    {
        title(surface, tr("Trophies"));
        if (model.trophy_game_error == 404)
            message(surface, tr("Chimera has no trophy list of this game"), ink, tr("Open the game once on this PS5, or import your trophies in Chimera."));
        else if (model.trophy_game_error != 0)
            message(surface, tr("Chimera did not give the trophies"), blocked, tr("Press Triangle to try again."));
        else
            message(surface, tr("Asking Chimera"), muted, tr("This takes a few seconds."));
        const Hint list[] = {{tr("Triangle"), tr("Try again")}, {tr("Circle"), tr("Back")}};
        return hints(surface, list, 2);
    }
    title(surface, game.game);

    // Left: the cover, how far along, and the count per grade.
    constexpr int panel = cover_width; // 272
    if (trophy_cover_art != nullptr)
    {
        glow(surface, trophy_cover_art, left, top, cover_width, cover_height, 32);
        surface.image(left, top, trophy_cover_art, cover_width, cover_height, cover_width, cover_height);
    }
    else
    {
        surface.fill(left, top, panel, cover_height, raised);
        char initial[2] = {game.game[0] != '\0' ? game.game[0] : '?', '\0'};
        surface.text(left + 28, top + cover_height - 96, initial, grotesk_64, muted, raised);
    }
    const int percent = game.total > 0 ? game.earned * 100 / game.total : 0;
    char share[16];
    std::snprintf(share, sizeof(share), "%d%%", percent);
    int y = top + cover_height + 28;
    surface.text(left, y, share, grotesk_52, ink, canvas);
    char counted[48];
    std::snprintf(counted, sizeof(counted), tr("%d of %d earned"), game.earned, game.total);
    right_aligned(surface, left + panel, y + 22, counted, inter_26, muted, canvas);
    y += 78;
    surface.fill(left, y, panel, 8, strong);
    surface.fill(left, y, panel * percent / 100, 8, accent);
    y += 34;
    const TrophyGrade order[4] = {TrophyGrade::platinum, TrophyGrade::gold, TrophyGrade::silver, TrophyGrade::bronze};
    for (const TrophyGrade grade : order)
    {
        const std::size_t at = static_cast<std::size_t>(grade);
        if (game.grade_total[at] == 0)
            continue;
        dot(surface, left + 10, y + 17, 10, grade_colour(grade), canvas);
        surface.text(left + 34, y, grade_name(grade), inter_26, ink, canvas);
        char of[24];
        std::snprintf(of, sizeof(of), "%d/%d", game.grade_earned[at], game.grade_total[at]);
        right_aligned(surface, left + panel, y, of, inter_26, muted, canvas);
        y += 44;
    }

    // Right: the trophies of this page.
    const int list_left = left + panel + 40;
    if (model.trophy_missing_only)
    {
        char still[48];
        std::snprintf(still, sizeof(still), tr("%d still to earn"), game.missing);
        right_aligned(surface, right, 72, still, inter_26, muted, canvas);
    }
    if (game.count == 0)
    {
        surface.text(list_left, top + 20, model.trophy_missing_only ? tr("You have every trophy of this game") : tr("This game has no trophies to show"), grotesk_40, ink, canvas, right);
        if (model.trophy_missing_only)
            surface.text(list_left, top + 80, tr("Press Square to see them all."), inter_30, muted, canvas, right);
    }
    constexpr std::size_t rows = 7;
    constexpr int row_height = 112;
    constexpr int shown = 88;
    const std::size_t first = model.trophy_game_selected >= rows ? model.trophy_game_selected - rows + 1 : 0;
    y = top + glide(glide_trophy_game, first);
    for (std::size_t index = first; index < game.count && index < first + rows; ++index)
    {
        const TrophyEntry &item = game.items[index];
        const bool chosen = index == model.trophy_game_selected;
        const Rgb fill = focus_box(surface, list_left, y, right - list_left, row_height - 6, chosen, chosen ? strong : canvas);
        const bool earned = item.state == TrophyState::earned;
        const Rgb quiet = fill == accent_fill ? ink : muted;
        const int icon_x = list_left + 12;
        const int icon_y = y + (row_height - 6 - shown) / 2;
        if (trophy_icon_art != nullptr && index < max_titles && model.trophy_icon_ready[index])
            surface.image(icon_x, icon_y, trophy_icon_art + index * icon_bytes, icon_size, icon_size, shown, shown);
        else
        {
            // No icon: a hidden trophy keeps its secret, others wait for theirs.
            surface.fill(icon_x, icon_y, shown, shown, fill == accent_fill ? accent_mid : raised);
            if (item.icon == false && item.state != TrophyState::earned)
                surface.text(icon_x + 32, icon_y + 18, "?", grotesk_40, quiet, fill == accent_fill ? accent_mid : raised);
        }
        // The grade sits on the corner of the icon, filled once earned and as a ring while still to earn.
        dot(surface, icon_x + shown - 4, icon_y + shown - 4, 13, grade_colour(item.grade), fill);
        if (!earned)
            dot(surface, icon_x + shown - 4, icon_y + shown - 4, 8, fill, fill);
        const int text_x = icon_x + shown + 24;
        surface.text(text_x, y + 18, item.name, chosen ? inter_30_strong : inter_30, earned || fill == accent_fill ? ink : muted, fill, right - 330);
        surface.text(text_x, y + 58, item.about, inter_26, quiet, fill, right - 330);
        const char *state = earned ? (item.when[0] != '\0' ? item.when : tr("Earned")) : item.state == TrophyState::missing ? tr("Still to earn") : tr("Unknown");
        right_aligned(surface, right - 24, y + 20, state, inter_26, earned ? (fill == accent_fill ? ink : good) : quiet, fill);
        right_aligned(surface, right - 24, y + 58, grade_name(item.grade), inter_26, quiet, fill);
        y += row_height;
    }
    footnote(surface, game.from_console ? tr("As Chimera last read them from this PS5") : tr("From the trophy history imported in Chimera"));
    const char *more = game.next >= 0 ? tr("More") : tr("From the start");
    // Cross unlocks the chosen trophy when Chimera offers it (locked, read from this PS5, not the platinum).
    const bool can = model.trophy_game_selected < game.count && game.items[model.trophy_game_selected].can;
    const Hint list[] = {{tr("Square"), model.trophy_missing_only ? tr("All trophies") : tr("Still to earn")}, {tr("Triangle"), more}, {tr("Cross"), tr("Unlock")}, {tr("Circle"), tr("Back")}};
    if (can)
        hints(surface, list, 4);
    else
    {
        const Hint plain[] = {list[0], list[1], list[3]};
        hints(surface, plain, 3);
    }
}

void backups(Surface &surface, const Model &model) noexcept
{
    title(surface, tr("Savegames"));
    if (reading_unavailable(surface, model, model.saves_loaded, model.saves_error, tr("Update Chimera to see save copies on the TV.")))
        return;
    surface.text(left + 320, 70, tr("Saves"), inter_30, muted, canvas);
    if (model.saves.count == 0)
        message(surface, tr("Chimera keeps no save copies yet"), ink, tr("Copy your saves in Chimera on your phone or PC."));
    else
    {
        dot(surface, left + 22, top + 30, 22, good, canvas);
        char games[48];
        std::snprintf(games, sizeof(games), tr("%d %s with a save copy"), model.saves.games, model.saves.games == 1 ? tr("game") : tr("games"));
        surface.text(left + 68, top, games, grotesk_40, ink, canvas);
        if (model.saves.last[0] != '\0')
        {
            char last[64];
            std::snprintf(last, sizeof(last), tr("Newest copy: %s"), model.saves.last);
            surface.text(left + 68, top + 52, last, inter_26, muted, canvas);
        }
        constexpr std::size_t rows = 9;
        position(surface, model.save_selected, model.saves.count, model.saves.next >= 0);
        const std::size_t first = model.save_selected >= rows ? model.save_selected - rows + 1 : 0;
        int y = top + 120 + glide(glide_saves, first);
        for (std::size_t index = first; index < model.saves.count && index < first + rows; ++index)
        {
            const SaveItem &item = model.saves.items[index];
            const bool chosen = index == model.save_selected;
            const Rgb fill = focus_box(surface, left, y, right - left, 60, chosen && !model.in_rail, chosen ? strong : canvas);
            const Rgb quiet = fill == accent_fill ? ink : muted;
            thumb(surface, model, item.art, left + 12, y + 5);
            surface.text(left + 68, y + 10, item.name, chosen ? inter_30_strong : inter_30, ink, fill, left + 760);
            surface.text(left + 800, y + 12, item.when, inter_26, quiet, fill, right - 330);
            const char *state = item.state == SaveState::checked ? tr("Checked") : item.state == SaveState::kept ? tr("Copy kept") : item.state == SaveState::none ? tr("No copy yet") : tr("Unknown");
            const int state_x = right - 24 - Surface::measure(state, inter_26);
            dot(surface, state_x - 22, y + 30, 8, item.state == SaveState::checked ? good : item.state == SaveState::kept ? (fill == accent_fill ? 0xffffff : accent) : unknown, fill);
            surface.text(state_x, y + 12, state, inter_26, quiet, fill);
            y += 64;
        }
    }
    if (!model.in_rail && model.saves_loaded && (model.saves.next >= 0 || model.save_offset > 0))
    {
        const Hint pages[] = {{tr("L1 R1"), tr("Page")}, {tr("Triangle"), tr("Refresh")}, {tr("Left"), tr("Menu")}, {tr("Cross"), tr("Copy now")}};
        return hints(surface, pages, model.save_selected < model.saves.count && model.saves.items[model.save_selected].title_id[0] != '\0' ? 4 : 3);
    }
    if (!model.in_rail && model.save_selected < model.saves.count && model.saves.items[model.save_selected].title_id[0] != '\0')
    {
        const Hint copy[] = {{tr("Cross"), tr("Copy now")}, {tr("Triangle"), tr("Refresh")}, {tr("Left"), tr("Menu")}};
        return hints(surface, copy, 3);
    }
    const Hint list[] = {{tr("Triangle"), tr("Refresh")}, {tr("Left"), tr("Menu")}};
    hints(surface, list, 2);
}

void fact(Surface &surface, int x, int width, std::string_view label, std::string_view value) noexcept
{
    surface.fill(x, top + 150, width, 130, raised);
    surface.text(x + 28, top + 168, label, inter_26, muted, raised);
    surface.text(x + 28, top + 208, value.empty() ? std::string_view(tr("Unknown")) : value, grotesk_40, value.empty() ? muted : ink, raised, x + width - 20);
}

void console(Surface &surface, const Model &model) noexcept
{
    title(surface, tr("This PS5"));
    if (reading_unavailable(surface, model, model.console_loaded, model.console_error, tr("Update Chimera to see this page on the TV.")))
        return;
    const ConsoleInfo &info = model.console;
    const Rgb color = info.state == ConsoleState::ready ? good : info.state == ConsoleState::partly ? attention : info.state == ConsoleState::offline ? blocked : unknown;
    dot(surface, left + 34, top + 46, 34, color, canvas);
    surface.text(left + 96, top, info.state == ConsoleState::ready ? tr("Ready") : info.state == ConsoleState::partly ? tr("Partly ready") : info.state == ConsoleState::offline ? tr("Not connected") : tr("Unknown"),
                 grotesk_52, ink, canvas);
    const char *detail = info.state == ConsoleState::ready ? tr("Chimera can install, copy and update.")
                         : info.state == ConsoleState::partly ? info.missing
                         : info.state == ConsoleState::offline ? tr("Chimera cannot reach this PS5. Start FTP on it, then refresh.") : tr("Chimera could not tell.");
    surface.text(left + 96, top + 70, detail, inter_30, muted, canvas, right);
    constexpr int gap = 24;
    const int width = (right - left - 2 * gap) / 3;
    fact(surface, left, width, tr("Firmware"), info.firmware);
    fact(surface, left + width + gap, width, tr("Jailbreak"), info.jailbreak);
    fact(surface, left + 2 * (width + gap), width, tr("Helpers"), info.helpers);
    int y = top + 318;
    const int step = info.drive_count > 5 ? 54 : 62;
    for (std::size_t index = 0; index < info.drive_count; ++index)
    {
        const Drive &drive = info.drives[index];
        const Rgb name_color = drive.connected ? ink : muted;
        const Rgb bar_color = !drive.connected ? unknown : drive.percent > 90 ? attention : accent;
        surface.text(left, y, drive.name, inter_30, name_color, canvas, left + 310);
        bar(surface, left + 330, y + 16, 730, drive.percent, bar_color);
        right_aligned(surface, right, y, drive.space, inter_30, muted, canvas);
        y += step;
    }
    if (info.checked[0] != '\0')
    {
        char checked[64];
        std::snprintf(checked, sizeof(checked), tr("Checked %s"), info.checked);
        // Top right, where a list shows its position: the bottom line belongs to running work.
        right_aligned(surface, right, 72, checked, inter_26, muted, canvas);
    }
    const Hint list[] = {{tr("Triangle"), tr("Refresh")}, {tr("Left"), tr("Menu")}};
    hints(surface, list, 2);
}

// The work queue of Chimera: running first, then what failed, then what finished in the last day.
void activity_list(Surface &surface, const Model &model) noexcept
{
    const Activity &list = model.activity;
    char summary[80];
    if (list.failed > 0)
    {
        char running[32];
        std::snprintf(running, sizeof(running), tr("%d running"), list.running);
        char failed[32];
        std::snprintf(failed, sizeof(failed), tr("%d failed"), list.failed);
        std::snprintf(summary, sizeof(summary), "%s, %s", running, failed);
    }
    else
        std::snprintf(summary, sizeof(summary), tr("%d running"), list.running);
    const int summary_end = surface.text(left + 320, 70, summary, inter_30, list.failed > 0 ? attention : muted, canvas);
    // The owner can see here, as in Chimera, when a Claude session may watch or control this PS5.
    if (list.claude[0] != '\0')
    {
        const bool presses = std::string_view(list.claude) == "control";
        dot(surface, summary_end + 48, 90, 8, presses ? attention : live, canvas);
        surface.text(summary_end + 64, 70, presses ? tr("Claude controls this PS5") : tr("Claude is watching"), inter_30, presses ? attention : muted, canvas);
    }
    position(surface, model.activity_selected, list.count, list.next >= 0);
    if (list.count == 0)
        message(surface, tr("Nothing is running"), ink, tr("Nothing finished or failed in the last day either."));
    constexpr std::size_t rows = 8;
    const std::size_t first = model.activity_selected >= rows ? model.activity_selected - rows + 1 : 0;
    int y = top + glide(glide_activity, first);
    for (std::size_t index = first; index < list.count && index < first + rows; ++index)
    {
        const WorkItem &item = list.items[index];
        const bool chosen = index == model.activity_selected;
        const Rgb fill = focus_box(surface, left, y, right - left, 88, chosen && !model.in_rail, chosen ? strong : canvas);
        const Rgb quiet = fill == accent_fill ? ink : muted;
        // Work for a game carries its cover; other work keeps the full width.
        const int text_x = item.art[0] != '\0' ? left + 68 : left + 28;
        if (item.art[0] != '\0')
            thumb(surface, model, item.art, left + 12, y + 6);
        surface.text(text_x, y + 8, item.label, chosen ? inter_30_strong : inter_30, ink, fill, right - 360);
        if (item.kind == WorkKind::running)
        {
            char percent[16];
            std::snprintf(percent, sizeof(percent), "%d%%", item.percent);
            right_aligned(surface, right - 28, y + 6, percent, inter_30, ink, fill);
            if (item.note[0] != '\0')
                surface.text(text_x, y + 36, item.note, inter_26, quiet, fill, right - 28);
            const Rgb track = fill == accent_fill ? 0x0f3f86 : strong;
            const Rgb bar_color = fill == accent_fill ? 0xffffff : live;
            const Rgb sheen = fill == accent_fill ? 0x99d6ff : 0x8be9ff;
            animated_bar(surface, text_x, y + 70, right - 28 - text_x, 8, item.percent, track, bar_color, sheen);
        }
        else
        {
            const char *state = item.kind == WorkKind::failed ? tr("Failed") : item.kind == WorkKind::done ? tr("Done") : tr("Waiting");
            const int state_x = right - 28 - Surface::measure(state, inter_30);
            dot(surface, state_x - 24, y + 28, 8, item.kind == WorkKind::failed ? blocked : item.kind == WorkKind::done ? good : unknown, fill);
            surface.text(state_x, y + 8, state, inter_30, fill == accent_fill ? ink : item.kind == WorkKind::failed ? blocked : quiet, fill);
            // Second line: why it waits or failed, and when it ended.
            const int after = surface.text(text_x, y + 48, item.when, inter_26, quiet, fill, right - 28);
            surface.text(item.when[0] != '\0' ? after + 24 : text_x, y + 48, item.note, inter_26, quiet, fill, right - 28);
        }
        y += 92;
    }
    Hint hint_list[5];
    std::size_t hint_count = 0;
    hint_list[hint_count++] = {tr("Triangle"), tr("Refresh")};
    hint_list[hint_count++] = {tr("Left"), tr("Menu")};
    if (!model.in_rail)
    {
        if (list.claude[0] != '\0')
            hint_list[hint_count++] = {tr("Square"), tr("Stop Claude")};
        if (model.activity_selected < list.count && list.items[model.activity_selected].again)
            hint_list[hint_count++] = {tr("Cross"), tr("Try again")};
        if (list.next >= 0 || model.activity_offset > 0)
            hint_list[hint_count++] = {tr("L1 R1"), tr("Page")};
    }
    hints(surface, hint_list, hint_count);
}

void activity(Surface &surface, const Model &model) noexcept
{
    title(surface, tr("Activity"));
    // An older Chimera has no work list for the app; then the short list with the status is shown.
    if (model.paired && model.activity_loaded)
        return activity_list(surface, model);
    const LinkText state = link_text(model.status.link);
    if (model.paired && model.activity_error == 0 && model.status.link == Link::ok)
        message(surface, tr("Asking Chimera"), muted, tr("This takes a few seconds."));
    else if (model.status.link != Link::ok)
        message(surface, state.headline, state.color, state.advice);
    else if (model.status.transfer_count == 0)
        message(surface, tr("Nothing is running"), ink, tr("Finished and failed work is in Chimera on your phone or PC."));
    else
    {
        char running[40];
        std::snprintf(running, sizeof(running), tr("Running: %d"), model.status.running);
        surface.text(left, top, running, inter_26, muted, canvas);
        transfers(surface, model, left, top + 50, left + 1100, max_transfers);
    }
    char updated[48];
    if (model.seconds_since_update >= 0 && model.has_pad)
    {
        std::snprintf(updated, sizeof(updated), tr("Updated %d s ago"), model.seconds_since_update);
        surface.text(left, hint_line, updated, inter_26, muted, canvas);
    }
    const Hint list[] = {{tr("Triangle"), tr("Refresh")}, {tr("Left"), tr("Menu")}};
    hints(surface, list, 2);
}

void settings_row(Surface &surface, int y, bool chosen, std::string_view name, std::string_view value, std::string_view action) noexcept
{
    const Rgb fill = focus_box(surface, left, y, right - left, 76, chosen, canvas);
    surface.text(left + 28, y + 18, name, inter_30_strong, ink, fill);
    surface.text(left + 360, y + 18, value, inter_30, fill == accent_fill ? ink : muted, fill, right - 260);
    right_aligned(surface, right - 28, y + 18, action, inter_30, fill == accent_fill ? ink : accent, fill);
}

void settings(Surface &surface, const Model &model) noexcept
{
    title(surface, tr("Settings"));
    const bool in_content = !model.in_rail;
    settings_row(surface, top, in_content && model.settings_selected == 0, tr("Pairing"), model.paired ? tr("Paired with Chimera") : tr("Not paired yet"), model.paired ? tr("Pair again") : tr("Pair"));
    // Each language is named in itself, so it can be found from the other one.
    settings_row(surface, top + 84, in_content && model.settings_selected == 1, tr("Language"), model.dutch ? "Nederlands" : "English", tr("Change"));
    settings_row(surface, top + 168, in_content && model.settings_selected == 2, tr("Cheats"), tr("Turn them on in the game, with your cheat menu"), tr("Put files on this PS5"));
    char version[32];
    std::snprintf(version, sizeof(version), tr("Version %s"), app_version);
    settings_row(surface, top + 252, in_content && model.settings_selected == 3, tr("This app"), version, tr("Look for a new version"));
    char server[64];
    std::snprintf(server, sizeof(server), "%s:%u, %s", model.host, model.port, model.status.link == Link::ok ? tr("online") : tr("no contact"));
    settings_row(surface, top + 336, false, tr("Chimera server"), server, "");
    // What the TV leaves to Chimera, said once here instead of under every page.
    surface.text(left, top + 456, tr("Done in Chimera on your phone or PC"), inter_30_strong, ink, canvas);
    (void)paragraph(surface, left, top + 506,
                    tr("Removing and restoring games and saves, power and disc actions, pausing and cancelling work, importing trophies, and updating payloads or changing their order."),
                    inter_30, muted, canvas, right);
    const Hint list[] = {{tr("Cross"), tr("Choose")}, {tr("Left"), tr("Menu")}};
    hints(surface, list, 2);
}

void pairing(Surface &surface, const Model &model) noexcept
{
    title(surface, tr("Pair this PS5"));
    if (model.pairing_failed)
    {
        // Say which of the four it was: no answer, sent elsewhere, too often, or a code that ran out.
        const int code = model.pairing_code;
        if (code == pairing_expired)
            message(surface, tr("The code ran out"), blocked, tr("Nothing was changed. Ask for a new code."));
        else if (code <= 0)
            message(surface, tr("Chimera did not answer"), blocked, tr("Check that Chimera is running and that this PS5 is on your home network."));
        else if (code >= 300 && code < 400)
            message(surface, tr("Chimera does not know this PS5 by its address"), blocked, tr("Open Chimera on your phone or PC and connect to this PS5 first."));
        else if (code == 429)
            message(surface, tr("Too many tries"), blocked, tr("Wait a few minutes, then ask for a new code."));
        else
            message(surface, tr("Chimera refused the request"), blocked, tr("Nothing was changed. Ask for a new code."));
        const Hint list[] = {{tr("Cross"), tr("New code")}, {tr("Circle"), tr("Back")}};
        return hints(surface, list, 2);
    }
    if (model.pairing.code[0] == '\0')
        return message(surface, tr("Asking Chimera for a code"), muted, tr("This takes a few seconds."));
    step(surface, top + 40, "1", tr("Open Chimera on your phone or PC"));
    step(surface, top + 100, "2", tr("Go to Settings, Security, PS5 app"));
    step(surface, top + 160, "3", tr("Type this code"));
    surface.fill(left, top + 250, 560, 190, raised);
    char spaced[8];
    std::snprintf(spaced, sizeof(spaced), "%.3s %.3s", model.pairing.code, model.pairing.code + 3);
    centered(surface, left + 280, top + 300, spaced, grotesk_64, accent, raised);
    surface.text(left, top + 480, tr("Waiting for your approval in Chimera"), inter_30, muted, canvas);
    if (model.token_revoked)
        paragraph(surface, left, top + 540, tr("Chimera no longer knows this app, for example because it was removed in Chimera or Chimera was reset. Pair it again; nothing else changes."), inter_26, attention, canvas, left + 1100);
    const Hint list[] = {{tr("Circle"), tr("Back")}};
    hints(surface, list, 1);
}
} // namespace

// Chimera's signature motion (DESIGN.md): three parts come together to one stable centre in about a
// quarter of a second, once. Then the name appears and the app opens.
void opening(Surface &surface, unsigned frame) noexcept
{
    constexpr unsigned converge = 16;
    constexpr int size = 300;
    float spread = 0;
    if (frame < converge)
    {
        // Fast at first, gentle at the end.
        const float left_over = static_cast<float>(converge - frame) / static_cast<float>(converge);
        spread = 26.0F * left_over * left_over;
    }
    crest(surface, (frame_width - size) / 2, 310, size, canvas, spread);
    if (frame >= converge + 4)
        centered(surface, frame_width / 2, 640, "Chimera", grotesk_64, ink, canvas);
}

// What Chimera is working on, at the foot of every page: the work goes on without this app, and
// this is where it stays in sight. Home and Activity show the same work in full.
static bool strip_shown(const Model &model) noexcept
{
    const bool shown_in_full = model.screen == Screen::browse && (model.section == Section::home || model.section == Section::activity);
    return model.status.transfer_count != 0 && !shown_in_full && model.has_pad;
}

static void work_strip(Surface &surface, const Model &model) noexcept
{
    if (!strip_shown(model))
        return;
    const Transfer &first = model.status.transfers[0];
    const int percent_value = first.percent < 0 ? 0 : first.percent > 100 ? 100 : first.percent;
    char percent[16];
    std::snprintf(percent, sizeof(percent), "%d%%", percent_value);
    constexpr int width = 520;
    dot(surface, content_left + 8, hint_line + 14, 7, live, canvas);
    int x = surface.text(content_left + 28, hint_line - 4, first.label, inter_26, ink, canvas, content_left + width - 150);
    x = surface.text(x + 14, hint_line - 4, percent, inter_26, muted, canvas);
    if (model.status.running > 1)
    {
        char more[24];
        std::snprintf(more, sizeof(more), tr("+%d more"), model.status.running - 1);
        surface.text(x + 14, hint_line - 4, more, inter_26, muted, canvas);
    }
    surface.fill(content_left + 28, hint_line + 34, width - 28, 6, strong);
    surface.fill(content_left + 28, hint_line + 34, (width - 28) * percent_value / 100, 6, live);
}

static void page(Surface &surface, const Model &model, const std::uint8_t *covers, const std::uint8_t *icons) noexcept
{
    switch (model.screen)
    {
    case Screen::pairing:
        return pairing(surface, model);
    case Screen::detail:
        return detail(surface, model, covers);
    case Screen::plan:
        return plan(surface, model);
    case Screen::result:
        return result(surface, model);
    case Screen::trophy_game:
        return trophy_game(surface, model);
    case Screen::browse:
        break;
    }
    switch (model.section)
    {
    case Section::home:
        return home(surface, model, covers);
    case Section::games:
        return games(surface, model, covers);
    case Section::apps:
        return apps(surface, model, icons);
    case Section::trophies:
        return trophies(surface, model);
    case Section::backups:
        return backups(surface, model);
    case Section::console:
        return console(surface, model);
    case Section::activity:
        return activity(surface, model);
    case Section::settings:
        return settings(surface, model);
    }
}

void draw_frame(Surface &surface, const Model &model, const std::uint8_t *covers, const std::uint8_t *icons, const std::uint8_t *thumbs, const std::uint8_t *trophy_cover,
                const std::uint8_t *trophy_icons) noexcept
{
    dutch = model.dutch;
    thumb_art = thumbs;
    trophy_cover_art = trophy_cover;
    trophy_icon_art = trophy_icons;
    hint_floor = 0;
    left = content_left;
    focus_t = 1;
    place_t = 1;
    pulse_now = model.pulse;
    surface.fill(0, 0, frame_width, frame_height, canvas);
    if (model.configured && model.frame < opening_frames)
        return opening(surface, model.frame);
    if (!model.configured)
    {
        crest(surface, left - 200, 120, 120, canvas);
        message(surface, tr("This app has no Chimera address"), blocked, tr("Put the app on this PS5 again from Chimera: Settings, Security, PS5 app."));
        return;
    }
    if (model.motion.frame < motion_frames)
    {
        const float rest = 1.0F - static_cast<float>(model.motion.frame) / static_cast<float>(motion_frames);
        focus_t = 1.0F - rest * rest * rest;
        if (model.motion.place)
        {
            place_t = focus_t;
            left = content_left + static_cast<int>((1.0F - place_t) * 28.0F);
        }
    }
    rail(surface, model);
    if (!model.has_pad)
        surface.text(content_left, hint_line, tr("No controller found"), inter_26, attention, canvas);
    hint_floor = strip_shown(model) ? content_left + 600 : 0;
    page(surface, model, covers, icons);
    work_strip(surface, model);
}
} // namespace chimera::ui
