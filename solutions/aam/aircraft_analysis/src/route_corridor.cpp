#include "route_corridor.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <tuple>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using engine::control::VelocityDemand;
using engine::runtime::ElectricFlightRegime;
using engine::runtime::ElectricFlightState;
using foundation::geodesy::Geodetic;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using models::FlightMode;
using models::LegKind;

namespace {

constexpr double kMetresPerLatitude = 111320.;
// Points nearer than this are one.
constexpr double kSamePointM = .02;

[[nodiscard]] FlightMode ModeOf(ElectricFlightRegime regime) {
  switch (regime) {
    case ElectricFlightRegime::kHover: return FlightMode::kMultirotor;
    case ElectricFlightRegime::kTransition: return FlightMode::kTransition;
    case ElectricFlightRegime::kCruise: return FlightMode::kFixedWing;
  }
  return FlightMode::kMultirotor;
}

}  // namespace

double Limited(double value, double low, double high) { return MinOf(high, MaxOf(low, value)); }
double Turn(double degrees) { return FloorModulo(degrees + 180., 360.) - 180.; }

Corridor::Corridor(std::span<const RoutePlan::Leg> legs, std::optional<double> stall_mps)
    : legs_(legs), landing_(legs.size() - 3), pad_(legs[kLiftOffLeg].path.at(0)), stretches_(legs.size()) {
  metres_per_longitude_ = kMetresPerLatitude * std::cos(Radians(pad_.latitude_deg));
  foundation::numeric::CompensatedSum distance;
  for (std::size_t leg = 0; leg < legs_.size(); ++leg) {
    if (legs_[leg].kind != LegKind::kAir) continue;
    AddLeg(leg);
    distance.Add(legs_[leg].distance_m);
  }
  if (nodes_.size() < 2) throw std::invalid_argument("route: 공중 경로가 너무 짧습니다.");
  if (stall_mps) SlowDownForDescents(*stall_mps);
  std::sort(corners_.begin(), corners_.end());
  // The way along it is measured in our local tangent plane. Playback and the ground legs use the plan's geodesic metric. Keep
  // a continuous odometer on both.
  air_distance_m_ = distance.Value();
}

void Corridor::AddLeg(std::size_t leg) {
  const RoutePlan::Leg& way = legs_[leg];
  stretches_[leg].begin_m = length_m_;
  for (std::size_t i = 0; i < way.path.size(); ++i) {
    const Geodetic& point = way.path[i];
    const double north = kMetresPerLatitude * (point.latitude_deg - pad_.latitude_deg);
    const double east = metres_per_longitude_ * (point.longitude_deg - pad_.longitude_deg);
    if (!nodes_.empty()) {
      Node& last = nodes_.back();
      const double length = Hypot(north - last.north_m, east - last.east_m);
      if (length < kSamePointM) continue;
      const double course = Degrees(std::atan2(east - last.east_m, north - last.north_m));
      if (nodes_.size() > 1) {
        // The last node has no course of its own yet: this is the angle from north, not from the stretch before.
        const double angle = std::fabs(Turn(course - last.course_deg));
        // Keep enough space to meet the next waypoint and limit bank demand.
        if (angle > 3) {
          const double limit = std::sqrt(2.8 * MinOf(1500., 100 / MaxOf(.05, 1 - std::cos(Radians(angle)))));
          corners_.emplace_back(length_m_, angle < 90 ? MinOf(limit, 46.) : 8.);
        }
      }
      last.course_deg = course;
      last.leg = leg;
      last.speed_mps = way.speed_mps;
      length_m_ += length;
    }
    nodes_.push_back({.north_m = north,
                      .east_m = east,
                      .height_m = point.altitude_m,
                      .point_leg = leg,
                      .point = i,
                      .leg = leg,
                      .speed_mps = way.speed_mps});
    marks_m_.push_back(length_m_);
  }
  stretches_[leg].end_m = length_m_;
}

// A steep descent near stall can accelerate a gliding wing through the pad. Brake on the preceding segment, then make the
// approach lift-borne.
void Corridor::SlowDownForDescents(double stall_mps) {
  for (std::size_t i = 0; i + 1 < nodes_.size(); ++i) {
    Node& node = nodes_[i];
    const double slope = (nodes_[i + 1].height_m - node.height_m) / (marks_m_[i + 1] - marks_m_[i]);
    if (!(slope < -.12)) continue;
    node.speed_mps = MinOf(node.speed_mps, .56 * stall_mps);
    corners_.emplace_back(marks_m_[i], node.speed_mps);
  }
}

double Corridor::PadErrorM(double north_m, double east_m) const {
  return Hypot(north_m - nodes_.back().north_m, east_m - nodes_.back().east_m);
}

// Restrict matching to the current and adjacent line to avoid jumping at crossings.
void Corridor::Locate(double north_m, double east_m) {
  struct Match {
    double cross_m{};
    std::size_t segment{};
    double station_m{};
  };
  std::optional<Match> best;
  for (std::size_t i = segment_; i < std::min(nodes_.size() - 1, segment_ + 2); ++i) {
    const Node& from = nodes_[i];
    const Node& to = nodes_[i + 1];
    const double length = marks_m_[i + 1] - marks_m_[i];
    const double along_north = (to.north_m - from.north_m) / length;
    const double along_east = (to.east_m - from.east_m) / length;
    const double along =
        Limited((north_m - from.north_m) * along_north + (east_m - from.east_m) * along_east, 0., length);
    const Match match{.cross_m = Hypot(north_m - from.north_m - along * along_north, east_m - from.east_m - along * along_east),
                      .segment = i,
                      .station_m = marks_m_[i] + along};
    // Of two that are as near the later one.
    if (!best || match.cross_m <= best->cross_m) best = match;
  }
  station_m_ = MaxOf(station_m_, best->station_m);
  segment_ = best->segment;
  cross_m_ = best->cross_m;
}

Corridor::Place Corridor::PlaceAt(double station_m) const {
  const auto after = static_cast<std::size_t>(std::upper_bound(marks_m_.begin(), marks_m_.end(), station_m) - marks_m_.begin());
  const std::size_t i = std::min(nodes_.size() - 2, after - 1);
  const Node& from = nodes_[i];
  const Node& to = nodes_[i + 1];
  const double share = Limited((station_m - marks_m_[i]) / (marks_m_[i + 1] - marks_m_[i]), 0., 1.);
  return {.north_m = from.north_m + (to.north_m - from.north_m) * share,
          .east_m = from.east_m + (to.east_m - from.east_m) * share,
          .height_m = from.height_m + (to.height_m - from.height_m) * share,
          .node = &from};
}

// How fast the aircraft may be here so that it can stop at the pad, and slow down for every corner ahead.
double Corridor::SpeedLimitAt(double look_m) const {
  double speed = MinOf(nodes_[segment_].speed_mps, std::sqrt(MaxOf(0., 2. * 1.36 * MaxOf(0., length_m_ - station_m_ - 12.))));
  for (const auto& [corner_m, limit] : corners_) {
    if (corner_m - station_m_ > 2500) break;
    if (corner_m >= station_m_ - look_m) {
      speed = MinOf(speed, std::sqrt(Power(limit, 2) + 2 * 1.58 * MaxOf(0., corner_m - station_m_ - look_m)));
    }
  }
  return speed;
}

VelocityDemand Corridor::Guide(const Motion& motion) {
  const auto& [north, east, height, speed, heading] = motion;
  const Node& goal = nodes_.back();
  const double remain = Hypot(north - goal.north_m, east - goal.east_m);
  const double begin_height = nodes_.front().height_m;
  if (leg_ == kLiftOffLeg && height > begin_height - .35) leg_ = kLiftOffLeg + 1;
  if (leg_ == kLiftOffLeg) {
    share_ = Limited(height / MaxOf(.1, begin_height), 0., 1.);
    return {.north_mps = -.48 * north,
            .east_mps = -.48 * east,
            .climb_mps = MinOf(legs_[kLiftOffLeg].speed_mps, MaxOf(.28, (begin_height - height) * .85))};
  }
  if (leg_ == landing_ ||
      (station_m_ >= length_m_ - 2 && remain < .8 && speed < .6 && std::fabs(height - goal.height_m) < .6)) {
    leg_ = landing_;
    share_ = Limited(1. - height / MaxOf(.1, goal.height_m), 0., 1.);
    return {.north_mps = .48 * (goal.north_m - north),
            .east_mps = .48 * (goal.east_m - east),
            .climb_mps = -MinOf(legs_[landing_].speed_mps, .23 + height * .7)};
  }
  Locate(north, east);
  leg_ = nodes_[segment_].leg;
  const Stretch& stretch = stretches_[leg_];
  share_ = Limited((station_m_ - stretch.begin_m) / MaxOf(.01, stretch.end_m - stretch.begin_m), 0., 1.);
  const double look = MinOf(150., MaxOf(18., speed * 3.5));
  const Place target = PlaceAt(station_m_ + look);
  const double bearing = Degrees(std::atan2(target.east_m - east, target.north_m - north));
  double velocity = SpeedLimitAt(look);
  const double planned_height = PlaceAt(station_m_).height_m;
  const double slope = (PlaceAt(station_m_ + MaxOf(speed, 5.)).height_m - planned_height) / MaxOf(speed, 5.);
  if (std::fabs(slope) > .001) velocity = MinOf(velocity, (slope > 0 ? 4. : 3.5) / std::fabs(slope));
  const double climb = Limited((planned_height - height) * .76 + speed * slope, -4., 4.6);
  const double aside = Turn(bearing - heading);
  const double turn = MinOf(14., Degrees(2.85 / MaxOf(4., speed)));
  const double yaw = Limited(aside * .95, -turn, turn);
  velocity *= MaxOf(.32, std::cos(Radians(aside)));
  velocity = MinOf(speed + 1.65, velocity);
  if (length_m_ - station_m_ < 28.) {
    const double crawl = MinOf(.43, 5. / MaxOf(1., remain));
    return {.north_mps = (goal.north_m - north) * crawl,
            .east_mps = (goal.east_m - east) * crawl,
            .climb_mps = Limited((goal.height_m - height) * .8, -3.4, 3.)};
  }
  return {.north_mps = velocity * std::cos(Radians(bearing)),
          .east_mps = velocity * std::sin(Radians(bearing)),
          .climb_mps = climb,
          .yaw_rate_deg_s = yaw};
}

RouteState Corridor::Sample(const ElectricFlightState& state, double time_s) const {
  const std::vector<Geodetic>& path = legs_[leg_].path;
  const bool vertical = legs_[leg_].kind == LegKind::kVertical;
  if (vertical && path.empty()) throw std::out_of_range("list index out of range");
  const Place place = PlaceAt(station_m_);
  const double altitude = state.altitude_m;
  const double planned = vertical ? path.front().altitude_m * (1. - share_) + path.back().altitude_m * share_ : place.height_m;
  double fastest_rpm = state.rotors_rpm.front();
  std::vector<double> rotors_rpm;
  rotors_rpm.reserve(state.rotors_rpm.size());
  for (const double rpm : state.rotors_rpm) {
    fastest_rpm = MaxOf(fastest_rpm, rpm);
    rotors_rpm.push_back(RoundToDigits(rpm, 1));
  }
  const double flown_share = leg_ == landing_ ? 1. : station_m_ / length_m_;
  return {.time_s = RoundToDigits(time_s, 3),
          .leg = leg_,
          .share = RoundToDigits(share_, 6),
          .mode = ModeOf(state.regime),
          .latitude_deg = RoundToDigits(pad_.latitude_deg + state.north_m / kMetresPerLatitude, 8),
          .longitude_deg = RoundToDigits(pad_.longitude_deg + state.east_m / metres_per_longitude_, 8),
          .altitude_m = RoundToDigits(altitude, 3),
          .planned_altitude_m = RoundToDigits(planned, 3),
          .height_error_m = RoundToDigits(altitude - planned, 3),
          .cross_track_m = RoundToDigits(cross_m_, 3),
          .datum_leg = vertical ? leg_ : place.node->point_leg,
          .datum_point = vertical ? 0 : place.node->point,
          .heading_deg = RoundToDigits(state.heading_deg, 3),
          .roll_deg = RoundToDigits(state.roll_deg, 3),
          .pitch_deg = RoundToDigits(state.pitch_deg, 3),
          .tilt_deg = RoundToDigits(state.tilt_deg, 3),
          .speed_mps = RoundToDigits(Hypot(state.speed_mps, state.climb_mps), 3),
          .climb_mps = RoundToDigits(state.climb_mps, 3),
          .power_kw = RoundToDigits(state.power_kw, 5),
          .battery_pct = RoundToDigits(state.battery_pct, 4),
          .rotor_radps = RoundToDigits(fastest_rpm * foundation::numeric::kPi / 30., 3),
          .rotors_rpm = std::move(rotors_rpm),
          .distance_done_m = RoundToDigits(legs_.front().distance_m + air_distance_m_ * flown_share, 2)};
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
