#pragma once

// What a height of a route or a plan is measured from.
//
// Heights are left as they were designed. A waypoint at 1,000 ft over the ground is over whatever ground is under it, and a
// deck is its vertiport's platform over the terrain it stands on. Neither is known without the terrain, so every height
// carries its datum, and whoever has the terrain adds what is under it. A plan that did so itself without the terrain would
// put the aircraft at sea level over a hill.

#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>

namespace aerodt::models {

struct HeightDatum {
  enum class Kind { kSeaLevel, kGround, kDeck };

  Kind kind{Kind::kGround};
  std::string vertiport;  // of kDeck: whose platform

  [[nodiscard]] static HeightDatum SeaLevel() { return {Kind::kSeaLevel, {}}; }
  [[nodiscard]] static HeightDatum Ground() { return {Kind::kGround, {}}; }
  [[nodiscard]] static HeightDatum Deck(std::string_view vertiport) { return {Kind::kDeck, std::string(vertiport)}; }

  // As routes and plans are stored: "msl", "agl" or "deck:VP001".
  [[nodiscard]] static HeightDatum FromText(std::string_view text) {
    if (text == "msl") return SeaLevel();
    if (text == "agl") return Ground();
    if (text.substr(0, 5) == "deck:") return Deck(text.substr(5));
    throw std::invalid_argument("datum: msl, agl or deck:<vertiport> expected");
  }
  [[nodiscard]] std::string Text() const {
    return kind == Kind::kSeaLevel ? "msl" : kind == Kind::kGround ? "agl" : "deck:" + vertiport;
  }

  friend bool operator==(const HeightDatum&, const HeightDatum&) = default;
};

}  // namespace aerodt::models
