#include "aerodt/solutions/aam/flight_simulation/campus_landing_flight.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using engine::contracts::CameraDroneRuntime;
using engine::simulation::CampusLandingTraffic;
using engine::simulation::StreetActor;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::records::Json;
using foundation::records::OrNull;
using foundation::records::RecordWriter;

// In the order of VisualPhase.
constexpr std::array<std::string_view, 10> kVisualPhaseNames{"departure", "cruise",   "approach_high", "approach", "ready",
                                                             "holding",   "aligning", "descending",    "landed",   "aborted"};

// The clocks of the camera and of the flight may differ by a step.
constexpr double kEarlyS = .04;
// Over the marks: this near, this slow and this level.
constexpr double kOverMarksM = .30;
constexpr double kOverMarksMps = .28;
constexpr double kOverMarksHeightM = .25;
constexpr double kSteadyClimbMps = .33;
// A low abort climbs at least this high, where the downward camera has the mark again.
constexpr double kRecoverHeightM = 2.2;
// How far the aircraft may be off its target while it comes down, and at the touchdown.
constexpr double kDescentOffM = .40;
// People begin to cross the landing of a high approach once it is this near and this low over the look at the marks.
constexpr double kApproachTrafficM = 9.5;
constexpr double kApproachTrafficHeightM = 7.0;

bool Fresh(const std::optional<double>& exposure_s, double now_s) {
  return exposure_s && -kEarlyS <= now_s - *exposure_s && now_s - *exposure_s <= kObservationMaxAgeS;
}

// The time in a record, if it is a number at all.
std::optional<double> TimeIn(const Json& record, std::string_view name) {
  const Json* const value = record.Find(name);
  if (value == nullptr || !value->IsNumber()) return std::nullopt;
  return PilotNumber(*value);
}

}  // namespace

std::string_view NameOf(CampusLandingFlight::VisualPhase phase) { return kVisualPhaseNames[static_cast<std::size_t>(phase)]; }

double LandingTarget::DistanceFrom(double north, double east) const { return Hypot(north_m - north, east_m - east); }

CampusLandingFlight::CampusLandingFlight(std::shared_ptr<CameraDroneRuntime> runtime, FlightSite site, FlightProfile profile,
                                         FlightScenario scenario, CampusFlightOptions options,
                                         std::shared_ptr<CampusLandingTraffic> landing_traffic)
    : CampusObservationFlight(std::move(runtime), std::move(site), std::move(profile), std::move(scenario), std::move(options)),
      landing_traffic_(std::move(landing_traffic)) {
  if (!course_.landing) throw std::invalid_argument("This campus course has no landing.");
  allow_battery_autoland_ = false;
  landing_ = *course_.landing;
  visual_height_m_ = landing_.approach_height_m.value_or(course_.cruise_height_m);
  visual_heading_deg_ = course_.HeadingDeg();
  if (landing_.high_approach) {
    const PlanPoint& entry = course_.points.at(course_.points.size() - 2);
    const PlanPoint& hold = course_.points.back();
    visual_heading_deg_ =
        FloorModulo(Degrees(std::atan2(hold.east_m - entry.east_m, hold.north_m - entry.north_m)), 360.0);
  }
}

bool CampusLandingFlight::OnTheWay() const { return visual_phase_ <= VisualPhase::kApproach; }

void CampusLandingFlight::SetInput(const Json& axes) {
  if (PilotInput::FromRecord(axes).Any()) throw std::invalid_argument("카메라 착륙 시험은 자동 비행을 사용합니다.");
}

void CampusLandingFlight::Action(std::string_view action, const Json& value) {
  if (action == "departure_scan") {
    if (phase_ != FlightPhase::kReady || departure_s_) throw std::invalid_argument("이륙 전 카메라로 주변을 살피세요.");
    if (!departure_scan_s_) {
      departure_scan_s_ = Observe().time_s;
      Event("visual_departure_scan", [this](RecordWriter& data) { data.Set("time_s", *departure_scan_s_); });
    }
    return;
  }
  if (action == "visual_landing") {
    AcceptVisualLanding(value);
    return;
  }
  if (action == "land" || action == "return" || action == "cancel_assist" || action == "cruise") {
    throw std::invalid_argument("카메라 착륙 시험의 조작을 사용하세요.");
  }
  if (action == "takeoff") {
    if (departure_s_) throw std::invalid_argument("새 착륙 시험을 시작하세요.");
    if (!TrafficClear(Observe().time_s)) throw std::invalid_argument("카메라로 이륙 구역이 비어 있는지 확인하세요.");
  }
  CampusObservationFlight::Action(action, value);
  if (action == "takeoff") {
    departure_s_ = Observe().time_s;
    landing_armed_ = false;
    ClearTarget();
  } else if (action == "pause" && !Over()) {
    traffic_hold_ = true;
    ClearTarget();
  }
}

void CampusLandingFlight::ClearTarget() {
  landing_target_.reset();
  descent_target_.reset();
  target_observed_s_.reset();
}

bool CampusLandingFlight::TrafficClear(double time_s) const { return !traffic_hold_ && Fresh(observed_s_, time_s); }

void CampusLandingFlight::AcceptVisualLanding(const Json& value) {
  if (Over()) return;
  const Json* const armed = value.Find("armed");
  const Json* const hold = value.Find("hold");
  // Somebody in the way stops the flight, whatever else the record says.
  if (hold != nullptr && hold->IsBool() && hold->AsBool()) {
    traffic_hold_ = true;
    ClearTarget();
  }
  if (armed == nullptr || !armed->IsBool() || hold == nullptr || !hold->IsBool()) {
    ClearTarget();
    throw std::invalid_argument("카메라 착륙 입력 형식이 올바르지 않습니다.");
  }
  try {
    TakeObservation(value, armed->AsBool(), hold->AsBool());
  } catch (const std::invalid_argument&) {
    ClearTarget();
    throw;
  }
}

void CampusLandingFlight::TakeObservation(const Json& value, bool armed, bool hold) {
  const State state = Observe();
  const std::optional<double> exposure = TimeIn(value, "time_s");
  const bool newer = Fresh(exposure, state.time_s) && *exposure >= 0 && (!observed_s_ || *exposure > *observed_s_);
  if (!newer && !hold) throw std::invalid_argument("새 촬영 시각의 교통 관측이 필요합니다.");
  if (paused_) return;
  if (newer) {
    observed_s_ = exposure;
    traffic_hold_ = hold;
  }
  landing_armed_ = armed;
  if (hold) return;
  const Json* const observed = value.Find("target");
  const bool seen = observed != nullptr && !observed->IsNull();
  std::optional<double> target_time;
  if (seen) {
    target_time = TimeIn(value, "target_time_s");
    if (!Fresh(target_time, state.time_s) || !(0 <= *target_time && *target_time <= *exposure)) {
      throw std::invalid_argument("새 영상에서 확인한 착륙 목표가 필요합니다.");
    }
  }
  if (!landing_armed_) {
    ClearTarget();
    return;
  }
  if (!seen) {
    landing_target_.reset();
    if (!FinalWithoutTarget(state)) ClearTarget();
    return;
  }
  const Json* const kind = observed->IsRecord() ? observed->Find("source") : nullptr;
  const std::string source = kind != nullptr && kind->IsText() ? kind->AsText() : "";
  if (source != "H" && source != "V" && source != "point") {
    throw std::invalid_argument("착륙 목표의 종류가 올바르지 않습니다.");
  }
  const Json* const north = observed->Find("north_m");
  const Json* const east = observed->Find("east_m");
  if (north == nullptr || !north->IsNumber() || east == nullptr || !east->IsNumber()) {
    throw std::invalid_argument("착륙 목표의 좌표가 올바르지 않습니다.");
  }
  const double north_m = PilotNumber(*north), east_m = PilotNumber(*east);
  LandingTarget target{north_m, east_m, source};
  if (target.DistanceFrom(landing_.center.north_m, landing_.center.east_m) > landing_.radius_m) {
    throw std::invalid_argument("착륙 목표가 시험 구역 밖에 있습니다.");
  }
  landing_target_ = std::move(target);
  target_observed_s_ = target_time;
}

bool CampusLandingFlight::FinalWithoutTarget(const State& state) const {
  return visual_phase_ == VisualPhase::kDescending && descent_target_ && state.altitude_m <= kFinalVisualHeightM &&
         descent_target_->DistanceFrom(state.north_m, state.east_m) < .32;
}

const LandingTarget* CampusLandingFlight::QualifiedTarget(const State& state) const {
  if (landing_target_) return Fresh(target_observed_s_, state.time_s) ? &*landing_target_ : nullptr;
  return FinalWithoutTarget(state) ? &*descent_target_ : nullptr;
}

DroneFlight::Command CampusLandingFlight::Guidance(const State& state) {
  if (phase_ != FlightPhase::kReady && OnTheWay() && !TrafficClear(state.time_s)) return {};
  return CampusObservationFlight::Guidance(state);
}

DroneFlight::Command CampusLandingFlight::VelocityTo(const State& state, const FieldPoint& place, double speed_mps,
                                                     ClimbLimits limits, double heading_deg) const {
  const double dn = place.north_m - state.north_m, de = place.east_m - state.east_m;
  const double scale = MinOf(1.60, speed_mps / MaxOf(.001, Hypot(dn, de)));
  const double climb = ClampOf((place.altitude_m - state.altitude_m) * 1.1, -limits.descent_mps, limits.climb_mps);
  const double heading_error = FloorModulo(heading_deg - state.heading_deg + 180, 360.0) - 180;
  return {dn * scale, de * scale, climb, ClampOf(heading_error, -30.0, 30.0)};
}

std::optional<DroneFlight::Command> CampusLandingFlight::HighApproachVelocity(const State& state) {
  const double n = state.north_m, e = state.east_m, h = state.altitude_m;
  const double cruise = course_.cruise_height_m;
  const double speed = Hypot(state.north_mps, state.east_mps);
  const std::size_t last = course_.points.size() - 1;
  const auto left = [&](std::size_t corner) {
    const PlanPoint& point = course_.points.at(corner);
    return Hypot(point.north_m - n, point.east_m - e);
  };
  if (visual_phase_ == VisualPhase::kDeparture) {
    if (h < cruise - .55) return VelocityTo(state, {0.0, 0.0, cruise}, 1.0, {.climb_mps = 2.35}, course_.HeadingDeg());
    visual_phase_ = VisualPhase::kCruise;
  }
  if (visual_phase_ == VisualPhase::kCruise) {
    double remaining = left(segment_ + 1);
    // The glide begins from a stop at the entry; the corners before it are flown round.
    const bool at_entry = segment_ + 1 == last - 1;
    if (remaining < (at_entry ? .50 : .80) && (!at_entry || speed < .55)) {
      ++segment_;
      remaining = left(segment_ + 1);
      if (at_entry) visual_phase_ = VisualPhase::kApproachHigh;
    }
    if (visual_phase_ == VisualPhase::kCruise) {
      return FollowSegment(state, ClampOf(cruise - h, -1.6, 2.2), remaining, segment_);
    }
  }

  const PlanPoint& point = course_.points[last];
  const double remaining = left(last);
  const double height = visual_height_m_;
  if (!approach_traffic_s_ && remaining < kApproachTrafficM && h < height + kApproachTrafficHeightM) {
    approach_traffic_s_ = state.time_s;
  }
  if (remaining < kOverMarksM && speed < kOverMarksMps && std::fabs(h - height) < kOverMarksHeightM &&
      std::fabs(state.climb_mps) < kSteadyClimbMps) {
    visual_phase_ = VisualPhase::kReady;
    hold_reference_ = FieldPoint{point.north_m, point.east_m, height};
    return std::nullopt;
  }
  const double along = Project(n, e, segment_).progress_m;
  const double end = course_.chainage_m[last], entry = course_.chainage_m[last - 1];
  // The final glide profile follows measured position, so an optical hold cannot advance the height command into the approach
  // corridor.
  const double fraction = ClampOf((along - entry) / (end - entry), 0.0, 1.0);
  const double glide_height = cruise + (height - cruise) * fraction;
  return VelocityTo(state, {point.north_m, point.east_m, glide_height}, 2.55, {.descent_mps = 1.8}, visual_heading_deg_);
}

DroneFlight::Command CampusLandingFlight::PilotVelocity(const State& state) {
  if (landing_.high_approach && OnTheWay()) {
    if (const std::optional<Command> velocity = HighApproachVelocity(state)) return *velocity;
  }
  const double height = visual_height_m_;
  const double n = state.north_m, e = state.east_m, h = state.altitude_m;
  const double speed = Hypot(state.north_mps, state.east_mps);
  if (visual_phase_ == VisualPhase::kDeparture && h < height - .35) return VelocityTo(state, {0.0, 0.0, height}, 1.0);
  if (visual_phase_ == VisualPhase::kDeparture || visual_phase_ == VisualPhase::kApproach) {
    const PlanPoint& point = course_.points.back();
    visual_phase_ = VisualPhase::kApproach;
    const FieldPoint look{point.north_m, point.east_m, height};
    if (Hypot(n - point.north_m, e - point.east_m) >= kOverMarksM || speed >= kOverMarksMps ||
        std::fabs(h - height) >= kOverMarksHeightM) {
      return VelocityTo(state, look, 2.7);
    }
    visual_phase_ = VisualPhase::kReady;
    hold_reference_ = look;
  }

  const LandingTarget* const seen = QualifiedTarget(state);
  if (!landing_armed_ || !TrafficClear(state.time_s) || seen == nullptr) {
    ClearTarget();
    if (!hold_reference_) hold_reference_ = FieldPoint{n, e, MaxOf(h, kRecoverHeightM)};
    if (landing_armed_ || visual_phase_ != VisualPhase::kReady) visual_phase_ = VisualPhase::kHolding;
    return VelocityTo(state, *hold_reference_, 1.0);
  }

  hold_reference_.reset();
  const LandingTarget target = *seen;
  if (descent_target_ && descent_target_->source == target.source &&
      descent_target_->DistanceFrom(target.north_m, target.east_m) <= .48 &&
      descent_target_->DistanceFrom(n, e) <= kDescentOffM) {
    return DescendingVelocity(state, *descent_target_);
  }
  if (!descent_target_ && target.DistanceFrom(n, e) <= .24 && speed <= .22 && std::fabs(h - height) < .26 &&
      std::fabs(state.climb_mps) < kSteadyClimbMps) {
    descent_target_ = target;
    visual_phase_ = VisualPhase::kDescending;
    return DescendingVelocity(state, target);
  }
  descent_target_.reset();
  visual_phase_ = VisualPhase::kAligning;
  return VelocityTo(state, {target.north_m, target.east_m, height}, 1.55);
}

DroneFlight::Command CampusLandingFlight::DescendingVelocity(const State& state, const LandingTarget& target) const {
  Command command = VelocityTo(state, {target.north_m, target.east_m, 0.0}, .60);
  command.climb_mps = -ClampOf(.68 * state.altitude_m, .20, .95);
  return command;
}

void CampusLandingFlight::CheckMission(const State& state) {
  CampusObservationFlight::CheckMission(state);
  if (!state.grounded) {
    was_airborne_ = true;
    return;
  }
  if (!was_airborne_ || Over()) return;
  const bool armed = std::exchange(landing_armed_, false);
  if (visual_phase_ == VisualPhase::kDescending && armed && TrafficClear(state.time_s) && descent_target_ &&
      QualifiedTarget(state) != nullptr && descent_target_->DistanceFrom(state.north_m, state.east_m) <= kDescentOffM) {
    visual_phase_ = VisualPhase::kLanded;
    at_end_ = true;
    Event("visual_landing_touchdown", [&](RecordWriter& data) {
      data.Set("time_s", state.time_s);
      data.Set("source", descent_target_->source);
      data.Set("north_m", state.north_m);
      data.Set("east_m", state.east_m);
      data.Set("error_m", descent_target_->DistanceFrom(state.north_m, state.east_m));
    });
  } else {
    visual_phase_ = VisualPhase::kAborted;
    ClearTarget();
    Event("visual_landing_aborted", [&](RecordWriter& data) {
      data.Set("time_s", state.time_s);
      data.Set("reason", "unexpected_contact");
      data.Set("north_m", state.north_m);
      data.Set("east_m", state.east_m);
    });
  }
}

void CampusLandingFlight::SampleActors(const State& state, std::vector<StreetActor>& actors) const {
  const double now = state.time_s;
  const auto since = [now](const std::optional<double>& start_s) {
    return start_s ? std::optional<double>(now - *start_s) : std::nullopt;
  };
  actors = landing_traffic_->Sample(since(landing_.high_approach ? approach_traffic_s_ : departure_s_), since(departure_scan_s_), now);
}

void CampusLandingFlight::WriteProcedure(const State& state, RecordWriter& record) const {
  const std::optional<LandingTarget>& target = descent_target_ ? descent_target_ : landing_target_;
  const bool traffic_hold = !TrafficClear(state.time_s);
  const VisualPhase phase = departure_s_ && OnTheWay() && traffic_hold ? VisualPhase::kHolding : visual_phase_;
  const auto landing = record.Open("visual_landing");
  landing->Set("phase", NameOf(phase));
  landing->Set("armed", landing_armed_);
  landing->Set("traffic_hold", traffic_hold);
  landing->Set("time_s", OrNull(observed_s_));
  landing->Set("target_time_s", OrNull(target_observed_s_));
  landing->Set("target", target ? Json::Object({{"north_m", target->north_m}, {"east_m", target->east_m}, {"source", target->source}})
                                : Json());
  landing->Set("departure_scan_s", OrNull(departure_scan_s_));
  if (landing_.high_approach) landing->Set("route_phase", NameOf(visual_phase_));
}

void CampusLandingFlight::Close(const std::optional<std::string>& error, std::string_view status) {
  CampusObservationFlight::Close(error, visual_phase_ == VisualPhase::kAborted ? "aborted" : status);
}

}  // namespace aerodt::solutions::aam::flight_simulation
