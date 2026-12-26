#include "aerodt/engine/live_twin/uam_trajectory.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iterator>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/live_twin/kinematics_motion.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/uam_intent_model.hpp"

namespace aerodt::engine::live_twin {
namespace {

using contracts::TwinEntity;
using contracts::UamPredictionIntent;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::ClampOf;
using foundation::numeric::CompensatedSum;
using foundation::numeric::Degrees;
using foundation::numeric::Distance;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::numeric::Sum;
using foundation::records::Json;
using foundation::records::OrNull;

// A route longer than this is cut.
constexpr std::size_t kMaxWaypoints = 4096;
constexpr double kFallbackSeconds = 10.0;

enum class Phase { kGround, kGate, kTakeoff, kClimb, kCruise, kDescent, kLanding, kHold, kHoldExit, kHoldReturn, kOther };

Phase PhaseOf(std::string_view name) {
  static constexpr std::pair<std::string_view, Phase> kPhases[]{
      {"parked", Phase::kGround},      {"charge", Phase::kGround},          {"gate_in", Phase::kGate},
      {"gate_out", Phase::kGate},      {"takeoff", Phase::kTakeoff},        {"climb", Phase::kClimb},
      {"cruise", Phase::kCruise},      {"descent", Phase::kDescent},        {"landing", Phase::kLanding},
      {"hold", Phase::kHold},          {"hold_exit", Phase::kHoldExit},     {"hold_return", Phase::kHoldReturn}};
  for (const auto& [known, phase] : kPhases) {
    if (known == name) return phase;
  }
  return Phase::kOther;
}

template <Phase... kPhases>
constexpr bool IsAnyOf(Phase phase) {
  return ((phase == kPhases) || ...);
}
constexpr bool IsOnGround(Phase phase) { return IsAnyOf<Phase::kGround, Phase::kGate>(phase); }
constexpr bool IsWingBorne(Phase phase) { return IsAnyOf<Phase::kCruise, Phase::kClimb>(phase); }
// Ends at rest.
constexpr bool EndsStill(Phase phase) { return IsAnyOf<Phase::kTakeoff, Phase::kLanding, Phase::kHold>(phase); }

double Approach(double value, double target, double amount) { return value + ClampOf(target - value, -amount, amount); }
// The shorter way round, in (-pi, pi].
double ShorterTurn(double angle_rad) { return FloorModulo(angle_rad + kPi, 2 * kPi) - kPi; }
double Dot(const Ecef& a, const Ecef& b) { return Sum({a[0] * b[0], a[1] * b[1], a[2] * b[2]}); }

template <typename Values>
bool AllFinite(const Values& values) {
  return std::all_of(std::begin(values), std::end(values), [](double value) { return std::isfinite(value); });
}

// Metres north and east of where the aircraft is now, and its altitude.
struct Place {
  double north_m{};
  double east_m{};
  double altitude_m{};
};

struct Leg {
  Place start;
  Place end;
  double speed_mps{};
  Phase phase{};
};

// One aircraft flown ahead along its remaining legs.
class Projection {
 public:
  Projection(const UamPredictionIntent& intent, std::vector<Leg> route, Place place, double north_mps, double east_mps,
             double climb_mps, double heading_deg)
      : intent_(intent),
        route_(std::move(route)),
        phase_(PhaseOf(intent.phase)),
        place_(place),
        speed_(Hypot(north_mps, east_mps)),
        course_(std::atan2(east_mps, north_mps)),
        climb_(climb_mps),
        initial_speed_(speed_),
        heading_deg_(heading_deg),
        brake_(ClampOf(intent.brake_mps2, .2, 5.0)),
        arrived_(route_.empty()) {
    // An established cruise is measured, not an instruction to accelerate to the catalogue's nominal speed. Keep that
    // observed trim until a planned speed reduction, turn or approach requires a change.
    if (phase_ == Phase::kCruise && speed_ > 1) cruise_trim_ = speed_;
    wing_tail_.assign(route_.size(), 0.0);
    for (std::size_t i = route_.size(); i-- > 1;) {
      const Leg& next = route_[i];
      if (!IsWingBorne(next.phase)) continue;
      wing_tail_[i - 1] = Hypot(next.end.north_m - next.start.north_m, next.end.east_m - next.start.east_m) + wing_tail_[i];
    }
  }

  [[nodiscard]] const Place& place() const { return place_; }

  // Flies on for `dt_s`; `elapsed_s` is the time flown so far.
  void Advance(double dt_s, double elapsed_s) {
    Command command{0.0, 0.0, course_};
    if (!arrived_) command = Guide(elapsed_s);
    Move(command, dt_s);
  }

 private:
  struct Command {
    double speed_mps;
    double climb_mps;
    double course_rad;
  };

  // The active leg seen from the aircraft.
  struct Active {
    const Leg* leg;
    double climb_left_m;
    double distance_m;
    double north_m;  // of the leg itself, as `east_m` and `length_m`
    double east_m;
    double length_m;
    bool terminal;
    bool fly_through;
    bool captured;
  };

  Active ActiveLeg() const {
    const Leg& leg = route_[cursor_];
    const double climb_left = leg.end.altitude_m - place_.altitude_m;
    const double distance = Hypot(leg.end.north_m - place_.north_m, leg.end.east_m - place_.east_m);
    const double north = leg.end.north_m - leg.start.north_m;
    const double east = leg.end.east_m - leg.start.east_m;
    const double length = Hypot(north, east);
    const bool terminal = cursor_ == route_.size() - 1;
    const bool precise = EndsStill(leg.phase) || leg.phase == Phase::kGate;
    const bool fly_through = !terminal && IsWingBorne(leg.phase) && IsWingBorne(route_[cursor_ + 1].phase);
    const double capture = precise || terminal ? 1.0 : fly_through ? MinOf(150.0, length * .45) : 35.0;
    const bool captured = distance < capture && (fly_through || std::fabs(climb_left) < (precise ? 1.0 : 4.0));
    return {&leg, climb_left, distance, north, east, length, terminal, fly_through, captured};
  }

  Command Guide(double elapsed_s) {
    Active active = ActiveLeg();
    while (active.captured && !active.terminal) {
      ++cursor_;
      active = ActiveLeg();
    }
    phase_ = active.leg->phase;
    if (active.captured && speed_ < .4 && std::fabs(climb_) < .3) arrived_ = true;
    Command command;
    command.course_rad = CourseAlong(active);
    command.speed_mps = SpeedOn(active);
    command.climb_mps = ClimbOn(active, command.speed_mps);
    if (IsAligning(active, elapsed_s)) command.speed_mps = command.climb_mps = 0.0;
    return command;
  }

  // Look along the active segment; only move to the next segment in order. Crossing another leg cannot switch the active
  // target.
  double CourseAlong(const Active& active) const {
    const Place& start = active.leg->start;
    double fraction = 1.0;
    if (active.length_m >= .01) {
      const double projected =
          (place_.north_m - start.north_m) * active.north_m + (place_.east_m - start.east_m) * active.east_m;
      const double along = ClampOf(projected / active.length_m, 0, active.length_m);
      const double ahead = active.fly_through ? MaxOf(60.0, MinOf(360.0, speed_ * 7)) : MaxOf(8.0, speed_ * 1.5);
      fraction = MinOf(active.length_m, along + ahead) / active.length_m;
    }
    const double aim_north = start.north_m + active.north_m * fraction - place_.north_m;
    const double aim_east = start.east_m + active.east_m * fraction - place_.east_m;
    return Hypot(aim_north, aim_east) > .1 ? std::atan2(aim_east, aim_north) : course_;
  }

  double SpeedOn(const Active& active) {
    const Phase phase = active.leg->phase;
    double wanted = MinOf(intent_.max_speed_mps, active.leg->speed_mps);
    if (phase == Phase::kCruise && cruise_trim_) wanted = MinOf(wanted, *cruise_trim_);
    if (IsWingBorne(phase)) wanted = MinOf(wanted, SpeedBeforeReverse(active.distance_m + wing_tail_[cursor_]));
    if (IsAnyOf<Phase::kDescent, Phase::kHoldExit, Phase::kHoldReturn>(phase)) {
      wanted = MinOf(wanted, intent_.approach_speed_mps);
    }
    if (intent_.holding || phase == Phase::kHold) wanted = MinOf(wanted, intent_.hold_speed_mps);
    if (IsAnyOf<Phase::kTakeoff, Phase::kLanding>(phase)) wanted = MinOf(wanted, 2.0);
    // Braking begins before a sharp corner, and before every stop.
    const double exit = ExitSpeed(active, wanted);
    const double room = MaxOf(0, active.distance_m - .5);
    wanted = MinOf(wanted, std::sqrt(MaxOf(0.0, Power(exit, 2) + 2 * brake_ * room)));
    if (active.terminal || EndsStill(phase)) wanted = MinOf(wanted, active.distance_m * .65);
    // Follow the segment's vertical profile and slow horizontally when a steep approach needs time at its limited
    // descent rate.
    if (FollowsProfile(active) && std::fabs(active.climb_left_m) > 1) {
      wanted = MinOf(wanted, VerticalLimit(active) * active.distance_m / std::fabs(active.climb_left_m));
    }
    return wanted;
  }

  // The wing carries the aircraft until the tilt back to hover begins, and it has to be slow enough by then.
  double SpeedBeforeReverse(double wing_distance_m) {
    const double entry_speed = MaxOf(intent_.reverse_speed_mps, intent_.wing_recover_mps + 4);
    const double room = entry_speed * intent_.reverse_transition_s + intent_.reverse_margin_m;
    if (wing_distance_m < room && speed_ <= entry_speed) reversing_ = true;
    if (reversing_) return intent_.reverse_speed_mps;
    return std::sqrt(Power(entry_speed, 2) + 2 * brake_ * MaxOf(0, wing_distance_m - room));
  }

  double ExitSpeed(const Active& active, double wanted) const {
    double exit = active.terminal || EndsStill(active.leg->phase) ? 0.0 : wanted;
    if (active.terminal) return exit;
    const Leg& next = route_[cursor_ + 1];
    const Place& end = active.leg->end;
    const double next_course = std::atan2(next.end.east_m - end.east_m, next.end.north_m - end.north_m);
    const double corner = std::fabs(ShorterTurn(next_course - std::atan2(active.east_m, active.north_m)));
    exit = MinOf(MinOf(exit, next.speed_mps), MaxOf(3.0, wanted * std::cos(corner / 2)));
    if (IsAnyOf<Phase::kDescent, Phase::kLanding, Phase::kHold>(next.phase)) exit = MinOf(exit, intent_.approach_speed_mps);
    return exit;
  }

  double VerticalLimit(const Active& active) const {
    if (active.climb_left_m > 0) return intent_.climb_rate_mps;
    return active.leg->phase == Phase::kLanding ? intent_.landing_rate_mps : intent_.descent_rate_mps;
  }

  static bool FollowsProfile(const Active& active) {
    return IsAnyOf<Phase::kDescent, Phase::kHoldReturn>(active.leg->phase) && active.distance_m > 10;
  }

  // Native climb guidance aims at the target altitude. Returning to the geometric segment height would predict a false
  // descent after an aircraft has already levelled at its assigned height.
  double ClimbOn(const Active& active, double wanted) const {
    const double limit = VerticalLimit(active);
    if (FollowsProfile(active)) return ClampOf(active.climb_left_m / active.distance_m * wanted, -limit, limit);
    return ClampOf(active.climb_left_m * .8, -limit, limit);
  }

  // The native departure aligns yaw before translation. Estimate that bounded dwell only at the first airborne departure
  // leg, using its 10 deg/s yaw command and a short settling allowance.
  bool IsAligning(const Active& active, double elapsed_s) {
    if (active.leg->phase != Phase::kClimb || initial_speed_ >= 1) return false;
    if (intent_.target_index + static_cast<std::int64_t>(cursor_) != 1) return false;
    if (!aligned_at_s_) {
      const double bearing = Degrees(std::atan2(active.east_m, active.north_m));
      const double angle = std::fabs(FloorModulo(bearing - heading_deg_ + 180, 360.0) - 180);
      aligned_at_s_ = elapsed_s + angle / 10.0 + 4.0;
    }
    return elapsed_s < *aligned_at_s_;
  }

  void Move(const Command& command, double dt) {
    const double old_north = speed_ * std::cos(course_);
    const double old_east = speed_ * std::sin(course_);
    const double old_climb = climb_;
    if (IsWingBorne(phase_)) {
      const double turn = MinOf(.6, 3.0 / MaxOf(speed_, 1.0));
      course_ += ClampOf(ShorterTurn(command.course_rad - course_), -turn * dt, turn * dt);
      speed_ = Approach(speed_, command.speed_mps, brake_ * dt);
    } else {
      // Hover/approach control can translate independently of yaw. Forcing a fixed-wing turn radius near a stop makes it
      // orbit.
      const double change_north = command.speed_mps * std::cos(command.course_rad) - old_north;
      const double change_east = command.speed_mps * std::sin(command.course_rad) - old_east;
      const double factor = MinOf(1.0, brake_ * dt / MaxOf(1e-9, Hypot(change_north, change_east)));
      const double north = old_north + change_north * factor;
      const double east = old_east + change_east * factor;
      speed_ = Hypot(north, east);
      if (speed_ > 1e-9) course_ = std::atan2(east, north);
    }
    climb_ = Approach(climb_, command.climb_mps, .5 * dt);
    place_.north_m += (old_north + speed_ * std::cos(course_)) * .5 * dt;
    place_.east_m += (old_east + speed_ * std::sin(course_)) * .5 * dt;
    place_.altitude_m += (old_climb + climb_) * .5 * dt;
  }

  const UamPredictionIntent& intent_;
  std::vector<Leg> route_;
  // Metres still flown on the wing after the end of each leg.
  std::vector<double> wing_tail_;
  Phase phase_;
  Place place_;
  double speed_;
  double course_;
  double climb_;
  double initial_speed_;
  double heading_deg_;
  double brake_;
  std::optional<double> cruise_trim_;
  std::size_t cursor_{0};
  std::optional<double> aligned_at_s_;
  bool reversing_{false};
  bool arrived_;
};

// Metres flown from the first point to `until`, which lies between two samples.
double DistanceFlown(std::span<const TrajectoryPoint> points, double until) {
  CompensatedSum total;
  for (std::size_t i = 1; i < points.size(); ++i) {
    const auto& a = points[i - 1];
    const auto& b = points[i];
    const double length = Distance(std::span(a).subspan(1), std::span(b).subspan(1));
    total.Add(length * MinOf(1.0, MaxOf(0.0, Quotient(until - a[0], b[0] - a[0]))));
  }
  return total.Value();
}

std::optional<Trajectory> VelocityFallback(const TwinEntity& entity, double seconds) {
  const ProjectionModel model{std::string(models::kUamIntentModelId), std::string(models::kUamIntentModelLabel), false};
  auto path = AircraftTrajectory(entity, model, MinOf(kFallbackSeconds, seconds));
  if (!path) return path;
  path->summary.Set("basis", "velocity_fallback");
  path->summary.Set("requested_seconds", seconds);
  path->summary.Set("flight_phase", OrNull(entity.flight_phase));
  path->summary.Set("truncated", seconds > kFallbackSeconds);
  path->note = "현재 임무 정보가 없어 실제 속도로 최대 10초만 예측합니다.";
  return path;
}

bool HasUsableLimits(const UamPredictionIntent& intent) {
  const std::array limits{intent.max_speed_mps,     intent.climb_rate_mps,       intent.descent_rate_mps,
                          intent.landing_rate_mps,  intent.approach_speed_mps,   intent.hold_speed_mps,
                          intent.brake_mps2,        intent.reverse_speed_mps,    intent.reverse_transition_s,
                          intent.reverse_margin_m,  intent.wing_recover_mps};
  return std::all_of(limits.begin(), limits.end(), [](double limit) { return std::isfinite(limit) && limit > 0; });
}

}  // namespace

std::optional<Trajectory> UamTrajectory(const TwinEntity& entity, double seconds, const UamPredictionIntent* intent) {
  const double target = entity.state_time;
  const Ecef position = entity.position_ecef_m;
  Ecef velocity{};
  if (entity.velocity_ecef_mps) {
    velocity = *entity.velocity_ecef_mps;
  } else if (!intent || !entity.flight_phase || !IsOnGround(PhaseOf(*entity.flight_phase))) {
    return std::nullopt;
  }
  if (!AllFinite(velocity) || !AllFinite(position) || !AllFinite(std::array{target, seconds}) || seconds <= 0) {
    return std::nullopt;
  }
  const bool belongs = intent && intent->entity_id == entity.entity_id && std::fabs(intent->state_time - target) < 1e-6 &&
                       intent->phase == entity.flight_phase;
  if (!belongs) return VelocityFallback(entity, seconds);
  double span = MinOf(kUamMaxSeconds, seconds);
  if (entity.valid_until) span = MinOf(span, *entity.valid_until - target);
  if (span <= 0) return std::nullopt;
  double covered = span + kUamLeadSeconds;
  if (entity.valid_until) covered = MinOf(covered, *entity.valid_until - target);

  const double lat = entity.latitude_deg;
  const double lon = entity.longitude_deg;
  const double alt = entity.altitude_m;
  if (!AllFinite(std::array{lat, lon, alt}) || std::fabs(lat) > 85) return std::nullopt;
  const double sin_lat = std::sin(Radians(lat));
  const double cos_lat = std::cos(Radians(lat));
  const double sin_lon = std::sin(Radians(lon));
  const double cos_lon = std::cos(Radians(lon));
  const Ecef north{-sin_lat * cos_lon, -sin_lat * sin_lon, cos_lat};
  const Ecef east{-sin_lon, cos_lon, 0.0};
  const double north_mps = Dot(velocity, north);
  const double east_mps = Dot(velocity, east);
  const double climb_mps = Dot(velocity, UpAt(lat, lon));

  const double east_scale = kMetresPerDegree * cos_lat;
  const auto local = [&](const std::array<double, 3>& point) {
    return Place{(point[0] - lat) * kMetresPerDegree, (point[1] - lon) * east_scale, point[2]};
  };
  const auto remaining = std::span(intent->waypoints).first(std::min(intent->waypoints.size(), kMaxWaypoints));
  std::vector<Leg> route;
  route.reserve(remaining.size());
  for (const auto& waypoint : remaining) {
    if (!AllFinite(waypoint.start) || !AllFinite(waypoint.end)) return std::nullopt;
    if (!std::isfinite(waypoint.speed_mps) || waypoint.speed_mps < 0) return std::nullopt;
    route.push_back({local(waypoint.start), local(waypoint.end), waypoint.speed_mps, PhaseOf(waypoint.phase)});
  }
  // Idle aircraft have no granted departure. An absent airborne route is not permission to invent one; use the
  // explicitly labelled short fallback.
  if (route.empty() && !IsOnGround(PhaseOf(intent->phase))) return VelocityFallback(entity, seconds);
  if (!HasUsableLimits(*intent)) return std::nullopt;

  Trajectory path;
  path.span_s = span;
  path.valid_until = entity.valid_until;
  path.points.reserve(kUamMaxPoints + 1);
  path.points.push_back({target, position[0], position[1], position[2]});
  const double spacing = MaxOf(.5, covered / (kUamMaxPoints - 1));
  Projection aircraft(*intent, std::move(route), {0.0, 0.0, alt}, north_mps, east_mps, climb_mps,
                      entity.heading_deg.value_or(0));
  double elapsed = 0.0;
  while (elapsed < covered - 1e-9) {
    const double sample_at = MinOf(covered, static_cast<double>(path.points.size()) * spacing);
    while (elapsed < sample_at - 1e-9) {
      const double dt = MinOf(kUamStepSeconds, sample_at - elapsed);
      aircraft.Advance(dt, elapsed);
      elapsed += dt;
    }
    const Place& place = aircraft.place();
    const auto [x, y, z] = foundation::geodesy::ToEcef(lat + place.north_m / kMetresPerDegree,
                                                       lon + place.east_m / east_scale, place.altitude_m);
    path.points.push_back({target + elapsed, x, y, z});
  }
  path.summary = Json::Object({{"model", models::kUamIntentModelId},
                               {"model_label", models::kUamIntentModelLabel},
                               {"basis", "mission_intent"},
                               {"seconds", span},
                               {"requested_seconds", seconds},
                               {"covered_seconds", covered},
                               {"ground_speed_mps", Hypot(north_mps, east_mps)},
                               {"climb_mps", climb_mps},
                               {"heading_deg", OrNull(entity.heading_deg)},
                               {"flight_phase", intent->phase},
                               {"mission_id", OrNull(intent->mission_id)},
                               {"target_index", intent->target_index},
                               {"holding", intent->holding},
                               {"truncated", span < seconds},
                               {"distance_m", DistanceFlown(path.points, target + span)},
                               {"observation_age_seconds", 0.0}});
  path.note = "현재 속도, 남은 경유점, 비행 단계로 계산한 예상입니다. 실제 비행이나 향후 관제 허가를 보장하지 않습니다.";
  return path;
}

}  // namespace aerodt::engine::live_twin
