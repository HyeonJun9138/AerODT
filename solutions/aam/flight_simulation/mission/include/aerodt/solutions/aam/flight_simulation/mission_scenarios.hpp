#pragma once

// The way of a departure and the outlines on a flying field, on the plan of the field: metres north and east of its pad.

#include <span>
#include <vector>

namespace aerodt::solutions::aam::flight_simulation {

inline constexpr double kGravityMps2 = 9.80665;
// A gate of the departure is passed this near.
inline constexpr double kDepartureGateRadiusM = 22.0;

struct PlanPoint {
  double north_m{};
  double east_m{};
};

// With the height above the level ground of the pad.
struct FieldPoint {
  double north_m{};
  double east_m{};
  double altitude_m{};
};

// The centreline from the pad through the gates. Its corners are as round as 25 degrees of bank make them at this speed, but
// no rounder than the gates and the legs beside them leave room for. Nothing without gates.
[[nodiscard]] std::vector<FieldPoint> DeparturePath(std::span<const FieldPoint> gates, double cruise_speed_mps);

// Whether an outline surrounds the point. An outline without corners is a std::out_of_range, here and below.
[[nodiscard]] bool Contains(std::span<const PlanPoint> outline, double north_m, double east_m);
// Metres to the nearest edge; infinite when no edge has a length.
[[nodiscard]] double DistanceToEdge(std::span<const PlanPoint> outline, double north_m, double east_m);

}  // namespace aerodt::solutions::aam::flight_simulation
