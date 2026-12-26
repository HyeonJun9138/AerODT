#pragma once

// The legs of a VehicleTwin test route, from the Jamsil vertiport's take-off pad to the landing pad
// of the selected vertiport. The site itself (vertiports, fixes, files) is read in seoul_site.py.

#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/foundation/geodesy/ground_point.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// K-UAM's corridors lie between 300 and 600 m above ground; the flight is refused a climb past this.
inline constexpr double kCeilingM = 700.0;
// The last bend is flown at the approach speed (VdtProfileFlight.approach_speed_mps) and this
// lateral acceleration, the others at the cruise speed and the gentler one.
inline constexpr double kFinalTurnAccelMps2 = 3.0;
inline constexpr double kRouteTurnAccelMps2 = 2.4;

// Here a place on the ground is given in metres from the pad the flight leaves.
using foundation::geodesy::GroundPoint;
[[nodiscard]] double GroundDistance(const GroundPoint& a, const GroundPoint& b);

// A named corner of the route; the last one is the pad the flight ends on.
struct RouteCorner {
  std::string id;
  std::string label;
  std::string label_en;
  GroundPoint place;

  [[nodiscard]] static RouteCorner FromRecord(const foundation::records::Json& record);
};

struct TurnArc {
  GroundPoint centre;
  double radius_m{};
  double sweep_deg{};  // positive to the right
};

// Where a leg ends. The leg is straight, or the arc when there is one.
struct CourseWaypoint {
  std::string id;
  std::string label;
  std::string label_en;
  GroundPoint place;
  double altitude_m{};
  std::optional<TurnArc> arc;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The route's legs for one cruise speed: straights joined by a tangent arc at each bend.
//
// The arc's radius is what the speed turns at the given lateral acceleration, shortened where a leg
// is too short for it; the last bend's, what the approach speed `final_speed_mps` turns at
// kFinalTurnAccelMps2 (nothing or 0: like the others). vdt_turn_course flies the legs.
// Throws std::out_of_range for a route without corners.
[[nodiscard]] std::vector<CourseWaypoint> RouteWaypoints(std::span<const RouteCorner> corners, double altitude_m,
                                                         double airspeed_mps,
                                                         double lateral_accel_mps2 = kRouteTurnAccelMps2,
                                                         std::optional<double> final_speed_mps = std::nullopt);

}  // namespace aerodt::solutions::aam::aircraft_analysis
