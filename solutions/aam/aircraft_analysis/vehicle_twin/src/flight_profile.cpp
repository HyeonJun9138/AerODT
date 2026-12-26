#include "aerodt/solutions/aam/aircraft_analysis/flight_profile.hpp"

#include <algorithm>
#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/wind_field.hpp"
#include "flight_profile_rules.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using engine::contracts::AircraftState;
using engine::control::TransitionDirection;
using engine::runtime::FlownKp2;
using flight_simulation::FlightPhase;
using flight_simulation::RouteWaypoint;
using flight_simulation::TestFailure;
using flight_simulation::VdtFlight;
using flight_simulation::VdtMission;
using foundation::numeric::CeilToInteger;
using foundation::numeric::FixedText;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::Sum;
using foundation::records::Json;
using foundation::records::OrNull;
using foundation::records::RecordWriter;

namespace {

// How close beside the aircraft a building counts for the record's least clearance over the buildings.
constexpr double kClearanceSideM = 25.0;
constexpr double kWindSampleS = .2;

[[nodiscard]] VdtMission MissionOf(std::vector<RouteWaypoint> waypoints) {
  if (waypoints.empty()) throw std::out_of_range("a route without waypoints");
  return {.id = "v2v_profile", .route = true, .waypoints = std::move(waypoints)};
}

// The length of the last two legs, or of all there are.
[[nodiscard]] double FinalLegs(std::span<const double> lengths_m) {
  return Sum(lengths_m.last(std::min<std::size_t>(2, lengths_m.size())));
}

[[nodiscard]] const TurbulentWind* TurbulenceOf(const FlownKp2& aircraft) {
  return dynamic_cast<const TurbulentWind*>(aircraft.WindSetting().field.get());
}

}  // namespace

ProfileHandling ProfileHandling::FromRecord(const Json& profile) {
  const auto real = [](const Json& record, std::string_view name) { return record.At(name).AsReal(); };
  ProfileHandling read;
  if (profile.Flag("strong_wind_departure")) {
    const Json& own = profile.At("strong_wind_departure");
    StrongWindDeparture departure;
    departure.wind_filter_s = own.RealOr("wind_filter_s", departure.wind_filter_s);
    departure.yaw_limit_deg_s = own.RealIf("yaw_limit_deg_s");
    departure.position_speed_mps = own.RealOr("position_speed_mps", departure.position_speed_mps);
    departure.runup_airspeed_share = real(own, "runup_airspeed_share");
    departure.alignment_deg = real(own, "alignment_deg");
    departure.track_filtered_wind = own.Flag("track_filtered_wind");
    if (own.Flag("turbulence_yaw")) {
      const Json& yaw = own.At("turbulence_yaw");
      departure.turbulence_yaw = {real(yaw, "gain_per_s"), real(yaw, "limit_deg_s")};
    }
    read.strong_wind_departure = departure;
  }
  if (profile.Flag("strong_wind_landing")) {
    const Json& own = profile.At("strong_wind_landing");
    StrongWindLanding landing{.heading_gain_per_s = real(own, "heading_gain_per_s"),
                              .max_tilt_deg = real(own, "max_tilt_deg"),
                              .full_downflow_mps = real(own, "full_downflow_mps"),
                              .position_gain_per_s = real(own, "position_gain_per_s"),
                              .position_speed_mps = real(own, "position_speed_mps"),
                              .upwind_mps = real(own, "upwind_mps"),
                              .min_recovery_height_m = real(own, "min_recovery_height_m"),
                              .alignment_deg = real(own, "alignment_deg"),
                              .drift_mps = real(own, "drift_mps"),
                              .flare_gain_per_s = real(own, "flare_gain_per_s")};
    landing.min_sink_mps = own.RealOr("min_sink_mps", landing.min_sink_mps);
    landing.max_sink_mps = own.RealOr("max_sink_mps", landing.max_sink_mps);
    read.strong_wind_landing = landing;
  }
  if (profile.Flag("hover_tilt_trim")) {
    const Json& own = profile.At("hover_tilt_trim");
    read.hover_tilt_trim = {.start_mps = real(own, "start_mps"),
                            .full_mps = real(own, "full_mps"),
                            .full_downflow_mps = real(own, "full_downflow_mps"),
                            .approach_height_gain_per_s = real(own, "approach_height_gain_per_s"),
                            .approach_descent_mps = real(own, "approach_descent_mps")};
  }
  if (profile.Flag("route_energy")) {
    const Json& own = profile.At("route_energy");
    read.route_energy = {.current_at_20_mps_a = real(own, "current_at_20_mps_a"),
                         .current_at_22_mps_a = real(own, "current_at_22_mps_a"),
                         .terminal_reserve_share = real(own, "terminal_reserve_share")};
  }
  if (profile.Flag("turbulence_flare")) {
    const Json& flare = profile.At("turbulence_flare");
    read.downflow_sigma = flare.RealOr("downflow_sigma", 0.0);
    if (flare.Flag("entry_wind_filter_s")) read.entry_wind_filter_s = real(flare, "entry_wind_filter_s");
    if (flare.Flag("landing_reserve")) {
      const Json& reserve = flare.At("landing_reserve");
      read.landing_reserve = {real(reserve, "min_power_w"), real(reserve, "settle_s")};
    }
  }
  read.downflow_allowance_mps = profile.RealIf("downflow_allowance_mps");
  return read;
}

Json ObstacleSummary::ToRecord() const {
  Json::List buildings_under;
  for (const TallBuilding& building : tallest) buildings_under.push_back(building.ToRecord());
  return Json::Object({{"buildings", buildings}, {"missing", missing}, {"covered", covered},
                       {"fetched", OrNull(fetched)}, {"clearance_m", clearance_m},
                       {"tallest", std::move(buildings_under)}, {"transition_height_m", transition_height_m},
                       {"raised", raised}});
}

// ---- before the flight --------------------------------------------------------------------------------------------------

ProfileFlight::ProfileFlight(std::shared_ptr<FlownKp2> aircraft, flight_simulation::FlightSite site,
                             flight_simulation::FlightProfile profile, FlightPlan plan, std::vector<RouteWaypoint> waypoints,
                             ProfileFlightOptions options)
    : VdtFlight(std::move(aircraft), std::move(site), std::move(profile), MissionOf(std::move(waypoints)),
                std::move(options.flight)),
      plan_(std::move(plan)),
      gusts_(ProfileHandling::FromRecord(kp2_->Setup().profile)),
      buildings_(options.buildings ? std::move(options.buildings) : std::make_shared<ObstacleField>(
                                                                        std::vector<ObstacleField::BuildingPointer>{})),
      stopping_(std::move(options.stopping)),
      leg_lengths_m_(LegLengths(mission_.waypoints)),
      runup_mps_(flight_simulation::RunupSpeedMps(profile_.speed_mps.Value())),
      rotor_descent_gradient_(kRotorDescentSlope) {
  if (plan_.arrival == "T4") {
    rotor_approach_m_ = (plan_.arrival_levels->rotor_end_m - plan_.arrival_levels->hover_m) / kRotorDescentSlope;
  }
  const auto& wind = kp2_->WindSetting().base_mps;
  wind_sample_ = {0.0, wind[0], wind[1]};
  ConsiderCorrections();
  SelectConversions(options.controller, options.controller_name);
  PlanSpeeds(options.route_length_m);
}

void ProfileFlight::SelectConversions(const Json& controller, const std::optional<std::string>& name) {
  const Json& package = kp2_->Setup().profile;
  approach_speed_mps_ = ApproachSpeedMps(package.At("full_tilt_mps").AsReal(), plan_);
  auto& law = kp2_->Controller();
  law.Transition().Select(TransitionDirection::kForward, plan_.method);
  law.Transition().Select(TransitionDirection::kReverse, plan_.return_method);
  law.Transition().guidance.follow_route_height = plan_.arrival_levels.has_value();
  const Json tuning = PlanTuning(kp2_->Setup().identifier, package, plan_, controller);
  if (tuning.Truthy()) law.ApplyTuning(name && !name->empty() ? *name : "plan", law.CheckTuning(tuning));
}

void ProfileFlight::PlanSpeeds(double route_length_m) {
  const double cruise = CruiseMps();
  // Wing-borne climb and descent the mission asks for at most; the descent keeps up with the approach slope.
  wing_climb_mps_ = MinOf(6.0, 0.1 * cruise);
  wing_descent_mps_ = MaxOf(1.2, 1.4 * kDescentSlope * cruise);
  const std::vector<RouteWaypoint>& points = mission_.waypoints;
  const RouteWaypoint pad = points.back();
  const RouteWaypoint before = points.size() > 1 ? points[points.size() - 2] : RouteWaypoint{};
  const double course = std::atan2(pad.east_m - before.east_m, pad.north_m - before.north_m);
  final_north_ = std::cos(course);
  final_east_ = std::sin(course);
  const auto& wind = kp2_->WindSetting().base_mps;
  const double north = wind[0], east = wind[1];
  const double delay = CruiseWindDelayS(points, leg_lengths_m_, cruise, north, east);
  cruise_timeout_s_ = MinOf(kMaxFlightS, 240 + 1.6 * route_length_m / cruise + delay);
  route_time_s_ = Sum(leg_lengths_m_) / cruise + delay;
  // During flare and braking the aircraft cannot correct lateral drift instantly. Reserve the observed hover footprint plus the
  // crosswind drift over the time reserved for levelling off.
  final_crosswind_mps_ = std::fabs(east * std::cos(course) - north * std::sin(course));
  // The wind field's horizontal RMS envelope is for planning, without looking ahead in a seeded trace. Keep the mean for the
  // speed law.
  const TurbulentWind* const field = TurbulenceOf(*kp2_);
  const double drift = Hypot(final_crosswind_mps_, field != nullptr ? field->SigmaMps() : 0.0) * kLevelBeforeBrakingS;
  if (before.arc) {
    const double sweep = Radians(before.arc->sweep_deg);
    const double inbound = course - sweep;
    double tailwind = MaxOf(north * std::cos(inbound) + east * std::sin(inbound), north * std::cos(course) + east * std::sin(course));
    const double turn_to_wind = std::remainder(std::atan2(east, north) - inbound, 2 * kPi);
    if (MinOf(0.0, sweep) <= turn_to_wind && turn_to_wind <= MaxOf(0.0, sweep)) tailwind = Hypot(north, east);
    if (tailwind > runup_mps_) {
      // Slow for the bend without commanding rotor-borne speed on the straight. The final leg has its own braking-distance
      // check.
      const double wing_speed = MinOf(approach_speed_mps_, kp2_->Controller().Pace().speeds.full_tilt_mps);
      approach_speed_mps_ = MaxOf(wing_speed, approach_speed_mps_ - tailwind);
    }
  }
  PlanHeights(MaxOf(kWingSideM, kHoverSideM + drift));
}

void ProfileFlight::PlanHeights(double approach_side_m) {
  const double cruise = CruiseMps();
  std::vector<GroundPoint> track;
  for (const auto& point : flight_simulation::GroundTrack(mission_.waypoints)) track.push_back({point.north_m, point.east_m});
  heights_ = std::make_shared<RouteHeights>(buildings_, track,
                                            HeightRules{.descent_slope = kDescentSlope,
                                                        .climb_slope = ClimbSlope(cruise),
                                                        .clearance_m = kPlannedClearanceM,
                                                        .approach_length_m = FinalLegs(leg_lengths_m_),
                                                        .approach_side_m = approach_side_m});
  // The plan's transition height, raised where a building ahead needs more than it. Keep the selected stationary hover and the
  // setup's minimum. The moving reference picks up the tracking reserve as conversion starts.
  nominal_hover_m_ = plan_.departure_levels ? plan_.departure_levels->hover_m : plan_.transition_altitude_m;
  start_height_m_ =
      MaxOf(nominal_hover_m_, static_cast<double>(CeilToInteger(heights_->SafeAt(0.0) - kHeightTrackingReserveM)));
  climb_timeout_s_ = 120 + start_height_m_ / 1.4;
  nominal_approach_mps_ = approach_speed_mps_;
  approach_speed_mps_ = FinalAirspeed(plan_.return_method);
  const double approach = approach_speed_mps_;
  const double braking = BrakingDistance(approach, plan_.return_method) + rotor_approach_m_;
  const double final_run = leg_lengths_m_.size() > 1 ? FinalLegs(leg_lengths_m_) : 0.0;
  const double slowing = MaxOf(0.0, Power(cruise, 2) - Power(approach, 2)) / (2 * kApproachDecelMps2);
  approach_level_from_m_ = MaxOf(braking + kLevelBeforeBrakingS * approach, final_run + slowing + 5 * cruise);
}

ObstacleSummary ProfileFlight::Obstacles() const {
  const auto& source = buildings_->Source();
  ObstacleSummary summary{.buildings = buildings_->Buildings().size(),
                          .missing = source && source->missing,
                          .covered = source && source->covered,
                          .fetched = std::nullopt,
                          .tallest = heights_->Summary(),
                          .transition_height_m = start_height_m_,
                          .raised = start_height_m_ > nominal_hover_m_};
  if (source && !source->missing) summary.fetched = source->fetched;
  return summary;
}

// ---- the wind -----------------------------------------------------------------------------------------------------------

void ProfileFlight::ConsiderCorrections() {
  const auto& wind = kp2_->WindSetting().base_mps;
  const auto& departure = gusts_.strong_wind_departure;
  const bool strong = veering_approach_ != nullptr && Hypot(wind[0], wind[1]) > runup_mps_;
  departure_correction_ = strong && departure ? &*departure : nullptr;
  departure_yaw_ =
      turbulence_flare_ != nullptr && departure && departure->turbulence_yaw ? &*departure->turbulence_yaw : nullptr;
  landing_correction_ =
      departure_correction_ != nullptr && gusts_.strong_wind_landing ? &*gusts_.strong_wind_landing : nullptr;
  hover_tilt_trim_ = landing_correction_ != nullptr && gusts_.hover_tilt_trim ? &*gusts_.hover_tilt_trim : nullptr;
}

// Of the design spread of the field, without looking ahead in its trace.
double ProfileFlight::SpreadDownflowMps() const {
  const TurbulentWind* const field = TurbulenceOf(*kp2_);
  return (field != nullptr ? field->VerticalSigmaMps() : 0.0) * (turbulence_flare_ != nullptr ? gusts_.downflow_sigma : 0.0);
}

double ProfileFlight::DownflowHeightM(double down_mps) const {
  if (!gusts_.downflow_allowance_mps) return 0.0;
  return MaxOf(0.0, down_mps - *gusts_.downflow_allowance_mps) * kLevelBeforeBrakingS;
}

void ProfileFlight::ChangeWind(const Json& setting) {
  VdtFlight::ChangeWind(setting);
  ConsiderCorrections();
  const auto& wind = kp2_->WindSetting().base_mps;
  wind_sample_ = {kp2_->TimeS(), wind[0], wind[1]};
  next_wind_sample_s_ = 0.0;
  entry_wind_.reset();
  final_crosswind_mps_ = std::fabs(wind[1] * final_north_ - wind[0] * final_east_);
  downflow_margin_m_ = MaxOf(downflow_margin_m_, DownflowHeightM(SpreadDownflowMps()));
}

// ---- the pilot ----------------------------------------------------------------------------------------------------------

void ProfileFlight::Action(std::string_view action, const Json& value) {
  VdtFlight::Action(action, value);
  auto& law = kp2_->Controller();
  if (!armed_test_) law.Transition().guidance.forward_rate_limit_deg_s.reset();
  if (action != "takeoff") return;
  tilt_sample_.reset();
  law.Transition().guidance.forward_rate_limit_deg_s.reset();
  next_wind_sample_s_ = 0.0;
  approaching_ = false;
  approach_gust_mps_ = 0.0;
  entry_wind_.reset();
  // A peak first encountered during braking is too late to climb for. Use the field's design spread, then increase only on
  // measured flow.
  downflow_margin_m_ = DownflowHeightM(SpreadDownflowMps());
  wind_departure_ = false;
  const auto& wind = kp2_->WindSetting().base_mps;
  wind_sample_ = {stage_start_s_, wind[0], wind[1]};
  law.request.route_speed_limit_mps.reset();
  if (gusts_.route_energy) CheckDepartureEnergy();
}

// Screens the requested route after computing every preflight reserve.
void ProfileFlight::CheckDepartureEnergy() {
  const ProfileHandling::RouteEnergy& energy = *gusts_.route_energy;
  const double capacity = kp2_->Setup().aircraft->battery_capacity_ah;
  // KP-2C measured level-flight pack currents at the range and normal settings. Do not extrapolate a saving at speeds below the
  // range trim.
  const double low = energy.current_at_20_mps_a, high = energy.current_at_22_mps_a;
  const double amps = low + MaxOf(0.0, (CruiseMps() - 20.0) / 2.0) * (high - low);
  const double required = route_time_s_ * amps / 3600.0 + capacity * energy.terminal_reserve_share;
  const double available = capacity * kp2_->BatteryCharge();
  metrics_.SetRouteFigure("required_ah", required);
  metrics_.SetRouteFigure("available_ah", available);
  if (required <= available) return;
  armed_test_ = false;
  phase_ = FlightPhase::kReady;
  failed_stage_ = stage_;
  failure_ = TestFailure::kInsufficientRange;
  Event("test_result", [&](RecordWriter& data) {
    data.Set("outcome", "failed");
    data.Set("reason", NameOf(*failure_));
    data.Set("stage", NameOf(*failed_stage_));
    data.Set("time_s", stage_start_s_);
    data.Set("metrics", metrics_.ToRecord());
  });
  Enter(TestStage::kFailed, stage_start_s_);
}

// ---- a step -------------------------------------------------------------------------------------------------------------

ProfileFlight::State ProfileFlight::Step(double elapsed_s) {
  const State state = VdtFlight::Step(elapsed_s);
  if (stage_ == TestStage::kIdle || stage_ == TestStage::kDepartWait || stage_ == TestStage::kComplete ||
      stage_ == TestStage::kFailed || state.grounded) {
    return state;
  }
  WatchWind(state, elapsed_s);
  MeasureRoute(state);
  return state;
}

// Keeps room for the gusts met on the way.
void ProfileFlight::WatchWind(const State& state, double elapsed_s) {
  const auto& air = SeenIn(state).wind.ned_mps;
  const auto& mean = kp2_->WindSetting().base_mps;
  const bool on_the_way = stage_ == TestStage::kRouteCruise && !approaching_;
  if (on_the_way) {
    // An upwind departure already reserves the full observed gust. On other tracks the headwind can still drop before
    // conversion. Keep the largest sustained increase in speed along the final leg.
    if (!wind_departure_ && turbulence_flare_ != nullptr && gusts_.entry_wind_filter_s && !paused_) {
      const EntryWind last = entry_wind_.value_or(EntryWind{state.time_s - elapsed_s, 0.0});
      const double along = SustainedTailwind(last.along_mps, air, mean, final_north_, final_east_, state.time_s - last.time_s,
                                             *gusts_.entry_wind_filter_s);
      entry_wind_ = {state.time_s, along};
      approach_gust_mps_ = MaxOf(approach_gust_mps_, along);
    }
    downflow_margin_m_ = MaxOf(downflow_margin_m_, DownflowHeightM(air[2]));
  }
  if (!(state.time_s >= next_wind_sample_s_)) return;
  next_wind_sample_s_ = state.time_s + kWindSampleS;
  if (wind_departure_ && on_the_way) {
    // Keep room for the gusts actually encountered before committing to the final bend.
    approach_gust_mps_ = MaxOf(approach_gust_mps_, Hypot(air[0] - mean[0], air[1] - mean[1]));
  }
}

// The figures of the route's safety: the least height over a building close under the aircraft, and how far the arrival ran past
// the pad along the last leg. The clearance is read at every guidance sample, even when the browser only receives the last pose
// in an accelerated group of steps.
void ProfileFlight::MeasureRoute(const State& state) {
  if (const auto building = buildings_->Highest({state.north_m, state.east_m}, kClearanceSideM)) {
    const double gap = state.altitude_m - building->top_m;
    const std::optional<double> least = metrics_.RouteFigure("building_clearance_m");
    if (!least || gap < *least) metrics_.SetRouteFigure("building_clearance_m", gap);
  }
  if (!Arriving(stage_)) return;
  const std::vector<RouteWaypoint>& points = mission_.waypoints;
  const RouteWaypoint& pad = points.back();
  const double from_north = points.size() > 1 ? points[points.size() - 2].north_m : 0.0;
  const double from_east = points.size() > 1 ? points[points.size() - 2].east_m : 0.0;
  const double north = pad.north_m - from_north, east = pad.east_m - from_east;
  double length = Hypot(north, east);
  if (length == 0.0) length = 1.0;
  const double past = ((state.north_m - pad.north_m) * north + (state.east_m - pad.east_m) * east) / length;
  metrics_.SetRouteFigure("pad_overshoot_m", MaxOf(metrics_.RouteFigure("pad_overshoot_m").value_or(0.0), past));
}

// A building entered ends the flight as a collision: those along the route, not the site's own roofs.
void ProfileFlight::CheckBuildings(const State& state, const State& before) {
  for (const AircraftState* const sample : {static_cast<const AircraftState*>(&state), static_cast<const AircraftState*>(&before)}) {
    for (const auto& building : buildings_->Near({sample->north_m, sample->east_m}, Reach())) {
      if (!(sample->altitude_m < building->top_m)) continue;
      phase_ = FlightPhase::kCollision;
      obstacle_ = building->name.empty() ? "건물 " + FixedText(building->top_m, 0) + " m" : building->name;
      ClearInput();
      Event("collision", [&](RecordWriter& data) {
        data.Set("obstacle", *obstacle_);
        data.Set("height_m", building->top_m);
        data.Set("time_s", state.time_s);
      });
      return;
    }
  }
}

double ProfileFlight::StageTimeoutS() const {
  if (stage_ == TestStage::kRouteCruise) return cruise_timeout_s_;
  const bool by_procedure = plan_.departure_levels || plan_.arrival_levels;
  const bool on_rotors =
      stage_ == TestStage::kRotorClimb || stage_ == TestStage::kRotorDescent || stage_ == TestStage::kPadApproach;
  if (by_procedure && on_rotors) return 180.0 + plan_.cruise_altitude_m / 1.3;
  if (stage_ == TestStage::kClimb || stage_ == TestStage::kPadApproach) return MaxOf(180.0, climb_timeout_s_);
  return 180.0;
}

// ---- the screen ---------------------------------------------------------------------------------------------------------

namespace {

void WriteGuidance(flight_simulation::TestStage stage, RecordWriter& mission) {
  using flight_simulation::TestStage;
  if (stage == TestStage::kConversion) mission.Set("departure_guidance", "join_route");
  if (stage == TestStage::kClimb || stage == TestStage::kDepartHover) mission.Set("departure_guidance", "into_wind");
}

}  // namespace

void ProfileFlight::WriteSnapshot(const State& state, RecordWriter& record) const {
  VdtFlight::WriteSnapshot(state, record);
  const auto mission = record.Open("mission");
  mission->SetOrNull("height_ref_m", height_ref_m_);
  if (wind_departure_) WriteGuidance(stage_, *mission);
}

void ProfileFlight::WriteStep(const State& state, RecordWriter& record) const {
  VdtFlight::WriteStep(state, record);
  if (wind_departure_ && unjudged_) WriteGuidance(unjudged_->stage, *record.Open("mission"));
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
