#pragma once

// The plan of a flight test between two vertiports: the heights of its parts, what the aircraft does with its height while the
// nacelles turn, how fast it cruises and how each conversion is flown. ProfileFlight (flight_profile.hpp) flies it.
//
//   const Json chosen = CheckPlan(profile, methods, what_the_form_sent);
//   const FlightPlan plan = FlightPlan::FromRecord(chosen);
//   const ProfileCourse course = CourseOf(corners, plan, ApproachSpeedMps(full_tilt_mps, plan));

#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/control/vdt_transition.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/seoul_site.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/transition_procedures.hpp"
#include "aerodt/solutions/aam/flight_simulation/vdt_turn_course.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

inline constexpr double kLowestConversionM = 15.0;
inline constexpr double kMaxFlightS = 3600.0;
// The wing-borne descent to the arrival height: about four degrees, inside the aircraft's own glide.
inline constexpr double kDescentSlope = 0.07;
// The approach speed, as a share of the full-tilt speed. At its cruise speed the full-size aircraft came into the last bend at
// 62 m/s, ran wide of the final and into a 100 m block beside it.
inline constexpr double kApproachShare = 1.1;

// What the aircraft does with its height while the nacelles go forward.
enum class HeightShape { kHold, kClimb, kDescend, kBump, kDip };
[[nodiscard]] std::optional<HeightShape> HeightShapeNamed(std::string_view name);

// Measured 2026-12-03 over the test route: the KP-2A converts in 55, 45 and 38 s, the KP-2C in 31, 19 and 16 s.
enum class ConversionPace { kSlow, kNormal, kFast };
struct PaceFactors {
  double acceleration{};
  double tilt{};
};
[[nodiscard]] std::optional<ConversionPace> ConversionPaceNamed(std::string_view name);
[[nodiscard]] PaceFactors FactorsOf(ConversionPace pace);

// The ways to convert a departure may choose. The controller's climbing ones are left out: the height through the conversion is
// the plan's.
[[nodiscard]] std::span<const std::string_view> DepartureMethods();

// The numbers of a plan and what they may be, for the Seoul test site and the cruise profile of the aircraft.
struct PlanRange {
  std::string_view field;
  std::string_view word;
  double low{};
  double high{};
};
[[nodiscard]] std::vector<PlanRange> PlanRanges(const foundation::records::Json& profile);

// What the setup form starts from. Without a cruise speed it is the aircraft's own.
[[nodiscard]] const foundation::records::Json& DefaultPlan();

// Cruise speeds offered: 0.9, 1.0, 1.1 and 1.2 of the aircraft's own. Each was flown along the route before it was listed.
[[nodiscard]] std::vector<std::int64_t> OfferedCruiseSpeeds(double cruise_mps);

// The plan a form or a file asks for, completed from the default and checked against the control profile of the aircraft and the
// return methods its package knows. Numbers stay as they were sent, whole or not. Throws std::invalid_argument with the text the
// user is shown.
[[nodiscard]] foundation::records::Json CheckPlan(const foundation::records::Json& profile,
                                                  std::span<const std::string> return_methods,
                                                  const foundation::records::Json& raw);

struct FlightPlan {
  double transition_altitude_m{};
  double hover_s{};
  HeightShape height_shape{};
  double height_change_m{};
  engine::control::TransitionMethod method{};
  ConversionPace pace{};
  double cruise_altitude_m{};
  double cruise_speed_mps{};
  engine::control::TransitionMethod return_method{};
  double arrival_altitude_m{};
  // Their procedures, "T1" to "T5" or "custom", and the heights of these: nothing for "custom".
  std::string departure;
  std::string arrival;
  std::optional<ProcedureLevels> departure_levels;
  std::optional<ProcedureLevels> arrival_levels;

  // Of a record CheckPlan has answered.
  [[nodiscard]] static FlightPlan FromRecord(const foundation::records::Json& record);
};

// The controller tuning a plan flies with: the values of the chosen controller (null: none), then the plan's speed and pace.
// An empty record when nothing changes.
[[nodiscard]] foundation::records::Json PlanTuning(std::string_view model, const foundation::records::Json& profile,
                                                   const FlightPlan& plan, const foundation::records::Json& controller);

// The wing-borne speed the last bend and the final are flown at: the plan's cruise, at most kApproachShare of the full-tilt
// speed. The full-size aircraft stops in 2.5 to 4 km from its cruise, and the final off the river is 2 km.
[[nodiscard]] double ApproachSpeedMps(double full_tilt_mps, const FlightPlan& plan);

// The height asked for at a share of the way through the conversion (0 on the rotors, 1 on the wing).
[[nodiscard]] double ConversionHeightM(HeightShape shape, double base_m, double change_m, double progress);

// The legs of a plan: straights joined by arcs at its cruise speed, the last bend at its approach speed. The track is the line
// over the ground, at the heights of the plan.
struct ProfileCourse {
  std::vector<CourseWaypoint> waypoints;
  std::vector<flight_simulation::GroundTrackPoint> track;
};
[[nodiscard]] ProfileCourse CourseOf(std::span<const RouteCorner> corners, const FlightPlan& plan,
                                     std::optional<double> approach_mps);
[[nodiscard]] std::vector<flight_simulation::RouteWaypoint> FlownWaypoints(std::span<const CourseWaypoint> waypoints);

// How long the leg ending at each waypoint is, an arc by its own length.
[[nodiscard]] std::vector<double> LegLengths(std::span<const flight_simulation::RouteWaypoint> waypoints);

// Extra seconds to fly the legs in a wind (north, east). 0 for a course that wind does not let the aircraft fly.
[[nodiscard]] double CruiseWindDelayS(std::span<const flight_simulation::RouteWaypoint> waypoints,
                                      std::span<const double> lengths_m, double cruise_mps, double wind_north_mps,
                                      double wind_east_mps);

// Filters the change of the wind along the final track (a unit vector north, east), on the clock of the simulation.
[[nodiscard]] double SustainedTailwind(double previous_mps, const engine::contracts::WindVelocity& wind_mps,
                                       const engine::contracts::WindVelocity& mean_mps, double north, double east, double dt_s,
                                       double time_constant_s);

}  // namespace aerodt::solutions::aam::aircraft_analysis
