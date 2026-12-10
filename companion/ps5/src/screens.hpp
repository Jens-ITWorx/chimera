/*
 * Chimera companion for PS5 - the TV screens.
 * Copyright (C) 2026 Chimera contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#pragma once

#include "app_model.hpp"
#include "surface.hpp"

namespace chimera::ui
{
constexpr const char *app_version = "0.6";

// Draws the whole frame for the model: the rail, the chosen part and the button hints.
// covers: max_titles pictures of cover_bytes each, in list order, or nullptr when there is no room
// for them; a picture is only read when the model says it has arrived.
// icons: max_titles pictures of icon_bytes each, in app list order, under the same rule.
// thumbs: the small covers named in model.thumbs, thumb_bytes each; may be null.
// trophy_cover: the cover of the game open in Trophies (cover_bytes), or null until it has arrived.
// trophy_icons: max_titles icons of icon_bytes each, in the order of that page; read when the model says so.
void draw_frame(Surface &surface, const Model &model, const std::uint8_t *covers, const std::uint8_t *icons, const std::uint8_t *thumbs = nullptr,
                const std::uint8_t *trophy_cover = nullptr, const std::uint8_t *trophy_icons = nullptr) noexcept;
} // namespace chimera::ui
