/*
 * Chimera companion for PS5.
 * Copyright (C) 2026 Chimera contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Shows what Chimera is doing and, once paired, lets the owner add a game or install and update a
 * homebrew app from the TV: pick it in the list, read the plan, press Cross to confirm. Chimera
 * checks everything again and runs its own install with its own safety steps; this app never says
 * a game is installed, and it cannot remove, restore or change anything else (owner decisions
 * 2026-11-05 and 2026-11-06).
 *
 * This file is the PS5 side only: the controller, the network and the token file. What the screens
 * show is in screens.cpp and how the controller moves through them is in app_model.cpp, both
 * without PS5 calls. The Chimera address comes from the file Chimera places next to the app, or is set when building (CHIMERA_IP_A..D, CHIMERA_PORT),
 * never in source.
 */

#include "app_model.hpp"
#include "display.hpp"
#include "screens.hpp"

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <pthread.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <new>
#include <string_view>

#ifndef CHIMERA_PORT
#define CHIMERA_PORT 0
#endif
#ifndef CHIMERA_IP_A
#define CHIMERA_IP_A 0
#define CHIMERA_IP_B 0
#define CHIMERA_IP_C 0
#define CHIMERA_IP_D 0
#endif

extern "C"
{
    int sceKernelUsleep(unsigned microseconds);
    int sceKernelMkdir(const char *path, int mode);
    int sceKernelRename(const char *from, const char *to);
    int sceKernelUnlink(const char *path);
    // Controller calls in the order the boilerplate's recipe gives. Only the leading 32-bit button
    // mask of the pad state and the left stick are read; its position and the button bits follow the public OpenOrbis
    // headers (include/orbis/_types/pad.h), as do the two bytes of the left stick right after it. The
    // state buffer is far larger than the structure.
    int sceUserServiceInitialize(const void *parameters);
    int sceUserServiceGetInitialUser(std::int32_t *user);
    int scePadInit();
    int scePadOpen(std::int32_t user, std::int32_t type, std::int32_t index, const void *parameters);
    int scePadReadState(std::int32_t handle, void *state);
    // Starting a game that is on this PS5, as the public ps5-payload-dev/websrv launcher does it
    // (src/ps5/sys.c at 7a057514dd5dff5ae89ea93055d2766497375e36): a zeroed context with only the
    // user who is in front. Unlike that launcher, a running game is never closed first.
    int sceUserServiceGetForegroundUser(std::uint32_t *user);
    int sceSystemServiceLaunchApp(const char *title_id, char **argv, void *context);
}

namespace
{
using chimera::Job;
using chimera::Model;
using chimera::Screen;
using chimera::Section;
using ps5::demo::Canvas;

constexpr long long poll_ms = 3000;
constexpr long long plan_ms = 120000;
constexpr long connect_seconds = 3;
constexpr const char *token_dir = "/data/chimera-companion";
constexpr const char *token_file = "/data/chimera-companion/token";
constexpr const char *token_temp = "/data/chimera-companion/token.new";
constexpr const char *language_file = "/data/chimera-companion/language";
constexpr const char *mark_file = "/data/chimera-companion/last-visit";
constexpr const char *mark_temp = "/data/chimera-companion/last-visit.tmp";
constexpr const char *language_temp = "/data/chimera-companion/language.new";

char host[16] = {};
unsigned port = CHIMERA_PORT;
// Chimera writes this file when it places the app; it wins over an address that was built in.
constexpr const char *server_files[] = {"/app0/chimera-app.json", "/data/homebrew/PPSA19580/chimera-app.json"};
pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
std::atomic<Job> job{Job::status};
std::atomic<bool> busy{false};
// True while the answer decides the next screen (a plan, a confirmation, a pairing code): then the
// controller waits. While a list is being read it does not.
std::atomic<bool> deciding{false};
// Times on the clock that does not jump (milliseconds); 0 means not yet.
std::atomic<long long> updated_at{0};
std::atomic<long long> plan_until{0};
std::atomic<long long> pressed_at{0}; // the last button, so a quiet app asks Chimera less often
std::atomic<bool> dutch{false}; // the language of the screens, also sent with every request

// Written by the network thread and the controller under the lock, copied for drawing.
Model shared{};

std::int32_t pad = -1;
chimera::Hold hold{};
alignas(64) std::uint8_t pad_state[1024] = {};
char response[64 * 1024];
// Room for the covers of one list page and for one cover on its way in. Taken once at start; when
// the PS5 gives no memory the app simply shows its plain tiles.
std::uint8_t *covers = nullptr;
std::uint8_t *icons = nullptr;
char *cover_answer = nullptr;
// Small covers for list rows, named in shared.thumbs.
std::uint8_t *thumb_art = nullptr;
// The game open in Trophies: its cover, and the icons of the trophies on the page in view.
std::uint8_t *trophy_icons = nullptr;
std::uint8_t *trophy_cover = nullptr;
// Room to unpack one cover that is only needed small.
std::uint8_t *picture_scratch = nullptr;
bool trophy_icon_tried[chimera::max_titles] = {};
bool trophy_cover_tried = false;
// Covers the Games list has shown before, by game, so a page that returns needs no new download.
// Only the network thread uses the table.
constexpr std::size_t cache_slots = 40;
std::uint8_t *cover_cache = nullptr;
chimera::Slots cached{};
// Trophy icons seen before, by game and trophy number, so a game opened again needs no new download.
chimera::Slots icon_cached{};
std::uint8_t *icon_cache = nullptr;
constexpr std::size_t cover_answer_size = chimera::cover_bytes + 2048;

void copy(char *out, std::size_t capacity, std::string_view value)
{
    std::size_t length = 0;
    for (; length + 1 < capacity && length < value.size(); ++length)
        out[length] = value[length];
    out[length] = '\0';
}

long long now_ms() noexcept
{
    timespec now{};
    (void)clock_gettime(CLOCK_MONOTONIC, &now);
    return static_cast<long long>(now.tv_sec) * 1000 + now.tv_nsec / 1000000 + 1; // never 0
}

// ---- token store: one file, written to a temporary name and renamed ----
void load_server()
{
    std::snprintf(host, sizeof(host), "%d.%d.%d.%d", CHIMERA_IP_A, CHIMERA_IP_B, CHIMERA_IP_C, CHIMERA_IP_D);
    for (const char *path : server_files)
    {
        const int file = open(path, O_RDONLY);
        if (file < 0)
            continue;
        char buffer[256] = {};
        const ssize_t read_bytes = read(file, buffer, sizeof(buffer) - 1);
        close(file);
        if (read_bytes <= 0)
            continue;
        const chimera::ServerAddress address = chimera::parse_server_file(std::string_view(buffer, static_cast<std::size_t>(read_bytes)));
        if (!address.valid)
            continue;
        copy(host, sizeof(host), address.host);
        port = address.port;
        return;
    }
}

void load_token()
{
    const int file = open(token_file, O_RDONLY);
    if (file < 0)
        return;
    char buffer[chimera::token_size] = {};
    const ssize_t read_bytes = read(file, buffer, sizeof(buffer) - 1);
    close(file);
    if (read_bytes <= 0)
        return;
    std::size_t length = static_cast<std::size_t>(read_bytes);
    while (length > 0 && (buffer[length - 1] == '\n' || buffer[length - 1] == '\r'))
        --length;
    char request[256];
    // A token that would not make a valid header is ignored, so the app simply pairs again.
    if (chimera::api_request(request, sizeof(request), "GET", "/", "h", 1, std::string_view(buffer, length), "") == 0)
        return;
    copy(shared.token, sizeof(shared.token), std::string_view(buffer, length));
    shared.paired = true;
}

bool save_token(std::string_view token)
{
    (void)sceKernelMkdir(token_dir, 0700);
    const int file = open(token_temp, O_WRONLY | O_CREAT | O_TRUNC, 0600);
    if (file < 0)
        return false;
    const bool written = write(file, token.data(), token.size()) == static_cast<ssize_t>(token.size());
    close(file);
    return written && sceKernelRename(token_temp, token_file) == 0;
}

void forget_token()
{
    (void)sceKernelUnlink(token_file);
    shared.paired = false;
    shared.token[0] = '\0';
    // Offer pairing again, and say why: the app was paired before.
    shared.token_revoked = true;
    shared.pair_offered = false;
}

// ---- last visit: the mark Chimera gave, kept like the token. Only the network thread uses it. ----
char visit_mark[chimera::mark_size] = {};

void load_mark()
{
    const int file = open(mark_file, O_RDONLY);
    if (file < 0)
        return;
    char buffer[chimera::mark_size] = {};
    const ssize_t read_bytes = read(file, buffer, sizeof(buffer) - 1);
    close(file);
    if (read_bytes > 0 && chimera::is_mark(std::string_view(buffer, static_cast<std::size_t>(read_bytes))))
        copy(visit_mark, sizeof(visit_mark), std::string_view(buffer, static_cast<std::size_t>(read_bytes)));
}

void save_mark(std::string_view mark)
{
    (void)sceKernelMkdir(token_dir, 0700);
    const int file = open(mark_temp, O_WRONLY | O_CREAT | O_TRUNC, 0600);
    if (file < 0)
        return;
    const bool written = write(file, mark.data(), mark.size()) == static_cast<ssize_t>(mark.size());
    close(file);
    if (written)
        (void)sceKernelRename(mark_temp, mark_file);
}

// ---- language: one small file, written like the token ----
void load_language()
{
    const int file = open(language_file, O_RDONLY);
    if (file < 0)
        return;
    char code[3] = {};
    const ssize_t read_bytes = read(file, code, 2);
    close(file);
    dutch = read_bytes == 2 && code[0] == 'n' && code[1] == 'l';
    shared.dutch = dutch;
}

void save_language(bool to_dutch)
{
    (void)sceKernelMkdir(token_dir, 0700);
    const int file = open(language_temp, O_WRONLY | O_CREAT | O_TRUNC, 0600);
    if (file < 0)
        return;
    const bool written = write(file, to_dutch ? "nl" : "en", 2) == 2;
    close(file);
    if (written)
        (void)sceKernelRename(language_temp, language_file);
}

// ---- network ----
std::size_t exchange(std::string_view method, std::string_view route, std::string_view bearer, std::string_view body, long seconds = 5,
                     char *answer = response, std::size_t answer_size = sizeof(response))
{
    char request[2048];
    const std::size_t length = chimera::api_request(request, sizeof(request), method, route, host, port, bearer, body, dutch ? "nl" : "en");
    if (length == 0)
        return 0;
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0)
        return 0;
    timeval timeout{seconds, 0};
    (void)setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
    (void)setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(static_cast<std::uint16_t>(port));
    address.sin_addr.s_addr = inet_addr(host);
    std::size_t received_total = 0;
    // Connecting gets its own short limit, so a Chimera that is away never holds the app for long.
    const int flags = fcntl(sock, F_GETFL, 0);
    bool connected = false;
    bool limit_passed = false;
    if (flags >= 0 && fcntl(sock, F_SETFL, flags | O_NONBLOCK) == 0)
    {
        if (connect(sock, reinterpret_cast<sockaddr *>(&address), sizeof(address)) == 0)
            connected = true;
        else if (errno == EINPROGRESS)
        {
            fd_set writable;
            FD_ZERO(&writable);
            FD_SET(sock, &writable);
            timeval limit{connect_seconds, 0};
            int failure = 0;
            socklen_t size = sizeof(failure);
            const int ready = select(sock + 1, nullptr, &writable, nullptr, &limit);
            limit_passed = ready == 0;
            connected = ready == 1 && getsockopt(sock, SOL_SOCKET, SO_ERROR, &failure, &size) == 0 && failure == 0;
        }
        connected = connected && fcntl(sock, F_SETFL, flags) == 0;
    }
    if (!connected && !limit_passed)
    {
        // The limited connect could not be set up or ended oddly: try the plain one, which the
        // send and receive limits above still bound. Only a real wait that ran out is final.
        // A fresh socket, because the first one may still be busy with its own attempt.
        close(sock);
        sock = socket(AF_INET, SOCK_STREAM, 0);
        if (sock < 0)
            return 0;
        (void)setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
        (void)setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
        connected = connect(sock, reinterpret_cast<sockaddr *>(&address), sizeof(address)) == 0;
    }
    if (connected)
    {
        std::size_t sent = 0;
        while (sent < length)
        {
            const ssize_t written = send(sock, request + sent, length - sent, 0);
            if (written <= 0)
                break;
            sent += static_cast<std::size_t>(written);
        }
        while (sent == length && received_total < answer_size)
        {
            const ssize_t received = recv(sock, answer + received_total, answer_size - received_total, 0);
            if (received <= 0)
                break;
            received_total += static_cast<std::size_t>(received);
        }
    }
    close(sock);
    return received_total;
}

// Covers already asked for on this list page, so one that Chimera does not have is asked once.
bool cover_tried[chimera::max_titles] = {};
bool icon_tried[chimera::max_titles] = {};

bool fetch_one_icon();
bool fetch_one_thumb();
bool fetch_one_trophy_picture();

// Asks Chimera for one picture, packed when Chimera can, and unpacks it into out. Returns false for
// no picture or one that is not complete; out may then hold part of it and must not be shown.
bool fetch_picture(const char *route, const char *token, long seconds, int width, int height, std::uint8_t *out)
{
    char packed[128];
    std::snprintf(packed, sizeof(packed), "%s&packed=qoi", route);
    const std::size_t received = exchange("GET", packed, token, "", seconds, cover_answer, cover_answer_size);
    const std::string_view answer(cover_answer, received);
    return chimera::http_code(answer) == 200 && chimera::unpack_picture(chimera::http_body(answer), width, height, out);
}

// Fetches one missing cover of the current page; returns whether there was one to fetch. Runs on
// the network thread between requests and never changes what is on screen except the picture.
bool fetch_one_cover()
{
    if (covers == nullptr || cover_answer == nullptr)
        return false;
    pthread_mutex_lock(&lock);
    char token[chimera::token_size];
    copy(token, sizeof(token), shared.token);
    std::size_t index = 0;
    char title[10] = {};
    for (; index < shared.library.count; ++index)
    {
        if (shared.library.items[index].cover && !shared.cover_ready[index] && !cover_tried[index])
        {
            copy(title, sizeof(title), shared.library.items[index].title_id);
            break;
        }
    }
    const bool found = shared.paired && title[0] != '\0';
    pthread_mutex_unlock(&lock);
    if (!found)
        return fetch_one_icon();
    cover_tried[index] = true;
    char route[64];
    std::snprintf(route, sizeof(route), "/api/companion/v1/cover?titleId=%s", title);
    std::uint8_t *const pixels = covers + index * chimera::cover_bytes;
    if (!fetch_picture(route, token, 5, chimera::cover_width, chimera::cover_height, pixels))
        return true;
    if (cover_cache != nullptr)
    {
        const std::size_t slot = chimera::claim_slot(cached, title, cache_slots);
        std::memcpy(cover_cache + slot * chimera::cover_bytes, pixels, chimera::cover_bytes);
        cached.ready[slot] = true;
    }
    pthread_mutex_lock(&lock);
    // Only if the list still shows the same game in that place.
    if (index < shared.library.count && std::string_view(shared.library.items[index].title_id) == title)
        shared.cover_ready[index] = true;
    pthread_mutex_unlock(&lock);
    return true;
}

// The same for the icon of an app that is on this PS5. Chimera may have to read it from the PS5
// first, so this one is allowed more time.
bool fetch_one_icon()
{
    if (icons == nullptr || cover_answer == nullptr)
        return false;
    pthread_mutex_lock(&lock);
    char token[chimera::token_size];
    copy(token, sizeof(token), shared.token);
    std::size_t index = 0;
    char app_id[41] = {};
    for (; index < shared.apps.count; ++index)
    {
        if (shared.apps.items[index].icon && !shared.icon_ready[index] && !icon_tried[index])
        {
            copy(app_id, sizeof(app_id), shared.apps.items[index].app_id);
            break;
        }
    }
    const bool found = shared.paired && app_id[0] != '\0';
    pthread_mutex_unlock(&lock);
    if (!found)
        return fetch_one_thumb();
    icon_tried[index] = true;
    char route[96];
    std::snprintf(route, sizeof(route), "/api/companion/v1/app-icon?appId=%s", app_id);
    if (!fetch_picture(route, token, 15, chimera::icon_size, chimera::icon_size, icons + index * chimera::icon_bytes))
        return true;
    pthread_mutex_lock(&lock);
    if (index < shared.apps.count && std::string_view(shared.apps.items[index].app_id) == app_id)
        shared.icon_ready[index] = true;
    pthread_mutex_unlock(&lock);
    return true;
}

// The small cover for one row of the list in view (Trophies, Backups or Activity). A game that was
// asked for keeps its place in the table, so one without a cover is asked once.
bool fetch_one_thumb()
{
    if (thumb_art == nullptr || cover_answer == nullptr)
        return false;
    pthread_mutex_lock(&lock);
    char token[chimera::token_size];
    copy(token, sizeof(token), shared.token);
    char art[10] = {};
    std::size_t slot = 0;
    if (shared.paired && shared.screen == Screen::browse)
    {
        const auto want = [&art](const char *id) {
            if (art[0] == '\0' && id[0] != '\0' && chimera::find_slot(shared.thumbs, id, chimera::max_slots) < 0)
                copy(art, sizeof(art), id);
        };
        if (shared.section == Section::trophies)
            for (std::size_t index = 0; index < shared.trophies.count; ++index)
                want(shared.trophies.items[index].art);
        else if (shared.section == Section::backups)
            for (std::size_t index = 0; index < shared.saves.count; ++index)
                want(shared.saves.items[index].art);
        else if (shared.section == Section::activity)
            for (std::size_t index = 0; index < shared.activity.count; ++index)
                want(shared.activity.items[index].art);
        if (art[0] != '\0')
            slot = chimera::claim_slot(shared.thumbs, art, chimera::max_slots);
    }
    pthread_mutex_unlock(&lock);
    if (art[0] == '\0')
        return fetch_one_trophy_picture();
    const std::uint8_t *pixels = nullptr;
    const int kept = cover_cache != nullptr ? chimera::find_slot(cached, art, cache_slots) : -1;
    if (kept >= 0 && cached.ready[kept])
        pixels = cover_cache + static_cast<std::size_t>(kept) * chimera::cover_bytes;
    else
    {
        char route[64];
        std::snprintf(route, sizeof(route), "/api/companion/v1/cover?titleId=%s", art);
        if (picture_scratch == nullptr || !fetch_picture(route, token, 5, chimera::cover_width, chimera::cover_height, picture_scratch))
            return true;
        pixels = picture_scratch;
    }
    chimera::shrink_cover(pixels, thumb_art + slot * chimera::thumb_bytes);
    pthread_mutex_lock(&lock);
    if (std::string_view(shared.thumbs.id[slot]) == art)
        shared.thumbs.ready[slot] = true;
    pthread_mutex_unlock(&lock);
    return true;
}

// The cover and the trophy icons of the game open in Trophies, one picture per call. Each is asked
// once per page; an answer for a game the owner has left is dropped.
bool fetch_one_trophy_picture()
{
    if (trophy_icons == nullptr || trophy_cover == nullptr || cover_answer == nullptr)
        return false;
    pthread_mutex_lock(&lock);
    char token[chimera::token_size];
    copy(token, sizeof(token), shared.token);
    char game[10];
    copy(game, sizeof(game), shared.trophy_game_id);
    char art[10] = {};
    int index = -1;
    int number = -1;
    if (shared.paired && shared.screen == Screen::trophy_game && shared.trophy_game_loaded)
    {
        if (shared.trophy_game.cover && !shared.trophy_cover_ready && !trophy_cover_tried)
            copy(art, sizeof(art), shared.trophy_game.art);
        else
            for (std::size_t at = 0; at < shared.trophy_game.count; ++at)
                if (shared.trophy_game.items[at].icon && !shared.trophy_icon_ready[at] && !trophy_icon_tried[at])
                {
                    index = static_cast<int>(at);
                    number = shared.trophy_game.items[at].id;
                    break;
                }
    }
    pthread_mutex_unlock(&lock);
    if (art[0] != '\0')
    {
        trophy_cover_tried = true;
        const int kept = cover_cache != nullptr ? chimera::find_slot(cached, art, cache_slots) : -1;
        if (kept >= 0 && cached.ready[kept])
            std::memcpy(trophy_cover, cover_cache + static_cast<std::size_t>(kept) * chimera::cover_bytes, chimera::cover_bytes);
        else
        {
            char route[64];
            std::snprintf(route, sizeof(route), "/api/companion/v1/cover?titleId=%s", art);
            if (!fetch_picture(route, token, 5, chimera::cover_width, chimera::cover_height, trophy_cover))
                return true;
        }
        pthread_mutex_lock(&lock);
        if (std::strcmp(game, shared.trophy_game_id) == 0)
            shared.trophy_cover_ready = true;
        pthread_mutex_unlock(&lock);
        return true;
    }
    if (index < 0)
        return false;
    trophy_icon_tried[index] = true;
    std::uint8_t *const pixels = trophy_icons + static_cast<std::size_t>(index) * chimera::icon_bytes;
    char key[16];
    std::snprintf(key, sizeof(key), "%s:%d", game, number);
    const int kept = icon_cache != nullptr ? chimera::find_slot(icon_cached, key, chimera::max_slots) : -1;
    if (kept >= 0 && icon_cached.ready[kept])
        std::memcpy(pixels, icon_cache + static_cast<std::size_t>(kept) * chimera::icon_bytes, chimera::icon_bytes);
    else
    {
        char route[96];
        std::snprintf(route, sizeof(route), "/api/companion/v1/trophy-icon?titleId=%s&trophy=%d", game, number);
        if (!fetch_picture(route, token, 5, chimera::icon_size, chimera::icon_size, pixels))
            return true;
        if (icon_cache != nullptr)
        {
            const std::size_t slot = chimera::claim_slot(icon_cached, key, chimera::max_slots);
            std::memcpy(icon_cache + slot * chimera::icon_bytes, pixels, chimera::icon_bytes);
            icon_cached.ready[slot] = true;
        }
    }
    pthread_mutex_lock(&lock);
    if (std::strcmp(game, shared.trophy_game_id) == 0 && static_cast<std::size_t>(index) < shared.trophy_game.count && shared.trophy_game.items[index].id == number)
        shared.trophy_icon_ready[index] = true;
    pthread_mutex_unlock(&lock);
    return true;
}

chimera::Outcome read_confirmation_status(const char *token, const char *plan_id)
{
    const std::string_view id(plan_id);
    if (id.size() != 16 || id.find_first_not_of("0123456789abcdef") != std::string_view::npos)
        return chimera::parse_confirmation("");
    char route[96];
    std::snprintf(route, sizeof(route), "/api/companion/v1/plans/status?planId=%s", plan_id);
    const std::size_t received = exchange("GET", route, token, "");
    return chimera::parse_confirmation(std::string_view(response, received));
}

void run_job(Job current)
{
    pthread_mutex_lock(&lock);
    char token[chimera::token_size];
    copy(token, sizeof(token), shared.token);
    const chimera::Pairing pairing = shared.pairing;
    const chimera::Plan plan = shared.plan;
    char receipt_plan_id[sizeof(shared.receipt_plan_id)];
    copy(receipt_plan_id, sizeof(receipt_plan_id), shared.receipt_plan_id);
    const int offset = shared.offset;
    const unsigned library_revision = shared.library_revision;
    const bool updates_only = shared.updates_only;
    const std::size_t games_tab = shared.games_tab;
    const char games_letter = shared.games_letter;
    const int trophy_offset = shared.trophy_offset;
    const int activity_offset = shared.activity_offset;
    const int save_offset = shared.save_offset;
    const int trophy_game_offset = shared.trophy_game_offset;
    const bool trophy_missing_only = shared.trophy_missing_only;
    char trophy_game_id[10];
    copy(trophy_game_id, sizeof(trophy_game_id), shared.trophy_game_id);
    char rom_system[16];
    copy(rom_system, sizeof(rom_system), shared.rom_system);
    char rom_emulator[24];
    copy(rom_emulator, sizeof(rom_emulator), shared.rom_emulator);
    const int rom_offset = shared.rom_offset;
    char title[10];
    copy(title, sizeof(title), shared.library.count > shared.selected ? shared.library.items[shared.selected].title_id : "");
    char app_id[41];
    copy(app_id, sizeof(app_id), shared.apps.count > shared.app_selected ? shared.apps.items[shared.app_selected].app_id : "");
    char acted[49];
    copy(acted, sizeof(acted), chimera::plan_name(shared));
    char action[20];
    copy(action, sizeof(action), shared.action);
    char action_target[130];
    copy(action_target, sizeof(action_target), shared.action_target);
    pthread_mutex_unlock(&lock);

    char body[512];
    std::size_t received = 0;
    switch (current)
    {
    case Job::none:
        return;
    case Job::status:
    {
        received = exchange("GET", "/api/companion/v1/lan-status", "", "");
        const chimera::Status next = chimera::parse_response(std::string_view(response, received));
        pthread_mutex_lock(&lock);
        shared.status = next;
        pthread_mutex_unlock(&lock);
        updated_at = now_ms();
        return;
    }
    case Job::pair_start:
    {
        received = exchange("POST", "/api/companion/v1/pair/start", "", "{\"deviceName\":\"PS5\"}");
        chimera::Pairing next;
        const std::string_view answer(response, received);
        const bool ok = chimera::http_code(answer) == 200 && chimera::parse_pairing(chimera::http_body(answer), next);
        pthread_mutex_lock(&lock);
        shared.pairing = ok ? next : chimera::Pairing{};
        shared.pairing_failed = !ok;
        shared.pairing_code = ok ? 0 : chimera::http_code(answer);
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::pair_poll:
    {
        const std::size_t length = chimera::poll_body(body, sizeof(body), pairing);
        if (length == 0)
            return;
        received = exchange("POST", "/api/companion/v1/pair/poll", "", std::string_view(body, length));
        char next[chimera::token_size];
        const std::string_view answer(response, received);
        const chimera::PollState state = chimera::parse_poll(chimera::http_body(answer), next, sizeof(next));
        pthread_mutex_lock(&lock);
        if (state == chimera::PollState::approved && save_token(next))
        {
            copy(shared.token, sizeof(shared.token), next);
            shared.paired = true;
            shared.token_revoked = false;
            shared.pairing = chimera::Pairing{};
            // Paired: straight to the start page, where the next step is now a game.
            shared.screen = Screen::browse;
            shared.section = Section::home;
            shared.in_rail = false;
            shared.library_loaded = false;
            shared.apps_loaded = false;
        }
        else if (state == chimera::PollState::expired && received != 0)
        {
            shared.pairing = chimera::Pairing{};
            shared.pairing_failed = true;
            shared.pairing_code = chimera::pairing_expired;
        }
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::library:
    {
        char route[144];
        char from[8] = {};
        if (games_letter >= 'A' && games_letter <= 'Z')
            std::snprintf(from, sizeof(from), "&from=%c", games_letter);
        std::snprintf(route, sizeof(route), "/api/companion/v1/library?offset=%d%s%s%s", offset < 0 ? 0 : offset, updates_only ? "&filter=update" : "",
                      games_tab == 1 ? "&platform=ps4" : games_tab == 2 ? "&view=installed" : "", from);
        received = exchange("GET", route, token, "");
        const std::string_view answer(response, received);
        const int code = chimera::http_code(answer);
        const chimera::Library next = code == 200 ? chimera::parse_library(chimera::http_body(answer)) : chimera::Library{};
        pthread_mutex_lock(&lock);
        if (code == 401)
            forget_token();
        if (!chimera::accepts_library_result(shared, library_revision))
        {
            pthread_mutex_unlock(&lock);
            return;
        }
        shared.library = next;
        shared.library_loaded = code == 200;
        shared.library_failed = code != 200;
        shared.library_error = code == 200 ? 0 : code == 0 ? -1 : code;
        shared.library_other_console = code == 409 && std::string_view(chimera::parse_outcome(answer).code) == "COMPANION_OTHER_CONSOLE";
        shared.selected = 0;
        // A new page: its covers have to arrive again.
        for (bool &ready : shared.cover_ready)
            ready = false;
        for (bool &tried : cover_tried)
            tried = false;
        pthread_mutex_unlock(&lock);
        // Covers this app has shown before are back at once.
        if (covers == nullptr || cover_cache == nullptr)
            return;
        bool back[chimera::max_titles] = {};
        for (std::size_t index = 0; index < next.count; ++index)
        {
            const int kept = next.items[index].cover ? chimera::find_slot(cached, next.items[index].title_id, cache_slots) : -1;
            if (kept < 0 || !cached.ready[kept])
                continue;
            std::memcpy(covers + index * chimera::cover_bytes, cover_cache + static_cast<std::size_t>(kept) * chimera::cover_bytes, chimera::cover_bytes);
            back[index] = true;
        }
        pthread_mutex_lock(&lock);
        for (std::size_t index = 0; index < next.count && index < shared.library.count; ++index)
            if (back[index] && std::string_view(shared.library.items[index].title_id) == next.items[index].title_id)
                shared.cover_ready[index] = true;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::apps:
    {
        // Chimera looks at each app folder on this PS5 before it answers, so this takes longer.
        received = exchange("GET", "/api/companion/v1/apps", token, "", 45);
        const std::string_view answer(response, received);
        const int code = chimera::http_code(answer);
        const chimera::Apps next = code == 200 ? chimera::parse_apps(chimera::http_body(answer)) : chimera::Apps{};
        pthread_mutex_lock(&lock);
        if (code == 401)
            forget_token();
        shared.apps = next;
        shared.apps_loaded = code == 200;
        shared.apps_error = code == 200 ? 0 : code == 0 ? -1 : code;
        shared.apps_other_console = code == 409 && std::string_view(chimera::parse_outcome(answer).code) == "COMPANION_OTHER_CONSOLE";
        if (shared.app_selected >= next.count)
            shared.app_selected = 0;
        for (bool &ready : shared.icon_ready)
            ready = false;
        for (bool &tried : icon_tried)
            tried = false;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::activity:
    {
        char route[64];
        std::snprintf(route, sizeof(route), "/api/companion/v1/activity?offset=%d", activity_offset);
        received = exchange("GET", route, token, "", 10);
        const std::string_view answer(response, received);
        const int code = chimera::http_code(answer);
        const chimera::Activity next = code == 200 ? chimera::parse_activity(chimera::http_body(answer)) : chimera::Activity{};
        pthread_mutex_lock(&lock);
        if (code == 401)
            forget_token();
        if (shared.activity_offset != activity_offset)
        {
            pthread_mutex_unlock(&lock);
            return;
        }
        shared.activity = next;
        if (code == 200)
            shared.activity_offset = next.offset;
        shared.activity_loaded = code == 200;
        shared.activity_error = code == 200 ? 0 : code == 0 ? -1 : code;
        if (shared.activity_selected >= next.count)
            shared.activity_selected = 0;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::since:
    {
        // Once after the start. Chimera answers with what finished after the mark this app kept, and
        // a new mark for the next time.
        char route[80];
        std::snprintf(route, sizeof(route), visit_mark[0] != '\0' ? "/api/companion/v1/since?after=%s" : "/api/companion/v1/since", visit_mark);
        received = exchange("GET", route, token, "", 10);
        const std::string_view answer(response, received);
        if (chimera::http_code(answer) != 200)
            return;
        const chimera::Activity next = chimera::parse_activity(chimera::http_body(answer));
        char mark[chimera::mark_size];
        if (chimera::parse_mark(chimera::http_body(answer), mark, sizeof(mark)))
        {
            copy(visit_mark, sizeof(visit_mark), mark);
            save_mark(mark);
        }
        pthread_mutex_lock(&lock);
        shared.since = next;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::trophies:
    {
        char route[64];
        std::snprintf(route, sizeof(route), "/api/companion/v1/trophies?offset=%d", trophy_offset < 0 ? 0 : trophy_offset);
        received = exchange("GET", route, token, "", 10);
        const std::string_view answer(response, received);
        const int code = chimera::http_code(answer);
        const chimera::Trophies next = code == 200 ? chimera::parse_trophies(chimera::http_body(answer)) : chimera::Trophies{};
        pthread_mutex_lock(&lock);
        if (code == 401)
            forget_token();
        shared.trophies = next;
        shared.trophies_loaded = code == 200;
        shared.trophies_error = code == 200 ? 0 : code == 0 ? -1 : code;
        shared.trophy_selected = 0;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::trophy_game:
    {
        char route[128];
        std::snprintf(route, sizeof(route), "/api/companion/v1/trophy-game?titleId=%s&offset=%d%s", trophy_game_id, trophy_game_offset < 0 ? 0 : trophy_game_offset,
                      trophy_missing_only ? "&filter=missing" : "");
        received = exchange("GET", route, token, "", 10);
        const std::string_view answer(response, received);
        const int code = chimera::http_code(answer);
        const chimera::TrophyGame next = code == 200 ? chimera::parse_trophy_game(chimera::http_body(answer)) : chimera::TrophyGame{};
        pthread_mutex_lock(&lock);
        if (code == 401)
            forget_token();
        // An answer for a game the owner has already left is dropped. A game opened anew asks for its cover again.
        if (shared.trophy_game_offset == 0 && !shared.trophy_missing_only && !shared.trophy_cover_ready)
            trophy_cover_tried = false;
        if (std::strcmp(trophy_game_id, shared.trophy_game_id) == 0)
        {
            shared.trophy_game = next;
            shared.trophy_game_loaded = code == 200;
            shared.trophy_game_error = code == 200 ? 0 : code == 0 ? -1 : code;
            shared.trophy_game_selected = 0;
            // A new page brings new icons; the cover stays when the game is the same.
            for (std::size_t at = 0; at < chimera::max_titles; ++at)
            {
                shared.trophy_icon_ready[at] = false;
                trophy_icon_tried[at] = false;
            }
            if (!shared.trophy_cover_ready)
                trophy_cover_tried = false;
        }
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::saves:
    {
        char route[64];
        std::snprintf(route, sizeof(route), "/api/companion/v1/saves?offset=%d", save_offset);
        received = exchange("GET", route, token, "", 10);
        const std::string_view answer(response, received);
        const int code = chimera::http_code(answer);
        const chimera::Saves next = code == 200 ? chimera::parse_saves(chimera::http_body(answer)) : chimera::Saves{};
        pthread_mutex_lock(&lock);
        if (code == 401)
            forget_token();
        if (shared.save_offset != save_offset)
        {
            pthread_mutex_unlock(&lock);
            return;
        }
        shared.saves = next;
        if (code == 200)
            shared.save_offset = next.offset;
        shared.saves_loaded = code == 200;
        shared.saves_error = code == 200 ? 0 : code == 0 ? -1 : code;
        shared.save_selected = 0;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::console:
    {
        received = exchange("GET", "/api/companion/v1/console", token, "", 20);
        const std::string_view answer(response, received);
        const int code = chimera::http_code(answer);
        const chimera::ConsoleInfo next = code == 200 ? chimera::parse_console(chimera::http_body(answer)) : chimera::ConsoleInfo{};
        pthread_mutex_lock(&lock);
        if (code == 401)
            forget_token();
        shared.console = next;
        shared.console_loaded = code == 200;
        shared.console_error = code == 200 ? 0 : code == 0 ? -1 : code;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::payloads:
    {
        // Chimera reads the Startup list from this PS5 before it answers.
        received = exchange("GET", "/api/companion/v1/payloads", token, "", 20);
        const std::string_view answer(response, received);
        const int code = chimera::http_code(answer);
        const chimera::Payloads next = code == 200 ? chimera::parse_payloads(chimera::http_body(answer)) : chimera::Payloads{};
        pthread_mutex_lock(&lock);
        if (code == 401)
            forget_token();
        shared.payloads = next;
        shared.payloads_loaded = code == 200;
        shared.payloads_error = code == 200 ? 0 : code == 0 ? -1 : code;
        if (shared.payload_selected >= next.count)
            shared.payload_selected = 0;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::roms:
    {
        // Chimera asks the PS5 which games are already in the emulator's folder before it answers.
        char route[128];
        if (chimera::roms_path(route, sizeof(route), rom_system, rom_emulator, rom_offset) == 0)
            return;
        received = exchange("GET", route, token, "", 20);
        const std::string_view answer(response, received);
        const int code = chimera::http_code(answer);
        const chimera::Roms next = code == 200 ? chimera::parse_roms(chimera::http_body(answer)) : chimera::Roms{};
        pthread_mutex_lock(&lock);
        if (code == 401)
            forget_token();
        // An answer for a system the owner has already left is dropped.
        if (std::strcmp(rom_system, shared.rom_system) == 0)
        {
            shared.roms = next;
            shared.roms_loaded = code == 200;
            shared.roms_error = code == 200 ? 0 : code == 0 ? -1 : code;
            const std::size_t count = shared.rom_system[0] != '\0' ? next.game_count : next.system_count;
            if (shared.rom_selected >= count)
                shared.rom_selected = 0;
        }
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::updates:
    {
        // Chimera asks PatchDL on this PS5 before it answers, so this can take a few seconds.
        received = exchange("GET", "/api/companion/v1/updates", token, "", 20);
        const std::string_view answer(response, received);
        const int code = chimera::http_code(answer);
        const chimera::Updates next = code == 200 ? chimera::parse_updates(chimera::http_body(answer)) : chimera::Updates{};
        pthread_mutex_lock(&lock);
        if (code == 401)
            forget_token();
        shared.game_updates = next;
        shared.game_updates_loaded = code == 200;
        shared.game_updates_error = code == 200 ? 0 : code == 0 ? -1 : code;
        if (shared.update_selected >= next.count)
            shared.update_selected = 0;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::action_plan:
    case Job::app_plan:
    case Job::plan:
    {
        const bool for_app = current == Job::app_plan;
        const bool for_action = current == Job::action_plan;
        const std::size_t length = for_action ? chimera::action_plan_body(body, sizeof(body), action, action_target)
                                   : for_app  ? chimera::app_plan_body(body, sizeof(body), app_id)
                                              : chimera::plan_body(body, sizeof(body), title);
        if (length == 0)
            return;
        // Chimera's two minutes start when it makes the plan, so the clock here starts before asking.
        const long long asked = now_ms();
        received = exchange("POST", for_action ? "/api/companion/v1/actions/plan" : for_app ? "/api/companion/v1/apps/plan" : "/api/companion/v1/installs/plan", token,
                            std::string_view(body, length), for_app || for_action ? 45 : 5);
        const std::string_view answer(response, received);
        chimera::Plan next;
        const bool ok = chimera::http_code(answer) == 200
                        && (for_action ? chimera::parse_action_plan(chimera::http_body(answer), next)
                            : for_app  ? chimera::parse_app_plan(chimera::http_body(answer), next)
                                       : chimera::parse_plan(chimera::http_body(answer), next, title));
        const chimera::Outcome refused = ok ? chimera::Outcome{} : chimera::parse_outcome(answer);
        pthread_mutex_lock(&lock);
        shared.plan = ok ? next : chimera::Plan{};
        plan_until = ok ? asked + plan_ms : 0;
        shared.plan_left = ok ? chimera::seconds_left(asked + plan_ms, now_ms()) : 0;
        copy(shared.plan_error, sizeof(shared.plan_error), ok ? "" : refused.code);
        copy(shared.plan_reason, sizeof(shared.plan_reason), ok ? "" : refused.message);
        shared.from_apps = for_app || for_action;
        shared.screen = Screen::plan;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::confirm:
    {
        const std::size_t length = chimera::confirm_body(body, sizeof(body), plan);
        if (length == 0)
            return;
        received = exchange("POST", "/api/companion/v1/plans/confirm", token, std::string_view(body, length));
        chimera::Outcome outcome = chimera::parse_confirmation(std::string_view(response, received));
        if (outcome.unknown)
            outcome = read_confirmation_status(token, plan.plan_id);
        pthread_mutex_lock(&lock);
        shared.outcome = outcome;
        copy(shared.outcome_name, sizeof(shared.outcome_name), acted);
        copy(shared.receipt_plan_id, sizeof(shared.receipt_plan_id), outcome.unknown ? plan.plan_id : "");
        shared.plan = chimera::Plan{}; // single use, whatever the answer
        shared.screen = Screen::result;
        pthread_mutex_unlock(&lock);
        return;
    }
    case Job::receipt:
    {
        const chimera::Outcome outcome = read_confirmation_status(token, receipt_plan_id);
        pthread_mutex_lock(&lock);
        if (shared.screen == Screen::result && std::string_view(shared.receipt_plan_id) == receipt_plan_id)
            shared.outcome = outcome;
        pthread_mutex_unlock(&lock);
        return;
    }
    }
}

void *network_thread(void *)
{
    long long status_at = 0;
    long long polled_at = 0;
    bool library_asked = false;
    bool since_asked = false;
    for (;;)
    {
        Job current = job.exchange(Job::none);
        pthread_mutex_lock(&lock);
        const Screen screen = shared.screen;
        const bool polling = screen == Screen::pairing && shared.pairing.pairing_id[0] != '\0';
        const bool watching = screen == Screen::browse && shared.section == Section::activity && shared.paired && shared.activity_error == 0 && shared.activity_offset == 0;
        const bool active_work = shared.status.transfer_count > 0 || shared.activity.running > 0;
        // The start page names the first game that is ready, so the list is read once by itself.
        const bool wants_library = shared.paired && !shared.library_loaded && !library_asked && shared.status.link == chimera::Link::ok;
        const bool wants_since = shared.paired && !since_asked && shared.status.link == chimera::Link::ok;
        const Job wanted = chimera::wanted(shared);
        pthread_mutex_unlock(&lock);
        const long long now = now_ms();
        const long long every = chimera::status_every_ms(now - pressed_at, watching, active_work);
        if (current == Job::none && screen == Screen::browse && (status_at == 0 || now - status_at >= every))
            current = Job::status;
        if (current == Job::none && polling && now - polled_at >= poll_ms)
            current = Job::pair_poll;
        if (current == Job::none && screen == Screen::browse && wants_library)
            current = Job::library;
        // After the list of games: what happened while the app was closed, asked once.
        if (current == Job::none && screen == Screen::browse && wants_since && !wants_library)
            current = Job::since;
        // Every part is read without a button: the one in view first, then the others.
        if (current == Job::none && !wants_library)
            current = wanted;
        if (current != Job::none)
        {
            const bool decides = current == Job::plan || current == Job::app_plan || current == Job::action_plan || current == Job::confirm || current == Job::pair_start;
            busy = true;
            run_job(current);
            // The Activity page follows the work by itself, together with the status.
            if (current == Job::status && watching)
                run_job(Job::activity);
            if (current == Job::confirm)
            {
                run_job(Job::status);
                run_job(Job::activity);
            }
            // Not paired yet: the first answer from Chimera opens the pairing screen with a code.
            if (current == Job::status)
            {
                pthread_mutex_lock(&lock);
                const bool offered = chimera::offer_pairing(shared);
                pthread_mutex_unlock(&lock);
                if (offered)
                    run_job(Job::pair_start);
            }
            busy = false;
            // Only the request that made the controller wait lets it go again.
            if (decides)
                deciding = false;
            if (current == Job::status)
                status_at = now_ms();
            if (current == Job::pair_poll)
                polled_at = now_ms();
            if (current == Job::library)
                library_asked = true;
            if (current == Job::since)
                since_asked = true;
        }
        // Covers come in between requests, a few each second, and never while a request is waiting.
        if (current == Job::none)
            for (int count = 0; count < 8 && job == Job::none && fetch_one_cover(); ++count)
            {
            }
        // Rest for a second, but start at once when the controller asks for something.
        for (int slice = 0; slice < 50 && job == Job::none; ++slice)
            (void)sceKernelUsleep(20000);
    }
    return nullptr;
}

// Asks the PS5 to start a game it has. Returns the system's answer: below 0 is a refusal.
int launch_game(const char *title_id) noexcept
{
    struct
    {
        std::uint32_t structsize;
        std::uint32_t user_id;
        std::uint32_t app_opt;
        std::uint64_t crash_report;
        std::uint32_t check_flag;
    } context{};
    if (sceUserServiceGetForegroundUser(&context.user_id) < 0)
        return -1;
    char *arguments[1] = {nullptr};
    return sceSystemServiceLaunchApp(title_id, arguments, &context);
}

// ---- controller ----
void open_pad() noexcept;

void tick() noexcept
{
    static long long next_pad_open = 0;
    if (pad < 0 && now_ms() >= next_pad_open)
    {
        next_pad_open = now_ms() + 2000;
        open_pad();
    }
    if (pad < 0 || scePadReadState(pad, pad_state) < 0)
        return;
    std::uint32_t buttons = 0;
    for (unsigned index = 0; index < 4; ++index)
        buttons |= static_cast<std::uint32_t>(pad_state[index]) << (8 * index);
    // The left stick follows the buttons in the pad state (x, then y) and moves like the D-pad.
    buttons |= chimera::stick_direction(pad_state[4], pad_state[5]);
    const std::uint32_t pressed = chimera::held(hold, buttons, static_cast<unsigned>(now_ms()));
    if (pressed != 0)
        pressed_at = now_ms();
    if (pressed == 0 || deciding)
        return;
    pthread_mutex_lock(&lock);
    const Screen screen = shared.screen;
    const Section section = shared.section;
    const bool in_rail = shared.in_rail;
    const Job next = chimera::press(shared, pressed);
    if (next == Job::library)
        ++shared.library_revision;
    const bool now_dutch = shared.dutch;
    char play[10] = {};
    if (shared.launch_state == 1)
        copy(play, sizeof(play), shared.launch_title);
    if (shared.screen != screen || shared.section != section || shared.in_rail != in_rail)
        chimera::rest(hold);
    pthread_mutex_unlock(&lock);
    if (now_dutch != dutch)
    {
        dutch = now_dutch;
        save_language(now_dutch);
    }
    if (play[0] != '\0')
    {
        const int result = launch_game(play);
        pthread_mutex_lock(&lock);
        if (std::strcmp(shared.launch_title, play) == 0)
        {
            shared.launch_state = result < 0 ? -1 : 2;
            shared.launch_error = result;
        }
        pthread_mutex_unlock(&lock);
    }
    if (next != Job::none)
    {
        // From this press on the answer decides the next screen, also while another request still runs.
        if (next == Job::plan || next == Job::app_plan || next == Job::action_plan || next == Job::confirm || next == Job::pair_start)
            deciding = true;
        job = next;
    }
}

// ---- drawing ----
void draw(Canvas &canvas) noexcept
{
    // The frame loop shows two buffers in turn. A picture is drawn only when it differs from the last
    // one, and then into both buffers, so a still screen costs the PS5 almost nothing.
    static Model view;
    static Model drawn;
    static unsigned frame = 0;
    static unsigned owed = 2;
    const long long now = now_ms();
    pthread_mutex_lock(&lock);
    // The time left on the open plan follows the clock; at 0 the plan is gone.
    if (shared.plan_left > 0)
    {
        shared.plan_left = chimera::seconds_left(plan_until, now);
        if (shared.plan_left == 0 && shared.screen == Screen::plan)
            shared.plan = chimera::Plan{};
    }
    view = shared;
    pthread_mutex_unlock(&lock);
    view.frame = frame < chimera::opening_frames ? frame : chimera::opening_frames;
    ++frame;
    view.working = busy || job != Job::none;
    view.has_pad = pad >= 0;
    view.configured = port != 0;
    // The age of the status is only on the Activity page; elsewhere it must not cause a redraw.
    view.seconds_since_update = view.section == Section::activity && view.screen == Screen::browse && updated_at != 0 ? static_cast<int>((now - updated_at) / 1000) : -1;
    copy(view.host, sizeof(view.host), host);
    view.port = port;
    chimera::follow(view, drawn, frame);
    // Equal bytes mean an equal picture; a difference in unused bytes only costs one extra drawing.
    if (std::memcmp(&view, &drawn, sizeof(Model)) != 0)
    {
        std::memcpy(&drawn, &view, sizeof(Model));
        owed = 2;
    }
    if (owed == 0)
        return;
    --owed;
    chimera::ui::Surface surface(canvas.pixels(), true);
    chimera::ui::draw_frame(surface, view, covers, icons, thumb_art, view.trophy_cover_ready ? trophy_cover : nullptr, trophy_icons);
}

void open_pad() noexcept
{
    // The screen does not depend on the controller: without it the status still refreshes by itself.
    const std::int32_t priority[2] = {700, 0};
    (void)sceUserServiceInitialize(priority);
    std::int32_t user = -1;
    if (sceUserServiceGetInitialUser(&user) < 0 || user < 0)
        return;
    static bool pad_initialized = false;
    if (!pad_initialized)
    {
        if (scePadInit() < 0)
            return;
        pad_initialized = true;
    }
    const int handle = scePadOpen(user, 0, 0, nullptr);
    if (handle >= 0)
        pad = handle;
}
} // namespace

int main()
{
    load_server();
    covers = new (std::nothrow) std::uint8_t[chimera::max_titles * chimera::cover_bytes];
    icons = new (std::nothrow) std::uint8_t[chimera::max_titles * chimera::icon_bytes];
    cover_answer = new (std::nothrow) char[cover_answer_size];
    thumb_art = new (std::nothrow) std::uint8_t[chimera::max_slots * chimera::thumb_bytes];
    trophy_icons = new (std::nothrow) std::uint8_t[chimera::max_titles * chimera::icon_bytes];
    trophy_cover = new (std::nothrow) std::uint8_t[chimera::cover_bytes];
    picture_scratch = new (std::nothrow) std::uint8_t[chimera::cover_bytes];
    icon_cache = new (std::nothrow) std::uint8_t[chimera::max_slots * chimera::icon_bytes];
    cover_cache = new (std::nothrow) std::uint8_t[cache_slots * chimera::cover_bytes];
    load_token();
    load_language();
    load_mark();
    open_pad();
    pressed_at = now_ms(); // a freshly opened app counts as in use
    if (port != 0)
    {
        pthread_t thread;
        (void)pthread_create(&thread, nullptr, network_thread, nullptr);
    }
    ps5::demo::run_loop(tick, draw, "Chimera");
}
