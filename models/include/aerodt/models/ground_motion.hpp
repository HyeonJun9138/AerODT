#pragma once

// Conservative taxi preview geometry and timing, not tyre/contact dynamics.
//
// Corner trimming is at most 2 m along either adjoining centreline. Each quadratic curve stays inside their convex hull;
// endpoints are unchanged. The operator still needs to validate the aircraft's swept clearance.

#include <optional>
#include <span>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models {

inline constexpr double kTaxiAccelerationMps2 = 0.6;
inline constexpr double kTaxiLateralMps2 = 0.5;
inline constexpr double kCornerTrimM = 2.0;
inline constexpr double kTaxiYawRateDps = 10.0;
inline constexpr double kTaxiStartStopHoldS = 8.0;

// The shorter way round from one heading to another, in [-180, 180).
[[nodiscard]] double TurnDelta(double from_deg, double to_deg);

// Stopped time in which the parked aircraft turns to the first heading of its taxi path.
struct HeadingAlignment {
  double from_deg{};
  double duration_s{};
  double start_s{};
};

// Where along a taxi path an aircraft is by the clock.
struct TaxiProgress {
  double fraction{};  // of the length
  double speed_mps{};
};

// Where along a taxi path an aircraft is by its own movement.
struct TaxiState {
  double distance_m{};
  double speed_mps{};
};

// The time, speed and heading at each knot of a taxi path. Between two knots the acceleration is constant. Every knot has
// an entry in all four lists; the distances begin at 0 and never decrease.
struct GroundMotionProfile {
  std::vector<double> times_s;
  std::vector<double> distances_m;
  std::vector<double> speeds_mps;
  std::vector<double> headings_deg;
  std::optional<HeadingAlignment> heading_alignment;
  std::optional<double> pushback_end_m;  // where a pushback stops and goes on forward

  [[nodiscard]] TaxiProgress At(double seconds) const;
  // Spatial tangent interpolation, never a delayed heading filter. Nothing when the profile has no headings.
  [[nodiscard]] std::optional<double> HeadingAt(double fraction, double seconds) const;
  // Nominal progress clock, excluding traffic waits (inverse of At).
  [[nodiscard]] double TimeAtDistance(double distance_m) const;

  // Advances the existing taxi kinematics under a route-distance permission.
  //
  // All limits are physical arc lengths, not an elapsed-time pause. The forward acceleration and future curve/stop
  // braking envelopes share the same bound. A permission inside the existing braking distance is an explicit failure
  // (std::invalid_argument); it must not silently teleport the aircraft to a holding point.
  [[nodiscard]] TaxiState Advance(TaxiState now, double stop_distance_m, double speed_limit_mps, double seconds) const;

  // Reserves stopped time to align after actual touchdown, before taxi motion. `leg_duration_s` is how long the whole
  // taxi took; the answer is how long it takes now. A profile without headings stays as it is.
  double AlignStart(double heading_deg, double leg_duration_s, double start_s = 0.0);

  // As the plan of a flight keeps it.
  [[nodiscard]] static GroundMotionProfile FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct PreparedTaxi {
  std::vector<foundation::geodesy::Geodetic> path;  // begins and ends with the very points that were asked for
  std::optional<GroundMotionProfile> profile;  // nothing when there is no way to drive, or no speed; the path is as it was
  double distance_m{};
  double duration_s{};
};

// A path over the given points with rounded corners, and how it is driven: half of the hold before it and half after it.
// Heights are not looked at; the points in between have none.
[[nodiscard]] PreparedTaxi Prepare(std::span<const foundation::geodesy::Geodetic> points, double max_speed_mps, double hold_s);

// Low-speed reverse quarter turn, stop, then forward quarter turn. `side` below zero turns the other way.
//
// Kinematic research manoeuvre, not a tug/tyre simulation. Caller must check the swept path against deck bounds/obstacles
// and authorize ground traffic. Only a nose-in start and a sufficiently long straight stem are eligible; nothing otherwise.
[[nodiscard]] std::optional<PreparedTaxi> PreparePushback(std::span<const foundation::geodesy::Geodetic> points,
                                                          double heading_deg, double max_speed_mps, double hold_s,
                                                          double side = 1.0);

}  // namespace aerodt::models
