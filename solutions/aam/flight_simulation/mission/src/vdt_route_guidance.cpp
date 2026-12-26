#include "aerodt/solutions/aam/flight_simulation/vdt_route_guidance.hpp"

#include <cmath>
#include <string_view>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {

using engine::contracts::AircraftState;
using engine::contracts::WindVelocity;
using engine::control::FadeWindow;
using engine::control::GroundWindTrim;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::records::Json;

namespace {

constexpr double kPaceMemoryS = .2;  // a longer gap between two commands counts as this much
constexpr double kTurnLagS = .9;

[[nodiscard]] double Real(const Json& record, std::string_view name) { return record.At(name).AsReal(); }
[[nodiscard]] FadeWindow Window(const Json& record, std::string_view name) {
  const Json& pair = record.At(name);
  return {pair.At(0).AsReal(), pair.At(1).AsReal()};
}

// `record` with the members of `changes` in their place.
[[nodiscard]] Json Changed(Json record, const Json& changes) {
  for (const auto& [name, value] : changes.AsRecord().Members()) record.Set(name, value);
  return record;
}

[[nodiscard]] RouteHandling::TurbulenceFlare::Rollout RolloutFrom(const Json& profile, const Json& rollout) {
  const Json trim = Changed(profile.At("ground_wind_trim"), rollout);
  RouteHandling::TurbulenceFlare::Rollout read{.trim = GroundWindTrim::FromRecord(trim), .gust = std::nullopt};
  if (rollout.Flag("vertical_gust")) {
    const Json& gust = rollout.At("vertical_gust");
    const Json steadied = Changed(trim, Json::Object({{"crossload", gust.At("crossload")}}));
    read.gust = {.height_m = Real(gust, "height_m"),
                 .speed_mps = Real(gust, "speed_mps"),
                 .steadied = GroundWindTrim::FromRecord(steadied)};
  }
  return read;
}

[[nodiscard]] RouteHandling::TurbulenceFlare TurbulenceFlareFrom(const Json& profile, const Json& flare) {
  RouteHandling::TurbulenceFlare read{.trim = FlareTrim::FromRecord(flare),
                                      .local_wind = flare.Flag("local_wind_trim"),
                                      .yaw_assist = std::nullopt,
                                      .rollout = std::nullopt};
  if (flare.Flag("yaw_assist")) read.yaw_assist = FlareYawAssist::FromRecord(flare.At("yaw_assist"));
  if (flare.Flag("rollout")) read.rollout = RolloutFrom(profile, flare.At("rollout"));
  return read;
}

[[nodiscard]] RouteHandling::VeeringApproach VeeringApproachFrom(const Json& approach) {
  RouteHandling::VeeringApproach read{.departure_yaw_limit_deg_s = Real(approach, "departure_yaw_limit_deg_s"),
                                      .descent_slope = Real(approach, "descent_slope"),
                                      .conversion_height_m = Real(approach, "conversion_height_m"),
                                      .heading_gain_per_s = Real(approach, "heading_gain_per_s"),
                                      .yaw_limit_deg_s = Real(approach, "yaw_limit_deg_s"),
                                      .flare_lookahead_s = Real(approach, "flare_lookahead_s"),
                                      .flare_gain_per_s = Real(approach, "flare_gain_per_s"),
                                      .flare_trim = std::nullopt};
  if (approach.Flag("flare_trim")) {
    const Json& trim = approach.At("flare_trim");
    read.flare_trim = {.flare = FlareTrim::FromRecord(trim),
                       .max_tilt_deg = Real(trim, "max_tilt_deg"),
                       .full_downflow_mps = Real(trim, "full_downflow_mps")};
  }
  return read;
}

}  // namespace

double LevelOffset::DistanceM() const { return Hypot(north_m, east_m); }

FlareTrim FlareTrim::FromRecord(const Json& record) {
  return {Real(record, "upwind_mps"), Real(record, "start_height_m"), Real(record, "full_height_m")};
}

FlareYawAssist FlareYawAssist::FromRecord(const Json& record) {
  return {.wind_mps = Window(record, "wind_mps"),
          .error_deg = Window(record, "error_deg"),
          .gain_per_s = Real(record, "gain_per_s"),
          .limit_deg_s = Real(record, "limit_deg_s")};
}

RouteHandling RouteHandling::FromRecord(const Json& profile) {
  RouteHandling handling;
  if (profile.Flag("turbulence_flare")) {
    handling.turbulence_flare = TurbulenceFlareFrom(profile, profile.At("turbulence_flare"));
  }
  if (profile.Flag("veering_approach")) handling.veering_approach = VeeringApproachFrom(profile.At("veering_approach"));
  handling.alignment_cruise_fraction = Real(profile.At("hover_wind"), "alignment_cruise_fraction");
  handling.hover_wind_off_nose_limit_deg = profile.RealIf("hover_wind_off_nose_limit_deg");
  handling.departure_turn_height_m = profile.RealIf("departure_turn_height_m");
  const Json& transition = profile.At("transition_tuning");
  handling.max_deceleration_mps2 = transition.RealOr("route_max_deceleration_mps2", handling.max_deceleration_mps2);
  handling.braking_scale = transition.RealOr("route_braking_scale", handling.braking_scale);
  return handling;
}

LevelVelocity FlareVelocity(const LevelVelocity& wanted, const WindVelocity& wind_mps, double height_m, const FlareTrim& trim) {
  const double blend = ClampOf(Quotient(trim.start_height_m - height_m, trim.start_height_m - trim.full_height_m), 0.0, 1.0);
  const double offset = trim.upwind_mps * blend / MaxOf(.1, Hypot(wind_mps[0], wind_mps[1]));
  return {wanted.north_mps - offset * wind_mps[0], wanted.east_mps - offset * wind_mps[1]};
}

double FlareYawRate(double yaw_deg_s, double wind_mps, double bearing_deg, double reference_deg, const FlareYawAssist& assist) {
  const double error = std::remainder(bearing_deg - reference_deg, 360.0);
  const double blend = assist.wind_mps.Share(wind_mps) * assist.error_deg.Share(std::fabs(error));
  const double limit = assist.limit_deg_s;
  return yaw_deg_s + blend * (ClampOf(assist.gain_per_s * error, -limit, limit) - yaw_deg_s);
}

double RunupSpeedMps(double cruise_mps) { return MinOf(10.0, .38 * cruise_mps); }

double ClimbTowards(double height_m, double altitude_m, double limit_mps) {
  return ClampOf(0.45 * (height_m - altitude_m), -limit_mps, limit_mps);
}

LevelVelocity HoverVelocity(const LevelOffset& to_go, double limit_mps) {
  const double gain = MinOf(0.45, limit_mps / MaxOf(0.1, to_go.DistanceM()));
  return {to_go.north_m * gain, to_go.east_m * gain};
}

double TurnTowards(double heading_deg, double reference_deg, double limit_deg_s, double gain_per_s) {
  return ClampOf(gain_per_s * std::remainder(heading_deg - reference_deg, 360.0), -limit_deg_s, limit_deg_s);
}

double IntoWindDeg(double north_mps, double east_mps) { return Degrees(std::atan2(-east_mps, -north_mps)); }

CourseGuidance CourseTo(std::span<const RouteWaypoint> waypoints, std::size_t index, const AircraftState& state,
                        double cruise_mps, const WindVelocity& wind_mps) {
  const RouteWaypoint& target = waypoints[index];
  const double start_north = index > 0 ? waypoints[index - 1].north_m : 0.0;
  const double start_east = index > 0 ? waypoints[index - 1].east_m : 0.0;
  const double leg_north = target.north_m - start_north, leg_east = target.east_m - start_east;
  const double length = Hypot(leg_north, leg_east);
  const double along =
      Quotient((state.north_m - start_north) * leg_north + (state.east_m - start_east) * leg_east, length);
  const double lookahead = ClampOf(along + 6.0 * cruise_mps, 0.0, length) / length;
  const double bearing = std::atan2(start_east + leg_east * lookahead - state.east_m,
                                    start_north + leg_north * lookahead - state.north_m);
  // Crab into the prevailing wind. The cross-track feedback corrects the path through short gusts without reversing the yaw
  // demand on each gust front.
  const double wind_across = -wind_mps[0] * std::sin(bearing) + wind_mps[1] * std::cos(bearing);
  const double heading = Degrees(bearing - std::asin(ClampOf(wind_across / cruise_mps, -.85, .85)));
  return {heading, Hypot(target.north_m - state.north_m, target.east_m - state.east_m)};
}

LevelVelocity PacedVelocity::Towards(const LevelVelocity& wanted, double time_s, double acceleration_mps2) {
  const double elapsed_s = MinOf(kPaceMemoryS, MaxOf(0.0, time_s - time_s_));
  const double north = wanted.north_mps - last_.north_mps, east = wanted.east_mps - last_.east_mps;
  const double scale = MinOf(1.0, acceleration_mps2 * elapsed_s / MaxOf(.00001, Hypot(north, east)));
  last_ = {last_.north_mps + north * scale, last_.east_mps + east * scale};
  time_s_ = time_s;
  return last_;
}

double PacedTurn::Towards(double rate_deg_s, double time_s) {
  const double elapsed_s = MinOf(kPaceMemoryS, MaxOf(0.0, time_s - time_s_));
  rate_deg_s_ += -std::expm1(-elapsed_s / kTurnLagS) * (rate_deg_s - rate_deg_s_);
  time_s_ = time_s;
  return rate_deg_s_;
}

}  // namespace aerodt::solutions::aam::flight_simulation
