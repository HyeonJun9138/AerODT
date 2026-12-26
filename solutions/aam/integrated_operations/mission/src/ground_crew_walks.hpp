#pragma once

// Metres and headings between places on the map, and the segments of a crew member's timeline. For the sources of ground_crew.hpp.

#include <optional>
#include <string_view>
#include <vector>

#include "aerodt/solutions/aam/mission/ground_crew.hpp"

namespace aerodt::solutions::aam::mission::crew_walks {

[[nodiscard]] double Metres(const LonLat& a, const LonLat& b);
[[nodiscard]] double Bearing(const LonLat& a, const LonLat& b);
[[nodiscard]] double LengthOf(const std::vector<LonLat>& path);
[[nodiscard]] LonLat Rounded(const LonLat& place);  // to 8 decimals

// A walk along `path` at `speed_mps`, starting at day time `t0_s`.
[[nodiscard]] CrewSegment Moving(std::string_view action, double t0_s, std::vector<LonLat> path, double speed_mps, bool cable = false);
// Standing at `point` from t0 to t1 (nothing: until further notice).
[[nodiscard]] CrewSegment Standing(std::string_view action, double t0_s, std::optional<double> t1_s, const LonLat& point, double heading_deg);

// The stair hand's part in one boarding or getting off that starts at day time `t0_s`: out to the stair (getting off: from
// where they were waiting), there while people pass, back into the lounge once the stair is folded. The same times as
// passenger_boarding.js crewAt. Nothing when nobody can walk there.
[[nodiscard]] std::vector<CrewSegment> StairSegments(const StairPlan& plan, double t0_s);
// An arriving aircraft's stair hand: out of the lounge as it taxis in, waiting a few metres short of the stair.
[[nodiscard]] std::vector<CrewSegment> StairWait(const StairPlan& plan, double t0_s, const LonLat& facing);

}  // namespace aerodt::solutions::aam::mission::crew_walks
