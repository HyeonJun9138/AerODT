#pragma once

// Points and lines on a deck, and the pockets beside them where a carrier robot waits. For the sources of skid_transport.hpp.

#include <string_view>
#include <vector>

#include "aerodt/engine/simulation/skid_transport.hpp"

namespace aerodt::engine::simulation::deck_line {

// (north, east) of length 1.
[[nodiscard]] GroundPoint Unit(double heading_deg);
[[nodiscard]] GroundPoint Moved(const GroundPoint& point, const GroundPoint& along, double metres);
[[nodiscard]] GroundPoint Between(const GroundPoint& a, const GroundPoint& b, double share);
[[nodiscard]] double Metres(const GroundPoint& a, const GroundPoint& b);
[[nodiscard]] double Bearing(const GroundPoint& from, const GroundPoint& to);

// The metres to each point of a line, and the place after so many metres.
[[nodiscard]] std::vector<double> MarksOf(const std::vector<GroundPoint>& line);
[[nodiscard]] GroundPoint PointAt(const std::vector<GroundPoint>& line, const std::vector<double>& marks_m, double metres);

// A stand, a pad or a junction of the taxiways. Throws MissingField when there is none of this name.
[[nodiscard]] GroundPoint NodeAt(const CarrierDeck& deck, std::string_view id);

struct Pocket {
  GroundPoint point_m;
  double join_m{};  // where the robot's way meets the line
};
// Pull off the gate branch, out of the through lane, clear of neighbouring facilities. The line begins at the gate.
[[nodiscard]] Pocket PocketBeside(const std::vector<GroundPoint>& line, const std::vector<double>& marks_m, const CarrierDeck& deck);

}  // namespace aerodt::engine::simulation::deck_line
