#include "aerodt/solutions/aam/flight_simulation/vdt_turn_course.hpp"

#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {

using foundation::numeric::CeilToInteger;
using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::records::Json;

namespace {

// Puts one waypoint after the other while it walks along the course.
class CoursePen {
 public:
  CoursePen(double heading_rad, double height_m) : heading_(heading_rad), height_m_(height_m) {}

  void Straight(double length_m) {
    north_ += length_m * std::cos(heading_);
    east_ += length_m * std::sin(heading_);
  }
  void Waypoint(const char* id, const char* label, const char* label_en, std::optional<RouteArc> arc = std::nullopt) {
    points_.push_back({id, label, label_en, north_, east_, height_m_, arc});
  }
  void Arc(double radius_m, double sweep_deg, const char* id, const char* label, const char* label_en) {
    const int side = sweep_deg > 0 ? 1 : -1;
    const double centre_north = north_ - side * radius_m * std::sin(heading_);
    const double centre_east = east_ + side * radius_m * std::cos(heading_);
    heading_ += Radians(sweep_deg);
    north_ = centre_north + side * radius_m * std::sin(heading_);
    east_ = centre_east - side * radius_m * std::cos(heading_);
    Waypoint(id, label, label_en, RouteArc{centre_north, centre_east, radius_m, sweep_deg});
  }
  [[nodiscard]] std::vector<RouteWaypoint> Take() { return std::move(points_); }

 private:
  double heading_;
  double height_m_;
  double north_{0.0};
  double east_{0.0};
  std::vector<RouteWaypoint> points_;
};

[[nodiscard]] double SideOf(const RouteArc& arc) { return arc.sweep_deg > 0 ? 1.0 : -1.0; }
// Turn to the right for each metre flown.
[[nodiscard]] double CurvatureOf(const RouteArc& arc) { return Quotient(SideOf(arc), arc.radius_m); }

}  // namespace

RouteWaypoint RouteWaypoint::FromRecord(const Json& record) {
  RouteWaypoint point;
  point.id = record.TextIf("id").value_or("");
  point.label = record.TextIf("label").value_or("");
  point.label_en = record.TextIf("label_en").value_or("");
  point.north_m = record.At("north_m").AsReal();
  point.east_m = record.At("east_m").AsReal();
  point.altitude_m = record.At("altitude_m").AsReal();
  if (record.Flag("arc")) {
    const Json& arc = record.At("arc");
    point.arc = {arc.At("north_m").AsReal(), arc.At("east_m").AsReal(), arc.At("radius_m").AsReal(),
                 arc.At("sweep_deg").AsReal()};
  }
  return point;
}

std::vector<RouteWaypoint> TurnWaypoints(const RouteWaypoint& pad, const TurnCheck& check) {
  const double radius_m = Quotient(Power(check.airspeed_mps, 2), check.lateral_accel_mps2);
  CoursePen pen(std::atan2(pad.east_m, pad.north_m) + kPi, check.height_m);
  pen.Straight(48 * check.airspeed_mps);
  pen.Waypoint("U_IN", "되돌이 진입", "Reversal entry");
  pen.Arc(radius_m * (1 - std::cos(Radians(check.sweep_deg))), check.direction * 180, "U_OUT", "180° 되돌이 종료",
          "180° reversal exit");
  pen.Straight(18 * check.airspeed_mps);
  pen.Waypoint("S_IN", "S자 진입", "S-turn entry");
  pen.Arc(radius_m, check.direction * check.sweep_deg, "S_MID", "S자 반전", "S-turn reversal");
  pen.Arc(radius_m, -check.direction * check.sweep_deg, "S_OUT", "S자 종료", "S-turn exit");
  std::vector<RouteWaypoint> points = pen.Take();
  points.push_back(pad);
  return points;
}

std::vector<GroundTrackPoint> GroundTrack(std::span<const RouteWaypoint> waypoints, double step_deg) {
  if (waypoints.empty()) throw std::out_of_range("list index out of range");
  const double height_m = waypoints.front().altitude_m;
  std::vector<GroundTrackPoint> track{{0.0, 0.0, kPadLineM, 0, false}, {0.0, 0.0, height_m, 0, false}};
  for (std::size_t leg = 0; leg < waypoints.size(); ++leg) {
    const RouteWaypoint& point = waypoints[leg];
    if (point.arc) {
      const RouteArc& arc = *point.arc;
      const double start = std::atan2(track.back().east_m - arc.east_m, track.back().north_m - arc.north_m);
      const auto steps = CeilToInteger(Quotient(std::fabs(arc.sweep_deg), step_deg));
      for (std::int64_t i = 1; i < steps; ++i) {
        const double angle = start + Radians(arc.sweep_deg) * static_cast<double>(i) / static_cast<double>(steps);
        track.push_back({arc.north_m + arc.radius_m * std::cos(angle), arc.east_m + arc.radius_m * std::sin(angle),
                         point.altitude_m, leg, false});
      }
    }
    track.push_back({point.north_m, point.east_m, height_m, leg, true});
  }
  track.push_back({waypoints.back().north_m, waypoints.back().east_m, kPadLineM, waypoints.size() - 1, true});
  return track;
}

LegGuidance TurnLeg(std::span<const RouteWaypoint> waypoints, std::size_t index, const engine::contracts::AircraftState& state,
                    double measured_mps, double airspeed_mps, const engine::contracts::WindVelocity& wind_mps) {
  if (index >= waypoints.size()) throw std::out_of_range("list index out of range");
  const RouteWaypoint& target = waypoints[index];
  const double past_north = state.north_m - target.north_m, past_east = state.east_m - target.east_m;
  const double distance = Hypot(past_north, past_east);
  double tangent = 0.0, end_tangent = 0.0, cross = 0.0, curvature = 0.0;
  if (target.arc) {
    const RouteArc& arc = *target.arc;
    const double from_north = state.north_m - arc.north_m, from_east = state.east_m - arc.east_m;
    const double side = SideOf(arc);
    curvature = CurvatureOf(arc);
    tangent = std::atan2(from_east, from_north) + side * kPi / 2;
    end_tangent = std::atan2(target.east_m - arc.east_m, target.north_m - arc.north_m) + side * kPi / 2;
    cross = -side * (Hypot(from_north, from_east) - arc.radius_m);
  } else {
    const double start_north = index > 0 ? waypoints[index - 1].north_m : 0.0;
    const double start_east = index > 0 ? waypoints[index - 1].east_m : 0.0;
    tangent = end_tangent = std::atan2(target.east_m - start_east, target.north_m - start_north);
    cross = -past_north * std::sin(tangent) + past_east * std::cos(tangent);
  }
  const double course = tangent - std::atan2(cross, 4.0 * airspeed_mps);
  const double wind_north = wind_mps[0], wind_east = wind_mps[1];
  const double speed = Hypot(state.north_mps, state.east_mps);
  const bool more = index + 1 < waypoints.size();
  const double next_curve = more && waypoints[index + 1].arc ? CurvatureOf(*waypoints[index + 1].arc) : 0.0;
  // Start rolling toward the next bank before the shared tangent, including an S reversal.
  const double blend = MaxOf(0.0, 1 - distance / MaxOf(1.0, 2.0 * speed));
  const double commanded_curve = curvature + blend * (next_curve - curvature);
  const double wind_across = -wind_north * std::sin(course) + wind_east * std::cos(course);
  const double true_speed = MaxOf(.78 * airspeed_mps, measured_mps);
  const double crab = std::asin(MaxOf(-.85, MinOf(.85, Quotient(wind_across, true_speed))));
  const double demand = MaxOf(std::fabs(curvature), distance < 7.0 * speed ? std::fabs(next_curve) : 0.0);
  double offset = 0.0;
  if (demand != 0.0) {
    // Keep some normal-mode bank authority for tracking in a following wind.
    const double ground_limit = std::sqrt(2.8 * std::cos(crab) / demand);
    const double wind_along = wind_north * std::cos(course) + wind_east * std::sin(course);
    const double safe_airspeed = Hypot(MaxOf(0.0, ground_limit - wind_along), wind_across);
    offset = MaxOf(-3.0, MinOf(0.0, safe_airspeed - airspeed_mps));
  }
  // In a crosswind the air heading and the ground course rotate at different rates.
  const double feedforward = Degrees(commanded_curve * Power(speed, 2) / (true_speed * std::cos(crab)));
  const bool passed = past_north * std::cos(end_tangent) + past_east * std::sin(end_tangent) >= 0 &&
                      distance < 3 * airspeed_mps;
  return {Degrees(course - crab), distance, passed, feedforward, offset};
}

}  // namespace aerodt::solutions::aam::flight_simulation
