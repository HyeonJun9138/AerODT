#pragma once

// The decks of the vertiports a cockpit can stand on, as its page draws them: checked here, met by the wheels in the aircraft
// library.

#include <array>
#include <cstddef>
#include <optional>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/mission/cockpit_motion.hpp"

namespace aerodt::solutions::aam::mission {

struct ContactDeck {
  std::vector<std::array<double, 2>> outline_m;  // north, east of the start point
  double down_m{};                               // the height of the deck, below the start point
};

// Reads `[{"height_m": 80, "outline": [[longitude, latitude], ...]}, ...]`. Throws std::invalid_argument with what is wrong
// with the first deck that is none.
[[nodiscard]] std::vector<ContactDeck> ReadContactDecks(const foundation::records::Json& value, const Geodetic& origin);

struct DepartureSurface {
  Geodetic origin;                  // where the flight starts: on the deck, or at the given height without one
  std::optional<std::size_t> deck;  // which of the decks that is; nothing when neither plan nor request names one
  std::vector<ContactDeck> decks;   // measured from there
};

// Use the same validated deck for the first position of the wheels and the contact planes of the aircraft library.
//
// The altitude of a scenario, kept from the terrain, can differ from the deck that is drawn in this session. That is settled
// here, before the library is loaded, never by moving a body that flies already or by overriding its contact flag. Throws
// std::invalid_argument with the text for the pilot when the plan starts at a deck the page did not send, or beside it.
[[nodiscard]] DepartureSurface FindDepartureSurface(const foundation::records::Json& plan, double altitude_m,
                                                    const foundation::records::Json& decks);

}  // namespace aerodt::solutions::aam::mission
