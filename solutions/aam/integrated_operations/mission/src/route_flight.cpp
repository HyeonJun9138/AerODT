#include "aerodt/solutions/aam/mission/route_flight.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_plan.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using engine::simulation::Phase;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using models::FlightStage;
using models::OnGround;

constexpr double kSlowestMps = 1.0;
constexpr double kShortestFlightS = 1800.0;  // no flight is given up before
constexpr double kPlansOfTime = 6.0;         // nor before this many times its planned duration
constexpr double kBelowPlanM = 30.0;
constexpr double kTaxiMoveM = 0.05;  // a taxi leg that is shorter shows no direction
constexpr const char* kNothingToFly = "비행계획에 공중 구간이 없습니다";

// The stages flown on the wing. At everything else the aircraft is stopped.
[[nodiscard]] bool OnTheWing(const Phase& phase) { return phase.stage == FlightStage::kClimb || phase.stage == FlightStage::kCruise; }
// Only the columns of a departure and an arrival have to be met closely. A wing that had to come within eight metres of the turns
// of a corridor circled the points it missed.
[[nodiscard]] bool InTheColumn(const Phase& phase) { return phase.stage == FlightStage::kTakeoff || phase.stage == FlightStage::kLanding; }

// The aircraft model of the route. An empty name is none.
[[nodiscard]] std::optional<std::string> ModelOf(const Route& route) {
  return route.flight_model && !route.flight_model->empty() ? route.flight_model : std::nullopt;
}

[[nodiscard]] const Phase* TaxiIn(const Route& route) {
  const auto found = std::ranges::find_if(route.phases, [](const auto& phase) { return phase->stage == FlightStage::kGateIn; });
  return found == route.phases.end() ? nullptr : found->get();
}

[[nodiscard]] std::size_t FirstInTheAir(const Route& route) {
  const auto found = std::ranges::find_if(route.phases, [](const auto& phase) { return !OnGround(phase->stage); });
  if (found == route.phases.end()) throw std::invalid_argument(kNothingToFly);
  return static_cast<std::size_t>(found - route.phases.begin());
}

[[nodiscard]] double FastestPhase(const Route& route) {
  if (route.phases.empty()) throw std::invalid_argument(kNothingToFly);
  double fastest = route.phases.front()->speed_mps;
  for (const auto& phase : route.phases) fastest = MaxOf(fastest, phase->speed_mps);
  return fastest;
}

enum class PartOf { kFlight, kWholeRoute };
[[nodiscard]] double LowestPoint(const Route& route, PartOf part) {
  double lowest = std::numeric_limits<double>::infinity();
  for (const auto& phase : route.phases) {
    if (part == PartOf::kFlight && OnGround(phase->stage)) continue;
    for (const Geodetic& point : phase->points) lowest = MinOf(lowest, point.altitude_m);
  }
  return lowest;
}

[[nodiscard]] FlightProfile ProfileOf(const Route& route, const FlightOrigin& origin, const PilotPolicy& policy, double max_speed_mps) {
  FlightProfile profile;
  std::vector<PredictionWaypoint> legs;
  std::vector<std::int64_t> flown(route.phases.size() + 1);  // legs of each phase so far
  for (std::size_t index = 0; index < route.phases.size(); ++index) {
    const Phase& phase = *route.phases[index];
    if (OnGround(phase.stage)) continue;
    const double speed = MaxOf(kSlowestMps, MinOf(max_speed_mps, phase.speed_mps));
    for (std::size_t to = 1; to < phase.points.size(); ++to) {
      const Geodetic& a = phase.points[to - 1];
      const Geodetic& b = phase.points[to];
      const NedPosition end = origin.ToNed(b);
      profile.waypoints.push_back({end[0], end[1], end[2], speed, OnTheWing(phase) ? 1.0 : 0.0,
                                   models::WaypointCapture(InTheColumn(phase), b.altitude_m - a.altitude_m, policy.precision_capture_m,
                                                           policy.turn_capture_m)});
      profile.phases.push_back(static_cast<std::int64_t>(index));
      profile.segments.push_back(flown[index]++);
      legs.push_back({{a.latitude_deg, a.longitude_deg, a.altitude_m}, {b.latitude_deg, b.longitude_deg, b.altitude_m}, speed, phase.stage_name});
    }
  }
  if (!profile.phases.empty()) profile.segments.push_back(flown[static_cast<std::size_t>(profile.phases.back())]);
  profile.legs = std::make_shared<const std::vector<PredictionWaypoint>>(std::move(legs));
  return profile;
}

// A heading nobody knows is north, and north has no sign.
[[nodiscard]] double HeadingOf(const std::optional<double>& heading_deg) { return heading_deg && *heading_deg != 0.0 ? *heading_deg : 0.0; }

// The aircraft touches down with the heading it taxies in with, so it does not turn on the pad.
[[nodiscard]] double LandingHeading(const Route& route, const FlightOrigin& origin, double otherwise) {
  const Phase* taxi = TaxiIn(route);
  if (!taxi) return otherwise;
  for (std::size_t to = 1; to < taxi->points.size(); ++to) {
    const NedPosition b = origin.ToNed(taxi->points[to]);
    const NedPosition a = origin.ToNed(taxi->points[to - 1]);
    if (Hypot(b[0] - a[0], b[1] - a[1]) > kTaxiMoveM) return Degrees(std::atan2(b[1] - a[1], b[0] - a[0]));
  }
  return otherwise;
}

[[nodiscard]] const Geodetic& FirstPoint(const Route& route) {
  const auto& points = route.phases[FirstInTheAir(route)]->points;
  if (points.empty()) throw std::out_of_range("list index out of range");
  return points.front();
}

}  // namespace

std::vector<double> TuningOf(const PilotPolicy& policy) {
  return {policy.approach_brake_mps2, policy.approach_gain,    policy.reverse_speed_mps, policy.reverse_transition_s,
          policy.reverse_margin_m,    policy.reverse_brake_span ? 1.0 : 0.0, policy.climb_rate_mps, policy.descent_rate_mps,
          policy.landing_rate_mps,    policy.hover_capture_m,  policy.hover_settle_s,    policy.descent_settle_s,
          policy.hold_speed_mps,      policy.wing_stall_mps,   policy.wing_recover_mps,  policy.approach_horizontal_speed_mps,
          policy.wing_altitude_gain};
}

FlightOrigin::FlightOrigin(const Geodetic& place) : place_(place), cos_latitude_(std::cos(Radians(place.latitude_deg))) {}

NedPosition FlightOrigin::ToNed(const Geodetic& place) const {
  return {(place.latitude_deg - place_.latitude_deg) * kMetresPerDegree,
          (place.longitude_deg - place_.longitude_deg) * kMetresPerDegree * cos_latitude_, place_.altitude_m - place.altitude_m};
}

Geodetic FlightOrigin::FromNed(double north_m, double east_m, double down_m) const {
  return {place_.latitude_deg + north_m / kMetresPerDegree, place_.longitude_deg + east_m / (kMetresPerDegree * cos_latitude_),
          place_.altitude_m - down_m};
}

RouteFlight::RouteFlight(FlightLibraries& libraries, const Route& route, std::optional<double> heading_deg,
                         std::shared_ptr<const PilotPolicy> policy, std::span<const double> tuning, const std::optional<FlightWeather>& weather)
    : model_(ModelOf(route)),
      policy_(std::move(policy)),
      // The operating profile of a model decides how fast it is flown, not the speed its package was tested with.
      max_speed_mps_(model_ ? FastestPhase(route) : policy_->max_speed_mps),
      library_([&] {
        if (libraries.ByModel() && !model_) throw std::invalid_argument("flight_model: route has no aircraft model selection");
        return libraries.For(model_);
      }()),
      origin_(FirstPoint(route)),
      profile_(ProfileOf(route, origin_, *policy_, max_speed_mps_)),
      physics_(library_->Create(profile_.waypoints, HeadingOf(heading_deg), LandingHeading(route, origin_, HeadingOf(heading_deg)), tuning, weather)),
      phase_(static_cast<std::int64_t>(FirstInTheAir(route))),
      timeout_s_(MaxOf(kShortestFlightS, route.duration_s * kPlansOfTime)),
      floor_m_(LowestPoint(route, PartOf::kFlight) - kBelowPlanM) {}

PilotSample RouteFlight::Advance(double seconds, const std::optional<Geodetic>& hold) {
  if (hold) hold_s_ += seconds;
  const auto state = physics_->Advance(seconds, hold ? std::optional(origin_.ToNed(*hold)) : std::nullopt);
  if (state.physics_time_s - hold_s_ > timeout_s_) throw std::runtime_error("조종사가 제한 시간 내 경유점을 획득하지 못했습니다");
  const Geodetic place = origin_.FromNed(state.north_m, state.east_m, state.down_m);
  if (place.altitude_m < floor_m_) throw std::runtime_error("물리 비행이 계획 고도 범위 아래로 이탈했습니다");

  const std::size_t last = profile_.phases.size() - 1;
  const auto target = static_cast<std::size_t>(MaxOf(0.0, state.waypoint));
  const std::int64_t phase = profile_.phases.at(std::min(target, last));
  if (phase != phase_) {
    // The phase can begin between two steps. When a step passed several waypoints, the time the guidance turned to the first one
    // of the phase counts.
    const auto first = std::ranges::find(profile_.phases, phase) - profile_.phases.begin();
    phase_started_s_ = physics_->WaypointStart(static_cast<int>(first)).value_or(state.physics_time_s);
    phase_ = phase;
  }

  PilotSample sample;
  sample.latitude_deg = place.latitude_deg;
  sample.longitude_deg = place.longitude_deg;
  sample.altitude_m = place.altitude_m;
  sample.heading_deg = FloorModulo(state.heading_deg, 360.0);
  sample.speed_mps = state.speed_mps;
  sample.phase_index = phase;
  sample.phase_elapsed = state.physics_time_s - phase_started_s_;
  sample.done = state.done != 0;
  sample.pitch_deg = state.pitch_deg;
  sample.roll_deg = state.roll_deg;
  sample.tilt_deg = state.tilt_deg;
  // The physics tells its velocity as north, east and down. The climb is the last one turned the right way up, the speed over the
  // ground the other two; its `speed_mps` counts the climb and is no speed over the ground.
  sample.climb_mps = -state.down_mps;
  sample.ground_speed_mps = Hypot(state.north_mps, state.east_mps);
  sample.velocity_ned_mps = {state.north_mps, state.east_mps, state.down_mps};
  sample.north_mps = state.north_mps;
  sample.east_mps = state.east_mps;
  sample.route_target_index = static_cast<std::int64_t>(std::min(target, last));
  sample.segment_index = profile_.segments[std::min(target, profile_.segments.size() - 1)];
  sample.control_surface_deg = physics_->ControlSurfaces();
  sample.actuator_observation = physics_->ActuatorObservation();
  sample.rotor_radps = state.rotor_radps;
  sample.grounded = state.grounded != 0;
  sample.physics_time_s = state.physics_time_s;
  sample.guidance = std::make_shared<engine::contracts::GuidanceStatus>(physics_->Guidance());
  return sample;
}

bool RouteFlight::ReplaceArrival(const Route& route) {
  if (ModelOf(route) != model_) {
    throw std::invalid_argument("flight_model: an airborne aircraft cannot change its dynamics/controller");
  }
  const double max_speed_mps = model_ ? FastestPhase(route) : max_speed_mps_;
  FlightProfile profile = ProfileOf(route, origin_, *policy_, max_speed_mps);
  const auto current = physics_->Guidance().waypoint_index;
  if (!current || *current < 0) return false;
  // Of what is behind it only the places count: the speed there depends on the turn into the next leg, which may be a new one.
  const std::size_t passed = std::min({static_cast<std::size_t>(*current), profile_.waypoints.size(), profile.waypoints.size()});
  const auto same_place = [](const PilotWaypoint& one, const PilotWaypoint& other) {
    return one.north_m == other.north_m && one.east_m == other.east_m && one.down_m == other.down_m;
  };
  const auto flown = profile_.waypoints.begin() + static_cast<std::ptrdiff_t>(passed);
  if (!std::equal(profile_.waypoints.begin(), flown, profile.waypoints.begin(), same_place)) return false;
  const auto [kept, replaced] = std::mismatch(
      flown, profile_.waypoints.end(), profile.waypoints.begin() + static_cast<std::ptrdiff_t>(passed), profile.waypoints.end());
  const auto first = replaced - profile.waypoints.begin();
  if (first < *current || profile.waypoints.end() - replaced < 2) return false;
  const Phase* taxi = TaxiIn(route);
  if (!taxi) throw std::invalid_argument("flight_model: a route without a taxi in cannot replace an arrival");
  const auto heading_deg = taxi->AtFraction(0.0).heading_deg;
  if (!heading_deg) return false;
  if (!physics_->ReplaceArrival(static_cast<int>(*current), static_cast<int>(first), {replaced, profile.waypoints.end()}, *heading_deg)) {
    return false;
  }
  profile_ = std::move(profile);
  max_speed_mps_ = max_speed_mps;
  timeout_s_ = MaxOf(timeout_s_, route.duration_s * kPlansOfTime);
  floor_m_ = MinOf(floor_m_, LowestPoint(route, PartOf::kWholeRoute) - kBelowPlanM);
  return true;
}

bool RouteFlight::ContinueFrom(std::int64_t phase_index, std::int64_t segment_index) {
  const auto current = physics_->Guidance().waypoint_index;
  if (!current) return false;
  for (std::size_t leg = 0; leg < profile_.phases.size(); ++leg) {
    if (profile_.phases[leg] == phase_index && profile_.segments[leg] == segment_index) {
      return physics_->ContinueFrom(static_cast<int>(*current), static_cast<int>(leg));
    }
  }
  return false;
}

}  // namespace aerodt::solutions::aam::mission
