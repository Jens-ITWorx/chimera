/*
 * Chimera companion for PS5 - host tests for the platform-free core.
 * Copyright (C) 2026 Chimera contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#include "../src/app_model.hpp"
#include "../src/companion_core.hpp"
#include "../src/strings.hpp"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string_view>

namespace
{
int failures = 0;
void check(bool condition, const char *what)
{
    if (!condition)
    {
        std::printf("FAIL: %s\n", what);
        ++failures;
    }
}
bool same(const char *actual, const char *expected)
{
    return std::strcmp(actual, expected) == 0;
}
} // namespace

int main()
{
    using chimera::Link;

    {
        chimera::Model library;
        library.library_revision = 7;
        check(chimera::accepts_library_result(library, 7), "current list can update the browse screen");
        check(!chimera::accepts_library_result(library, 6), "old list cannot replace current results");
        library.screen = chimera::Screen::detail;
        check(!chimera::accepts_library_result(library, 7), "late list cannot change the open game");
        library.screen = chimera::Screen::plan;
        check(!chimera::accepts_library_result(library, 7), "late list cannot change a plan target");

        const std::string_view reviewed = R"({"planId":"abc","planToken":"abcd","confirmCode":"1234","titleId":"PPSA01234","route":"ps5-package"})";
        chimera::Plan plan;
        check(chimera::parse_plan(reviewed, plan, "PPSA01234"), "plan belongs to requested game");
        check(!chimera::parse_plan(reviewed, plan, "PPSA01235") && plan.plan_id[0] == '\0', "different game plan cannot be confirmed");
        check(chimera::parse_confirmation("").unknown, "lost confirmation is unknown");
        check(chimera::parse_confirmation("HTTP/1.1 200 OK\r\n\r\n{\"accepted\":true").unknown, "truncated confirmation is unknown");
        check(chimera::parse_confirmation("HTTP/1.1 502 Bad Gateway\r\n\r\n{}").unknown, "gateway failure is unknown");
        check(chimera::parse_confirmation("HTTP/1.1 200 OK\r\n\r\n{\"accepted\":true,\"kind\":\"build\"}").accepted, "complete acceptance is authoritative");
        check(chimera::parse_confirmation("HTTP/1.1 200 OK\r\ncontent-length: 65\r\n\r\n{\"accepted\":true,\"kind\":\"build\"}").unknown,
              "a closing brace cannot hide a truncated reply");
        check(chimera::parse_confirmation("HTTP/1.1 200 OK\r\nContent-Length: 32\r\n\r\n{\"accepted\":true,\"kind\":\"build\"}").accepted,
              "a complete sized reply is authoritative");
        const auto refused = chimera::parse_confirmation("HTTP/1.1 409 Conflict\r\n\r\n{\"code\":\"COMPANION_PLAN_INVALID\"}");
        check(!refused.accepted && !refused.unknown, "explicit invalid plan is rejected");
        chimera::Model result;
        result.screen = chimera::Screen::result;
        result.outcome = chimera::parse_confirmation("");
        std::strcpy(result.receipt_plan_id, "0102030405060708");
        check(chimera::press(result, chimera::button_triangle) == chimera::Job::receipt && result.screen == chimera::Screen::result,
              "checking an unknown outcome requests a receipt without confirming again");

        chimera::Model lists;
        lists.paired = true;
        lists.in_rail = false;
        lists.section = chimera::Section::backups;
        lists.saves = chimera::parse_saves(R"({"games":21,"offset":0,"next":20,"items":[]})");
        lists.saves_loaded = true;
        check(chimera::press(lists, chimera::button_r1) == chimera::Job::saves && lists.save_offset == 20,
              "save pagination navigates to the next page");
        check(!lists.saves_loaded && chimera::press(lists, chimera::button_cross) == chimera::Job::none,
              "no copy action while the previous page is stale");
        lists.saves = chimera::parse_saves(R"({"games":21,"offset":20,"next":null,"items":[]})");
        lists.saves_loaded = true;
        check(chimera::press(lists, chimera::button_l1) == chimera::Job::saves && lists.save_offset == 0,
              "save pagination can return to page one");
        lists.section = chimera::Section::activity;
        lists.activity_loaded = true;
        lists.activity = chimera::parse_activity(R"({"running":21,"offset":0,"next":20,"items":[]})");
        check(chimera::press(lists, chimera::button_r1) == chimera::Job::activity && lists.activity_offset == 20,
              "activity pagination navigates to the next page");
    }

    char request[512];
    const std::size_t length = chimera::status_request(request, sizeof(request), "192.0.2.5", 1221);
    const std::string_view sent(request, length);
    check(length > 0, "request fits");
    check(sent.rfind("GET /api/companion/v1/lan-status HTTP/1.1\r\n", 0) == 0, "request line");
    check(sent.find("Host: 192.0.2.5:1221\r\n") != std::string_view::npos, "host header");
    check(sent.find("Connection: close\r\n\r\n") != std::string_view::npos, "closes the connection");
    char tiny[20];
    check(chimera::status_request(tiny, sizeof(tiny), "192.0.2.5", 1221) == 0, "too small buffer is refused");

    // Pictures: plain pixels, or packed without loss in the QOI format.
    {
        const unsigned char packed[] = {'q', 'o', 'i', 'f', 0, 0, 0, 3, 0, 0, 0, 2, 3, 0,
                                        0xfe, 10, 20, 30,                 // a colour as it is
                                        0x40 | (3 << 4) | (0 << 2) | 2,   // a small step: +1 -2 +0
                                        0x80 | 37, 0x5a,                  // a larger step: green +5, red -3 and blue +2 from that
                                        0xc0,                             // the same once more
                                        9,                                // the first colour, from the table
                                        0xfe, 255, 0, 0,
                                        0, 0, 0, 0, 0, 0, 0, 1};
        const std::string_view data(reinterpret_cast<const char *>(packed), sizeof(packed));
        unsigned char pixels[18] = {};
        const unsigned char expected[18] = {10, 20, 30, 11, 18, 30, 13, 23, 37, 13, 23, 37, 10, 20, 30, 255, 0, 0};
        check(chimera::unpack_picture(data, 3, 2, pixels) && std::memcmp(pixels, expected, sizeof(expected)) == 0, "a packed picture unpacks to the exact pixels");
        check(!chimera::unpack_picture(data, 2, 3, pixels), "a picture of another size is refused");
        check(!chimera::unpack_picture(data.substr(0, data.size() - 1), 3, 2, pixels), "a picture without its end is refused");
        check(!chimera::unpack_picture(data.substr(0, 20), 3, 2, pixels), "a picture cut off halfway is refused");
        unsigned char longer[sizeof(packed) + 1];
        std::memcpy(longer, packed, sizeof(packed) - 8);
        longer[sizeof(packed) - 8] = 0xc0; // one pixel too many
        std::memcpy(longer + sizeof(packed) - 7, packed + sizeof(packed) - 8, 8);
        check(!chimera::unpack_picture(std::string_view(reinterpret_cast<const char *>(longer), sizeof(longer)), 3, 2, pixels), "a picture with more pixels than its size is refused");
        const char plain[18] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18};
        check(chimera::unpack_picture(std::string_view(plain, 18), 3, 2, pixels) && pixels[17] == 18, "plain pixels of the right size are taken as they are");
        check(!chimera::unpack_picture(std::string_view(plain, 17), 3, 2, pixels), "plain pixels of the wrong size are refused");
    }

    const char ok[] = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n"
                      "{\"ok\":true,\"device\":{\"name\":\"PS5\",\"recognisedBy\":\"lan-address\"},\"chimera\":{\"online\":true},"
                      "\"console\":{\"connected\":true},\"transfers\":{\"running\":2,\"items\":["
                      "{\"label\":\"PS5 RetroArch v4.0.0-beta-4\",\"status\":\"active\",\"percent\":57},"
                      "{\"label\":\"Backup \\\"CUSA10000\\\"\",\"status\":\"queued\",\"percent\":0}]}}";
    const chimera::Status status = chimera::parse_response(ok);
    check(status.link == Link::ok, "ok link");
    check(status.console_connected, "console connected");
    check(status.running == 2, "running count");
    check(status.transfer_count == 2, "two transfers");
    check(same(status.transfers[0].label, "PS5 RetroArch v4.0.0-beta-4"), "first label");
    check(status.transfers[0].percent == 57, "first percent");
    check(same(status.transfers[1].label, "Backup \"CUSA10000\""), "escaped quotes");

    const char offline[] = "HTTP/1.1 200 OK\r\n\r\n{\"ok\":true,\"device\":{\"recognisedBy\":\"lan-address\"},\"console\":{\"connected\":false},\"transfers\":{\"running\":0,\"items\":[]}}";
    const chimera::Status idle = chimera::parse_response(offline);
    check(idle.link == Link::ok && !idle.console_connected && idle.transfer_count == 0, "idle status");
    check(!status.app_update && !idle.app_update, "no app update unless Chimera says so");
    const char newer[] = "HTTP/1.1 200 OK\r\n\r\n{\"ok\":true,\"device\":{\"recognisedBy\":\"lan-address\"},\"console\":{\"connected\":true},\"app\":{\"update\":true},\"transfers\":{\"running\":0,\"items\":[]}}";
    check(chimera::parse_response(newer).app_update, "Chimera holds a newer app");

    check(chimera::parse_response("").link == Link::unreachable, "no answer");
    check(chimera::parse_response("HTTP/1.1 421 Misdirected\r\n\r\n{\"ok\":false}").link == Link::refused, "host refused");
    check(chimera::parse_response("HTTP/1.1 308 Permanent Redirect\r\nLocation: x\r\n\r\n").link == Link::refused, "redirect means not recognised");
    check(chimera::parse_response("HTTP/1.1 200 OK\r\n\r\n<html>").link == Link::malformed, "a page that is not the status");
    check(chimera::parse_response("garbage").link == Link::malformed, "garbage");
    check(chimera::parse_response("HTTP/1.1 200 OK\r\n\r\n{\"ok\":true,\"protocol\":2,\"device\":{\"recognisedBy\":\"lan-address\"}}").link == Link::outdated, "a newer protocol asks for an update");
    check(chimera::parse_response("HTTP/1.1 200 OK\r\n\r\n{\"ok\":true,\"protocol\":1,\"device\":{\"recognisedBy\":\"lan-address\"}}").link == Link::ok, "protocol 1 is understood");
    check(chimera::parse_response("HTTP/1.1 200 OK\r\n\r\n{\"notrecognisedBy\":1}").link == Link::malformed, "only the exact key counts");

    char text[40];
    chimera::display_text("RetroArch v4.0: 57%!", text, sizeof(text));
    check(same(text, "RETROARCH V4.0: 57% "), "display text");
    char short_text[4];
    chimera::display_text("abcdef", short_text, sizeof(short_text));
    check(same(short_text, "ABC"), "display length");

    // ---- Pairing and TV actions ----
    char api[1024];
    const std::size_t api_length = chimera::api_request(api, sizeof(api), "POST", "/api/companion/v1/installs/plan", "192.0.2.5", 1221,
                                                        "tok_EN-123456789012345", "{\"titleId\":\"PPSA01234\"}");
    const std::string_view api_sent(api, api_length);
    check(api_sent.rfind("POST /api/companion/v1/installs/plan HTTP/1.1\r\n", 0) == 0, "api request line");
    check(api_sent.find("Authorization: Bearer tok_EN-123456789012345\r\n") != std::string_view::npos, "bearer header");
    check(api_sent.find("Content-Length: 23\r\n") != std::string_view::npos, "content length");
    check(api_sent.size() >= 23 && api_sent.substr(api_sent.size() - 23) == "{\"titleId\":\"PPSA01234\"}", "body last");
    check(chimera::api_request(api, sizeof(api), "GET", "/x", "h", 1, "bad token\r\nX: y", "") == 0, "header injection through the token is refused");
    const std::size_t get_length = chimera::api_request(api, sizeof(api), "GET", "/x", "h", 1, "", "");
    check(std::string_view(api, get_length).find("Authorization") == std::string_view::npos, "no bearer when unpaired");
    check(std::string_view(api, get_length).find("Content-Length") == std::string_view::npos, "no body headers for GET");

    chimera::Pairing pairing;
    check(chimera::parse_pairing("{\"ok\":true,\"pairingId\":\"0123456789abcdef0123456789abcdef\",\"code\":\"042117\",\"pollSecret\":\"aB-_9xYz\",\"expiresAt\":1}", pairing),
          "pairing read");
    check(same(pairing.code, "042117"), "pairing code kept with its zero");
    check(!chimera::parse_pairing("{\"pairingId\":\"a b\",\"code\":\"1\",\"pollSecret\":\"x\"}", pairing), "pairing id with a space is refused");
    char poll[256];
    check(chimera::parse_pairing("{\"pairingId\":\"abc\",\"code\":\"000001\",\"pollSecret\":\"S3cret\"}", pairing), "short pairing read");
    const std::size_t poll_length = chimera::poll_body(poll, sizeof(poll), pairing);
    check(std::string_view(poll, poll_length) == "{\"pairingId\":\"abc\",\"pollSecret\":\"S3cret\"}", "poll body");

    char token[chimera::token_size];
    check(chimera::parse_poll("{\"state\":\"waiting\",\"expiresAt\":1}", token, sizeof(token)) == chimera::PollState::waiting, "poll waiting");
    check(chimera::parse_poll("{\"state\":\"approved\",\"token\":\"abcDEF123_-abcDEF123_-\",\"deviceId\":\"d\"}", token, sizeof(token)) == chimera::PollState::approved
              && same(token, "abcDEF123_-abcDEF123_-"),
          "poll approved");
    check(chimera::parse_poll("{\"state\":\"approved\",\"token\":\"has space\"}", token, sizeof(token)) == chimera::PollState::expired && token[0] == '\0',
          "an unusable token is not kept");
    check(chimera::parse_poll("{\"ok\":false,\"code\":\"COMPANION_PAIRING_UNKNOWN\"}", token, sizeof(token)) == chimera::PollState::expired, "poll expired");

    const chimera::Library library = chimera::parse_library(
        "{\"ok\":true,\"items\":[{\"titleId\":\"PPSA01234\",\"name\":\"Astro's \\\"Bot\\\"\",\"sizeBytes\":1,\"route\":\"ps5-package\",\"proof\":\"partial\",\"firmwareWarning\":false},"
        "{\"titleId\":\"cusa00001\",\"name\":\"Not a game ID\",\"route\":\"ps4-package\"},"
        "{\"titleId\":\"PPSB00002\",\"name\":\"Folder game\",\"route\":\"build-then-install\",\"firmwareWarning\":true}],\"next\":20}");
    check(library.count == 2, "only games with a game ID are listed");
    check(same(library.items[0].title_id, "PPSA01234") && same(library.items[0].name, "Astro's \"Bot\""), "first title");
    check(!library.items[0].build && !library.items[0].firmware_warning, "first route");
    check(same(library.items[1].title_id, "PPSB00002") && library.items[1].build && library.items[1].firmware_warning, "second route");
    check(library.next == 20, "next page");
    {
        const chimera::Library art = chimera::parse_library(
            "{\"items\":[{\"titleId\":\"PPSA01234\",\"name\":\"One\",\"sizeText\":\"48.2 GB\",\"cover\":true,\"route\":\"ps5-package\"},"
            "{\"titleId\":\"PPSA01235\",\"name\":\"Two\",\"route\":\"ps5-package\"},"
            "{\"titleId\":\"PPSA01236\",\"name\":\"Three\",\"sizeText\":\"900 MB\",\"cover\":false,\"route\":\"ps5-package\"}],\"next\":null}");
        check(art.count == 3 && art.items[0].cover && same(art.items[0].size, "48.2 GB"), "cover and size are read");
        check(!art.items[1].cover && art.items[1].size[0] == '\0', "a missing cover or size is never borrowed from the next game");
        check(!art.items[2].cover && same(art.items[2].size, "900 MB"), "no cover, with a size");
        chimera::Model grid;
        grid.status.link = Link::ok;
        grid.paired = true;
        grid.section = chimera::Section::games;
        grid.in_rail = false;
        grid.library.count = 7;
        check(chimera::press(grid, chimera::button_down) == chimera::Job::none && grid.selected == 5, "Down moves one row of five");
        check(chimera::press(grid, chimera::button_right) == chimera::Job::none && grid.selected == 6, "Right in the second row");
        check(chimera::press(grid, chimera::button_up) == chimera::Job::none && grid.selected == 1, "Up returns to the first row");
        grid.selected = 4;
        check(chimera::press(grid, chimera::button_down) == chimera::Job::none && grid.selected == 6, "Down from a longer row lands on the last game");
        check(chimera::cover_bytes == 277440, "the cover size both sides agree on");
    }
    {
        // Updates, what is already on the PS5, and free space.
        const chimera::Library shelf = chimera::parse_library(
            "{\"ok\":true,\"items\":[{\"titleId\":\"PPSA00001\",\"name\":\"New\",\"state\":\"new\",\"installed\":\"\",\"version\":\"01.000\",\"tight\":false,\"route\":\"ps5-package\"},"
            "{\"titleId\":\"PPSA00002\",\"name\":\"Newer\",\"state\":\"update\",\"installed\":\"01.002\",\"version\":\"01.005\",\"tight\":true,\"route\":\"ps5-package\"},"
            "{\"titleId\":\"PPSA00003\",\"name\":\"free\",\"state\":\"installed\",\"installed\":\"01.000\",\"version\":\"\",\"tight\":false,\"route\":\"build-then-install\"}],"
            "\"next\":null,\"free\":\"212 GB\"}");
        check(shelf.count == 3 && !shelf.items[0].update && !shelf.items[0].on_console && shelf.items[0].installed[0] == '\0' && same(shelf.items[0].version, "01.000"),
              "a game that is not on the PS5");
        check(shelf.items[1].update && !shelf.items[1].on_console && same(shelf.items[1].installed, "01.002") && same(shelf.items[1].version, "01.005") && shelf.items[1].tight
                  && !shelf.items[0].tight,
              "an update carries both versions, and a game that does not fit is marked");
        check(shelf.items[2].on_console && !shelf.items[2].update && same(shelf.items[2].installed, "01.000") && shelf.items[2].version[0] == '\0', "on the PS5 in a version Chimera cannot compare");
        check(same(shelf.free, "212 GB"), "the free space follows the list");
        check(chimera::parse_library("{\"items\":[{\"titleId\":\"PPSA00001\",\"name\":\"A\",\"route\":\"ps5-package\"}],\"next\":null}").free[0] == '\0'
                  && chimera::parse_library("{\"items\":[],\"next\":null,\"free\":\"\"}").free[0] == '\0',
              "an older Chimera says nothing about space");

        chimera::Plan newer;
        check(chimera::parse_plan("{\"planId\":\"0a0a0a0a0a0a0a0a\",\"planToken\":\"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b\",\"confirmCode\":\"0420\","
                                  "\"show\":{\"titleId\":\"PPSA00002\",\"route\":\"ps5-package\",\"state\":\"update\",\"installed\":\"01.002\",\"version\":\"01.005\"}}",
                                  newer)
                  && newer.update && !newer.app,
              "the plan of a game update is an update");
        check(chimera::parse_plan("{\"planId\":\"0a0a0a0a0a0a0a0a\",\"planToken\":\"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b\",\"confirmCode\":\"0420\","
                                  "\"show\":{\"titleId\":\"PPSA00001\",\"route\":\"ps5-package\",\"state\":\"new\"}}",
                                  newer)
                  && !newer.update,
              "the plan of a new game is an install");

        // Since the last visit.
        const std::string_view answer = "{\"ok\":true,\"since\":\"Yesterday, 21:14\",\"done\":3,\"failed\":1,\"running\":0,"
                                        "\"items\":[{\"work\":\"Install Returnal\",\"kind\":\"failed\",\"when\":\"Today, 07:10\",\"note\":\"PS5 went away\"},"
                                        "{\"work\":\"mark\",\"kind\":\"done\",\"when\":\"Today, 06:02\",\"note\":\"\"}],\"mark\":\"1794571200000\"}";
        const chimera::Activity news = chimera::parse_activity(answer);
        check(news.done == 3 && news.failed == 1 && same(news.since, "Yesterday, 21:14") && news.count == 2 && news.items[0].kind == chimera::WorkKind::failed
                  && same(news.items[1].label, "mark") && !news.items[0].again,
              "what finished since the last visit");
        char mark[chimera::mark_size];
        check(chimera::parse_mark(answer, mark, sizeof(mark)) && same(mark, "1794571200000"), "the mark for the next visit");
        check(!chimera::parse_mark("{\"items\":[],\"mark\":\"12ab\"}", mark, sizeof(mark)) && mark[0] == '\0' && !chimera::parse_mark("{\"items\":[]}", mark, sizeof(mark))
                  && !chimera::parse_mark("{\"items\":[],\"mark\":\"1234567890123456\"}", mark, sizeof(mark)) && !chimera::parse_mark("{\"items\":[],\"mark\":\"1&x=2\"}", mark, sizeof(mark)),
              "a mark is digits only, and short");
        check(chimera::is_mark("0") && !chimera::is_mark("") && !chimera::is_mark("1 2") && !chimera::is_mark("1234567890123456"), "what counts as a mark");
        const chimera::Activity plain = chimera::parse_activity("{\"running\":1,\"failed\":0,\"items\":[{\"work\":\"A\",\"kind\":\"done\"}]}");
        check(plain.done == 0 && plain.since[0] == '\0', "the Activity page has no visit summary");
        check(plain.claude[0] == '\0', "no Claude line from an older Chimera");
        check(same(chimera::parse_activity("{\"running\":0,\"failed\":0,\"claude\":\"control\",\"items\":[]}").claude, "control")
                  && same(chimera::parse_activity("{\"claude\":\"view\",\"items\":[]}").claude, "view")
                  && chimera::parse_activity("{\"claude\":\"off\",\"items\":[]}").claude[0] == '\0'
                  && chimera::parse_activity("{\"claude\":\"hack\",\"items\":[]}").claude[0] == '\0'
                  && chimera::parse_activity("{\"items\":[{\"work\":\"A\",\"claude\":\"control\"}]}").claude[0] == '\0',
              "Claude's mode is read from the head of the answer only, and only view or control");
    }

    check(chimera::parse_library("{\"items\":[],\"next\":null}").next == -1 && chimera::parse_library("{\"items\":[]}").count == 0, "empty library");

    chimera::Plan plan;
    check(chimera::parse_plan("{\"ok\":true,\"planId\":\"0a0a0a0a0a0a0a0a\",\"planToken\":\"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b\",\"confirmCode\":\"0420\",\"expiresAt\":5,"
                              "\"show\":{\"titleId\":\"PPSA01234\",\"route\":\"build-then-install\",\"proof\":\"partial\",\"firmwareWarning\":true}}",
                              plan),
          "plan read");
    check(same(plan.confirm_code, "0420") && plan.build && plan.firmware_warning && same(plan.title_id, "PPSA01234"), "plan fields");
    char confirm[256];
    const std::size_t confirm_length = chimera::confirm_body(confirm, sizeof(confirm), plan);
    check(std::string_view(confirm, confirm_length)
              == "{\"planId\":\"0a0a0a0a0a0a0a0a\",\"planToken\":\"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b\",\"confirmCode\":\"0420\"}",
          "confirm body");
    check(!chimera::parse_plan("{\"planId\":\"a\",\"planToken\":\"b\",\"confirmCode\":\"12x4\",\"titleId\":\"PPSA01234\",\"route\":\"ps5-package\"}", plan),
          "a code with a letter is refused");
    check(!chimera::parse_plan("{\"planId\":\"a\\\"}\",\"planToken\":\"b\",\"confirmCode\":\"1234\",\"titleId\":\"PPSA01234\",\"route\":\"ps5-package\"}", plan),
          "a plan id that would break the body is refused");

    char plan_request[64];
    const std::size_t plan_length = chimera::plan_body(plan_request, sizeof(plan_request), "PPSA01234");
    check(std::string_view(plan_request, plan_length) == "{\"titleId\":\"PPSA01234\"}", "plan body");
    check(chimera::plan_body(plan_request, sizeof(plan_request), "CUSA01234") == 0, "PS4 title is never planned");
    check(chimera::plan_body(plan_request, sizeof(plan_request), "PPSA0123\"") == 0, "no quote in the title");

    const chimera::Outcome done = chimera::parse_outcome("HTTP/1.1 200 OK\r\n\r\n{\"ok\":true,\"accepted\":true,\"kind\":\"build\",\"jobId\":\"j\",\"installed\":false}");
    check(done.accepted && done.build, "accepted build");
    const chimera::Outcome refused = chimera::parse_outcome("HTTP/1.1 409 Conflict\r\n\r\n{\"ok\":false,\"error\":\"x\",\"code\":\"COMPANION_PLAN_INVALID\"}");
    check(!refused.accepted && same(refused.code, "COMPANION_PLAN_INVALID"), "refusal code");
    check(same(chimera::parse_outcome("").code, "NO_ANSWER"), "no answer");
    check(!chimera::parse_outcome("HTTP/1.1 200 OK\r\n\r\n{\"ok\":true,\"accepted\":false}").accepted, "accepted must be true");

    // ---- Homebrew apps ----
    const chimera::Apps apps = chimera::parse_apps(
        "{\"ok\":true,\"protocol\":1,\"items\":["
        "{\"appId\":\"ps5-retroarch\",\"name\":\"PS5 RetroArch\",\"action\":\"update\",\"installed\":\"v3.0.0\",\"latest\":\"v4.0.0-beta-4\"},"
        "{\"appId\":\"prosperoeden\",\"name\":\"ProsperoEden\",\"action\":\"install\",\"installed\":\"\",\"latest\":\"v1.005.000\"},"
        "{\"appId\":\"bad id\",\"name\":\"Bad\",\"action\":\"install\",\"installed\":\"\",\"latest\":\"v1\"},"
        "{\"appId\":\"porpoise\",\"name\":\"Porpoise\",\"action\":\"in-app\",\"installed\":\"v4.4\",\"latest\":\"v4.5\"},"
        "{\"appId\":\"psflycast\",\"name\":\"PSFlyCast\",\"action\":\"current\",\"installed\":\"v1.3.5\",\"latest\":\"v1.3.5\"},"
        "{\"appId\":\"ps5x360\",\"name\":\"PS5X360\",\"installed\":\"\",\"latest\":\"\"},"
        "{\"appId\":\"xpsemu\",\"name\":\"XPSemu\",\"action\":\"remove\",\"installed\":\"v3.1\",\"latest\":\"v3.1\"}]}");
    check(apps.count == 6, "an app with an unusable id is left out");
    check(same(apps.items[0].app_id, "ps5-retroarch") && same(apps.items[0].name, "PS5 RetroArch") && same(apps.items[0].latest, "v4.0.0-beta-4")
              && apps.items[0].action == chimera::AppAction::update,
          "app to update");
    check(apps.items[1].action == chimera::AppAction::install, "app to install");
    check(same(apps.items[2].app_id, "porpoise") && apps.items[2].action == chimera::AppAction::in_app, "app that updates itself");
    check(apps.items[3].action == chimera::AppAction::current, "app that is current");
    check(apps.items[4].action == chimera::AppAction::none && apps.items[4].latest[0] == '\0',
          "a missing action is never borrowed from the next app");
    check(apps.items[5].action == chimera::AppAction::none, "an unknown action offers nothing");
    check(chimera::parse_apps("{\"items\":[]}").count == 0 && chimera::parse_apps("").count == 0, "empty app list");

    check(same(apps.items[0].systems, "") && !apps.items[0].icon, "no systems and no icon unless Chimera says so");
    {
        const chimera::Apps shown = chimera::parse_apps(
            "{\"items\":[{\"appId\":\"porpoise\",\"name\":\"Porpoise\",\"systems\":\"GameCube, Wii\",\"action\":\"in-app\",\"latest\":\"v4.5\",\"icon\":true},"
            "{\"appId\":\"prosperoeden\",\"name\":\"ProsperoEden\",\"action\":\"install\",\"latest\":\"v1\",\"icon\":false}]}");
        check(shown.count == 2 && shown.items[0].icon && same(shown.items[0].systems, "GameCube, Wii"), "icon and systems are read");
        check(!shown.items[1].icon && shown.items[1].systems[0] == '\0', "the second app borrows nothing");

        const chimera::Payloads overview = chimera::parse_payloads(
            "{\"ok\":true,\"items\":[{\"file\":\"etaHEN.bin\",\"source\":\"etaHEN\",\"version\":\"2.2b\",\"latest\":\"2.3b\",\"state\":\"update\",\"startup\":\"yes\"},"
            "{\"file\":\"websrv.elf\",\"source\":\"websrv\",\"version\":\"\",\"latest\":\"0.30\",\"state\":\"current\",\"startup\":\"no\"},"
            "{\"file\":\"last.elf\",\"source\":\"x\",\"version\":\"1\",\"latest\":\"1\"}],"
            "\"autoload\":{\"listed\":\"read\",\"steps\":[{\"step\":\"etaHEN.bin\",\"kind\":\"payload\"},{\"step\":\"Wait 2.0 s\",\"kind\":\"wait\"},{\"step\":\"kstuff.elf\"}]}}");
        check(overview.count == 3 && overview.step_count == 3 && overview.list == chimera::StartupList::read, "payloads and steps are counted apart");
        check(same(overview.items[0].file, "etaHEN.bin") && overview.items[0].update && overview.items[0].startup == chimera::Startup::yes
                  && same(overview.items[0].latest, "2.3b"),
              "a payload with an update that starts with the PS5");
        check(!overview.items[1].update && overview.items[1].startup == chimera::Startup::no && overview.items[1].version[0] == '\0', "a payload that does not start");
        check(!overview.items[2].update && overview.items[2].startup == chimera::Startup::unknown, "the last payload never reads the Startup list as its own");
        check(overview.steps[0].payload && !overview.steps[1].payload && !overview.steps[2].payload && same(overview.steps[1].label, "Wait 2.0 s"), "step kinds");
        check(chimera::parse_payloads("{\"items\":[],\"autoload\":{\"listed\":\"none\",\"steps\":[]}}").list == chimera::StartupList::none, "no Startup list");
        check(chimera::parse_payloads("{\"items\":[],\"autoload\":{\"listed\":\"unknown\",\"steps\":[]}}").list == chimera::StartupList::unknown
                  && chimera::parse_payloads("").list == chimera::StartupList::unknown,
              "an unread Startup list is unknown");

        chimera::Model pages;
        pages.status.link = Link::ok;
        pages.paired = true;
        pages.section = chimera::Section::apps;
        pages.in_rail = false;
        pages.apps_loaded = true;
        check(chimera::press(pages, chimera::button_l1) == chimera::Job::none && pages.apps_tab == 0, "L1 stops at the first page");
        check(chimera::press(pages, chimera::button_r1) == chimera::Job::payloads && pages.apps_tab == 1, "R1 opens Payloads and reads them");
        pages.payloads = overview;
        pages.payloads_loaded = true;
        check(chimera::press(pages, chimera::button_cross) == chimera::Job::action_plan && pages.screen == chimera::Screen::plan && same(pages.action, "startup")
                  && same(pages.action_target, overview.items[0].file),
              "Cross on a payload asks Chimera to plan Startup on or off");
        check(chimera::press(pages, chimera::button_circle) == chimera::Job::none && pages.screen == chimera::Screen::browse, "Circle leaves the plan");
        check(chimera::press(pages, chimera::button_down) == chimera::Job::none && pages.payload_selected == 1, "Down scrolls the payloads");
        check(chimera::press(pages, chimera::button_r1) == chimera::Job::none && pages.apps_tab == 2, "R1 opens Startup without asking again");
        check(chimera::press(pages, chimera::button_r1) == chimera::Job::roms && pages.apps_tab == chimera::roms_tab, "R1 opens ROMs and reads them");
        check(chimera::press(pages, chimera::button_r1) == chimera::Job::none && pages.apps_tab == chimera::roms_tab, "R1 stops at the last page");
        check(chimera::press(pages, chimera::button_l1) == chimera::Job::none && pages.apps_tab == 2, "L1 goes back to Startup");
        check(chimera::press(pages, chimera::button_down) == chimera::Job::none, "Startup does not scroll");
        check(chimera::press(pages, chimera::button_cross) == chimera::Job::action_plan && same(pages.action, "startup-previous") && pages.action_target[0] == '\0',
              "Cross on Startup asks for the previous list");
        pages.outcome.accepted = true;
        pages.screen = chimera::Screen::result;
        check(chimera::press(pages, chimera::button_cross) == chimera::Job::payloads && pages.action[0] == '\0' && pages.screen == chimera::Screen::browse,
              "after the action the lists are read again");
        check(chimera::press(pages, chimera::button_triangle) == chimera::Job::payloads, "Triangle reads the lists again");
        check(chimera::press(pages, chimera::button_l1) == chimera::Job::none && chimera::press(pages, chimera::button_l1) == chimera::Job::none && pages.apps_tab == 0,
              "L1 returns to Apps");
        check(chimera::icon_bytes == 27648, "the icon size both sides agree on");
    }

    {
        // ROMs (2026-11-20): systems, then one system's games for one emulator; Cross plans a copy.
        const chimera::Roms systems = chimera::parse_roms(
            "{\"available\":true,\"systems\":[{\"sid\":\"n64\",\"slabel\":\"Nintendo 64\",\"scount\":31},{\"sid\":\"bad id\",\"slabel\":\"X\",\"scount\":1},"
            "{\"sid\":\"switch2\",\"slabel\":\"Nintendo Switch 2\",\"scount\":1}],\"games\":[],\"emulators\":[],\"total\":0,\"offset\":0}");
        check(systems.available && systems.system_count == 2 && same(systems.systems[0].id, "n64") && same(systems.systems[0].label, "Nintendo 64")
                  && systems.systems[0].count == 31 && same(systems.systems[1].id, "switch2"),
              "systems are read and an id with other characters is left out");
        check(systems.chosen[0] == '\0' && systems.game_count == 0, "the system list has no games");
        check(!chimera::parse_roms("{\"available\":false,\"systems\":[]}").available, "no ROM library");

        const chimera::Roms games = chimera::parse_roms(
            "{\"available\":true,\"systems\":[{\"sid\":\"n64\",\"slabel\":\"Nintendo 64\",\"scount\":2}],\"chosen\":\"n64\",\"chosenLabel\":\"Nintendo 64\","
            "\"emulator\":\"mupen64plus-ps5\",\"emulators\":[{\"eid\":\"mupen64plus-ps5\",\"ename\":\"Mupen64Plus PS5\",\"einstalled\":true},"
            "{\"eid\":\"retroarch\",\"ename\":\"RetroArch\",\"einstalled\":false}],"
            "\"games\":[{\"gname\":\"Mario \\\"64\\\".z64\",\"gsize\":\"8 MB\",\"ghere\":true,\"gkey\":\"0123456789abcdef\"},"
            "{\"gname\":\"Zelda.z64\",\"gsize\":\"32 MB\",\"ghere\":false,\"gkey\":\"fedcba9876543210\"},{\"gname\":\"No key.z64\"}],\"total\":45,\"offset\":20}");
        check(same(games.chosen, "n64") && same(games.label, "Nintendo 64") && same(games.emulator, "mupen64plus-ps5"), "the chosen system and emulator");
        check(games.emulator_count == 2 && games.emulators[0].installed && !games.emulators[1].installed && same(games.emulators[1].name, "RetroArch"), "emulators and whether they are on the PS5");
        check(games.game_count == 2 && same(games.games[0].name, "Mario \"64\".z64") && games.games[0].here && same(games.games[0].size, "8 MB")
                  && !games.games[1].here && same(games.games[1].key, "fedcba9876543210"),
              "games with an escaped name; a game without a key is left out");
        check(games.total == 45 && games.offset == 20, "the page and the total");

        char path[128];
        check(chimera::roms_path(path, sizeof(path), "", "", 0) > 0 && same(path, "/api/companion/v1/roms"), "the system list path");
        check(chimera::roms_path(path, sizeof(path), "n64", "retroarch", 20) > 0 && same(path, "/api/companion/v1/roms?system=n64&emulator=retroarch&offset=20"), "a game page path");
        check(chimera::roms_path(path, sizeof(path), "n64", "", 0) > 0 && same(path, "/api/companion/v1/roms?system=n64&offset=0"), "Chimera picks the emulator");
        check(chimera::roms_path(path, sizeof(path), "n 64", "", 0) == 0 && chimera::roms_path(path, sizeof(path), "n64", "a&b", 0) == 0, "an id that could change the path is refused");
        char target[64];
        check(chimera::rom_target(target, sizeof(target), "n64", "soh-ps5", "0123456789abcdef") > 0 && same(target, "n64.soh-ps5.0123456789abcdef"), "the plan target");
        check(chimera::rom_target(target, sizeof(target), "n64", "soh.ps5", "0123456789abcdef") == 0 && target[0] == '\0', "a dot inside an id is refused");

        chimera::Model rom;
        rom.status.link = Link::ok;
        rom.paired = true;
        rom.section = chimera::Section::apps;
        rom.in_rail = false;
        rom.apps_tab = chimera::roms_tab;
        check(chimera::wanted(rom) == chimera::Job::roms, "an open ROMs page is read by itself");
        rom.roms = systems;
        rom.roms_loaded = true;
        check(chimera::press(rom, chimera::button_down) == chimera::Job::none && rom.rom_selected == 1, "Down moves through the systems");
        check(chimera::press(rom, chimera::button_up) == chimera::Job::none && rom.rom_selected == 0, "Up moves back");
        check(chimera::press(rom, chimera::button_cross) == chimera::Job::roms && same(rom.rom_system, "n64") && rom.rom_emulator[0] == '\0' && rom.rom_offset == 0,
              "Cross on a system asks for its games");
        rom.roms = games;
        check(chimera::press(rom, chimera::button_triangle) == chimera::Job::roms && same(rom.rom_emulator, "retroarch"), "Triangle asks for the next emulator");
        check(chimera::press(rom, chimera::button_square) == chimera::Job::roms && rom.rom_offset == 40, "Square asks for the next page");
        rom.roms.offset = 40;
        check(chimera::press(rom, chimera::button_square) == chimera::Job::roms && rom.rom_offset == 0, "after the last page Square starts again");
        check(chimera::press(rom, chimera::button_down) == chimera::Job::none && rom.rom_selected == 1, "Down moves through the games");
        check(chimera::press(rom, chimera::button_cross) == chimera::Job::action_plan && rom.screen == chimera::Screen::plan && same(rom.action, "rom")
                  && same(rom.action_target, "n64.mupen64plus-ps5.fedcba9876543210"),
              "Cross on a game asks Chimera to plan its copy");
        rom.screen = chimera::Screen::result;
        rom.outcome.accepted = true;
        check(chimera::press(rom, chimera::button_cross) == chimera::Job::roms && rom.screen == chimera::Screen::browse && rom.action[0] == '\0',
              "after the copy the games are read again");
        check(chimera::press(rom, chimera::button_circle) == chimera::Job::roms && rom.rom_system[0] == '\0' && rom.rom_selected == 0 && !rom.in_rail,
              "Circle goes back to the systems, not to the menu");
        check(chimera::press(rom, chimera::button_circle) == chimera::Job::none && rom.in_rail, "Circle on the systems goes to the menu");
        char body[160];
        check(chimera::action_plan_body(body, sizeof(body), "rom", "n64.mupen64plus-ps5.fedcba9876543210") > 0, "the plan request accepts the target");
    }

    {
        const chimera::Trophies read = chimera::parse_trophies(
            "{\"ok\":true,\"items\":[{\"game\":\"Astro Bot\",\"earned\":44,\"total\":44,\"platinum\":true},{\"game\":\"Returnal\",\"earned\":14,\"total\":31,\"platinum\":false},"
            "{\"game\":\"Odd\",\"earned\":9,\"total\":3},{\"game\":\"Last\"}],\"next\":20}");
        check(read.count == 4 && read.next == 20, "trophy rows and the next page");
        check(same(read.items[0].name, "Astro Bot") && read.items[0].earned == 44 && read.items[0].total == 44 && read.items[0].platinum, "a finished game");
        check(read.items[1].earned == 14 && read.items[1].total == 31 && !read.items[1].platinum, "a game in progress");
        check(read.items[2].earned == 3 && !read.items[2].platinum, "earned never passes the total, and no platinum is borrowed");
        check(read.items[3].earned == 0 && read.items[3].total == 0, "the last game does not read the page number as a count");
        check(chimera::parse_trophies("{\"items\":[],\"next\":null}").next == -1, "no further trophy page");

        const chimera::Saves kept = chimera::parse_saves(
            "{\"ok\":true,\"games\":31,\"lastCopy\":\"Today, 07:10\",\"items\":[{\"save\":\"Astro Bot\",\"when\":\"Today, 07:10\",\"state\":\"kept\"},"
            "{\"save\":\"Stray\",\"when\":\"4 days ago\",\"state\":\"checked\"},{\"save\":\"Bare\"}]}");
        check(kept.games == 31 && same(kept.last, "Today, 07:10") && kept.count == 3, "save summary");
        check(kept.items[0].state == chimera::SaveState::kept && same(kept.items[0].when, "Today, 07:10"), "a kept copy");
        check(kept.items[1].state == chimera::SaveState::checked, "a checked copy");
        check(kept.items[2].state == chimera::SaveState::unknown && kept.items[2].when[0] == '\0', "a bare row claims nothing");
        check(chimera::parse_saves("{\"games\":0,\"lastCopy\":\"\",\"items\":[]}").count == 0, "no save copies");

        const chimera::ConsoleInfo info = chimera::parse_console(
            "{\"ok\":true,\"state\":\"partly\",\"firmware\":\"9.60\",\"jailbreak\":\"Active\",\"helpers\":\"3 running\",\"missing\":\"Not running: ps5upload\",\"checked\":\"Today, 21:30\","
            "\"drives\":[{\"drive\":\"Internal\",\"space\":\"512 GB of 825 GB\",\"percent\":62},{\"drive\":\"USB\",\"space\":\"x\",\"percent\":250},{\"drive\":\"Bare\"}]}");
        check(info.state == chimera::ConsoleState::partly && same(info.firmware, "9.60") && same(info.jailbreak, "Active") && same(info.missing, "Not running: ps5upload"),
              "the PS5 answer");
        check(info.drive_count == 3 && info.drives[0].percent == 62 && same(info.drives[0].space, "512 GB of 825 GB"), "a drive");
        check(info.drives[1].percent == 100 && info.drives[2].percent == 0 && info.drives[2].space[0] == '\0', "a drive percentage stays within 100, and a bare drive claims nothing");
        const chimera::ConsoleInfo empty = chimera::parse_console("{\"state\":\"offline\",\"firmware\":\"\",\"jailbreak\":\"\",\"drives\":[]}");
        check(empty.state == chimera::ConsoleState::offline && empty.firmware[0] == '\0' && empty.drive_count == 0, "an unreachable PS5");
        check(chimera::parse_console("{\"state\":\"weird\"}").state == chimera::ConsoleState::unknown && chimera::parse_console("").state == chimera::ConsoleState::unknown,
              "an unknown state stays unknown");

        chimera::Model reading;
        reading.status.link = Link::ok;
        reading.paired = true;
        reading.section = chimera::Section::apps;
        check(chimera::press(reading, chimera::button_down) == chimera::Job::none && reading.section == chimera::Section::trophies, "Trophies follows Apps in the rail");
        check(chimera::press(reading, chimera::button_cross) == chimera::Job::trophies, "opening Trophies reads them");
        reading.trophies = read;
        reading.trophies_loaded = true;
        check(chimera::press(reading, chimera::button_cross) == chimera::Job::none && chimera::press(reading, chimera::button_down) == chimera::Job::none
                  && reading.trophy_selected == 1,
              "Trophies only scrolls");
        check(chimera::press(reading, chimera::button_triangle) == chimera::Job::trophies && reading.trophy_offset == 20, "Triangle reads the next trophy page");
        (void)chimera::press(reading, chimera::button_left);
        (void)chimera::press(reading, chimera::button_down);
        check(reading.section == chimera::Section::backups && chimera::press(reading, chimera::button_cross) == chimera::Job::saves, "opening Backups reads the copies");
        reading.saves_loaded = true;
        check(chimera::press(reading, chimera::button_cross) == chimera::Job::none, "Backups has no action");
        (void)chimera::press(reading, chimera::button_left);
        (void)chimera::press(reading, chimera::button_down);
        check(reading.section == chimera::Section::console && chimera::press(reading, chimera::button_cross) == chimera::Job::console, "opening PS5 asks Chimera");
        reading.console_loaded = true;
        (void)chimera::press(reading, chimera::button_left);
        check(chimera::press(reading, chimera::button_cross) == chimera::Job::console, "PS5 is asked again each time it is opened");
        check(chimera::section_count == 8, "eight parts in the rail");
    }

    {
        // Language: sent with every request, chosen in Settings, and every text has a Dutch one.
        char spoken[512];
        const std::size_t spoken_length = chimera::api_request(spoken, sizeof(spoken), "GET", "/x", "h", 1, "", "", "nl");
        check(std::string_view(spoken, spoken_length).find("Accept-Language: nl\r\n") != std::string_view::npos, "the language goes with the request");
        check(chimera::api_request(spoken, sizeof(spoken), "GET", "/x", "h", 1, "", "", "n\r") == 0 && chimera::api_request(spoken, sizeof(spoken), "GET", "/x", "h", 1, "", "", "NL") == 0,
              "only two lower-case letters are a language");
        check(same(chimera::ui::dutch_for("Settings"), "Instellingen") && same(chimera::ui::dutch_for("%d of %d"), "%d van %d"), "Dutch texts");
        check(same(chimera::ui::dutch_for("Returnal"), "Returnal"), "a name is never translated");
        chimera::Model choice;
        choice.status.link = Link::ok;
        choice.section = chimera::Section::settings;
        choice.in_rail = false;
        choice.trophies_loaded = true;
        check(!choice.dutch, "English is the default");
        check(chimera::press(choice, chimera::button_down) == chimera::Job::none && choice.settings_selected == 1, "Down reaches the language row");
        check(chimera::press(choice, chimera::button_cross) == chimera::Job::none && choice.dutch && !choice.trophies_loaded, "Cross switches to Dutch and forgets pages with ready text");
        check(chimera::press(choice, chimera::button_cross) == chimera::Job::none && !choice.dutch, "Cross switches back");
        check(chimera::press(choice, chimera::button_up) == chimera::Job::none && chimera::press(choice, chimera::button_cross) == chimera::Job::pair_start,
              "the first row still pairs");
    }

    {
        const chimera::Activity work = chimera::parse_activity(
            "{\"ok\":true,\"running\":2,\"failed\":1,\"items\":[{\"work\":\"Astro Bot\",\"kind\":\"running\",\"percent\":57,\"when\":\"\",\"note\":\"\"},"
            "{\"work\":\"Returnal\",\"kind\":\"waiting\",\"percent\":10,\"when\":\"\",\"note\":\"Waiting for the PS5 to come back\"},"
            "{\"work\":\"Demon's Souls\",\"kind\":\"failed\",\"percent\":140,\"when\":\"Today, 21:10\",\"note\":\"Not enough room\"},"
            "{\"work\":\"Stray\",\"kind\":\"done\",\"percent\":100,\"when\":\"Today, 19:42\",\"note\":\"\"},{\"work\":\"Bare\"}]}");
        check(work.running == 2 && work.failed == 1 && work.count == 5, "the work list and its counts");
        check(work.items[0].kind == chimera::WorkKind::running && work.items[0].percent == 57 && work.items[0].when[0] == '\0', "running work");
        check(work.items[1].kind == chimera::WorkKind::waiting && same(work.items[1].note, "Waiting for the PS5 to come back"), "waiting work says why");
        check(work.items[2].kind == chimera::WorkKind::failed && work.items[2].percent == 100 && same(work.items[2].when, "Today, 21:10"), "failed work, percent within 100");
        check(work.items[3].kind == chimera::WorkKind::done, "finished work");
        check(work.items[4].kind == chimera::WorkKind::waiting && work.items[4].percent == 0 && work.items[4].note[0] == '\0', "a bare row claims nothing");
        check(chimera::parse_activity("{\"running\":0,\"failed\":0,\"items\":[]}").count == 0, "an empty work list");

        const chimera::Library facts = chimera::parse_library(
            "{\"items\":[{\"titleId\":\"PPSA01234\",\"name\":\"One\",\"trophies\":\"14 of 31\",\"saveCopy\":\"Today, 07:10\",\"route\":\"ps5-package\"},"
            "{\"titleId\":\"PPSA01235\",\"name\":\"Two\",\"trophies\":\"\",\"saveCopy\":\"\",\"route\":\"ps5-package\"},{\"titleId\":\"PPSA01236\",\"name\":\"Three\",\"route\":\"ps5-package\"}]}");
        check(same(facts.items[0].trophies, "14 of 31") && same(facts.items[0].save_copy, "Today, 07:10"), "a game with trophies and a save copy");
        check(facts.items[1].trophies[0] == '\0' && facts.items[2].save_copy[0] == '\0', "games without them");

        chimera::Model watch;
        watch.status.link = Link::ok;
        check(chimera::press(watch, chimera::button_options) == chimera::Job::status && watch.section == chimera::Section::activity, "unpaired: Activity uses the status");
        watch.paired = true;
        (void)chimera::press(watch, chimera::button_left);
        check(chimera::press(watch, chimera::button_options) == chimera::Job::activity && !watch.in_rail, "paired: Options reads the work list");
        watch.activity = work;
        watch.activity_loaded = true;
        check(chimera::press(watch, chimera::button_down) == chimera::Job::none && watch.activity_selected == 1, "Down scrolls the work");
        check(chimera::press(watch, chimera::button_triangle) == chimera::Job::activity, "Triangle reads it again");
    }

    {
        const chimera::ServerAddress found = chimera::parse_server_file("{\"server\":\"192.0.2.10:1221\",\"build\":\"0123456789abcdef\"}\n");
        check(found.valid && same(found.host, "192.0.2.10") && found.port == 1221, "the address Chimera placed next to the app");
        check(chimera::parse_server_file("{\"server\":\"10.0.0.7:80\"}").port == 80, "a short address");
        check(same(chimera::parse_server_file("{\"server\":\"255.255.255.255:65535\"}").host, "255.255.255.255"), "the longest address fits");
        const char *bad[] = {"", "{}", "{\"server\":\"\"}", "{\"server\":\"192.0.2.10\"}", "{\"server\":\"192.0.2.10:\"}", "{\"server\":\"192.0.2:1221\"}",
                             "{\"server\":\"192.0.2.10.5:1221\"}", "{\"server\":\"256.0.2.10:1221\"}", "{\"server\":\"0.0.2.10:1221\"}", "{\"server\":\"192.0.2.10:0\"}",
                             "{\"server\":\"192.0.2.10:65536\"}", "{\"server\":\"192.0.2.10:1221 \"}", "{\"server\":\"192..2.10:1221\"}", "{\"server\":\"tower.local:1221\"}",
                             "{\"server\":\"192.0.2.10:1221/x\"}", "{\"server\":\"1920.0.2.100000:1\"}"};
        for (const char *text : bad)
            check(!chimera::parse_server_file(text).valid, text);
    }

    {
        // Motion: a still screen stays equal, a change starts a short motion, and then it rests.
        chimera::Model drawn;
        drawn.frame = chimera::opening_frames;
        chimera::Model view = drawn;
        chimera::follow(view, drawn, 100);
        check(view.motion.frame == chimera::motion_frames && view.pulse == 0, "a still screen has no motion");
        check(std::memcmp(&view, &drawn, sizeof(chimera::Model)) == 0, "and stays equal, so it is not drawn again");

        view = drawn;
        view.section = chimera::Section::games;
        chimera::follow(view, drawn, 101);
        check(view.motion.frame == 0 && view.motion.place && view.motion.from == chimera::Section::home, "a new part starts a motion from the old part");
        unsigned frames = 0;
        while (view.motion.frame < chimera::motion_frames && frames < 100)
        {
            drawn = view;
            chimera::follow(view, drawn, 102 + frames);
            ++frames;
        }
        check(frames == chimera::motion_frames, "the motion lasts its few frames");
        drawn = view;
        chimera::follow(view, drawn, 200);
        check(std::memcmp(&view, &drawn, sizeof(chimera::Model)) == 0, "after the motion the screen is still again");

        view.in_rail = false;
        view.selected = 3;
        chimera::follow(view, drawn, 201);
        check(view.motion.frame == 0 && !view.motion.place, "a new selection moves the selection only");

        chimera::Model opening;
        opening.frame = 3;
        chimera::Model next = opening;
        next.section = chimera::Section::apps;
        chimera::follow(next, opening, 3);
        check(next.motion.frame == chimera::motion_frames, "nothing else moves during the opening");

        // The waiting mark steps only while the screen in view is the one that waits.
        chimera::Model waiting = drawn;
        waiting.motion = chimera::Motion{};
        waiting.paired = true;
        waiting.section = chimera::Section::trophies;
        waiting.working = true;
        check(chimera::waiting_in_view(waiting), "an unread part that is being asked for waits");
        chimera::Model shown = waiting;
        chimera::follow(shown, waiting, 60);
        const unsigned first_pulse = shown.pulse;
        chimera::follow(shown, waiting, 66);
        check(first_pulse != 0 && shown.pulse != first_pulse, "the waiting mark steps");
        waiting.trophies_loaded = true;
        check(!chimera::waiting_in_view(waiting), "a read part does not wait while the status refreshes");
        waiting.section = chimera::Section::home;
        check(!chimera::waiting_in_view(waiting), "Home never shows a waiting mark");
    }

    {
        // Small actions: what the TV sends, what Chimera answers, and what the controller does.
        char sent[256];
        const std::size_t length = chimera::action_plan_body(sent, sizeof(sent), "startup", "kstuff-lite_1.6.elf");
        check(std::string_view(sent, length) == "{\"action\":\"startup\",\"target\":\"kstuff-lite_1.6.elf\"}", "the action request");
        check(chimera::action_plan_body(sent, sizeof(sent), "cheats", "") != 0, "an action without a target");
        check(chimera::action_plan_body(sent, sizeof(sent), "startup", "a\"b.elf") == 0 && chimera::action_plan_body(sent, sizeof(sent), "", "x.elf") == 0
                  && chimera::action_plan_body(sent, sizeof(sent), "startup", "../x.elf/..\\y") == 0,
              "nothing but plain names is sent");

        chimera::Plan small;
        check(chimera::parse_action_plan("{\"ok\":true,\"planId\":\"0123456789abcdef\",\"planToken\":\"00112233445566778899aabbccddeeff\",\"confirmCode\":\"4821\","
                                         "\"show\":{\"action\":\"startup\",\"headline\":\"Start klogsrv.elf with the PS5\",\"detail\":\"Chimera keeps the previous list.\",\"warning\":\"Next start.\"}}",
                                         small)
                  && small.action && same(small.headline, "Start klogsrv.elf with the PS5") && same(small.detail, "Chimera keeps the previous list.") && same(small.warning, "Next start."),
              "an action plan carries Chimera's own text");
        check(!chimera::parse_action_plan("{\"planId\":\"0123456789abcdef\",\"planToken\":\"00112233445566778899aabbccddeeff\",\"confirmCode\":\"4821\",\"show\":{}}", small) && !small.action,
              "a plan without a headline is no plan");
        check(!chimera::parse_action_plan("{\"planId\":\"0123456789abcdef\",\"planToken\":\"00112233445566778899aabbccddeeff\",\"confirmCode\":\"48x1\",\"show\":{\"headline\":\"x\"}}", small),
              "a confirmation code is digits only");

        const chimera::Outcome done = chimera::parse_outcome("HTTP/1.1 200 OK\r\n\r\n{\"ok\":true,\"accepted\":true,\"kind\":\"done\",\"message\":\"The Startup list was changed.\"}");
        check(done.accepted && done.done && same(done.message, "The Startup list was changed."), "a finished action says so in Chimera's words");
        const chimera::Outcome refused = chimera::parse_outcome("HTTP/1.1 409 Conflict\r\n\r\n{\"ok\":false,\"error\":\"Chimera needs kstuff.elf to reach this PS5.\",\"code\":\"STARTUP_NEEDED\"}");
        check(!refused.accepted && same(refused.code, "STARTUP_NEEDED") && same(refused.message, "Chimera needs kstuff.elf to reach this PS5."), "a refusal carries its reason");

        const chimera::Activity failed = chimera::parse_activity(
            "{\"running\":0,\"failed\":2,\"items\":[{\"work\":\"A\",\"kind\":\"failed\",\"id\":\"job-7\",\"again\":true,\"percent\":40,\"when\":\"\",\"note\":\"\"},"
            "{\"work\":\"B\",\"kind\":\"failed\",\"id\":\"job-8\",\"again\":false},{\"work\":\"C\",\"kind\":\"done\",\"id\":\"job-9\",\"again\":true},{\"work\":\"D\",\"kind\":\"failed\",\"again\":true}]}");
        check(failed.items[0].again && same(failed.items[0].id, "job-7") && !failed.items[1].again && !failed.items[2].again && !failed.items[3].again,
              "only failed work with a name that Chimera can try again is offered");

        chimera::Model work;
        work.status.link = Link::ok;
        work.paired = true;
        work.section = chimera::Section::activity;
        work.in_rail = false;
        work.activity = failed;
        work.activity_loaded = true;
        check(chimera::press(work, chimera::button_cross) == chimera::Job::action_plan && same(work.action, "again") && same(work.action_target, "job-7"), "Cross on failed work asks to try again");
        work.screen = chimera::Screen::browse;
        work.action[0] = '\0';
        work.activity_selected = 1;
        check(chimera::press(work, chimera::button_cross) == chimera::Job::activity && work.action[0] == '\0', "Cross on other work only reads the list again");
        work.screen = chimera::Screen::browse;
        check(chimera::press(work, chimera::button_square) == chimera::Job::none && work.action[0] == '\0', "Square does nothing while Claude control is off");
        std::memcpy(work.activity.claude, "control", 8);
        check(chimera::press(work, chimera::button_square) == chimera::Job::action_plan && same(work.action, "claude-off") && work.action_target[0] == '\0',
              "Square asks to turn Claude control off while it is on");

        chimera::Model choice;
        choice.status.link = Link::ok;
        choice.section = chimera::Section::settings;
        choice.in_rail = false;
        (void)chimera::press(choice, chimera::button_down);
        (void)chimera::press(choice, chimera::button_down);
        check(choice.settings_selected == 2 && chimera::press(choice, chimera::button_down) == chimera::Job::none && choice.settings_selected == 3
                  && chimera::press(choice, chimera::button_down) == chimera::Job::none && choice.settings_selected == 3,
              "Settings has four rows");
        check(chimera::press(choice, chimera::button_cross) == chimera::Job::pair_start, "unpaired, updating this app asks for pairing first");
        choice = chimera::Model{};
        choice.status.link = Link::ok;
        choice.paired = true;
        choice.section = chimera::Section::settings;
        choice.in_rail = false;
        choice.settings_selected = 3;
        check(chimera::press(choice, chimera::button_cross) == chimera::Job::action_plan && same(choice.action, "app") && choice.action_target[0] == '\0',
              "paired, Cross asks Chimera for a newer version of this app");
        choice = chimera::Model{};
        choice.status.link = Link::ok;
        choice.section = chimera::Section::settings;
        choice.in_rail = false;
        choice.settings_selected = 2;
        check(chimera::press(choice, chimera::button_cross) == chimera::Job::pair_start, "unpaired, the cheat files ask for pairing first");
        choice = chimera::Model{};
        choice.status.link = Link::ok;
        choice.paired = true;
        choice.section = chimera::Section::settings;
        choice.in_rail = false;
        choice.settings_selected = 2;
        check(chimera::press(choice, chimera::button_cross) == chimera::Job::action_plan && same(choice.action, "cheats"), "paired, Cross plans putting the cheat files on the PS5");
    }

    chimera::Plan app_plan;
    check(chimera::parse_app_plan("{\"ok\":true,\"planId\":\"0c0c0c0c0c0c0c0c\",\"planToken\":\"0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d\",\"confirmCode\":\"0007\",\"expiresAt\":5,"
                                  "\"show\":{\"appId\":\"ps5-retroarch\",\"name\":\"PS5 RetroArch\",\"action\":\"update\",\"releaseTag\":\"v4.0.0-beta-4\"}}",
                                  app_plan),
          "app plan read");
    check(app_plan.app && app_plan.update && same(app_plan.app_name, "PS5 RetroArch") && same(app_plan.release, "v4.0.0-beta-4")
              && same(app_plan.confirm_code, "0007"),
          "app plan fields");
    const std::size_t app_confirm_length = chimera::confirm_body(confirm, sizeof(confirm), app_plan);
    check(std::string_view(confirm, app_confirm_length)
              == "{\"planId\":\"0c0c0c0c0c0c0c0c\",\"planToken\":\"0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d\",\"confirmCode\":\"0007\"}",
          "an app plan is confirmed like a game plan");
    check(!chimera::parse_app_plan("{\"planId\":\"a\",\"planToken\":\"b\",\"confirmCode\":\"1234\",\"show\":{\"appId\":\"x\",\"name\":\"X\",\"action\":\"remove\"}}", app_plan)
              && !app_plan.app,
          "only install and update can be planned");
    check(!chimera::parse_plan("{\"planId\":\"a\",\"planToken\":\"b\",\"confirmCode\":\"1234\",\"show\":{\"appId\":\"x\",\"name\":\"X\",\"action\":\"install\"}}", plan),
          "an app plan is never read as a game plan");

    char app_request[64];
    const std::size_t app_request_length = chimera::app_plan_body(app_request, sizeof(app_request), "ps5-retroarch");
    check(std::string_view(app_request, app_request_length) == "{\"appId\":\"ps5-retroarch\"}", "app plan body");
    check(chimera::app_plan_body(app_request, sizeof(app_request), "a\"b") == 0 && chimera::app_plan_body(app_request, sizeof(app_request), "") == 0,
          "no quote and no empty app id");

    const chimera::Outcome placed = chimera::parse_outcome("HTTP/1.1 200 OK\r\n\r\n{\"ok\":true,\"accepted\":true,\"kind\":\"app\",\"jobId\":\"j\",\"installed\":false}");
    check(placed.accepted && placed.app && !placed.build, "accepted app");
    check(!done.app, "a build is not an app");

    // ---- Navigation: the rail, the parts and the confirm steps ----
    using chimera::Job;
    using chimera::Model;
    using chimera::Screen;
    using chimera::Section;
    {
        Model nav;
        nav.status.link = Link::ok;
        check(nav.in_rail && nav.section == Section::home, "the app opens on Home with the rail in hand");
        check(chimera::press(nav, chimera::button_up) == Job::none && nav.section == Section::home, "the rail stops at the top");
        check(chimera::press(nav, chimera::button_down) == Job::none && nav.section == Section::games, "unpaired: Games is shown without asking Chimera");
        check(chimera::press(nav, chimera::button_cross) == Job::none && !nav.in_rail, "Cross enters the part");
        check(chimera::press(nav, chimera::button_cross) == Job::pair_start && nav.section == Section::settings && nav.screen == Screen::pairing,
              "unpaired: Cross in Games starts pairing");
        check(chimera::press(nav, chimera::button_options) == Job::none && nav.screen == Screen::pairing, "Options does not leave the pairing code");
        check(chimera::press(nav, chimera::button_circle) == Job::none && nav.screen == Screen::browse && nav.section == Section::settings, "Circle leaves pairing");
        check(chimera::press(nav, chimera::button_left) == Job::none && nav.in_rail, "Left returns to the rail");
        for (int step = 0; step < 9; ++step)
            (void)chimera::press(nav, chimera::button_down);
        check(nav.section == Section::settings, "the rail stops at the bottom");
        check(chimera::press(nav, chimera::button_options) == Job::status && nav.section == Section::activity && !nav.in_rail, "Options opens Activity");
    }
    {
        Model nav;
        nav.status.link = Link::ok;
        nav.paired = true;
        check(chimera::press(nav, chimera::button_down) == Job::library && nav.section == Section::games, "paired: moving to Games reads the list");
        nav.library = library;
        nav.library_loaded = true;
        check(chimera::press(nav, chimera::button_right) == Job::none && !nav.in_rail, "Right enters a loaded list without asking again");
        check(chimera::press(nav, chimera::button_right) == Job::none && nav.selected == 1, "Right moves along the covers");
        check(chimera::press(nav, chimera::button_right) == Job::none && nav.selected == 1, "the row stops at its last game");
        check(chimera::press(nav, chimera::button_down) == Job::none && nav.selected == 1, "no row below, so Down stays");
        check(chimera::press(nav, chimera::button_left) == Job::none && nav.selected == 0 && !nav.in_rail, "Left moves back along the covers");
        check(chimera::press(nav, chimera::button_left) == Job::none && nav.in_rail, "Left on the first cover returns to the rail");
        (void)chimera::press(nav, chimera::button_right);
        (void)chimera::press(nav, chimera::button_right);
        check(!nav.in_rail && nav.selected == 1, "back in the grid on the second game");
        check(chimera::press(nav, chimera::button_cross) == Job::none && nav.screen == Screen::detail, "Cross opens the game page without asking Chimera");
        check(chimera::press(nav, chimera::button_circle) == Job::none && nav.screen == Screen::browse, "Circle leaves the game page");
        (void)chimera::press(nav, chimera::button_cross);
        check(chimera::press(nav, chimera::button_cross) == Job::plan, "Cross on the game page asks for a plan");
        nav.screen = Screen::plan;
        check(chimera::press(nav, chimera::button_cross) == Job::none, "no confirm without a plan");
        chimera::parse_plan("{\"planId\":\"0a0a\",\"planToken\":\"0b0b\",\"confirmCode\":\"0420\",\"titleId\":\"PPSB00002\",\"route\":\"ps5-package\"}", nav.plan);
        check(same(chimera::plan_name(nav), "Folder game"), "the plan shows the game name");
        check(chimera::press(nav, chimera::button_left) == Job::none && nav.screen == Screen::plan, "only Circle cancels a plan");
        check(chimera::press(nav, chimera::button_cross) == Job::confirm, "Cross confirms the plan");
        check(chimera::press(nav, chimera::button_circle) == Job::none && nav.screen == Screen::detail, "cancelling a game plan returns to the game page");
        nav.screen = Screen::result;
        check(chimera::press(nav, chimera::button_cross) == Job::library && nav.screen == Screen::browse, "the result returns to the game list");
        check(chimera::press(nav, chimera::button_circle) == Job::none && nav.in_rail, "Circle returns to the rail");
    }
    {
        Model nav;
        nav.status.link = Link::ok;
        nav.paired = true;
        nav.section = Section::apps;
        check(chimera::press(nav, chimera::button_cross) == Job::apps, "entering Apps asks Chimera to look at the PS5");
        nav.apps = apps;
        nav.apps_loaded = true;
        nav.app_selected = 3;
        check(chimera::press(nav, chimera::button_cross) == Job::none, "an app that is up to date cannot be chosen");
        nav.app_selected = 0;
        check(chimera::press(nav, chimera::button_cross) == Job::app_plan, "an app with an update can be chosen");
        nav.screen = Screen::result;
        nav.from_apps = true;
        check(chimera::press(nav, chimera::button_circle) == Job::apps, "the result returns to the app list");
    }
    {
        Model nav;
        nav.status.link = Link::unreachable;
        nav.in_rail = false;
        check(chimera::press(nav, chimera::button_cross) == Job::status && nav.section == Section::home, "without Chimera, Cross on Home tries again");
        nav.status.link = Link::ok;
        check(chimera::press(nav, chimera::button_cross) == Job::pair_start, "unpaired: the next step on Home is pairing");
        nav = Model{};
        nav.status.link = Link::ok;
        nav.paired = true;
        nav.in_rail = false;
        (void)chimera::press(nav, chimera::button_down);
        check(nav.home_selected == 1 && chimera::press(nav, chimera::button_cross) == Job::apps && nav.section == Section::apps, "the second Home card opens Apps");
    }

    {
        // A held direction repeats; other buttons do not.
        chimera::Hold hold;
        check(chimera::held(hold, chimera::button_down, 1000) == chimera::button_down, "a press counts at once");
        check(chimera::held(hold, chimera::button_down, 1016) == 0 && chimera::held(hold, chimera::button_down, 1399) == 0, "holding waits first");
        check(chimera::held(hold, chimera::button_down, 1400) == chimera::button_down, "then the direction counts again");
        check(chimera::held(hold, chimera::button_down, 1450) == 0 && chimera::held(hold, chimera::button_down, 1510) == chimera::button_down, "and steadily after that");
        check(chimera::held(hold, chimera::button_down | chimera::button_cross, 1700) == (chimera::button_down | chimera::button_cross)
                  && chimera::held(hold, chimera::button_down | chimera::button_cross, 5000) == chimera::button_down,
              "Cross held together with a direction counts once");
        check(chimera::held(hold, 0, 5100) == 0 && chimera::held(hold, chimera::button_cross, 5200) == chimera::button_cross && chimera::held(hold, chimera::button_cross, 9000) == 0,
              "Cross alone never repeats");
        hold = chimera::Hold{};
        (void)chimera::held(hold, chimera::button_right, 100);
        chimera::rest(hold);
        check(chimera::held(hold, chimera::button_right, 2000) == 0, "after a change of place the held direction rests");
        check(chimera::held(hold, 0, 2100) == 0 && chimera::held(hold, chimera::button_right, 2200) == chimera::button_right && chimera::held(hold, chimera::button_right, 2600) == chimera::button_right,
              "until it is let go and pressed again");
        hold = chimera::Hold{};
        (void)chimera::held(hold, chimera::button_up, 0xFFFFFF00u);
        check(chimera::held(hold, chimera::button_up, 0xFFFFFFF0u) == 0 && chimera::held(hold, chimera::button_up, 0x00000100u) == chimera::button_up, "the clock may wrap");
        hold = chimera::Hold{};
        (void)chimera::held(hold, chimera::button_up, 0);
        check(chimera::held(hold, chimera::button_left, 300) == chimera::button_left &&chimera::held(hold, chimera::button_left, 650) == 0 && chimera::held(hold, chimera::button_left, 700) == chimera::button_left,
              "another direction starts its own wait");

        check(chimera::stick_direction(128, 128) == 0 && chimera::stick_direction(160, 100) == 0 && chimera::stick_direction(0, 0) == 0, "a stick at rest, drifting, or not read does nothing");
        check(chimera::stick_direction(255, 128) == chimera::button_right && chimera::stick_direction(10, 128) == chimera::button_left && chimera::stick_direction(128, 5) == chimera::button_up
                  && chimera::stick_direction(128, 250) == chimera::button_down,
              "the stick gives the four directions");
        check(chimera::stick_direction(240, 220) == chimera::button_right && chimera::stick_direction(30, 10) == chimera::button_up, "only the stronger axis counts");

        check(chimera::seconds_left(120000, 0) == 120 && chimera::seconds_left(120000, 1) == 120 && chimera::seconds_left(120000, 119001) == 1 && chimera::seconds_left(120000, 120000) == 0
                  && chimera::seconds_left(120000, 500000) == 0,
              "the time left on a plan follows the clock");
    }

    {
        // Games: pages forward and back, and the list narrowed to updates.
        Model shelf;
        shelf.status.link = Link::ok;
        shelf.paired = true;
        shelf.section = Section::games;
        shelf.in_rail = false;
        shelf.library_loaded = true;
        shelf.library.count = 3;
        shelf.library.next = 20;
        check(chimera::press(shelf, chimera::button_l1) == Job::none && shelf.games_tab == 0, "L1 on the first list does nothing");
        check(chimera::press(shelf, chimera::button_triangle) == Job::library && shelf.offset == 20 && shelf.page_depth == 1, "Triangle reads the next page");
        check(!shelf.library_loaded && chimera::press(shelf, chimera::button_cross) == Job::none && shelf.screen == Screen::browse,
              "an in-flight page cannot open a game from the previous page");
        shelf.library_loaded = true;
        shelf.library.next = 47; // Chimera left some games out, so pages do not start at round numbers
        check(chimera::press(shelf, chimera::button_triangle) == Job::library && shelf.offset == 47 && shelf.page_depth == 2, "and the one after it");
        shelf.library_loaded = true;
        shelf.library.next = -1;
        check(chimera::press(shelf, chimera::button_triangle) == Job::library && shelf.offset == 0 && shelf.page_depth == 0, "Triangle on the last page starts again");
        shelf.offset = 20;
        shelf.page_depth = 1;
        check(chimera::press(shelf, chimera::button_square) == Job::library && shelf.updates_only && shelf.offset == 0 && shelf.page_depth == 0, "Square narrows the list to updates, from the start");
        shelf.library.count = 0;
        check(chimera::press(shelf, chimera::button_square) == Job::library && !shelf.updates_only, "Square on an empty list of updates shows all games again");
        shelf.library.count = 3;
        shelf.library_loaded = true;
        shelf.library.next = 20;
        shelf.page_depth = chimera::max_pages;
        shelf.offset = 900;
        check(chimera::press(shelf, chimera::button_triangle) == Job::library && shelf.page_depth == chimera::max_pages && shelf.offset == 20, "the memory of pages has an end");

        // L1 R1: the PS5 list, the PS4 list, and what is on this PS5.
        shelf.updates_only = true;
        shelf.selected = 2;
        check(chimera::press(shelf, chimera::button_r1) == Job::library && shelf.games_tab == 1 && shelf.offset == 0 && shelf.page_depth == 0 && !shelf.updates_only && shelf.selected == 0
                  && shelf.library.count == 0 && !shelf.library_loaded,
              "R1 opens the PS4 list from its start, without the games of the list before");
        check(chimera::press(shelf, chimera::button_square) == Job::library && shelf.updates_only, "the PS4 list can be narrowed to updates too");
        check(chimera::press(shelf, chimera::button_r1) == Job::library && shelf.games_tab == 2 && !shelf.updates_only, "R1 again shows what is on this PS5");
        check(chimera::press(shelf, chimera::button_square) == Job::none && !shelf.updates_only, "what is on this PS5 has no updates filter");
        check(chimera::press(shelf, chimera::button_r1) == Job::updates && shelf.games_tab == chimera::updates_tab && !shelf.game_updates_loaded,
              "the fourth list is Updates, read from PatchDL");
        check(chimera::press(shelf, chimera::button_r1) == Job::none && shelf.games_tab == chimera::updates_tab, "there is no fifth list");
        check(chimera::wanted(shelf) == Job::updates, "an open Updates page is read by itself");
        shelf.game_updates = chimera::parse_updates(
            "{\"running\":true,\"reviewed\":true,\"autostart\":\"yes\",\"note\":\"\",\"updates\":["
            "{\"uid\":\"PPSA01234\",\"uname\":\"Test Game\",\"ufrom\":\"01.000\",\"uto\":\"01.020\",\"usize\":\"2.0 GB\",\"ustate\":\"\",\"upercent\":0,\"ucan\":true},"
            "{\"uid\":\"PPSA05678\",\"uname\":\"Busy\",\"ufrom\":\"01.000\",\"uto\":\"01.010\",\"usize\":\"\",\"ustate\":\"Downloading\",\"upercent\":42,\"ucan\":false}]}");
        shelf.game_updates_loaded = true;
        check(shelf.game_updates.running && shelf.game_updates.autostart && shelf.game_updates.count == 2 && same(shelf.game_updates.rows[1].state, "Downloading")
                  && shelf.game_updates.rows[1].percent == 42 && shelf.game_updates.rows[0].can && !shelf.game_updates.rows[1].can,
              "the Updates answer is read");
        check(chimera::press(shelf, chimera::button_down) == Job::none && shelf.update_selected == 1, "Down moves through the updates");
        check(chimera::press(shelf, chimera::button_cross) == Job::none && shelf.screen == chimera::Screen::browse, "a running update cannot be started again");
        check(chimera::press(shelf, chimera::button_up) == Job::none && shelf.update_selected == 0, "Up moves back");
        check(chimera::press(shelf, chimera::button_cross) == Job::action_plan && same(shelf.action, "update") && same(shelf.action_target, "PPSA01234"),
              "Cross on a game asks Chimera to plan its update");
        shelf.screen = chimera::Screen::result;
        shelf.outcome.accepted = true;
        check(chimera::press(shelf, chimera::button_cross) == Job::updates && shelf.screen == chimera::Screen::browse, "after the plan the updates are read again");
        shelf.game_updates = chimera::parse_updates("{\"running\":false,\"reviewed\":false,\"autostart\":\"no\",\"note\":\"PatchDL is not running on this PS5.\",\"updates\":[]}");
        check(!shelf.game_updates.running && !shelf.game_updates.autostart && shelf.game_updates.count == 0 && same(shelf.game_updates.note, "PatchDL is not running on this PS5."),
              "an answer without PatchDL");
        check(chimera::press(shelf, chimera::button_cross) == Job::action_plan && same(shelf.action, "patchdl-start"), "Cross asks Chimera to start PatchDL");
        shelf.screen = chimera::Screen::browse;
        check(chimera::parse_updates("{\"running\":true,\"updates\":[{\"uid\":\"../etc\",\"uname\":\"x\"},{\"uid\":\"PPSA1\",\"uname\":\"y\"}]}").count == 0,
              "a title ID that is not one is passed over");
        check(chimera::press(shelf, chimera::button_l1) == Job::library && shelf.games_tab == 2, "L1 goes back to what is on this PS5");
        check(chimera::press(shelf, chimera::button_l1) == Job::library && shelf.games_tab == 1, "L1 goes back a list");

        // L2 R2: through the alphabet, from the start of the list.
        shelf.offset = 40;
        shelf.page_depth = 2;
        shelf.selected = 3;
        check(chimera::press(shelf, chimera::button_l2) == Job::none && shelf.games_letter == 0, "L2 before A does nothing");
        check(chimera::press(shelf, chimera::button_r2) == Job::library && shelf.games_letter == 'A' && shelf.offset == 0 && shelf.page_depth == 0 && shelf.selected == 0,
              "R2 starts the list at A, from its first page");
        check(chimera::press(shelf, chimera::button_r2) == Job::library && shelf.games_letter == 'B', "R2 again goes to B");
        check(chimera::press(shelf, chimera::button_l2) == Job::library && shelf.games_letter == 'A', "L2 goes back a letter");
        check(chimera::press(shelf, chimera::button_l2) == Job::library && shelf.games_letter == 0, "L2 on A shows the whole list again");
        shelf.games_letter = 'Z';
        check(chimera::press(shelf, chimera::button_r2) == Job::none && shelf.games_letter == 'Z', "there is no letter after Z");
        check(chimera::press(shelf, chimera::button_r1) == Job::library && shelf.games_letter == 0, "another list starts without a letter");
        check(chimera::press(shelf, chimera::button_l1) == Job::library && shelf.games_tab == 1, "and L1 returns to the PS4 list");
        shelf.paired = false;
        check(chimera::press(shelf, chimera::button_square) == Job::none && chimera::press(shelf, chimera::button_r1) == Job::none && chimera::press(shelf, chimera::button_triangle) == Job::none,
              "unpaired, the list keys do nothing");

        // Trophies: Cross opens one game, Square shows only the ones still to earn.
        {
            Model cup;
            cup.status.link = Link::ok;
            cup.paired = true;
            cup.section = Section::trophies;
            cup.in_rail = false;
            cup.trophies = chimera::parse_trophies("{\"items\":[{\"game\":\"Astro Bot\",\"titleId\":\"PPSA00001\",\"earned\":2,\"total\":3},{\"game\":\"No ID\",\"earned\":1,\"total\":1}],\"next\":null}");
            check(cup.trophies.count == 2 && same(cup.trophies.items[0].title_id, "PPSA00001") && cup.trophies.items[1].title_id[0] == '\0', "a trophy row says which game it is");
            cup.trophy_selected = 1;
            check(chimera::press(cup, chimera::button_cross) == Job::none && cup.screen == chimera::Screen::browse, "a row without a game cannot be opened");
            cup.trophy_selected = 0;
            cup.trophy_missing_only = true;
            check(chimera::press(cup, chimera::button_cross) == Job::trophy_game && cup.screen == chimera::Screen::trophy_game && same(cup.trophy_game_id, "PPSA00001")
                      && cup.trophy_game_offset == 0 && !cup.trophy_missing_only,
                  "Cross opens the trophies of that game, all of them, from the first");
            cup.trophy_game = chimera::parse_trophy_game("{\"game\":\"Astro Bot\",\"titleId\":\"PPSA00001\",\"earned\":2,\"total\":3,\"missing\":1,\"fromConsole\":true,\"items\":["
                                                         "{\"trophy\":\"All done\",\"about\":\"Earn every trophy\",\"grade\":\"platinum\",\"state\":\"earned\",\"when\":\"Today, 07:10\"},"
                                                         "{\"trophy\":\"Hidden trophy\",\"about\":\"You see it once you have it.\",\"grade\":\"gold\",\"state\":\"missing\",\"when\":\"\"},"
                                                         "{\"trophy\":\"Odd\",\"about\":\"\",\"grade\":\"wood\",\"state\":\"maybe\",\"when\":\"\"}],\"next\":20}");
            const chimera::TrophyGame &game = cup.trophy_game;
            check(same(game.game, "Astro Bot") && game.earned == 2 && game.total == 3 && game.missing == 1 && game.from_console && game.count == 3 && game.next == 20,
                  "the trophy page reads its game, counts and source");
            check(game.items[0].grade == chimera::TrophyGrade::platinum && game.items[0].state == chimera::TrophyState::earned && same(game.items[0].when, "Today, 07:10")
                      && game.items[1].grade == chimera::TrophyGrade::gold && game.items[1].state == chimera::TrophyState::missing && same(game.items[1].name, "Hidden trophy"),
                  "each trophy keeps its grade, state and time");
            check(game.items[2].grade == chimera::TrophyGrade::bronze && game.items[2].state == chimera::TrophyState::unknown, "an unknown grade or state is told plainly, not guessed up");
            const chimera::TrophyGame pictured = chimera::parse_trophy_game("{\"game\":\"G\",\"art\":\"PPSA00001\",\"cover\":true,\"earned\":9,\"total\":5,\"goldEarned\":3,\"goldTotal\":2,\"bronzeEarned\":1,\"bronzeTotal\":4,"
                                                                            "\"items\":[{\"trophy\":\"A\",\"grade\":\"gold\",\"state\":\"earned\",\"id\":7,\"icon\":true},{\"trophy\":\"B\",\"id\":8,\"icon\":false},{\"trophy\":\"C\",\"icon\":true}]}");
            check(pictured.cover && pictured.earned == 5 && pictured.grade_earned[2] == 2 && pictured.grade_total[2] == 2 && pictured.grade_earned[0] == 1 && pictured.grade_total[0] == 4 && pictured.grade_total[3] == 0,
                  "the page reads the cover and the count per grade, and never more earned than there are");
            check(pictured.items[0].id == 7 && pictured.items[0].icon && pictured.items[1].id == 8 && !pictured.items[1].icon && pictured.items[2].id == -1 && !pictured.items[2].icon,
                  "a trophy has an icon only when Chimera says so and it has a number");
            check(!chimera::parse_trophy_game("{\"game\":\"G\",\"cover\":true,\"items\":[]}").cover, "no cover without a game to ask it for");
            cup.trophy_game_loaded = true;
            check(chimera::press(cup, chimera::button_down) == Job::none && cup.trophy_game_selected == 1, "Down moves through the trophies");
            check(chimera::press(cup, chimera::button_triangle) == Job::trophy_game && cup.trophy_game_offset == 20 && cup.trophy_game_selected == 0, "Triangle reads the next page");
            check(chimera::press(cup, chimera::button_square) == Job::trophy_game && cup.trophy_missing_only && cup.trophy_game_offset == 0, "Square shows only the ones still to earn");
            cup.trophy_game.next = -1;
            check(chimera::press(cup, chimera::button_triangle) == Job::trophy_game && cup.trophy_game_offset == 0, "Triangle on the last page starts again");
            check(chimera::press(cup, chimera::button_circle) == Job::none && cup.screen == chimera::Screen::browse && cup.section == Section::trophies, "Circle goes back to the list of games");

            // Unlocking one trophy from the TV: only when Chimera offers it for a locked trophy.
            cup.trophy_game = chimera::parse_trophy_game("{\"game\":\"Astro Bot\",\"titleId\":\"PPSA00001\",\"fromConsole\":true,\"items\":["
                                                         "{\"trophy\":\"Earned\",\"grade\":\"bronze\",\"state\":\"earned\",\"id\":3,\"can\":true},"
                                                         "{\"trophy\":\"Locked\",\"grade\":\"gold\",\"state\":\"missing\",\"id\":17,\"can\":true},"
                                                         "{\"trophy\":\"All done\",\"grade\":\"platinum\",\"state\":\"missing\",\"id\":0,\"can\":true},"
                                                         "{\"trophy\":\"Not offered\",\"grade\":\"silver\",\"state\":\"missing\",\"id\":4}],\"next\":null}");
            check(!cup.trophy_game.items[0].can && cup.trophy_game.items[1].can && !cup.trophy_game.items[2].can && !cup.trophy_game.items[3].can,
                  "only a locked trophy Chimera offers can be unlocked, never an earned one or the platinum");
            cup.screen = chimera::Screen::trophy_game;
            cup.trophy_game_loaded = true;
            cup.trophy_game_selected = 0;
            check(chimera::press(cup, chimera::button_cross) == Job::none && cup.screen == chimera::Screen::trophy_game, "Cross on an earned trophy does nothing");
            cup.trophy_game_selected = 1;
            check(chimera::press(cup, chimera::button_cross) == Job::action_plan && cup.screen == chimera::Screen::plan && same(cup.action, "trophy") && same(cup.action_target, "PPSA00001.17") && cup.from_trophy,
                  "Cross on a locked trophy asks Chimera for a plan for exactly that trophy");
            check(chimera::press(cup, chimera::button_circle) == Job::none && cup.screen == chimera::Screen::trophy_game, "Circle on the plan goes back to the trophy page");
            check(chimera::press(cup, chimera::button_cross) == Job::action_plan && cup.screen == chimera::Screen::plan, "and Cross asks again");
            cup.screen = chimera::Screen::result;
            check(chimera::press(cup, chimera::button_cross) == Job::trophy_game && cup.screen == chimera::Screen::trophy_game && !cup.from_trophy,
                  "after the result the trophy page is read again");
            cup.trophy_game_selected = 3;
            check(chimera::press(cup, chimera::button_cross) == Job::none && cup.screen == chimera::Screen::trophy_game, "a trophy Chimera does not offer cannot be asked for");
        }

        // Play: Square on a game this PS5 has asks the controller loop to start it; nothing else.
        {
            Model game;
            game.status.link = Link::ok;
            game.paired = true;
            game.section = Section::games;
            game.in_rail = false;
            game.screen = chimera::Screen::detail;
            game.library.count = 2;
            std::memcpy(game.library.items[0].title_id, "PPSA00001", 10);
            game.library.items[0].on_console = true;
            game.library.items[0].view_only = true;
            std::memcpy(game.library.items[1].title_id, "PPSA00002", 10);
            game.library.items[1].view_only = true;
            check(chimera::playable(game.library.items[0]) && !chimera::playable(game.library.items[1]), "only a game this PS5 has can be played");
            game.selected = 1;
            check(chimera::press(game, chimera::button_square) == Job::none && game.launch_state == 0, "Square does nothing for a game that is not on this PS5");
            game.selected = 0;
            check(chimera::press(game, chimera::button_square) == Job::none && game.launch_state == 1 && same(game.launch_title, "PPSA00001") && game.screen == chimera::Screen::detail,
                  "Square asks to start the game, without a request to Chimera");
            game.launch_error = 7;
            check(chimera::press(game, chimera::button_square) == Job::none && game.launch_error == 7, "a second press while it is being asked changes nothing");
            game.library.items[1].update = true;
            check(chimera::playable(game.library.items[1]), "a game with an update waiting is on this PS5 too");
        }

        // Savegames: Cross asks for a new copy of the game in view, when Chimera named the game.
        {
            Model kept;
            kept.status.link = Link::ok;
            kept.paired = true;
            kept.section = Section::backups;
            kept.in_rail = false;
            kept.saves_loaded = true;
            kept.saves = chimera::parse_saves("{\"items\":[{\"save\":\"Astro Bot\",\"when\":\"Today\",\"state\":\"kept\",\"titleId\":\"PPSA00001\"},{\"save\":\"Old\",\"when\":\"\",\"state\":\"kept\",\"titleId\":\"../x\"}]}");
            check(kept.saves.count == 2 && same(kept.saves.items[0].title_id, "PPSA00001") && kept.saves.items[1].title_id[0] == '\0', "a save row names its game, only a real game ID");
            kept.save_selected = 1;
            check(chimera::press(kept, chimera::button_cross) == Job::none, "a row without a game cannot be copied");
            kept.save_selected = 0;
            check(chimera::press(kept, chimera::button_cross) == Job::action_plan && same(kept.action, "saves") && same(kept.action_target, "PPSA00001"),
                  "Cross asks Chimera for a plan to copy the saves of that game");
        }

        // A game that is only shown cannot be planned.
        Model shown;
        shown.status.link = Link::ok;
        shown.paired = true;
        shown.section = Section::games;
        shown.in_rail = false;
        shown.library = chimera::parse_library("{\"items\":[{\"titleId\":\"CUSA00001\",\"name\":\"Old\",\"state\":\"installed\",\"installed\":\"01.02\",\"packaged\":true,\"plan\":false},"
                                               "{\"titleId\":\"PPSA00002\",\"name\":\"Here\",\"state\":\"installed\",\"plan\":false},{\"titleId\":\"PPSA00003\",\"name\":\"Ready\",\"state\":\"new\",\"plan\":true},"
                                               "{\"titleId\":\"PPSA00004\",\"name\":\"From an older Chimera\",\"state\":\"new\"}],\"next\":null}");
        check(shown.library.count == 4 && same(shown.library.items[0].title_id, "CUSA00001") && shown.library.items[0].view_only && shown.library.items[0].packaged && shown.library.items[0].on_console
                  && same(shown.library.items[0].installed, "01.02"),
              "a PS4 game is listed, with what Chimera knows about it");
        check(shown.library.items[1].view_only && !shown.library.items[1].packaged && !shown.library.items[2].view_only && !shown.library.items[3].view_only,
              "only a game marked so is shown without an action");
        shown.screen = chimera::Screen::detail;
        shown.selected = 0;
        check(chimera::press(shown, chimera::button_cross) == Job::none && shown.screen == chimera::Screen::detail, "Cross does nothing on a game that is only shown");
        shown.selected = 2;
        check(chimera::press(shown, chimera::button_cross) == Job::plan, "and plans one that can be installed");

        // A PS5 game on the console Chimera has no package of: Cross asks Chimera to make one.
        Model made;
        made.status.link = Link::ok;
        made.paired = true;
        made.section = Section::games;
        made.in_rail = false;
        made.games_tab = 2;
        made.library = chimera::parse_library("{\"items\":[{\"titleId\":\"PPSA00002\",\"name\":\"Here\",\"state\":\"installed\",\"packaged\":false,\"make\":true,\"plan\":false},"
                                              "{\"titleId\":\"CUSA00001\",\"name\":\"Old\",\"state\":\"installed\",\"make\":true,\"plan\":false},"
                                              "{\"titleId\":\"PPSA00003\",\"name\":\"Ready\",\"state\":\"new\",\"make\":true,\"plan\":true}],\"next\":null}");
        check(made.library.count == 3 && made.library.items[0].can_make && !made.library.items[1].can_make && !made.library.items[2].can_make,
              "only a PS5 game that is shown without an install can be made into a package");
        made.screen = chimera::Screen::detail;
        made.selected = 0;
        check(chimera::press(made, chimera::button_cross) == Job::action_plan && made.screen == chimera::Screen::plan && same(made.action, "package") && same(made.action_target, "PPSA00002"),
              "Cross asks Chimera for a plan to make a .pkg of this game");

        char request[512];
        check(chimera::api_request(request, sizeof(request), "GET", "/api/companion/v1/library?offset=20&filter=update", "192.0.2.10", 1221, "abc", "") != 0, "the narrowed list is a valid request");

        // Pictures by game.
        chimera::Slots slots;
        check(chimera::find_slot(slots, "PPSA00001", 4) == -1 && chimera::find_slot(slots, "", 4) == -1, "an empty table knows no game");
        check(chimera::claim_slot(slots, "PPSA00001", 4) == 0 && chimera::claim_slot(slots, "PPSA00002", 4) == 1 && chimera::find_slot(slots, "PPSA00002", 4) == 1 && !slots.ready[1], "a game takes the next place, not ready yet");
        slots.ready[0] = true;
        check(chimera::claim_slot(slots, "PPSA00001", 4) == 0 && !slots.ready[0] && slots.next == 2, "a game that has a place keeps it");
        (void)chimera::claim_slot(slots, "PPSA00003", 4);
        (void)chimera::claim_slot(slots, "PPSA00004", 4);
        slots.ready[0] = true;
        check(chimera::claim_slot(slots, "PPSA00005", 4) == 0 && chimera::find_slot(slots, "PPSA00001", 4) == -1 && !slots.ready[0] && chimera::find_slot(slots, "PPSA00005", 4) == 0, "a full table gives the oldest place away");
        check(chimera::find_slot(slots, "PPSA00004", 3) == -1 && chimera::find_slot(slots, "PPSA00004", 4) == 3, "a search stays within its part of the table");
        chimera::Slots trophy_icons;
        const std::size_t long_key = chimera::claim_slot(trophy_icons, "PPSA00001:123", 4);
        check(chimera::find_slot(trophy_icons, "PPSA00001:123", 4) == static_cast<int>(long_key) && chimera::find_slot(trophy_icons, "PPSA00001:12", 4) == -1,
              "a trophy icon is kept by game and number, whole");
        check(chimera::status_every_ms(0, false) == 10000 && chimera::status_every_ms(119000, false) == 10000 && chimera::status_every_ms(121000, false) == 60000,
              "the status is asked every ten seconds, and once a minute after two minutes without a button");
        check(chimera::status_every_ms(3600000, true) == 10000, "the Activity page keeps following the work, also without a button");
        check(chimera::status_every_ms(0, true, true) == 3000 && chimera::status_every_ms(0, false, true) == 5000,
              "active work polls faster on Activity (3s) and Home (5s)");

        static std::uint8_t big[chimera::cover_bytes];
        for (int y = 0; y < chimera::cover_height; ++y)
            for (int x = 0; x < chimera::cover_width; ++x)
            {
                std::uint8_t *at = big + (static_cast<std::size_t>(y) * chimera::cover_width + static_cast<std::size_t>(x)) * 3;
                at[0] = x < chimera::cover_width / 2 ? 200 : 0;
                at[1] = y < chimera::cover_height / 2 ? 100 : 0;
                at[2] = 7;
            }
        std::uint8_t small[chimera::thumb_bytes];
        chimera::shrink_cover(big, small);
        const auto at = [&small](int x, int y) { return small + (static_cast<std::size_t>(y) * chimera::thumb_width + static_cast<std::size_t>(x)) * 3; };
        check(at(0, 0)[0] == 200 && at(0, 0)[1] == 100 && at(0, 0)[2] == 7 && at(chimera::thumb_width - 1, 0)[0] == 0 && at(chimera::thumb_width - 1, chimera::thumb_height - 1)[1] == 0
                  && at(0, chimera::thumb_height - 1)[0] == 200 && at(chimera::thumb_width - 1, chimera::thumb_height - 1)[2] == 7,
              "a small cover keeps the picture of the large one");

        // The cover a row may show.
        const chimera::Trophies cups = chimera::parse_trophies("{\"items\":[{\"game\":\"A\",\"earned\":1,\"total\":2,\"platinum\":false,\"art\":\"PPSA00002\"},{\"game\":\"B\",\"earned\":0,\"total\":2,\"platinum\":false},"
                                                               "{\"game\":\"C\",\"earned\":0,\"total\":2,\"platinum\":false,\"art\":\"../../etc\"}],\"next\":null}");
        check(cups.count == 3 && same(cups.items[0].art, "PPSA00002") && cups.items[1].art[0] == '\0' && cups.items[2].art[0] == '\0', "a trophy row names its cover, and only a game ID counts");
        const chimera::Saves kept = chimera::parse_saves("{\"games\":2,\"lastCopy\":\"\",\"items\":[{\"save\":\"A\",\"when\":\"x\",\"state\":\"kept\",\"art\":\"CUSA00001\"},{\"save\":\"B\",\"when\":\"x\",\"state\":\"kept\"}]}");
        check(kept.count == 2 && same(kept.items[0].art, "CUSA00001") && kept.items[1].art[0] == '\0', "a save row names its cover");
        const chimera::Activity busy = chimera::parse_activity("{\"running\":1,\"failed\":0,\"items\":[{\"work\":\"A\",\"kind\":\"running\",\"percent\":5,\"art\":\"PPSA00002\"},{\"work\":\"art\",\"kind\":\"done\"}]}");
        check(busy.count == 2 && same(busy.items[0].art, "PPSA00002") && busy.items[1].art[0] == '\0', "work for a game names its cover");
        check(chimera::is_game_id("CUSA00001") && !chimera::is_game_id("cusa00001") && !chimera::is_game_id("PPSA0000") && !chimera::is_game_id("PPSA0000X"), "what counts as a game ID");
    }

    {
        // Not paired: the pairing screen opens by itself, once, when Chimera answers.
        Model fresh;
        fresh.configured = true;
        fresh.section = Section::home;
        check(!chimera::offer_pairing(fresh) && fresh.screen == chimera::Screen::browse, "no answer from Chimera yet, no pairing screen");
        fresh.status.link = Link::ok;
        fresh.pairing_failed = true;
        fresh.pairing_code = 308;
        check(chimera::offer_pairing(fresh) && fresh.screen == chimera::Screen::pairing && fresh.section == Section::home && !fresh.pairing_failed && fresh.pairing_code == 0,
              "the first answer opens the pairing screen on the part that was open");
        check(chimera::press(fresh, chimera::button_circle) == Job::none && fresh.screen == chimera::Screen::browse, "Circle leaves it");
        check(!chimera::offer_pairing(fresh), "it is offered once, not after every status");
        Model known;
        known.configured = true;
        known.status.link = Link::ok;
        known.paired = true;
        check(!chimera::offer_pairing(known), "a paired app is not asked to pair");
        Model unset;
        unset.status.link = Link::ok;
        unset.configured = false;
        check(!chimera::offer_pairing(unset), "an app without an address is not asked to pair");
        Model asked;
        asked.configured = true;
        asked.status.link = Link::ok;
        asked.screen = chimera::Screen::pairing;
        asked.pairing_failed = true;
        asked.pairing_code = chimera::pairing_expired;
        check(chimera::press(asked, chimera::button_cross) == Job::pair_start && !asked.pairing_failed && asked.pairing_code == 0, "a new code forgets why the last one failed");
    }

    {
        // Every part is read by itself: the one in view first, then the others, each once.
        Model all;
        all.configured = true;
        check(chimera::wanted(all) == Job::none, "nothing is read before Chimera answers");
        all.status.link = Link::ok;
        check(chimera::wanted(all) == Job::none, "nothing is read before pairing");
        all.paired = true;
        all.section = Section::trophies;
        check(chimera::wanted(all) == Job::trophies, "the part in view comes first");
        all.trophies_loaded = true;
        check(chimera::wanted(all) == Job::library, "then the games");
        all.library_loaded = true;
        check(chimera::wanted(all) == Job::saves, "then the save copies");
        all.saves_error = 404;
        check(chimera::wanted(all) == Job::console, "a part Chimera refused is not asked again");
        all.console_loaded = true;
        all.apps_loaded = true;
        all.payloads_loaded = true;
        check(chimera::wanted(all) == Job::activity, "the work list is the last");
        all.activity_loaded = true;
        check(chimera::wanted(all) == Job::none, "and then the app is quiet");
        all.apps_loaded = false;
        all.section = Section::apps;
        all.apps_tab = 1;
        all.payloads_loaded = false;
        check(chimera::wanted(all) == Job::payloads, "in Apps the open tab comes first");
        all.screen = chimera::Screen::plan;
        check(chimera::wanted(all) == Job::none, "nothing is read behind a question");
    }

    if (failures == 0)
        std::printf("companion core: all checks passed\n");
    return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
