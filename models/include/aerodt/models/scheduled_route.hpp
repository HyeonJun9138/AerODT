#pragma once

// The waypoints that a schedule names for a flight as a way through the network, and the cruise in the right-hand half of
// its corridor.
//
// This is planning geometry, not separation assurance or vehicle dynamics. The waypoints and the shared network stay as
// they are.

#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/models/route_network.hpp"

namespace aerodt::models {

// The way through the places called `names` (by id or by name) from the pad `start` to the pad `goal`. The schedule
// decides it: it may follow a link against its direction, or pass between places that no link joins.
// One of `provisional_names` that the map does not have is put midway between its two neighbours.
// Throws std::invalid_argument, with the text the operator reads, when the names are no such way.
[[nodiscard]] ResolvedAirPath ResolveRoute(const RouteNetwork& network, std::span<const std::string> names,
                                           std::string_view start, std::string_view goal,
                                           std::span<const std::string> provisional_names = {});

// The centre of the right-hand half of an ordinary 300 m corridor. The caller caps this at one quarter of the actual
// corridor width, never outside it.
inline constexpr double kRightOffsetM = 75.0;
inline constexpr double kMergeLengthM = 300.0;

// The same way flown `offset_m` right of the centreline, seen in the direction of flight. Miter joins are bounded to twice
// the offset. The first and the last place are kept, and the lane is entered and left over 300 m, so takeoff and descent do
// not jump.
[[nodiscard]] std::vector<foundation::geodesy::Geodetic> RightCruise(std::span<const foundation::geodesy::Geodetic> points,
                                                                     double offset_m = kRightOffsetM);

// The lane from deck to deck: what climbs away from a port and what descends to it use the same corridor in both directions,
// and on its centreline each would keep the other waiting. The climb comes into the lane, and the descent leaves it, over the
// last stretch at the deck. Round a bend it keeps as far from both stretches. The cruise does not depend on the pads: where a
// climb or a descent of one stretch meets it, that one counts as if it came from the middle of the deck.
inline constexpr double kDeckMergeLengthM = 500.0;
struct AirLegs {
  std::vector<foundation::geodesy::Geodetic> climb;
  std::vector<foundation::geodesy::Geodetic> cruise;
  std::vector<foundation::geodesy::Geodetic> descent;
};
struct DeckPair {
  foundation::geodesy::Geodetic departure;
  foundation::geodesy::Geodetic arrival;
};
[[nodiscard]] AirLegs RightLane(const AirLegs& centreline, const DeckPair& decks, double offset_m = kRightOffsetM);

}  // namespace aerodt::models
