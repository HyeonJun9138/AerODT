#pragma once

// A course over the ground of straight legs and arcs, as the KP-2 flights between the two pads fly it: the tests of its turns,
// the line the map draws, and the heading that keeps an aircraft on a leg.

#include <cstddef>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// The way to a waypoint when it is no straight line: a part of a circle that ends there.
struct RouteArc {
  double north_m{};  // of its centre
  double east_m{};
  double radius_m{};
  double sweep_deg{};  // positive turns right
};

struct RouteWaypoint {
  std::string id;
  std::string label;
  std::string label_en;
  double north_m{};
  double east_m{};
  double altitude_m{};
  std::optional<RouteArc> arc;

  [[nodiscard]] static RouteWaypoint FromRecord(const foundation::records::Json& record);
};

struct TurnCheck {
  double height_m{};
  double airspeed_mps{};
  double sweep_deg{};
  int direction{1};  // of the first turn, 1 right and -1 left
  double lateral_accel_mps2{2.4};
};

// An outbound reversal, then two opposite turns that touch each other and end on the line to the pad, and the pad.
[[nodiscard]] std::vector<RouteWaypoint> TurnWaypoints(const RouteWaypoint& pad, const TurnCheck& check);

struct GroundTrackPoint {
  double north_m{};
  double east_m{};
  double altitude_m{};
  std::size_t leg{};   // the waypoint it leads to, or stands on
  bool at_waypoint{};  // not on the way along an arc
};

inline constexpr double kGroundTrackStepDeg = 5.0;
inline constexpr double kPadLineM = 0.25;  // the line begins and ends this far above the pads

// The legs for the map, with the exact ends of the arcs, from the pad to the arrival above the other one. Throws
// std::out_of_range without waypoints.
[[nodiscard]] std::vector<GroundTrackPoint> GroundTrack(std::span<const RouteWaypoint> waypoints,
                                                        double step_deg = kGroundTrackStepDeg);

// How to fly a leg from here.
struct LegGuidance {
  double heading_deg{};
  double distance_m{};  // to the waypoint
  bool passed{};
  double turn_rate_deg_s{};    // that the arc asks for by itself
  double speed_offset_mps{};  // of the airspeed, never faster: a following wind widens a turn
};

// Tracks the line or the arc over the ground and notices when the cross-section at its end is passed. `airspeed_mps` is the one
// the aircraft flies this course at, `measured_mps` the one it has now.
[[nodiscard]] LegGuidance TurnLeg(std::span<const RouteWaypoint> waypoints, std::size_t index,
                                  const engine::contracts::AircraftState& state, double measured_mps, double airspeed_mps,
                                  const engine::contracts::WindVelocity& wind_mps);

}  // namespace aerodt::solutions::aam::flight_simulation
