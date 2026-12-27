#pragma once

// How busy the air over a deck will be, seen from the gates.
//
// An aircraft that would have to wait over its destination waits on its stand instead, where that costs no charge. One that would
// stand on its pad for long stays at its gate, and the landings have the pad. The order over the deck is not planned here
// (deck_plan.hpp): this only says how long somebody would have to wait who comes at a given time.

#include <array>
#include <cstddef>
#include <span>
#include <string>

namespace aerodt::engine::simulation {

// One movement over a deck, by the time it could begin if nobody else were there. Seconds of the day.
struct DeckUse {
  double from_s{};
  bool lands{};
  bool begun{};  // it has had its turn, at from_s
  std::string pad;
};

// How long after the beginning of one movement the next one may begin. The ways to its pads make every deck another one: the
// numbers come from the ways that were planned over it, and those it starts with are common ones.
class DeckSpacing {
 public:
  void Learn(bool first_lands, bool second_lands, bool same_pad, double seconds);
  [[nodiscard]] double After(const DeckUse& first, const DeckUse& second) const;

 private:
  [[nodiscard]] static std::size_t At(bool first_lands, bool second_lands, bool same_pad) {
    return 4U * static_cast<std::size_t>(first_lands) + 2U * static_cast<std::size_t>(second_lands) +
           static_cast<std::size_t>(same_pad);
  }
  std::array<double, 8> seconds_{55.0, 75.0, 90.0, 100.0, 170.0, 190.0, 90.0, 155.0};
};

// When a movement begins that lets everybody pass who could begin before it. `before`: in the order of from_s.
[[nodiscard]] double BeginsBehind(std::span<const DeckUse> before, const DeckUse& own, const DeckSpacing& spacing, double now_s);

}  // namespace aerodt::engine::simulation
