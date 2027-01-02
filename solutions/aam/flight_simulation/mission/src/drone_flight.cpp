#include "aerodt/solutions/aam/flight_simulation/drone_flight.hpp"

#include <cmath>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using engine::contracts::AircraftWind;
using engine::contracts::VelocityRuntime;
using engine::contracts::WindVelocity;
using foundation::numeric::ClampOf;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::records::Json;
using foundation::records::RecordWriter;

constexpr double kTakeoffHeightM = 2.4;
// With the room below that a change to flight on the wing needs.
constexpr double kWingedTakeoffHeightM = 4.6;
constexpr double kLowestCruiseM = 4.0;
constexpr double kKeepsHeightWithinM = .5;
// The corridors for air taxis over the city end this high. The limit of a flying field is one for drones: below it an aircraft
// that has left the field on its wing would often find no way home over the hills and towers between.
constexpr double kWingedCeilingM = 600.0;
// The rotors of an air taxi work this much less once its wing carries: the estimate of its battery.
constexpr double kHoverWork = .74;
constexpr double kWingWork = .30;
constexpr double kTakeoffBatteryPct = 8.0;
constexpr double kLowBatteryPct = 4.0;
constexpr double kStopsAndTouchesDownS = 15.0;  // besides the way down itself
// The last metres before the edge of the field: the way out is slowed down here.
constexpr double kEdgeM = 32.0;
// A roof within this much more than the reach of the aircraft is climbed over on the way home.
constexpr double kReturnBesideM = 6.0;
// One that comes on its wing flies this much higher than what is on its way: fast, and over the trees of the hills.
constexpr double kWingedMarginM = 30.0;
// In a wind that is too gusty for its wing, and has become so since it left, it may lose this much on the way.
constexpr double kFallsInGustsM = 40.0;
// Whoever has not come to a stop after this long is carried along by a wind from the side: a landing would never go down, a return
// would never begin. An aircraft that stops by itself takes ten seconds at most.
constexpr double kStopWithinS = 15.0;
// A gusty wind may hold an air taxi that came from its wing a few metres off for minutes. After this long it goes down as soon as
// it is so near, closes in further on its way, and waits a while over the ground until the pad is below it.
constexpr double kComesDownWithinS = 25.0;
// One that has never left for its wing flies home as it always did. Some never stood still over the pad: these go down at last, when
// they are no faster than this.
constexpr double kComesDownAtLastS = 90.0;
constexpr double kSlowOverThePadMps = 2.0;
constexpr double kNearThePadM = 4.0;
constexpr double kLastMetresM = 3.0;
constexpr double kBesideThePadM = 1.5;
constexpr double kWaitsOverThePadS = 40.0;
// Nothing holds it over the pad while it sinks fast from high up: from so far off it comes back before it goes on, higher than the
// second height from further off.
constexpr double kCarriedOffM = 10.0;
constexpr double kHighUpM = 150.0;
constexpr double kCarriedOffHighUpM = 40.0;
// Whoever touches the ground this fast on a wing has crashed.
constexpr double kTouchesDownMps = 5.0;
// Wind of 22 m/s carried an air taxi along the ground for half a minute while it still came down gently: there it is pressed down.
constexpr double kOnTheGroundM = .05;
constexpr double kPressesDownMps = 1.5;
constexpr double kWaypointReachM = 8.0;
constexpr double kWaypointHeightM = 6.0;
// The precision landing counts from this far out and ends this near the middle of the pad.
constexpr double kPrecisionOutM = 35.0;
constexpr double kPrecisionHeightM = 5.0;
constexpr double kPrecisionLandingM = 2.5;

}  // namespace

const char* DroneFlight::ReasonOf(Stay why) {
  switch (why) {
    case Stay::kHighGround: return "high_ground";
    case Stay::kRoofBelow: return "roof_below";
    case Stay::kWayHome: return "way_home";
    case Stay::kClosedAhead: return "closed_ahead";
    case Stay::kGustyWind: return "gusty_wind";
    case Stay::kLowBattery: return "low_battery";
    case Stay::kNothing: break;
  }
  return "";
}

DroneFlight::DroneFlight(std::shared_ptr<VelocityRuntime> runtime, FlightSite site, FlightProfile profile,
                         FlightScenario scenario, FlightOptions options)
    : PilotedFlight(runtime, std::move(site), std::move(profile), std::move(scenario), std::move(options)),
      runtime_(std::move(runtime)),
      return_altitude_m_(roof_clearance_m_) {
  phase_ = runtime_->Observe().grounded ? FlightPhase::kReady : FlightPhase::kFlying;
}

bool DroneFlight::CanResumeManual(const State& state) const { return !state.grounded && battery_pct_ > kLowBatteryPct; }

double DroneFlight::LowBatteryPct(const State& state) const {
  if (!wing_ || !profile_.hand_cruise->battery) return kLowBatteryPct;
  const auto& [rotors_pct, change_pct, hover_pct_per_s] = *profile_.hand_cruise->battery;
  // On its way home it goes on for as long as it can still come down.
  const double rest_s = phase_ == FlightPhase::kFlying ? kStopsAndTouchesDownS : 0.0;
  const double down_s = state.altitude_m / profile_.hand_cruise->climb_mps + rest_s;
  return MaxOf(kLowBatteryPct, rotors_pct + (state.hovering ? 0.0 : change_pct) + hover_pct_per_s * down_s);
}

bool DroneFlight::LandsForItsBattery(const State& state) const {
  if (!allow_battery_autoland_) return false;
  const bool goes_home = phase_ == FlightPhase::kReturnClimb || phase_ == FlightPhase::kReturnTravel;
  if (phase_ != FlightPhase::kFlying && !(goes_home && wing_ && profile_.hand_cruise->battery)) return false;
  return battery_pct_ <= LowBatteryPct(state);
}

void DroneFlight::RequestHover() {
  if (wing_) wing_->Stop();
  if (!cruise_requested_) return;
  if (!wing_) runtime_->SetCruise(false);
  cruise_requested_ = false;
}

void DroneFlight::ComeToRest(FlightPhase phase) {
  RequestHover();
  braking_since_s_.reset();
  near_the_pad_since_s_.reset();
  beside_the_pad_since_s_.reset();
  hovers_since_s_.reset();
  landing_place_.reset();
  stopped_elsewhere_ = false;
  stays_for_ = Stay::kNothing;
  phase_ = phase;
}

void DroneFlight::LeaveForTheWing(const State& state) {
  if (wing_) {
    wing_->Leave(state, field_);
    stays_for_ = Stay::kNothing;
    return;
  }
  const double ceiling_m = MaxOf(ceiling_m_, kWingedCeilingM);
  WingGuidance wing(*profile_.hand_cruise, runtime_, Reach(), ceiling_m);
  wing.Leave(state, field_);  // throws where the way ahead is closed: then nothing has changed
  wing_.emplace(std::move(wing));
  ceiling_m_ = ceiling_m;
  runtime_->HoldPlace();
}

void DroneFlight::Cruise(const State& state, bool enabled) {
  const double lowest_m = profile_.cruise_height_m.Or(kLowestCruiseM);
  // The take-off of an air taxi ends at this height, and in a gusty wind it sags by a foot.
  const double within_m = profile_.hand_cruise ? kKeepsHeightWithinM : 0.0;
  if (paused_ || phase_ != FlightPhase::kFlying || (enabled && state.altitude_m < lowest_m - within_m)) {
    throw std::invalid_argument("이륙 후 고도 " + std::to_string(static_cast<int>(lowest_m)) + " m 이상에서 순항으로 전환하세요.");
  }
  if (profile_.hand_cruise) {
    if (enabled && !free_flight_) throw std::invalid_argument("자유 비행에서 순항으로 전환하세요.");
    if (enabled) {
      if (!cruise_requested_) LeaveForTheWing(state);
    } else if (wing_) {
      wing_->Stop();
    }
  } else {
    runtime_->SetCruise(enabled);
  }
  cruise_requested_ = enabled;
}

void DroneFlight::Action(std::string_view action, const Json& value) {
  if (action != "mode" && action != "cruise" && action != "takeoff" && action != "land" && action != "return" &&
      action != "cancel_assist") {
    PilotedFlight::Action(action, value);
    return;
  }
  const State state = runtime_->Observe();
  if (action == "mode") {
    const std::optional<PilotMode> mode = value.IsText() ? PilotModeOf(value.AsText()) : std::nullopt;
    if (!mode) throw std::invalid_argument("알 수 없는 비행 모드입니다.");
    mode_ = *mode;
  } else if (action == "cruise") {
    if (!profile_.cruise_supported || !value.IsBool()) throw std::invalid_argument("이 기체에서는 순항 전환을 사용할 수 없습니다.");
    Cruise(state, value.AsBool());
  } else {
    if (phase_ == FlightPhase::kCollision) throw std::invalid_argument("충돌 후에는 비행을 다시 시작하세요.");
    if (paused_) throw std::invalid_argument("재개한 뒤 조종하세요.");
    if (action == "takeoff") {
      if (phase_ != FlightPhase::kReady || battery_pct_ < kTakeoffBatteryPct) {
        throw std::invalid_argument("이륙하려면 착륙 상태와 배터리 잔량을 확인하세요.");
      }
      phase_ = FlightPhase::kTakeoff;
    } else if (action == "cancel_assist") {
      if (CanResumeManual(state)) phase_ = FlightPhase::kFlying;
    } else if (phase_ != FlightPhase::kReady) {
      if (action == "land") {
        if (field_.GroundRise(state.north_m, state.east_m) > kGroundRideM) {
          throw std::invalid_argument("이 지점은 지면이 이륙장보다 높아 착륙할 수 없습니다. 이륙점 복귀를 사용하세요.");
        }
        if (wing_ && state.hovering && RoofBelow(state)) {
          throw std::invalid_argument("아래에 건물이 있어 착륙할 수 없습니다. 위치를 옮긴 뒤 착륙하세요.");
        }
        ComeToRest(FlightPhase::kLanding);
      } else {
        Return(state);
      }
    }
    ClearInput();
  }
  LogAction(action, value, state.time_s);
}

bool DroneFlight::RoofBelow(const State& state) const {
  const PlanPoint here{state.north_m, state.east_m};
  return field_.HighestBetween(here, here, Reach()) > MaxOf(0.0, field_.GroundRise(here.north_m, here.east_m)) + kGroundRideM;
}

void DroneFlight::Return(const State& state) {
  const double altitude_m = MaxOf(MaxOf(roof_clearance_m_, state.altitude_m), ClearWayHome(state.north_m, state.east_m));
  // An open passage can be flown through, but a climb straight up may hit what is above it.
  for (const Landmark& landmark : field_.Landmarks()) {
    const double base_m = field_.Roofs()[landmark.building].top_m - landmark.shape->HeightM();
    if (landmark.shape->Touches(state.north_m, state.east_m, state.altitude_m - base_m, altitude_m - base_m, Reach())) {
      throw std::invalid_argument(landmark.shape->Name() + " 아래에서 벗어난 후 이륙점 복귀를 요청하세요.");
    }
  }
  return_altitude_m_ = altitude_m;
  came_on_wing_ = false;
  ComeToRest(FlightPhase::kReturnClimb);
}

double DroneFlight::ClearWayHome(double north_m, double east_m) const {
  const double highest_m = field_.HighestOnTheWayHome(north_m, east_m, Reach() + kReturnBesideM);
  if (!(highest_m > 0)) return 0.0;
  if (free_flight_ && highest_m + kReturnMarginM > ceiling_m_) {
    throw std::invalid_argument("직선 복귀에 필요한 높이가 비행 고도 한도를 넘습니다. 다른 위치에서 복귀를 시도하세요.");
  }
  return MinOf(ceiling_m_, highest_m + kReturnMarginM);
}

DroneFlight::Command DroneFlight::SteeredVelocity(const State& state, std::optional<double> cruise_steering) const {
  const ModeLimits limits = LimitsOf(mode_);
  const double heading = Radians(state.heading_deg);
  const double lateral = cruise_requested_ ? 0.0 : controls_.right;
  const double speed = limits.horizontal * profile_.speed_mps.Value() / MaxOf(1.0, Hypot(controls_.forward, lateral));
  double north = speed * (controls_.forward * std::cos(heading) - lateral * std::sin(heading));
  double east = speed * (controls_.forward * std::sin(heading) + lateral * std::cos(heading));
  const double vertical_limit = controls_.climb >= 0 ? profile_.climb_mps.Value() : profile_.descent_mps.Value();
  double climb = limits.vertical * vertical_limit * controls_.climb;
  double steering = controls_.yaw;
  if (cruise_requested_) steering = cruise_steering ? *cruise_steering : ClampOf(steering + controls_.right, -1.0, 1.0);
  const double yaw = TurnRate(state) * steering;
  climb = MinOf(climb, MaxOf(0.0, (ceiling_m_ - state.altitude_m) * .65));
  const double n = state.north_m, e = state.east_m;
  if (climb < 0) {
    // Down to the level ground, or no lower than ground that stands well above it.
    const double floor_m = MaxOf(0.0, field_.GroundRise(n, e) - kGroundRideM);
    climb = MaxOf(climb, -.38 - (state.altitude_m - floor_m) * .85);
  }
  if (!free_flight_) {
    const double distance = Hypot(n, e);
    const double range_m = field_.Site().range_m.Value();
    if (distance > MaxOf(0.0, range_m - kEdgeM)) {
      const double away = (north * n + east * e) / distance;
      const double excess = MaxOf(0.0, away - MaxOf(0.0, (range_m - distance) * .55));
      north -= excess * n / distance;
      east -= excess * e / distance;
    }
  }
  return {north, east, climb, yaw};
}

// What a full stick turns. On the wing a turn needs bank, and one steeper than the wing carries ends in a fall: there it is the
// turn this bank flies at the speed the aircraft has, also while it is still on its way back to the rotors.
double DroneFlight::TurnRate(const State& state) const {
  const double rate = LimitsOf(mode_).yaw * profile_.yaw_rate_deg_s.Value();
  const double speed = Hypot(state.north_mps, state.east_mps);
  if (!cruise_requested_ && speed < 1.25 * profile_.speed_mps.Value()) return rate;
  const double turn_radps = kGravityMps2 * std::tan(Radians(profile_.wing_bank_deg.Or(90.0))) / MaxOf(speed, 1.0);
  return MinOf(rate, foundation::numeric::Degrees(turn_radps));
}

double DroneFlight::TakeoffHeightM() const {
  return profile_.takeoff_height_m.Or(profile_.cruise_supported ? kWingedTakeoffHeightM : kTakeoffHeightM);
}

DroneFlight::Command DroneFlight::TakeoffClimb(double altitude_m) const {
  return {.climb_mps = ClampOf((TakeoffHeightM() + .4 - altitude_m) * 1.25, .45, 2.1)};
}

DroneFlight::Command DroneFlight::LandingDescent(double altitude_m) {
  return {.climb_mps = -ClampOf(altitude_m * .6, .25, 1.4)};
}

std::optional<DroneFlight::Command> DroneFlight::WingCommand(const State& state) {
  const bool stopped = state.hovering && Hypot(state.north_mps, state.east_mps) <= kStoppedMps;
  const bool lifting = wing_->Now() == WingGuidance::Stage::kLift;
  const bool on_the_way = wing_->Now() == WingGuidance::Stage::kRise || wing_->Now() == WingGuidance::Stage::kAway;
  switch (phase_) {
    case FlightPhase::kFlying: {
      if (!on_the_way) return wing_->Lift(state, controls_, LimitsOf(mode_), field_);
      cruise_requested_ = true;  // also when that was on the way home
      const Command steered = wing_->Steer(state, controls_, LimitsOf(mode_), field_);
      const bool too_gusty = wing_->TooGusty();
      if (!wing_->ClosedAhead() && !too_gusty) return steered;
      // It waits in front of a mountain that stands higher than it may fly, and in a wind its wing cannot fly in: T is refused
      // there as well.
      ComeToRest(FlightPhase::kFlying);
      return StayThere(too_gusty ? Stay::kGustyWind : Stay::kClosedAhead);
    }
    case FlightPhase::kReturnClimb: {
      if (!stopped || on_the_way || stopped_elsewhere_) return std::nullopt;
      // It has come to a stop somewhere else than where the return was asked for: another way home, over other roofs.
      const bool on_wing = Hypot(state.north_m, state.east_m) > kWingHomeM;
      const double highest_m = on_wing ? wing_->HighestOnTheWayHomeM(state, field_)
                                       : field_.HighestOnTheWayHome(state.north_m, state.east_m, Reach() + kReturnBesideM);
      if (highest_m + kReturnMarginM > ceiling_m_) return StayThere(Stay::kWayHome);
      const double margin_m = on_wing ? kWingedMarginM : kReturnMarginM;
      return_altitude_m_ = MaxOf(return_altitude_m_, highest_m > 0 ? MinOf(ceiling_m_, highest_m + margin_m) : 0.0);
      stopped_elsewhere_ = true;
      if (!on_wing) return std::nullopt;
      if (wing_->TooGusty()) return_altitude_m_ = MinOf(ceiling_m_, return_altitude_m_ + kFallsInGustsM);
      wing_->LeaveForHome(state, return_altitude_m_);
      came_on_wing_ = true;
      cruise_requested_ = true;
      phase_ = FlightPhase::kReturnTravel;
      return wing_->SteerHome(state, field_);
    }
    case FlightPhase::kReturnTravel:
      if (on_the_way) {
        if (!wing_->NearHome(state)) return wing_->SteerHome(state, field_);
        RequestHover();
      }
      if (!state.hovering) return Command{};
      return std::nullopt;
    case FlightPhase::kLanding: {
      if (!stopped && !lifting) return std::nullopt;
      const double beside_m =
          landing_place_ ? Hypot(state.north_m - landing_place_->north_m, state.east_m - landing_place_->east_m) : 0.0;
      if (lifting) {
        if (beside_m <= (state.altitude_m > kHighUpM ? kCarriedOffHighUpM : kCarriedOffM)) return wing_->Sink(state, field_);
        RequestHover();
        return Command{};
      }
      if (beside_m > kNearThePadM) return std::nullopt;
      if (const Stay why = NoLandingHere(state); why != Stay::kNothing) return StayThere(why);
      const std::optional<Command> sinks = wing_->Sink(state, field_);
      if (sinks && !landing_place_) landing_place_ = PlanPoint{state.north_m, state.east_m};
      return sinks;
    }
    case FlightPhase::kReturnDescend:
      if (lifting && Hypot(state.north_m, state.east_m) > (state.altitude_m > kHighUpM ? kCarriedOffHighUpM : kCarriedOffM)) {
        ComeToRest(FlightPhase::kReturnTravel);
        return_altitude_m_ = state.altitude_m;
        return Command{};
      }
      return wing_->Sink(state, field_);
    default:
      return std::nullopt;
  }
}

DroneFlight::Stay DroneFlight::NoLandingHere(const State& state) const {
  // From the wing it has come half a mile further than where the landing was asked for: over a hill or a roof it stays in the
  // air.
  if (stays_for_ == Stay::kLowBattery || battery_pct_ <= kLowBatteryPct) return Stay::kNothing;
  if (field_.GroundRise(state.north_m, state.east_m) > kGroundRideM) return Stay::kHighGround;
  return RoofBelow(state) ? Stay::kRoofBelow : Stay::kNothing;
}

DroneFlight::Command DroneFlight::StayThere(Stay why) {
  stays_for_ = why;
  phase_ = FlightPhase::kFlying;
  return {};
}

DroneFlight::Command DroneFlight::Guidance(const State& state) {
  const double altitude = state.altitude_m;
  if (phase_ == FlightPhase::kReady) return {};
  if (wing_) {
    if (const std::optional<Command> command = WingCommand(state)) return *command;
  }
  if (phase_ == FlightPhase::kTakeoff) {
    if (altitude < TakeoffHeightM()) return TakeoffClimb(altitude);
    phase_ = FlightPhase::kFlying;
  }
  if (phase_ == FlightPhase::kLanding && wing_ && state.hovering) {
    if (const std::optional<Command> command = DescentToThePlace(state)) return *command;
  }
  if (phase_ == FlightPhase::kLanding || phase_ == FlightPhase::kReturnClimb) {
    // First to a stop on the rotors.
    if (Hypot(state.north_mps, state.east_mps) > kStoppedMps || !state.hovering) {
      if (!braking_since_s_) braking_since_s_ = state.time_s;
      if (state.time_s - *braking_since_s_ <= kStopWithinS) return {};
      runtime_->HoldPlace();
      return {.yaw_rate_deg_s = wing_ && state.hovering ? wing_->TurnToTheWindDegS(state) : 0.0};
    }
  }
  if (phase_ == FlightPhase::kReturnClimb) {
    if (altitude < return_altitude_m_ - .6) return {.climb_mps = ClampOf((return_altitude_m_ - altitude) * .65, .4, 2.4)};
    phase_ = FlightPhase::kReturnTravel;
  }
  if (phase_ == FlightPhase::kReturnTravel) {
    const double n = -state.north_m, e = -state.east_m;
    const double distance = Hypot(n, e);
    // These metres take four seconds; high up the wind can hold an air taxi two metres off.
    if (distance < WingGuidance::kOverThePadM && !near_the_pad_since_s_) near_the_pad_since_s_ = state.time_s;
    const double near_for_s = near_the_pad_since_s_ ? state.time_s - *near_the_pad_since_s_ : 0.0;
    const bool slow = wing_ || Hypot(state.north_mps, state.east_mps) < kSlowOverThePadMps;
    const bool goes_down = near_for_s > (wing_ ? kComesDownWithinS : kComesDownAtLastS) && distance < kNearThePadM && slow;
    if (!goes_down && (distance > .75 || Hypot(state.north_mps, state.east_mps) > .85)) {
      const double climb = ClampOf((return_altitude_m_ - altitude) * .6, -1.5, 1.5);
      const bool held_off = near_for_s > kStopWithinS;
      if (wing_ && (came_on_wing_ || held_off)) {
        Command home = wing_->CloseIn(state);
        home.climb_mps = climb;
        return home;
      }
      const double scale = MinOf(.68, 5.5 / MaxOf(1.0, distance));
      return {.north_mps = n * scale, .east_mps = e * scale, .climb_mps = climb};
    }
    phase_ = FlightPhase::kReturnDescend;
  }
  if (phase_ == FlightPhase::kReturnDescend) {
    if (wing_) return DescentToThePad(state);
    return {.north_mps = ClampOf(-state.north_m * .6, -1.6, 1.6),
            .east_mps = ClampOf(-state.east_m * .6, -1.6, 1.6),
            .climb_mps = -ClampOf(altitude * .65, .24, 1.5)};
  }
  if (phase_ == FlightPhase::kLanding) return LandingDescent(altitude);
  return PilotVelocity(state);
}

DroneFlight::Command DroneFlight::DescentToThePad(const State& state) {
  Command down = wing_->CloseIn(state);
  // Brake the sideways motion as the pad approaches. During a gust the
  // position alone can be centred just as the aircraft is sliding across it.
  const double damping = ClampOf(1. - state.altitude_m / kLastMetresM, 0., 1.);
  down.north_mps -= damping * state.north_mps;
  down.east_mps -= damping * state.east_mps;
  const bool beside = state.altitude_m < kLastMetresM && Hypot(state.north_m, state.east_m) > kBesideThePadM;
  if (beside && !beside_the_pad_since_s_) beside_the_pad_since_s_ = state.time_s;
  if (beside && state.time_s - *beside_the_pad_since_s_ < kWaitsOverThePadS) return down;
  down.climb_mps = -ClampOf(state.altitude_m * .65, .24, 1.5);
  return down;
}

std::optional<DroneFlight::Command> DroneFlight::DescentToThePlace(const State& state) {
  if (!landing_place_) {
    if (!hovers_since_s_) hovers_since_s_ = state.time_s;
    if (state.time_s - *hovers_since_s_ < kComesDownWithinS) return std::nullopt;
    if (const Stay why = NoLandingHere(state); why != Stay::kNothing) return StayThere(why);
    landing_place_ = PlanPoint{state.north_m, state.east_m};
  }
  Command down = wing_->CloseIn(state, *landing_place_);
  const bool there = Hypot(state.north_m - landing_place_->north_m, state.east_m - landing_place_->east_m) < kNearThePadM;
  down.climb_mps = there ? LandingDescent(state.altitude_m).climb_mps : 0.0;
  return down;
}

void DroneFlight::EstimateBattery(const State& state, const Command& command, double elapsed_s) {
  if (state.battery_pct) {
    battery_pct_ = *state.battery_pct;
  } else if (state.rotors_turning && wing_ && !state.hovering) {
    const double lift = MinOf(1.0, Power(Hypot(state.north_mps, state.east_mps) / profile_.hand_cruise->slowest_mps, 2.0));
    const double intensity = kHoverWork - (kHoverWork - kWingWork) * lift + .05 * MaxOf(0.0, state.climb_mps);
    battery_pct_ = MaxOf(0.0, battery_pct_ - elapsed_s * 100 * intensity / (profile_.endurance_minutes.Value() * 60));
  } else if (state.rotors_turning) {
    const double intensity = .74 + .40 * Hypot(command.north_mps, command.east_mps) / profile_.speed_mps.Value() +
                             .12 * std::fabs(command.climb_mps);
    battery_pct_ = MaxOf(0.0, battery_pct_ - elapsed_s * 100 * intensity / (profile_.endurance_minutes.Value() * 60));
  }
}

void DroneFlight::CheckBuildings(const State& state, const State& before) {
  if (std::optional<std::string> obstacle = field_.ObstacleBetween(before, state, Reach())) Strike(state, std::move(*obstacle));
}

void DroneFlight::CheckGround(const State& state) {
  if ((!field_.Site().terrain && field_.Surroundings() == nullptr) || phase_ == FlightPhase::kCollision) return;
  if (state.altitude_m < field_.GroundRise(state.north_m, state.east_m) - kGroundRideM - 1.0) Strike(state, "지면");
}

void DroneFlight::CheckMission(const State& state) {
  if (mission_complete_ || obstacle_) return;
  if (scenario_.id == "course") {
    const FieldPoint& target = scenario_.waypoints.at(mission_index_);
    if (Hypot(target.north_m - state.north_m, target.east_m - state.east_m) <= kWaypointReachM &&
        std::fabs(target.altitude_m - state.altitude_m) <= kWaypointHeightM) {
      PassWaypoint(state);
    }
  } else if (scenario_.id == "precision") {
    const double distance = Hypot(state.north_m, state.east_m);
    if (distance >= kPrecisionOutM && state.altitude_m >= kPrecisionHeightM) precision_outbound_ = true;
    if (precision_outbound_ && distance <= kPrecisionLandingM && state.grounded) Complete();
  }
}

DroneFlight::State DroneFlight::Step(double elapsed_s) {
  const State before = runtime_->Observe();
  if (paused_ || phase_ == FlightPhase::kCollision) return before;
  Command command = Guidance(before);
  if (wing_) command.climb_mps = MaxOf(command.climb_mps, wing_->ClimbOnTheWayBack(before, field_).value_or(command.climb_mps));
  const bool comes_down = phase_ == FlightPhase::kLanding || phase_ == FlightPhase::kReturnDescend;
  if (wing_ && comes_down && before.hovering && before.altitude_m < kOnTheGroundM) command = {.climb_mps = -kPressesDownMps};
  const State state = Advance(command, elapsed_s);
  EstimateBattery(state, command, elapsed_s);
  // Its contact with the ground says so when it rests there. What falls onto it slides or jumps first.
  const bool touches = state.grounded || (!before.grounded && state.altitude_m < kOnTheGroundM);
  const bool too_fast = !state.hovering && Hypot(before.north_mps, before.east_mps) > kTouchesDownMps;
  if (touches && wing_ && (too_fast || -before.climb_mps > kHardLandingSinkMps)) {
    Strike(state, "지면");
  } else if (!state.grounded) {
    CheckBuildings(state, before);
    CheckGround(state);
    if (LandsForItsBattery(state)) {
      ComeToRest(FlightPhase::kLanding);
      if (wing_) stays_for_ = Stay::kLowBattery;
    }
  } else if (phase_ == FlightPhase::kFlying || comes_down || (wing_ && !before.grounded && phase_ != FlightPhase::kTakeoff)) {
    RequestHover();
    phase_ = FlightPhase::kReady;
    ClearInput();
  }
  CheckMission(state);
  LogSample(state, {});
  return state;
}

void DroneFlight::WriteSnapshot(const State& state, RecordWriter& record) const {
  state.report->WriteTo(record);
  WriteAir(state, record);
  if (state.surfaces && profile_.control_surfaces) {
    const std::optional<AircraftWind> wind = runtime_->Wind();
    const WindVelocity air = wind ? wind->ned_mps : WindVelocity{};
    const double airspeed_mps = Hypot(state.north_mps - air[0], state.east_mps - air[1], state.climb_mps + air[2]);
    const PanelAngles panels = FieldPanels(*state.surfaces, airspeed_mps, profile_.wing_speed_mps.Value());
    record.Set("surface_deg", Json(Json::List(panels.begin(), panels.end())));
  }
  WriteProgress(state, record);
  const bool lands_for_battery = phase_ == FlightPhase::kLanding && stays_for_ == Stay::kLowBattery;
  if (lands_for_battery || (phase_ == FlightPhase::kFlying && stays_for_ != Stay::kNothing)) {
    record.Set("stays_for", ReasonOf(stays_for_));
  }
  if (!wing_ || state.hovering) return;
  if (wing_->Upright()) {
    record.Set("flight_regime", "hover");
    return;
  }
  record.Set("stopping_way_m", wing_->StoppingWayM(state));
  if (cruise_requested_) record.Set("speed_goal_mps", wing_->SpeedGoalMps());
  if (wing_->ClimbsOver()) record.Set("climbs_over", true);
}

}  // namespace aerodt::solutions::aam::flight_simulation
