#include "aerodt/solutions/aam/flight_simulation/conventional_flight.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/numeric/headings.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using engine::contracts::AircraftWind;
using engine::contracts::StickCommand;
using engine::contracts::StickRuntime;
using engine::contracts::WindVelocity;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::FixedText;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::TurnTo;
using foundation::records::Json;
using foundation::records::OrNull;
using foundation::records::RecordWriter;

constexpr double kLookaheadS = 3.45;
constexpr double kRollLeadS = .9;
constexpr double kStoppedMps = .5;
constexpr double kStartBatteryPct = 8.0;
// The assistant starts with this much runway left at least, this well aligned, and gives up with that much left.
constexpr double kStartRunwayM = 45.0;
constexpr double kStartHeadingDeg = 15.0;
constexpr double kLastRunwayM = 12.0;
constexpr double kTrimThrottle = .57;
// Without a departure to fly the assistant climbs to this height, and hands over at the other.
constexpr double kFreeClimbM = 9.0;
constexpr double kFreeHandoverM = 8.0;
constexpr double kGateHeightM = 10.0;
constexpr double kOverRoofM = .3;

std::vector<ConventionalFlight::Pole> PolesOf(const FlightSite& site) {
  if (!site.windsock) return {};
  if (!site.origin) throw foundation::records::MissingField("origin");
  const FlightSite::Origin& origin = *site.origin;
  return {{"풍향계 기둥", (site.windsock->latitude_deg - origin.latitude_deg) * kMetresPerDegree,
           (site.windsock->longitude_deg - origin.longitude_deg) * kMetresPerDegree * std::cos(Radians(origin.latitude_deg)),
           site.windsock->height_m}};
}

std::vector<FieldPoint> PathOf(const FlightScenario& scenario, const FlightProfile& profile) {
  const auto known = scenario.departure_paths.find(profile.id);
  return known != scenario.departure_paths.end() ? known->second
                                                 : DeparturePath(scenario.waypoints, profile.cruise_speed_mps.Value());
}

FlightOptions OnlyTheLog(std::shared_ptr<engine::contracts::FlightLog> log) {
  FlightOptions options;
  options.log = std::move(log);
  return options;
}

}  // namespace

double DepartureLeg::Project(double north, double east, double low_m, double high_m) const {
  const double along = (north - north_m) * north_unit + (east - east_m) * east_unit;
  return ClampOf(start_m + along, low_m, high_m);
}

FieldPoint DepartureLeg::PointAt(double distance_m) const {
  const double along = distance_m - start_m;
  return {north_m + along * north_unit, east_m + along * east_unit, altitude_m + MinOf(along, end_m - start_m) * climb_per_m};
}

std::vector<DepartureLeg> DepartureLegs(const std::vector<FieldPoint>& path) {
  std::vector<DepartureLeg> legs;
  double distance = 0.0;
  for (std::size_t i = 1; i < path.size(); ++i) {
    const FieldPoint &from = path[i - 1], &to = path[i];
    const double north = to.north_m - from.north_m, east = to.east_m - from.east_m;
    const double length = Hypot(north, east);
    if (!(length > .001)) continue;
    legs.push_back({from.north_m, from.east_m, from.altitude_m, north / length, east / length,
                    (to.altitude_m - from.altitude_m) / length, distance, distance + length});
    distance += length;
  }
  return legs;
}

ConventionalFlight::ConventionalFlight(std::shared_ptr<StickRuntime> runtime, FlightSite site, FlightProfile profile,
                                       FlightScenario scenario, std::shared_ptr<engine::contracts::FlightLog> log)
    : PilotedFlight(runtime, std::move(site), std::move(profile), std::move(scenario), OnlyTheLog(std::move(log))),
      runtime_(std::move(runtime)),
      departure_track_(DepartureLegs(PathOf(scenario_, profile_))),
      reach_m_(profile_.collision_radius_m.Or(profile_.wingspan_m.Value() / 2)),
      poles_(PolesOf(field_.Site())),
      assist_trim_throttle_(kTrimThrottle) {
  phase_ = runtime_->Observe().grounded ? FlightPhase::kReady : FlightPhase::kFlying;
  gimbal_deg_ = 0.0;
}

std::optional<std::string_view> ConventionalFlight::DepartureBlock(const State& state) const {
  if (!state.grounded) return "airborne";
  if (!state.on_runway) return "off_runway";
  if (battery_pct_ < kStartBatteryPct) return "battery";
  if (state.along_runway_m > field_.Site().runway_length_m.Value() - kStartRunwayM) return "short_runway";
  if (std::fabs(TurnTo(state.heading_deg, field_.Site().heading_deg.Value())) > kStartHeadingDeg) return "heading";
  return std::nullopt;
}

void ConventionalFlight::Action(std::string_view action, const Json& value) {
  for (const std::string_view shared : {"pause", "photo", "record", "gimbal", "playback_speed", "wind"}) {
    if (action == shared) {
      PilotedFlight::Action(action, value);
      return;
    }
  }
  if (action != "takeoff" && action != "cancel_assist") throw std::invalid_argument("고정익 조종에 사용할 수 없는 동작입니다.");
  if (paused_ || phase_ == FlightPhase::kCollision) {
    throw std::invalid_argument("현재 비행 상태에서 이륙 보조를 조작할 수 없습니다.");
  }
  const State state = runtime_->Observe();
  if (action == "takeoff") {
    if (DepartureBlock(state)) throw std::invalid_argument("이륙 보조를 사용하려면 활주로 안에서 출발 방향을 확인하세요.");
    departure_assist_ = true;
    assist_end_reason_.reset();
    assist_bank_deg_ = 0.0;
    assist_trim_throttle_ = kTrimThrottle;
    departure_progress_m_.reset();
  } else {
    EndAssist(state, true);
  }
  ClearInput();
  Event("action", [&](RecordWriter& data) {
    data.Set("action", action);
    data.Set("time_s", state.time_s);
  });
}

void ConventionalFlight::EndAssist(const State& state, bool stop_on_ground, std::optional<std::string_view> reason) {
  if (!departure_assist_) return;
  departure_assist_ = false;
  assist_end_reason_ = reason;
  if (stop_on_ground && state.grounded) throttle_ = 0.0;
  Event("departure_assist_ended", [&](RecordWriter& data) {
    data.Set("time_s", state.time_s);
    data.Set("reason", OrNull(reason));
  });
}

StickCommand ConventionalFlight::Command(const State& state, double elapsed_s) {
  if (controls_.Any()) EndAssist(state);
  if (departure_assist_) return state.grounded ? RunwayCommand(state) : DepartureCommand(state, elapsed_s);
  throttle_ = ClampOf(throttle_ + controls_.forward * .4 * elapsed_s, 0.0, 1.0);
  const double yaw = state.grounded ? ClampOf(controls_.yaw + controls_.right, -1.0, 1.0) : controls_.yaw;
  return {throttle_, controls_.climb, controls_.right, yaw};
}

StickCommand ConventionalFlight::RunwayCommand(const State& state) {
  const double heading_deg = field_.Site().heading_deg.Value();
  if (!state.on_runway || state.along_runway_m > field_.Site().runway_length_m.Value() - kLastRunwayM) {
    EndAssist(state, true);
    return {};
  }
  const double runway = Radians(heading_deg);
  const double cross_speed = std::cos(runway) * state.east_mps - std::sin(runway) * state.north_mps;
  const double error = TurnTo(state.heading_deg, heading_deg) - 2.5 * state.cross_runway_m - 5.0 * cross_speed;
  throttle_ = 1.0;
  const double rotation_speed = profile_.rotation_speed_mps.Value();
  const double rotate = state.ground_speed_mps > .35 * rotation_speed
                            ? .55 * ClampOf((state.airspeed_mps - rotation_speed) / (.09 * rotation_speed), 0.0, 1.0)
                            : 0.0;
  return {throttle_, rotate, 0.0, ClampOf(error * .07, -.45, .45)};
}

ConventionalFlight::Goal ConventionalFlight::TrackGoal(const State& state, double elapsed_s) {
  const std::vector<DepartureLeg>& legs = departure_track_;
  const double north = state.north_m, east = state.east_m, ground_speed = state.ground_speed_mps;
  // The roll along the runway covers part of the first straight before the aircraft lifts off.
  if (!departure_progress_m_) departure_progress_m_ = legs.front().Project(north, east, 0.0, legs.front().end_m);
  const double start = *departure_progress_m_;
  // Only the piece ahead counts. A later leg that passes near must not steal the target, and a short drift cannot undo
  // progress.
  const double end = MinOf(legs.back().end_m, start + 1.0 + 2.0 * ground_speed * elapsed_s);
  double nearest = std::numeric_limits<double>::infinity();
  for (const DepartureLeg& leg : legs) {
    if (leg.end_m < start) continue;
    if (leg.start_m > end) break;
    const double distance = leg.Project(north, east, MaxOf(start, leg.start_m), MinOf(end, leg.end_m));
    const FieldPoint projected = leg.PointAt(distance);
    const double offset = Hypot(north - projected.north_m, east - projected.east_m);
    if (offset < nearest) {
      nearest = offset;
      departure_progress_m_ = distance;
    }
  }

  const double aim_m = *departure_progress_m_ + ClampOf(kLookaheadS * ground_speed, 28.0, 55.0);
  const auto ahead = std::find_if(legs.begin(), legs.end(), [aim_m](const DepartureLeg& leg) { return aim_m < leg.end_m; });
  const FieldPoint aim = (ahead != legs.end() ? *ahead : legs.back()).PointAt(aim_m);
  const double offset_n = aim.north_m - north, offset_e = aim.east_m - east;

  const std::optional<AircraftWind> wind = runtime_->Wind();
  const WindVelocity air = wind ? wind->ned_mps : WindVelocity{};
  const double air_n = state.north_mps - air[0], air_e = state.east_mps - air[1];
  const double airspeed = Hypot(air_n, air_e);
  if (airspeed < 2.0) return {0.0, aim.altitude_m};

  const double ground_course = std::atan2(offset_e, offset_n);
  // Wind is compensated, and how far the course will turn while the present bank lasts is foreseen, so that the last
  // correction is not chased.
  const double crosswind = air[1] * std::cos(ground_course) - air[0] * std::sin(ground_course);
  const double crab = std::asin(ClampOf(-crosswind / airspeed, -.93, .93));
  const double turn_rate = kGravityMps2 * std::tan(Radians(state.roll_deg)) / airspeed;
  const double predicted_course = std::atan2(air_e, air_n) + kRollLeadS * turn_rate;
  const double course_error = ClampOf(TurnTo(Degrees(predicted_course), Degrees(ground_course + crab)), -90.0, 90.0);
  const double horizon = MaxOf(2.5, Hypot(offset_n, offset_e) / MaxOf(4.0, ground_speed));
  const double lateral_acceleration = 2 * airspeed / horizon * std::sin(Radians(course_error));
  return {ClampOf(Degrees(std::atan(lateral_acceleration / kGravityMps2)), -34.0, 34.0), aim.altitude_m};
}

StickCommand ConventionalFlight::DepartureCommand(const State& state, double elapsed_s) {
  const Goal goal = departure_track_.empty() ? Goal{0.0, kFreeClimbM} : TrackGoal(state, elapsed_s);
  assist_bank_deg_ += ClampOf(goal.bank_deg - assist_bank_deg_, -30 * elapsed_s, 30 * elapsed_s);

  // The wing keeps its margin to the stall as a turn loads it. Speed is held with thrust, the way up and down with the height
  // error and the climb that is measured.
  const double airspeed = state.airspeed_mps;
  const double load = 1 / MaxOf(.5, std::cos(Radians(state.roll_deg)));
  const double safe_speed = profile_.approach_speed_mps.Value() * std::sqrt(MaxOf(1.0, load));
  const double speed_target = MaxOf(profile_.cruise_speed_mps.Value(), 1.08 * safe_speed);
  const double speed_error = speed_target - airspeed;
  const double climb_limit = ClampOf((airspeed - .88 * safe_speed) * .9, .6, 2.8);
  const double climb_target = ClampOf((goal.altitude_m - state.altitude_m) * .42, -1.6, climb_limit);
  const double climb_correction = climb_target + .50 * (climb_target - state.climb_mps);
  double pitch_offset = Degrees(std::atan2(climb_correction, MaxOf(airspeed, safe_speed)));
  if (state.stalled) pitch_offset = MinOf(pitch_offset, -4.0);

  const double throttle = assist_trim_throttle_ + .12 * speed_error + .07 * climb_target;
  // The trim does not wind up against an end of the throttle.
  if ((0.0 <= throttle && throttle <= 1.0) || (throttle > 1.0 && speed_error < 0.0) || (throttle < 0.0 && speed_error > 0.0)) {
    assist_trim_throttle_ = ClampOf(assist_trim_throttle_ + .05 * speed_error * elapsed_s, .15, .95);
  }
  throttle_ = ClampOf(throttle, 0.0, 1.0);
  return {throttle_, ClampOf(pitch_offset, -11.0, 14.0) / 28.0, assist_bank_deg_ / 42.0, 0.0};
}

void ConventionalFlight::CheckMission(const State& state) {
  if (mission_complete_ || obstacle_ || state.grounded || scenario_.id != "departure") return;
  const FieldPoint& target = scenario_.waypoints.at(mission_index_);
  if (Hypot(target.north_m - state.north_m, target.east_m - state.east_m) <= kDepartureGateRadiusM &&
      std::fabs(target.altitude_m - state.altitude_m) <= kGateHeightM) {
    PassWaypoint(state);
  }
}

bool ConventionalFlight::PastDepartureEnd(const State& state) const {
  if (!departure_progress_m_ || state.grounded) return false;
  const DepartureLeg& last = departure_track_.back();
  if (*departure_progress_m_ < MaxOf(last.start_m, last.end_m - kDepartureGateRadiusM)) return false;
  const FieldPoint end = last.PointAt(last.end_m);
  const double passed = (state.north_m - end.north_m) * last.north_unit + (state.east_m - end.east_m) * last.east_unit;
  return passed > kDepartureGateRadiusM;
}

FlightPhase ConventionalFlight::PhaseOf(const State& state) {
  // The flight model calls an aircraft that is light on its wheels airborne and then landing, many times a second. Here it
  // flies only once it is clear of the ground.
  const bool flying = !state.grounded && state.altitude_m > kLiftedHeightM;
  if (flying) {
    lifted_ = true;
  } else if (state.grounded && state.ground_speed_mps < kStoppedMps) {
    lifted_ = false;
  }
  if (departure_assist_ && state.grounded) return FlightPhase::kTakeoff;
  if (flying) return FlightPhase::kFlying;
  if (lifted_) return FlightPhase::kLandingRoll;
  return state.parked ? FlightPhase::kReady : FlightPhase::kTakeoffRoll;
}

std::optional<std::string> ConventionalFlight::GroundStrike(const State& before, const State& now) {
  if (before.grounded || !now.grounded) return std::nullopt;
  const double sink_mps = -before.climb_mps;
  if (sink_mps > kHardLandingSinkMps) return "지면, 하강률 " + FixedText(sink_mps, 1) + " m/s";
  if (std::fabs(before.roll_deg) > kWingStrikeRollDeg) return "지면, 날개 접지";
  if (before.pitch_deg < kNoseStrikePitchDeg) return "지면, 기수 접지";
  return std::nullopt;
}

std::optional<std::string> ConventionalFlight::StandingInTheWay(const State& now, const State& before) const {
  for (const State* sample : {&now, &before}) {
    const double north = sample->north_m, east = sample->east_m;
    for (const FlightSite::Building& building : field_.Site().buildings) {
      if (sample->altitude_m > building.height_m + kOverRoofM) continue;
      if (Contains(building.footprint, north, east) || DistanceToEdge(building.footprint, north, east) < reach_m_) {
        return building.label.empty() ? "건물" : building.label;
      }
    }
    for (const Pole& pole : poles_) {
      if (sample->altitude_m <= pole.height_m && Hypot(north - pole.north_m, east - pole.east_m) < reach_m_) return pole.label;
    }
  }
  return std::nullopt;
}

void ConventionalFlight::Crash(const State& state, std::string obstacle) {
  EndAssist(state, true);
  throttle_ = 0.0;
  Strike(state, std::move(obstacle));
}

ConventionalFlight::State ConventionalFlight::Step(double elapsed_s) {
  const State before = runtime_->Observe();
  if (paused_ || phase_ == FlightPhase::kCollision) return before;
  const State state = runtime_->Step(Command(before, elapsed_s), elapsed_s);
  battery_pct_ = state.battery_pct;
  phase_ = PhaseOf(state);
  std::optional<std::string> struck = GroundStrike(before, state);
  if (!struck) struck = StandingInTheWay(state, before);
  if (!struck && state.grounded) {
    const auto& water = field_.Site().water;
    if (std::any_of(water.begin(), water.end(),
                    [&](const auto& shore) { return Contains(shore, state.north_m, state.east_m); })) {
      struck = "한강 수면";
    }
  }
  if (struck) Crash(state, std::move(*struck));
  CheckMission(state);
  if (mission_complete_ || (scenario_.id == "free" && state.altitude_m >= kFreeHandoverM)) {
    EndAssist(state);
  } else if (departure_assist_ && PastDepartureEnd(state)) {
    EndAssist(state, false, "missed_gate");
  }
  LogSample(state, [this](RecordWriter& data) { data.Set("departure_assist", departure_assist_); });
  return state;
}

void ConventionalFlight::WriteSnapshot(const State& state, RecordWriter& record) const {
  state.report->WriteTo(record);
  WriteAir(state, record);
  WriteProgress(state, record);
  record.Set("departure_assist", departure_assist_);
  record.Set("departure_assist_end_reason", OrNull(assist_end_reason_));
  const std::optional<std::string_view> block = departure_assist_ ? std::nullopt : DepartureBlock(state);
  record.Set("departure_assist_block", OrNull(block));
  if (state.surfaces && profile_.control_surfaces) {
    const PanelAngles panels = RunwayPanels(*state.surfaces);
    record.Set("surface_deg", Json(Json::List(panels.begin(), panels.end())));
  }
}

}  // namespace aerodt::solutions::aam::flight_simulation
