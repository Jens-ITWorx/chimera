/*
 * Chimera companion for PS5 - platform-free core.
 * Copyright (C) 2026 Chimera contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#include "companion_core.hpp"
#include <cstring>

namespace chimera
{
namespace
{
constexpr std::string_view npos_view{};
constexpr std::size_t npos = std::string_view::npos;
constexpr std::string_view path = "/api/companion/v1/lan-status";

// string_view::substr can throw, and the PS5 build has no C++ exception support: slice instead.
std::string_view slice(std::string_view text, std::size_t at, std::size_t count = npos)
{
    if (at >= text.size())
        return {};
    const std::size_t left = text.size() - at;
    return std::string_view(text.data() + at, count < left ? count : left);
}

// Finds "key" followed by optional spaces and a colon after position; returns the index after it.
std::size_t value_after(std::string_view json, std::string_view key, std::size_t from = 0)
{
    for (std::size_t at = json.find(key, from); at != npos; at = json.find(key, at + 1))
    {
        if (at == 0 || json[at - 1] != '"' || at + key.size() >= json.size() || json[at + key.size()] != '"')
            continue;
        // A key is followed by a colon and does not start with an escaped quote; a text that merely
        // reads like the key (a game called "next") is passed over.
        if (at >= 2 && json[at - 2] == '\\')
            continue;
        std::size_t index = at + key.size() + 1;
        while (index < json.size() && json[index] == ' ')
            ++index;
        if (index >= json.size() || json[index] != ':')
            continue;
        ++index;
        while (index < json.size() && json[index] == ' ')
            ++index;
        return index < json.size() ? index : npos;
    }
    return npos;
}

int read_int(std::string_view json, std::size_t at)
{
    if (at == npos)
        return 0;
    int value = 0;
    while (at < json.size() && json[at] >= '0' && json[at] <= '9' && value < 1000000)
        value = value * 10 + (json[at++] - '0');
    return value;
}

void read_string(std::string_view json, std::size_t at, char *out, std::size_t capacity)
{
    std::size_t length = 0;
    if (at != npos && json[at] == '"')
    {
        for (++at; at < json.size() && json[at] != '"' && length + 1 < capacity; ++at)
        {
            if (json[at] == '\\' && at + 1 < json.size())
                ++at;
            out[length++] = json[at];
        }
    }
    out[length] = '\0';
}

bool append(char *out, std::size_t capacity, std::size_t &length, std::string_view text)
{
    if (length + text.size() + 1 > capacity)
        return false;
    for (char character : text)
        out[length++] = character;
    out[length] = '\0';
    return true;
}

bool append_number(char *out, std::size_t capacity, std::size_t &length, unsigned value)
{
    char digits[12];
    std::size_t count = 0;
    do
    {
        digits[count++] = static_cast<char>('0' + value % 10);
        value /= 10;
    } while (value != 0 && count < sizeof(digits));
    char ordered[12];
    for (std::size_t index = 0; index < count; ++index)
        ordered[index] = digits[count - 1 - index];
    return append(out, capacity, length, std::string_view(ordered, count));
}
bool token_char(char character)
{
    return (character >= 'A' && character <= 'Z') || (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9')
           || character == '_' || character == '-';
}

bool clean_token(std::string_view value, std::size_t max)
{
    if (value.empty() || value.size() > max)
        return false;
    for (char character : value)
        if (!token_char(character))
            return false;
    return true;
}

// Reads the string value of key into out; false when the key is missing, empty or too long.
bool string_value(std::string_view json, std::string_view key, char *out, std::size_t capacity, std::size_t from = 0)
{
    out[0] = '\0';
    const std::size_t at = value_after(json, key, from);
    if (at == npos || json[at] != '"')
        return false;
    std::size_t end = at + 1;
    while (end < json.size() && json[end] != '"')
        end += json[end] == '\\' ? 2 : 1;
    if (end >= json.size() || end - at - 1 >= capacity)
        return false;
    read_string(json, at, out, capacity);
    return out[0] != '\0';
}

bool true_value(std::string_view json, std::string_view key, std::size_t from = 0, std::size_t until = npos)
{
    const std::size_t at = value_after(json, key, from);
    return at != npos && at < until && slice(json, at, 4) == "true";
}

bool body_with(char *out, std::size_t capacity, std::size_t &length, std::string_view key, std::string_view value, bool first)
{
    return append(out, capacity, length, first ? "{\"" : ",\"") && append(out, capacity, length, key)
           && append(out, capacity, length, "\":\"") && append(out, capacity, length, value) && append(out, capacity, length, "\"");
}
// The string of key when it lies between at and until; out is empty otherwise.
bool string_between(std::string_view json, std::string_view key, std::size_t at, std::size_t until, char *out, std::size_t capacity)
{
    const std::size_t found = value_after(json, key, at);
    out[0] = '\0';
    return found != npos && found < until && string_value(json, key, out, capacity, at);
}

int int_between(std::string_view json, std::string_view key, std::size_t at, std::size_t until)
{
    const std::size_t found = value_after(json, key, at);
    return found != npos && found < until ? read_int(json, found) : 0;
}
} // namespace


ServerAddress parse_server_file(std::string_view json)
{
    ServerAddress address;
    char text[24];
    if (!string_value(json, "server", text, sizeof(text)))
        return address;
    unsigned numbers[5] = {};
    int digits = 0;
    int field = 0;
    for (const char *cursor = text;; ++cursor)
    {
        const char c = *cursor;
        if (c >= '0' && c <= '9')
        {
            numbers[field] = numbers[field] * 10 + static_cast<unsigned>(c - '0');
            if (++digits > 5)
                return address;
            continue;
        }
        // Three dots, then one colon, then the end; every field has at least one digit.
        const char expected = field < 3 ? '.' : field == 3 ? ':' : '\0';
        if (digits == 0 || c != expected)
            return address;
        if (c == '\0')
            break;
        ++field;
        digits = 0;
    }
    if (numbers[0] == 0 || numbers[0] > 255 || numbers[1] > 255 || numbers[2] > 255 || numbers[3] > 255 || numbers[4] == 0 || numbers[4] > 65535)
        return address;
    std::size_t length = 0;
    for (int index = 0; index < 4; ++index)
        if ((index > 0 && !append(address.host, sizeof(address.host), length, ".")) || !append_number(address.host, sizeof(address.host), length, numbers[index]))
            return address;
    address.port = numbers[4];
    address.valid = true;
    return address;
}

std::size_t status_request(char *out, std::size_t capacity, std::string_view host, unsigned port)
{
    std::size_t length = 0;
    const bool fits = append(out, capacity, length, "GET ") && append(out, capacity, length, path)
                      && append(out, capacity, length, " HTTP/1.1\r\nHost: ") && append(out, capacity, length, host)
                      && append(out, capacity, length, ":") && append_number(out, capacity, length, port)
                      && append(out, capacity, length, "\r\nUser-Agent: ChimeraCompanion/1\r\nAccept: application/json\r\nConnection: close\r\n\r\n");
    return fits ? length : 0;
}

Status parse_response(std::string_view response)
{
    Status status;
    if (response.empty())
    {
        status.link = Link::unreachable;
        return status;
    }
    if (response.size() < 12 || (slice(response, 0, 9) != "HTTP/1.1 " && slice(response, 0, 9) != "HTTP/1.0 "))
    {
        status.link = Link::malformed;
        return status;
    }
    const int code = read_int(response, 9);
    const std::size_t body_at = response.find("\r\n\r\n");
    const std::string_view body = body_at == npos ? npos_view : slice(response, body_at + 4);
    // Anything but the LAN route answering means this PS5 was not recognised: a 421, 308 or 401.
    if (code != 200 || value_after(body, "recognisedBy") == npos)
    {
        status.link = code >= 300 && code < 500 ? Link::refused : Link::malformed;
        return status;
    }
    const std::size_t protocol = value_after(body, "protocol");
    status.protocol = protocol == npos ? 1 : read_int(body, protocol);
    if (status.protocol != protocol_version)
    {
        // Reading answers of another protocol could show wrong states; ask for an update instead.
        status.link = Link::outdated;
        return status;
    }
    status.link = Link::ok;
    const std::size_t console = value_after(body, "console");
    const std::size_t connected = console == npos ? npos : value_after(body, "connected", console);
    status.console_connected = connected != npos && slice(body, connected, 4) == "true";
    const std::size_t app = value_after(body, "app");
    status.app_update = app != npos && true_value(body, "update", app);
    const std::size_t transfers = value_after(body, "transfers");
    const std::size_t transfers_at = transfers == npos ? 0 : transfers;
    status.running = read_int(body, value_after(body, "running", transfers_at));
    std::size_t cursor = value_after(body, "items", transfers_at);
    while (cursor != npos && status.transfer_count < max_transfers)
    {
        const std::size_t label = value_after(body, "label", cursor);
        if (label == npos)
            break;
        Transfer &transfer = status.transfers[status.transfer_count++];
        read_string(body, label, transfer.label, label_size);
        const std::size_t percent = value_after(body, "percent", label);
        transfer.percent = read_int(body, percent);
        cursor = percent == npos ? label + 1 : percent;
    }
    return status;
}

void display_text(std::string_view value, char *out, std::size_t capacity)
{
    if (capacity == 0)
        return;
    std::size_t length = 0;
    for (char character : value)
    {
        if (length + 1 >= capacity)
            break;
        if (character >= 'a' && character <= 'z')
            character = static_cast<char>(character - 'a' + 'A');
        const bool known = (character >= 'A' && character <= 'Z') || (character >= '0' && character <= '9')
                           || character == ' ' || character == '.' || character == ':' || character == '%'
                           || character == '-' || character == '/';
        out[length++] = known ? character : ' ';
    }
    out[length] = '\0';
}
bool is_ps5_title(std::string_view value)
{
    if (value.size() != 9 || value[0] != 'P' || value[1] != 'P' || value[2] != 'S' || (value[3] != 'A' && value[3] != 'B'))
        return false;
    for (std::size_t index = 4; index < 9; ++index)
        if (value[index] < '0' || value[index] > '9')
            return false;
    return true;
}

bool is_game_id(std::string_view value)
{
    if (value.size() != 9)
        return false;
    for (std::size_t index = 0; index < 9; ++index)
        if (index < 4 ? value[index] < 'A' || value[index] > 'Z' : value[index] < '0' || value[index] > '9')
            return false;
    return true;
}

std::size_t api_request(char *out, std::size_t capacity, std::string_view method, std::string_view path_value,
                        std::string_view host, unsigned port, std::string_view bearer, std::string_view body, std::string_view language)
{
    if (!bearer.empty() && !clean_token(bearer, 128))
        return 0;
    if (!language.empty() && (language.size() != 2 || language[0] < 'a' || language[0] > 'z' || language[1] < 'a' || language[1] > 'z'))
        return 0;
    std::size_t length = 0;
    bool fits = append(out, capacity, length, method) && append(out, capacity, length, " ")
                && append(out, capacity, length, path_value) && append(out, capacity, length, " HTTP/1.1\r\nHost: ")
                && append(out, capacity, length, host) && append(out, capacity, length, ":")
                && append_number(out, capacity, length, port)
                && append(out, capacity, length, "\r\nUser-Agent: ChimeraCompanion/2\r\nAccept: application/json\r\nConnection: close\r\n");
    if (fits && !language.empty())
        fits = append(out, capacity, length, "Accept-Language: ") && append(out, capacity, length, language) && append(out, capacity, length, "\r\n");
    if (fits && !bearer.empty())
        fits = append(out, capacity, length, "Authorization: Bearer ") && append(out, capacity, length, bearer)
               && append(out, capacity, length, "\r\n");
    if (fits && !body.empty())
        fits = append(out, capacity, length, "Content-Type: application/json\r\nContent-Length: ")
               && append_number(out, capacity, length, static_cast<unsigned>(body.size())) && append(out, capacity, length, "\r\n");
    fits = fits && append(out, capacity, length, "\r\n") && (body.empty() || append(out, capacity, length, body));
    return fits ? length : 0;
}

int http_code(std::string_view response)
{
    if (response.size() < 12 || (slice(response, 0, 9) != "HTTP/1.1 " && slice(response, 0, 9) != "HTTP/1.0 "))
        return 0;
    return read_int(response, 9);
}

std::string_view http_body(std::string_view response)
{
    const std::size_t at = response.find("\r\n\r\n");
    return at == npos ? npos_view : slice(response, at + 4);
}

bool parse_pairing(std::string_view body, Pairing &out)
{
    out = Pairing{};
    const bool read = string_value(body, "pairingId", out.pairing_id, sizeof(out.pairing_id))
                      && string_value(body, "code", out.code, sizeof(out.code))
                      && string_value(body, "pollSecret", out.poll_secret, sizeof(out.poll_secret))
                      && clean_token(out.pairing_id, sizeof(out.pairing_id) - 1) && clean_token(out.poll_secret, sizeof(out.poll_secret) - 1);
    if (!read)
        out = Pairing{};
    return read;
}

PollState parse_poll(std::string_view body, char *token, std::size_t capacity)
{
    token[0] = '\0';
    char state[16];
    if (!string_value(body, "state", state, sizeof(state)))
        return PollState::expired;
    if (std::string_view(state) == "waiting")
        return PollState::waiting;
    if (std::string_view(state) == "approved" && string_value(body, "token", token, capacity) && clean_token(token, 128))
        return PollState::approved;
    token[0] = '\0';
    return PollState::expired;
}

std::size_t poll_body(char *out, std::size_t capacity, const Pairing &pairing)
{
    std::size_t length = 0;
    const bool fits = clean_token(pairing.pairing_id, 64) && clean_token(pairing.poll_secret, 128)
                      && body_with(out, capacity, length, "pairingId", pairing.pairing_id, true)
                      && body_with(out, capacity, length, "pollSecret", pairing.poll_secret, false) && append(out, capacity, length, "}");
    return fits ? length : 0;
}

Library parse_library(std::string_view body)
{
    Library library;
    std::size_t cursor = value_after(body, "items");
    while (cursor != npos && library.count < max_titles)
    {
        const std::size_t title = value_after(body, "titleId", cursor);
        if (title == npos)
            break;
        const std::size_t following = value_after(body, "titleId", title);
        LibraryItem &item = library.items[library.count];
        if (string_value(body, "titleId", item.title_id, sizeof(item.title_id), cursor) && is_game_id(item.title_id))
        {
            if (!string_value(body, "name", item.name, sizeof(item.name), title))
                read_string(body, title, item.name, sizeof(item.name));
            char route[24];
            item.build = string_value(body, "route", route, sizeof(route), title) && std::string_view(route) == "build-then-install";
            item.firmware_warning = true_value(body, "firmwareWarning", title, following);
            item.cover = true_value(body, "cover", title, following);
            const std::size_t size_at = value_after(body, "sizeText", title);
            if (size_at == npos || size_at >= following || !string_value(body, "sizeText", item.size, sizeof(item.size), title))
                item.size[0] = '\0';
            (void)string_between(body, "trophies", title, following, item.trophies, sizeof(item.trophies));
            (void)string_between(body, "saveCopy", title, following, item.save_copy, sizeof(item.save_copy));
            char state[12];
            const std::string_view word = string_between(body, "state", title, following, state, sizeof(state)) ? std::string_view(state) : std::string_view();
            item.update = word == "update";
            item.on_console = word == "installed";
            if (item.update || item.on_console)
                (void)string_between(body, "installed", title, following, item.installed, sizeof(item.installed));
            (void)string_between(body, "version", title, following, item.version, sizeof(item.version));
            item.tight = true_value(body, "tight", title, following);
            // "plan": false marks a game that is only shown. A PS4 game is never planned from the TV.
            const std::size_t plan_at = value_after(body, "plan", title);
            item.view_only = !is_ps5_title(item.title_id) || (plan_at != npos && plan_at < following && !true_value(body, "plan", title, following));
            item.packaged = true_value(body, "packaged", title, following);
            item.can_make = item.view_only && is_ps5_title(item.title_id) && true_value(body, "make", title, following);
            ++library.count;
        }
        else
            item = LibraryItem{};
        cursor = title;
    }
    const std::size_t next = value_after(body, "next");
    library.next = next == npos || slice(body, next, 4) == "null" ? -1 : read_int(body, next);
    // After the list, so a game's own fields are never taken for it.
    if (next == npos || !string_value(body, "free", library.free, sizeof(library.free), next))
        library.free[0] = '\0';
    return library;
}

bool parse_plan(std::string_view body, Plan &out, std::string_view expected_title)
{
    out = Plan{};
    char route[24];
    bool read = string_value(body, "planId", out.plan_id, sizeof(out.plan_id))
                && string_value(body, "planToken", out.plan_token, sizeof(out.plan_token))
                && string_value(body, "confirmCode", out.confirm_code, sizeof(out.confirm_code))
                && string_value(body, "titleId", out.title_id, sizeof(out.title_id)) && string_value(body, "route", route, sizeof(route))
                && clean_token(out.plan_id, 32) && clean_token(out.plan_token, 64) && is_ps5_title(out.title_id)
                && (expected_title.empty() || expected_title == out.title_id);
    for (const char *digit = out.confirm_code; read && *digit != '\0'; ++digit)
        read = *digit >= '0' && *digit <= '9';
    if (!read)
    {
        out = Plan{};
        return false;
    }
    out.build = std::string_view(route) == "build-then-install";
    out.firmware_warning = true_value(body, "firmwareWarning");
    char state[12];
    out.update = string_value(body, "state", state, sizeof(state)) && std::string_view(state) == "update";
    return true;
}

Apps parse_apps(std::string_view body)
{
    Apps apps;
    std::size_t cursor = value_after(body, "items");
    while (cursor != npos && apps.count < max_titles)
    {
        const std::size_t id = value_after(body, "appId", cursor);
        if (id == npos)
            break;
        const std::size_t following = value_after(body, "appId", id);
        // A key only counts when it belongs to this item, never to the next one.
        const auto own = [&](std::string_view key, char *out, std::size_t capacity) {
            const std::size_t at = value_after(body, key, id);
            out[0] = '\0';
            return at != npos && at < following && string_value(body, key, out, capacity, id);
        };
        AppItem &item = apps.items[apps.count];
        char action[12];
        if (string_value(body, "appId", item.app_id, sizeof(item.app_id), cursor) && clean_token(item.app_id, sizeof(item.app_id) - 1)
            && own("name", item.name, sizeof(item.name)))
        {
            (void)own("latest", item.latest, sizeof(item.latest));
            (void)own("systems", item.systems, sizeof(item.systems));
            const std::size_t icon_at = value_after(body, "icon", id);
            item.icon = icon_at != npos && icon_at < following && slice(body, icon_at, 4) == "true";
            const std::string_view wanted = own("action", action, sizeof(action)) ? std::string_view(action) : std::string_view();
            item.action = wanted == "install"   ? AppAction::install
                          : wanted == "update"  ? AppAction::update
                          : wanted == "current" ? AppAction::current
                          : wanted == "in-app"  ? AppAction::in_app
                                                : AppAction::none;
            ++apps.count;
        }
        else
            item = AppItem{};
        cursor = id;
    }
    return apps;
}

Payloads parse_payloads(std::string_view body)
{
    Payloads payloads;
    // Reads the string of key that lies between at and until; empty when it is not there.
    const auto own = [&](std::string_view key, std::size_t at, std::size_t until, char *out, std::size_t capacity) {
        const std::size_t found = value_after(body, key, at);
        out[0] = '\0';
        return found != npos && found < until && string_value(body, key, out, capacity, at);
    };
    const std::size_t list_at = value_after(body, "autoload");
    for (std::size_t cursor = value_after(body, "items"); cursor != npos && payloads.count < max_titles;)
    {
        const std::size_t file = value_after(body, "file", cursor);
        if (file == npos || (list_at != npos && file > list_at))
            break;
        std::size_t following = value_after(body, "file", file);
        if (following == npos || (list_at != npos && following > list_at))
            following = list_at;
        PayloadItem &item = payloads.items[payloads.count];
        char word[12];
        if (string_value(body, "file", item.file, sizeof(item.file), cursor))
        {
            (void)own("version", file, following, item.version, sizeof(item.version));
            (void)own("latest", file, following, item.latest, sizeof(item.latest));
            item.update = own("state", file, following, word, sizeof(word)) && std::string_view(word) == "update";
            const bool known = own("startup", file, following, word, sizeof(word));
            item.startup = !known ? Startup::unknown : std::string_view(word) == "yes" ? Startup::yes : std::string_view(word) == "no" ? Startup::no : Startup::unknown;
            ++payloads.count;
        }
        else
            item = PayloadItem{};
        cursor = file;
    }
    if (list_at == npos)
        return payloads;
    char listed[12];
    if (string_value(body, "listed", listed, sizeof(listed), list_at))
        payloads.list = std::string_view(listed) == "read" ? StartupList::read : std::string_view(listed) == "none" ? StartupList::none : StartupList::unknown;
    for (std::size_t cursor = value_after(body, "steps", list_at); cursor != npos && payloads.step_count < max_titles;)
    {
        const std::size_t step = value_after(body, "step", cursor);
        if (step == npos)
            break;
        const std::size_t following = value_after(body, "step", step);
        StartupStep &entry = payloads.steps[payloads.step_count];
        char kind[12];
        if (string_value(body, "step", entry.label, sizeof(entry.label), cursor))
        {
            entry.payload = own("kind", step, following, kind, sizeof(kind)) && std::string_view(kind) == "payload";
            ++payloads.step_count;
        }
        else
            entry = StartupStep{};
        cursor = step;
    }
    return payloads;
}

Roms parse_roms(std::string_view body)
{
    Roms roms;
    roms.available = true_value(body, "available");
    // Each kind of item has its own keys (sid, eid, gname), so one list never reads another's.
    for (std::size_t cursor = 0; roms.system_count < max_rom_systems;)
    {
        const std::size_t at = value_after(body, "sid", cursor);
        if (at == npos)
            break;
        const std::size_t next = value_after(body, "sid", at);
        RomSystem &item = roms.systems[roms.system_count];
        if (string_value(body, "sid", item.id, sizeof(item.id), cursor) && clean_token(item.id, sizeof(item.id) - 1))
        {
            (void)string_between(body, "slabel", at, next, item.label, sizeof(item.label));
            item.count = int_between(body, "scount", at, next);
            ++roms.system_count;
        }
        else
            item = RomSystem{};
        cursor = at;
    }
    for (std::size_t cursor = 0; roms.emulator_count < max_rom_emulators;)
    {
        const std::size_t at = value_after(body, "eid", cursor);
        if (at == npos)
            break;
        const std::size_t next = value_after(body, "eid", at);
        RomEmulator &item = roms.emulators[roms.emulator_count];
        if (string_value(body, "eid", item.id, sizeof(item.id), cursor) && clean_token(item.id, sizeof(item.id) - 1))
        {
            (void)string_between(body, "ename", at, next, item.name, sizeof(item.name));
            item.installed = true_value(body, "einstalled", at, next);
            ++roms.emulator_count;
        }
        else
            item = RomEmulator{};
        cursor = at;
    }
    for (std::size_t cursor = 0; roms.game_count < max_rom_games;)
    {
        const std::size_t at = value_after(body, "gname", cursor);
        if (at == npos)
            break;
        const std::size_t next = value_after(body, "gname", at);
        RomGame &item = roms.games[roms.game_count];
        if (string_value(body, "gname", item.name, sizeof(item.name), cursor)
            && string_between(body, "gkey", at, next, item.key, sizeof(item.key)) && clean_token(item.key, 16))
        {
            (void)string_between(body, "gsize", at, next, item.size, sizeof(item.size));
            item.here = true_value(body, "ghere", at, next);
            ++roms.game_count;
        }
        else
            item = RomGame{};
        cursor = at;
    }
    if (string_value(body, "chosen", roms.chosen, sizeof(roms.chosen)) && !clean_token(roms.chosen, sizeof(roms.chosen) - 1))
        roms.chosen[0] = '\0';
    (void)string_value(body, "chosenLabel", roms.label, sizeof(roms.label));
    if (string_value(body, "emulator", roms.emulator, sizeof(roms.emulator)) && !clean_token(roms.emulator, sizeof(roms.emulator) - 1))
        roms.emulator[0] = '\0';
    roms.total = read_int(body, value_after(body, "total"));
    roms.offset = read_int(body, value_after(body, "offset"));
    return roms;
}

std::size_t roms_path(char *out, std::size_t capacity, std::string_view system, std::string_view emulator, int offset)
{
    std::size_t length = 0;
    if (capacity == 0)
        return 0;
    out[0] = '\0';
    if (system.empty())
        return append(out, capacity, length, "/api/companion/v1/roms") ? length : 0;
    if (!clean_token(system, 15) || (!emulator.empty() && !clean_token(emulator, 23)))
        return 0;
    bool fits = append(out, capacity, length, "/api/companion/v1/roms?system=") && append(out, capacity, length, system);
    if (fits && !emulator.empty())
        fits = append(out, capacity, length, "&emulator=") && append(out, capacity, length, emulator);
    fits = fits && append(out, capacity, length, "&offset=") && append_number(out, capacity, length, offset < 0 ? 0u : static_cast<unsigned>(offset));
    return fits ? length : 0;
}

std::size_t rom_target(char *out, std::size_t capacity, std::string_view system, std::string_view emulator, std::string_view key)
{
    std::size_t length = 0;
    if (capacity == 0)
        return 0;
    out[0] = '\0';
    if (!clean_token(system, 15) || !clean_token(emulator, 23) || !clean_token(key, 16))
        return 0;
    const bool fits = append(out, capacity, length, system) && append(out, capacity, length, ".") && append(out, capacity, length, emulator)
                      && append(out, capacity, length, ".") && append(out, capacity, length, key);
    if (!fits)
        out[0] = '\0';
    return fits ? length : 0;
}

Updates parse_updates(std::string_view body)
{
    Updates updates;
    updates.running = true_value(body, "running");
    updates.reviewed = true_value(body, "reviewed");
    char autostart[4] = {};
    updates.autostart = string_value(body, "autostart", autostart, sizeof(autostart)) && std::string_view(autostart) == "yes";
    (void)string_value(body, "note", updates.note, sizeof(updates.note));
    for (std::size_t cursor = 0; updates.count < max_updates;)
    {
        const std::size_t at = value_after(body, "uid", cursor);
        if (at == npos)
            break;
        const std::size_t next = value_after(body, "uid", at);
        UpdateRow &item = updates.rows[updates.count];
        // A title ID is four letters and five digits; anything else is passed over.
        if (string_value(body, "uid", item.id, sizeof(item.id), cursor) && clean_token(item.id, 9) && std::string_view(item.id).size() == 9)
        {
            (void)string_between(body, "uname", at, next, item.name, sizeof(item.name));
            (void)string_between(body, "ufrom", at, next, item.from, sizeof(item.from));
            (void)string_between(body, "uto", at, next, item.to, sizeof(item.to));
            (void)string_between(body, "usize", at, next, item.size, sizeof(item.size));
            (void)string_between(body, "ustate", at, next, item.state, sizeof(item.state));
            const int percent = int_between(body, "upercent", at, next);
            item.percent = percent < 0 ? 0 : percent > 100 ? 100 : percent;
            item.can = true_value(body, "ucan", at, next);
            ++updates.count;
        }
        else
            item = UpdateRow{};
        cursor = at;
    }
    return updates;
}

Activity parse_activity(std::string_view body)
{
    Activity activity;
    const std::size_t list = value_after(body, "items");
    const std::size_t head_end = list == npos ? body.size() : list;
    activity.offset = int_between(body, "offset", 0, head_end);
    const std::size_t next = value_after(body, "next");
    if (next < head_end && slice(body, next, 4) != "null")
        activity.next = read_int(body, next);
    activity.running = int_between(body, "running", 0, head_end);
    activity.failed = int_between(body, "failed", 0, head_end);
    activity.done = int_between(body, "done", 0, head_end);
    (void)string_between(body, "since", 0, head_end, activity.since, sizeof(activity.since));
    if (!string_between(body, "claude", 0, head_end, activity.claude, sizeof(activity.claude))
        || (std::string_view(activity.claude) != "view" && std::string_view(activity.claude) != "control"))
        activity.claude[0] = '\0';
    for (std::size_t cursor = list; cursor != npos && activity.count < max_titles;)
    {
        const std::size_t work = value_after(body, "work", cursor);
        if (work == npos)
            break;
        const std::size_t following = value_after(body, "work", work);
        WorkItem &item = activity.items[activity.count];
        char kind[12];
        if (string_value(body, "work", item.label, sizeof(item.label), cursor))
        {
            const std::string_view word = string_between(body, "kind", work, following, kind, sizeof(kind)) ? std::string_view(kind) : std::string_view();
            item.kind = word == "running" ? WorkKind::running : word == "failed" ? WorkKind::failed : word == "done" ? WorkKind::done : WorkKind::waiting;
            item.percent = int_between(body, "percent", work, following);
            if (item.percent > 100)
                item.percent = 100;
            (void)string_between(body, "when", work, following, item.when, sizeof(item.when));
            (void)string_between(body, "note", work, following, item.note, sizeof(item.note));
            (void)string_between(body, "id", work, following, item.id, sizeof(item.id));
            item.again = item.id[0] != '\0' && item.kind == WorkKind::failed && true_value(body, "again", work, following);
            if (!string_between(body, "art", work, following, item.art, sizeof(item.art)) || !is_game_id(item.art))
                item.art[0] = '\0';
            ++activity.count;
        }
        else
            item = WorkItem{};
        cursor = work;
    }
    return activity;
}

bool is_mark(std::string_view value) noexcept
{
    if (value.empty() || value.size() > 15)
        return false;
    for (const char c : value)
        if (c < '0' || c > '9')
            return false;
    return true;
}

bool parse_mark(std::string_view body, char *out, std::size_t capacity)
{
    if (capacity == 0)
        return false;
    // The mark follows the list, so a work label is never taken for it.
    const std::size_t list = value_after(body, "items");
    if (!string_value(body, "mark", out, capacity, list == npos ? 0 : list) || !is_mark(out))
    {
        out[0] = '\0';
        return false;
    }
    return true;
}

Trophies parse_trophies(std::string_view body)
{
    Trophies trophies;
    for (std::size_t cursor = value_after(body, "items"); cursor != npos && trophies.count < max_titles;)
    {
        const std::size_t game = value_after(body, "game", cursor);
        if (game == npos)
            break;
        const std::size_t following = value_after(body, "game", game);
        TrophyItem &item = trophies.items[trophies.count];
        if (string_value(body, "game", item.name, sizeof(item.name), cursor))
        {
            item.earned = int_between(body, "earned", game, following);
            item.total = int_between(body, "total", game, following);
            if (item.earned > item.total)
                item.earned = item.total;
            const std::size_t platinum = value_after(body, "platinum", game);
            item.platinum = platinum != npos && platinum < following && slice(body, platinum, 4) == "true";
            if (!string_between(body, "art", game, following, item.art, sizeof(item.art)) || !is_game_id(item.art))
                item.art[0] = '\0';
            if (!string_between(body, "titleId", game, following, item.title_id, sizeof(item.title_id)) || !is_game_id(item.title_id))
                item.title_id[0] = '\0';
            ++trophies.count;
        }
        else
            item = TrophyItem{};
        cursor = game;
    }
    const std::size_t next = value_after(body, "next");
    trophies.next = next == npos || slice(body, next, 4) == "null" ? -1 : read_int(body, next);
    return trophies;
}

TrophyGame parse_trophy_game(std::string_view body)
{
    TrophyGame game;
    const std::size_t list = value_after(body, "items");
    const std::size_t head_end = list == npos ? body.size() : list;
    (void)string_between(body, "game", 0, head_end, game.game, sizeof(game.game));
    if (!string_between(body, "art", 0, head_end, game.art, sizeof(game.art)) || !is_game_id(game.art))
        game.art[0] = '\0';
    game.earned = int_between(body, "earned", 0, head_end);
    game.total = int_between(body, "total", 0, head_end);
    game.missing = int_between(body, "missing", 0, head_end);
    if (game.earned > game.total)
        game.earned = game.total;
    game.from_console = true_value(body, "fromConsole", 0, head_end);
    game.cover = game.art[0] != '\0' && true_value(body, "cover", 0, head_end);
    const char *const grade_keys[4][2] = {{"bronzeEarned", "bronzeTotal"}, {"silverEarned", "silverTotal"}, {"goldEarned", "goldTotal"}, {"platinumEarned", "platinumTotal"}};
    for (std::size_t grade = 0; grade < 4; ++grade)
    {
        game.grade_total[grade] = int_between(body, grade_keys[grade][1], 0, head_end);
        game.grade_earned[grade] = int_between(body, grade_keys[grade][0], 0, head_end);
        if (game.grade_earned[grade] > game.grade_total[grade])
            game.grade_earned[grade] = game.grade_total[grade];
    }
    for (std::size_t cursor = list; cursor != npos && game.count < max_titles;)
    {
        const std::size_t entry = value_after(body, "trophy", cursor);
        if (entry == npos)
            break;
        const std::size_t following = value_after(body, "trophy", entry);
        TrophyEntry &item = game.items[game.count];
        if (string_value(body, "trophy", item.name, sizeof(item.name), cursor))
        {
            (void)string_between(body, "about", entry, following, item.about, sizeof(item.about));
            (void)string_between(body, "when", entry, following, item.when, sizeof(item.when));
            char word[12] = {};
            (void)string_between(body, "grade", entry, following, word, sizeof(word));
            const std::string_view grade(word);
            item.grade = grade == "platinum" ? TrophyGrade::platinum : grade == "gold" ? TrophyGrade::gold : grade == "silver" ? TrophyGrade::silver : TrophyGrade::bronze;
            char state[12] = {};
            (void)string_between(body, "state", entry, following, state, sizeof(state));
            const std::string_view seen(state);
            item.state = seen == "earned" ? TrophyState::earned : seen == "missing" ? TrophyState::missing : TrophyState::unknown;
            const std::size_t number = value_after(body, "id", entry);
            item.id = number != npos && number < following ? read_int(body, number) : -1;
            item.icon = item.id >= 0 && true_value(body, "icon", entry, following);
            item.can = item.id >= 0 && item.state == TrophyState::missing && item.grade != TrophyGrade::platinum && true_value(body, "can", entry, following);
            ++game.count;
        }
        else
            item = TrophyEntry{};
        cursor = entry;
    }
    const std::size_t next = value_after(body, "next");
    game.next = next == npos || slice(body, next, 4) == "null" ? -1 : read_int(body, next);
    return game;
}

Saves parse_saves(std::string_view body)
{
    Saves saves;
    const std::size_t list = value_after(body, "items");
    const std::size_t head_end = list == npos ? body.size() : list;
    saves.offset = int_between(body, "offset", 0, head_end);
    const std::size_t next = value_after(body, "next");
    if (next < head_end && slice(body, next, 4) != "null")
        saves.next = read_int(body, next);
    saves.games = int_between(body, "games", 0, head_end);
    (void)string_between(body, "lastCopy", 0, head_end, saves.last, sizeof(saves.last));
    for (std::size_t cursor = list; cursor != npos && saves.count < max_titles;)
    {
        const std::size_t save = value_after(body, "save", cursor);
        if (save == npos)
            break;
        const std::size_t following = value_after(body, "save", save);
        SaveItem &item = saves.items[saves.count];
        char state[12];
        if (string_value(body, "save", item.name, sizeof(item.name), cursor))
        {
            (void)string_between(body, "when", save, following, item.when, sizeof(item.when));
            const std::string_view word = string_between(body, "state", save, following, state, sizeof(state)) ? std::string_view(state) : std::string_view();
            item.state = word == "checked" ? SaveState::checked : word == "kept" ? SaveState::kept : word == "none" ? SaveState::none : SaveState::unknown;
            if (!string_between(body, "art", save, following, item.art, sizeof(item.art)) || !is_game_id(item.art))
                item.art[0] = '\0';
            if (!string_between(body, "titleId", save, following, item.title_id, sizeof(item.title_id)) || !is_game_id(item.title_id))
                item.title_id[0] = '\0';
            ++saves.count;
        }
        else
            item = SaveItem{};
        cursor = save;
    }
    return saves;
}

ConsoleInfo parse_console(std::string_view body)
{
    ConsoleInfo info;
    const std::size_t list = value_after(body, "drives");
    const std::size_t head_end = list == npos ? body.size() : list;
    char state[12];
    const std::string_view word = string_between(body, "state", 0, head_end, state, sizeof(state)) ? std::string_view(state) : std::string_view();
    info.state = word == "ready" ? ConsoleState::ready : word == "partly" ? ConsoleState::partly : word == "offline" ? ConsoleState::offline : ConsoleState::unknown;
    (void)string_between(body, "firmware", 0, head_end, info.firmware, sizeof(info.firmware));
    (void)string_between(body, "jailbreak", 0, head_end, info.jailbreak, sizeof(info.jailbreak));
    (void)string_between(body, "helpers", 0, head_end, info.helpers, sizeof(info.helpers));
    (void)string_between(body, "missing", 0, head_end, info.missing, sizeof(info.missing));
    (void)string_between(body, "checked", 0, head_end, info.checked, sizeof(info.checked));
    for (std::size_t cursor = list; cursor != npos && info.drive_count < 8;)
    {
        const std::size_t drive = value_after(body, "drive", cursor);
        if (drive == npos)
            break;
        const std::size_t following = value_after(body, "drive", drive);
        Drive &entry = info.drives[info.drive_count];
        if (string_value(body, "drive", entry.name, sizeof(entry.name), cursor))
        {
            (void)string_between(body, "space", drive, following, entry.space, sizeof(entry.space));
            entry.percent = int_between(body, "percent", drive, following);
            if (entry.percent > 100)
                entry.percent = 100;
            const std::size_t conn = value_after(body, "connected", drive);
            entry.connected = !(conn != npos && (following == npos || conn < following) && slice(body, conn, 5) == "false");
            ++info.drive_count;
        }
        else
            entry = Drive{};
        cursor = drive;
    }
    return info;
}

bool parse_app_plan(std::string_view body, Plan &out)
{
    out = Plan{};
    char action[12];
    char app_id[41];
    bool read = string_value(body, "planId", out.plan_id, sizeof(out.plan_id))
                && string_value(body, "planToken", out.plan_token, sizeof(out.plan_token))
                && string_value(body, "confirmCode", out.confirm_code, sizeof(out.confirm_code))
                && string_value(body, "appId", app_id, sizeof(app_id)) && string_value(body, "name", out.app_name, sizeof(out.app_name))
                && string_value(body, "action", action, sizeof(action)) && clean_token(out.plan_id, 32) && clean_token(out.plan_token, 64)
                && (std::string_view(action) == "install" || std::string_view(action) == "update");
    for (const char *digit = out.confirm_code; read && *digit != '\0'; ++digit)
        read = *digit >= '0' && *digit <= '9';
    if (!read)
    {
        out = Plan{};
        return false;
    }
    (void)string_value(body, "releaseTag", out.release, sizeof(out.release));
    out.app = true;
    out.update = std::string_view(action) == "update";
    return true;
}

bool parse_action_plan(std::string_view body, Plan &out)
{
    out = Plan{};
    bool read = string_value(body, "planId", out.plan_id, sizeof(out.plan_id))
                && string_value(body, "planToken", out.plan_token, sizeof(out.plan_token))
                && string_value(body, "confirmCode", out.confirm_code, sizeof(out.confirm_code))
                && string_value(body, "headline", out.headline, sizeof(out.headline)) && out.headline[0] != '\0'
                && clean_token(out.plan_id, 32) && clean_token(out.plan_token, 64);
    for (const char *digit = out.confirm_code; read && *digit != '\0'; ++digit)
        read = *digit >= '0' && *digit <= '9';
    if (!read)
    {
        out = Plan{};
        return false;
    }
    (void)string_value(body, "detail", out.detail, sizeof(out.detail));
    (void)string_value(body, "warning", out.warning, sizeof(out.warning));
    out.action = true;
    return true;
}

std::size_t action_plan_body(char *out, std::size_t capacity, std::string_view action, std::string_view target)
{
    const auto plain = [](std::string_view value, std::size_t most) {
        if (value.size() > most)
            return false;
        for (const char c : value)
            if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-'))
                return false;
        return true;
    };
    std::size_t length = 0;
    const bool fits = !action.empty() && plain(action, 19) && plain(target, 128) && append(out, capacity, length, "{\"action\":\"") && append(out, capacity, length, action)
                      && append(out, capacity, length, "\",\"target\":\"") && append(out, capacity, length, target) && append(out, capacity, length, "\"}");
    return fits ? length : 0;
}

std::size_t app_plan_body(char *out, std::size_t capacity, std::string_view app_id)
{
    std::size_t length = 0;
    const bool fits = clean_token(app_id, 40) && body_with(out, capacity, length, "appId", app_id, true) && append(out, capacity, length, "}");
    return fits ? length : 0;
}

std::size_t plan_body(char *out, std::size_t capacity, std::string_view title_id)
{
    std::size_t length = 0;
    const bool fits = is_ps5_title(title_id) && body_with(out, capacity, length, "titleId", title_id, true) && append(out, capacity, length, "}");
    return fits ? length : 0;
}

std::size_t confirm_body(char *out, std::size_t capacity, const Plan &plan)
{
    std::size_t length = 0;
    const bool fits = clean_token(plan.plan_id, 32) && clean_token(plan.plan_token, 64) && clean_token(plan.confirm_code, 4)
                      && body_with(out, capacity, length, "planId", plan.plan_id, true)
                      && body_with(out, capacity, length, "planToken", plan.plan_token, false)
                      && body_with(out, capacity, length, "confirmCode", plan.confirm_code, false) && append(out, capacity, length, "}");
    return fits ? length : 0;
}

Outcome parse_outcome(std::string_view response)
{
    Outcome outcome;
    const std::string_view body = http_body(response);
    if (http_code(response) == 200 && true_value(body, "accepted"))
    {
        char kind[16];
        outcome.accepted = true;
        const bool known = string_value(body, "kind", kind, sizeof(kind));
        outcome.build = known && std::string_view(kind) == "build";
        outcome.install = known && std::string_view(kind) == "install";
        outcome.app = known && std::string_view(kind) == "app";
        outcome.done = known && std::string_view(kind) == "done";
        (void)string_value(body, "message", outcome.message, sizeof(outcome.message));
        return outcome;
    }
    // Chimera's own reason, in the language of the screens.
    (void)string_value(body, "error", outcome.message, sizeof(outcome.message));
    if (!string_value(body, "code", outcome.code, sizeof(outcome.code)))
    {
        std::size_t length = 0;
        (void)append(outcome.code, sizeof(outcome.code), length, response.empty() ? "NO_ANSWER" : "UNEXPECTED_ANSWER");
    }
    return outcome;
}

static bool matching_body_length(std::string_view headers, std::size_t body_size)
{
    constexpr std::string_view key = "content-length:";
    bool found = false;
    for (auto line = headers.find("\r\n"); line != npos;)
    {
        headers = slice(headers, line + 2);
        line = headers.find("\r\n");
        const auto field = slice(headers, 0, line);
        if (field.size() < key.size())
            continue;
        std::size_t index = 0;
        for (; index < key.size(); ++index)
        {
            const char ch = field[index];
            if ((ch >= 'A' && ch <= 'Z' ? ch + ('a' - 'A') : ch) != key[index])
                break;
        }
        if (index != key.size())
            continue;
        if (found)
            return false;
        found = true;
        const auto start = field.find_first_not_of(" \t", index);
        const auto end = field.find_last_not_of(" \t");
        if (start == npos)
            return false;
        std::size_t length = 0;
        for (index = start; index <= end; ++index)
        {
            const char digit = field[index];
            if (digit < '0' || digit > '9' || length > body_size / 10)
                return false;
            length = length * 10 + static_cast<unsigned>(digit - '0');
        }
        if (length != body_size)
            return false;
    }
    return true;
}

Outcome parse_confirmation(std::string_view response)
{
    const std::string_view body = http_body(response);
    const auto first = body.find_first_not_of(" \t\r\n");
    const auto last = body.find_last_not_of(" \t\r\n");
    Outcome outcome;
    if (first != npos && body[first] == '{' && body[last] == '}'
        && matching_body_length(slice(response, 0, response.find("\r\n\r\n")), body.size()))
    {
        outcome = parse_outcome(response);
        if (outcome.accepted || (http_code(response) == 409 && std::string_view(outcome.code) == "COMPANION_PLAN_INVALID"))
            return outcome;
    }
    outcome.unknown = true;
    return outcome;
}

bool unpack_picture(std::string_view data, int width, int height, std::uint8_t *out) noexcept
{
    if (out == nullptr || width <= 0 || height <= 0)
        return false;
    const std::size_t count = static_cast<std::size_t>(width) * static_cast<std::size_t>(height);
    if (data.size() == count * 3)
    {
        std::memcpy(out, data.data(), count * 3);
        return true;
    }
    const auto *bytes = reinterpret_cast<const unsigned char *>(data.data());
    const std::size_t size = data.size();
    const auto word = [bytes](std::size_t at) {
        return (static_cast<std::uint32_t>(bytes[at]) << 24) | (static_cast<std::uint32_t>(bytes[at + 1]) << 16) | (static_cast<std::uint32_t>(bytes[at + 2]) << 8) | bytes[at + 3];
    };
    if (size < 14 + 8 || std::memcmp(bytes, "qoif", 4) != 0 || word(4) != static_cast<std::uint32_t>(width) || word(8) != static_cast<std::uint32_t>(height)
        || (bytes[12] != 3 && bytes[12] != 4))
        return false;
    unsigned char seen[64][4] = {};
    unsigned char r = 0, g = 0, b = 0, a = 255;
    const std::size_t end = size - 8; // the closing eight bytes are not pixels
    std::size_t at = 14;
    std::size_t written = 0;
    while (written < count)
    {
        if (at >= end)
            return false;
        const unsigned char op = bytes[at++];
        std::size_t run = 1;
        if (op == 0xfe || op == 0xff)
        {
            const std::size_t need = op == 0xfe ? 3 : 4;
            if (at + need > end)
                return false;
            r = bytes[at];
            g = bytes[at + 1];
            b = bytes[at + 2];
            if (op == 0xff)
                a = bytes[at + 3];
            at += need;
        }
        else if ((op & 0xc0) == 0x00)
        {
            r = seen[op][0];
            g = seen[op][1];
            b = seen[op][2];
            a = seen[op][3];
        }
        else if ((op & 0xc0) == 0x40)
        {
            r = static_cast<unsigned char>(r + ((op >> 4) & 3) - 2);
            g = static_cast<unsigned char>(g + ((op >> 2) & 3) - 2);
            b = static_cast<unsigned char>(b + (op & 3) - 2);
        }
        else if ((op & 0xc0) == 0x80)
        {
            if (at >= end)
                return false;
            const int dg = (op & 0x3f) - 32;
            const unsigned char next = bytes[at++];
            r = static_cast<unsigned char>(r + dg - 8 + ((next >> 4) & 0x0f));
            g = static_cast<unsigned char>(g + dg);
            b = static_cast<unsigned char>(b + dg - 8 + (next & 0x0f));
        }
        else
            run = static_cast<std::size_t>(op & 0x3f) + 1;
        if (run > count - written)
            return false;
        const unsigned slot = (r * 3u + g * 5u + b * 7u + a * 11u) % 64u;
        seen[slot][0] = r;
        seen[slot][1] = g;
        seen[slot][2] = b;
        seen[slot][3] = a;
        for (std::size_t step = 0; step < run; ++step, ++written)
        {
            out[written * 3] = r;
            out[written * 3 + 1] = g;
            out[written * 3 + 2] = b;
        }
    }
    // Exactly the picture and its end: nothing left over, nothing cut off.
    static constexpr unsigned char closing[8] = {0, 0, 0, 0, 0, 0, 0, 1};
    return at == end && std::memcmp(bytes + end, closing, 8) == 0;
}
} // namespace chimera
