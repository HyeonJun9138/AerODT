#include "aerodt/solutions/aam/flight_simulation/practice_aircraft.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <stdexcept>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/actuator_message.hpp"
#include "aerodt/engine/contracts/wind_field.hpp"
#include "aerodt/engine/dynamics/kp2_observation.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/numeric/headings.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::aam::flight_simulation {

namespace dynamics = engine::dynamics;
using communication::python::CockpitOutput;
using communication::python::StickInput;
using engine::contracts::AircraftReport;
using engine::contracts::AircraftWind;
using engine::contracts::WindVelocity;
using engine::runtime::Kp2Observation;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::TurnTo;
using foundation::records::Json;
using foundation::records::RecordWriter;

namespace {

constexpr double kMostTicks = 25;

// flight_regime, as the screen knows it
constexpr const char* kHover = "hover";
constexpr const char* kToCruise = "transition_to_cruise";
constexpr const char* kCruise = "cruise";
constexpr const char* kToHover = "transition_to_hover";

// ------------------------------------------------------------------------------------------------ the stick of a hand
constexpr double kNeutralThrottle = .10;
constexpr double kLeastClimbMps = .001;   // less is no climb
constexpr double kFullDescentMps = .6;    // what the ends of the band ask for, StickPractice::kBandClimbMps the other way
constexpr double kBandEdge = .002;        // where the band leaves the neutral throttle, and how far it reaches from there
constexpr double kBandWidth = .028;
// A faster climb than the band gives is thrust, held by the hand: here the lever stands when it has the climb it wants, and moves
// by so much for each metre a second that is missing. It stops slowly from there, so it lifts off with the band.
constexpr double kLiftsOffM = 3.0;
constexpr double kFastThrottle = .185;
constexpr double kFastThrottlePerMps = .05;
constexpr double kMostThrottle = .26;
// From here on the lever is nothing but thrust. A moment of that ends what the climb control of the band has gathered against the
// faster climb: with it the aircraft sank for five seconds after the hand had let go.
constexpr double kBareThrottle = .2;
constexpr double kStickPerMps = .29;      // of the velocity that is missing
constexpr double kStickPerDegree = .055;  // against the attitude
constexpr double kMostRoll = .8;
constexpr double kMostPitch = .65;
constexpr double kFullTurnDegS = 12.0;
// That hand gives in to a steady wind from the side: up to .8 m/s in 10 m/s, too fast for a landing to begin. Whoever has
// waited this long for it to stand still in the air is helped to lean against the wind.
constexpr double kPatienceS = 6.0;
constexpr double kDriftMps = .2;
constexpr double kLeanPerS = .5;
constexpr double kMostLeanMps = 3.0;
constexpr double kStillBrakingMps = 2.0;    // faster is no drift in the wind
constexpr double kLongestBrakeS = 20.0;     // but for the wind that turned: nobody brakes for so long
// One that comes home from its wing learns on over the pad, where it is asked for so little: the wind has turned since.
constexpr double kGentleMps = 2.0;
constexpr double kGentleLeanPerS = .15;

// ------------------------------------------------------------------------------------------ the wing law of the library
constexpr double kWingLawM = 16.5;          // it refuses to begin below 15 m above the start
constexpr double kOperatingMps = 90.0;      // the speed of a full lever; the lever gives its square
constexpr double kLeastLever = 1.e-6;       // none at all would switch the rotors off
constexpr double kFullWingTurnRadps = .21;  // what the ends of the sticks ask for
constexpr double kFullWingClimbMps = 4.0;
constexpr double kClimbStickPerS = .6;      // slowly: the law keeps the height it has at the moment the stick is let go
constexpr double kSpeedPerS = 1.5;          // the law itself follows no faster
// Rotors that already work near their limit are given time: against 10 m/s of wind the heavy one lost 26 m otherwise.
constexpr double kHardWork = .9;
constexpr double kNoMoreWork = 1.0;
constexpr double kLeastSpeedPerS = .5;
// So far behind the climb it is asked for, it begins to wait with more speed: an air taxi in the middle of its change has its
// nose down and not the power for both.
constexpr double kBehindMps = 1.5;
// A wind that is set by hand comes up like one of the sky, not from one moment to the next: it would take all its air from a wing.
constexpr double kNewWindMps2 = 1.0;

double WindBlendTime(const WindVelocity& before, const WindVelocity& after, bool wing) {
  if (!wing) return engine::runtime::kWindBlendSeconds;
  // Smoothstep's peak slope is 1.5. On the wing keep the old limit on the rate of change.
  const double change = Hypot(Hypot(before[0] - after[0], before[1] - after[1]), before[2] - after[2]);
  return MaxOf(engine::runtime::kWindBlendSeconds, 1.5 * change / kNewWindMps2);
}

// That wind for a KP-2, whose plant asks for its wind in every step: the new one, and what is left of the one before.
class ChangedWind final : public engine::contracts::WindField {
 public:
  ChangedWind(const WindVelocity& base_mps, engine::runtime::GustProfile gusts, const WindVelocity& before_mps, bool wing)
      : base_mps_(base_mps), gusts_(gusts), old_mps_(before_mps), fades_within_s_(WindBlendTime(before_mps, base_mps, wing)) {}

  [[nodiscard]] WindVelocity At(double time_s) const override {
    const auto now = engine::runtime::WindAt(base_mps_, gusts_, time_s);
    return engine::runtime::BlendWind(old_mps_, now, time_s, fades_within_s_);
  }

 private:
  WindVelocity base_mps_;
  engine::runtime::GustProfile gusts_;
  WindVelocity old_mps_{};
  double fades_within_s_{};
};

// -------------------------------------------------------------------------------------------- the change to the wing
constexpr double kTiltedDeg = 75.0;
constexpr double kRaisedDeg = 45.0;
constexpr double kUprightDeg = 1.0;
constexpr double kAtSpeedMps = 1.0;
constexpr double kAtRestMps = .5;

// In a fast climb a KP-2 has too little thrust left to hold its nose against a wind from the side: in 10 m/s it gave way by 50
// degrees, and its law held whatever heading remained. The climb waits for the nose, and the heading stays the old one. On the
// way back the thrust is needed to come to rest: from 12 m/s on the nose is left to the wind, or it drifted along for ever.
constexpr double kNoseGivesWayDeg = 5.0;
constexpr double kNoseLostDeg = 20.0;
constexpr double kLeastShareOfClimb = .2;
// On a long way up it climbs at its best with the nose in the wind. After some time in which it had to climb slowly the nose may
// give way by more and more, and comes back for the last metres, where less climb is asked for.
constexpr double kLongWayUpMps = 3.9;
constexpr double kYieldsDeg = 40.0;
constexpr double kYieldsDegS = 4.0;
constexpr double kYieldsNoMoreDegS = 20.0;
constexpr double kYieldsAfterS = 8.0;
// With a strong wind from behind the beam it finds no such way: it hung at 0.4 m/s, sank with 15 m/s, and came down to the ground.
// There it turns its nose into the wind at once, rises, and turns back at the top.
constexpr double kStrongWindMps = 8.0;
constexpr double kAtTheTopMps = .3;
constexpr double kSagsMps = 1.2;  // when it sags there while it turns back, it turns into the wind once more
constexpr double kFromBesideDeg = 70.0;
constexpr double kFromBehindDeg = 145.0;
constexpr double kVeersDeg = 45.0;
constexpr double kNoseBackPerS = .5;
constexpr double kNoseBackDegS = 12.0;
constexpr double kNoseLeftDeg = 10.0;
constexpr double kNoseLeftDegS = 20.0;

// The way back is over.
[[nodiscard]] bool AtRest(double tilt_deg, double north_mps, double east_mps) {
  return tilt_deg < kUprightDeg && Hypot(north_mps, east_mps) < kAtRestMps;
}

[[nodiscard]] double TiltOf(const Kp2Observation& seen) {
  return (seen.tilt_from_vertical_deg.left + seen.tilt_from_vertical_deg.right) / 2;
}

// ---------------------------------------------------------------------------------------------------- the reports

class VdtReport final : public AircraftReport {
 public:
  // `tilt_deg` of the rotors from upright, once it has left the hover.
  VdtReport(std::shared_ptr<const Kp2Observation> seen, double time_s, double mass_kg, const char* regime,
            std::optional<double> tilt_deg)
      : seen_(std::move(seen)), time_s_(time_s), mass_kg_(mass_kg), regime_(regime), tilt_deg_(tilt_deg) {}

  void WriteTo(RecordWriter& record) const override {
    const Kp2Observation& s = *seen_;
    record.Set("time_s", time_s_);
    record.Set("north_m", s.north_m);
    record.Set("east_m", s.east_m);
    record.Set("altitude_m", s.altitude_m);
    record.Set("north_mps", s.north_mps);
    record.Set("east_mps", s.east_mps);
    record.Set("climb_mps", s.climb_mps);
    record.Set("heading_deg", s.heading_deg);
    record.Set("pitch_deg", s.pitch_deg);
    record.Set("roll_deg", s.roll_deg);
    record.Set("grounded", s.grounded);
    // As the rotors of the drawn aircraft are numbered (flown_kp2_observation.cpp).
    record.SetList("rotors_rpm", std::array{s.drives[2].rpm, s.drives[0].rpm, s.drives[1].rpm, s.drives[3].rpm});
    record.SetList("surface_deg", s.surface_deg);  // as in the flight with every instrument: the aileron, the two ruddervators
    record.Set("flight_regime", regime_);
    record.Set("actuator_observation", Actuators());
    record.Set("wing_lift_n", s.aero.lift_n);
    record.Set("sensors", Json::Object());
    record.Set("battery_pct", s.battery_pct);
    record.Set("energy_estimated", false);
    if (tilt_deg_) record.Set("tilt_deg", *tilt_deg_);
  }

 private:
  [[nodiscard]] Json Actuators() const {
    dynamics::Kp2ActuatorSample sample{.time_s = seen_->time_s,
                                       .drives = {},
                                       .tilt_deg = seen_->tilt_from_vertical_deg,
                                       .tilt_target_deg = seen_->tilt_target_from_vertical_deg,
                                       .tilt_rate_deg_s = seen_->tilt_rate_deg_s};
    for (std::size_t i = 0; i < sample.drives.size(); ++i) {
      sample.drives[i] = {.thrust_n = seen_->drives[i].thrust_n, .rpm = seen_->drives[i].rpm};
    }
    return engine::contracts::MessageOf(dynamics::ActuatorsOf(sample, mass_kg_));
  }

  std::shared_ptr<const Kp2Observation> seen_;
  double time_s_;
  double mass_kg_;
  const char* regime_;
  std::optional<double> tilt_deg_;
};

// What the multirotor reports, on the clock of the practice.
class MultirotorReport final : public AircraftReport {
 public:
  MultirotorReport(std::shared_ptr<const AircraftReport> report, double time_s) : report_(std::move(report)), time_s_(time_s) {}

  void WriteTo(RecordWriter& record) const override {
    report_->WriteTo(record);
    record.Set("time_s", time_s_);
    record.Set("sensors", Json::Object());
    record.Set("energy_estimated", false);
  }

 private:
  std::shared_ptr<const AircraftReport> report_;
  double time_s_;
};

class StickReport final : public AircraftReport {
 public:
  // `surfaces_deg` as the library moves them, if it says so: the two ailerons, the elevator, the rudder.
  StickReport(const CockpitOutput& now, double time_s, const char* regime, Json actuators, std::vector<double> rotors_rpm,
              const std::optional<std::array<double, 4>>& surfaces_deg)
      : now_(now),
        time_s_(time_s),
        regime_(regime),
        actuators_(std::move(actuators)),
        rotors_rpm_(std::move(rotors_rpm)),
        surfaces_deg_(surfaces_deg) {}

  void WriteTo(RecordWriter& record) const override {
    record.Set("time_s", time_s_);
    record.Set("north_m", now_.north_m);
    record.Set("east_m", now_.east_m);
    record.Set("altitude_m", -now_.down_m);
    record.Set("north_mps", now_.north_mps);
    record.Set("east_mps", now_.east_mps);
    record.Set("climb_mps", -now_.down_mps);
    record.Set("heading_deg", FloorModulo(now_.heading_deg, 360.0));
    record.Set("pitch_deg", now_.pitch_deg);
    record.Set("roll_deg", now_.roll_deg);
    record.Set("grounded", now_.grounded != 0.0);
    record.SetList("rotors_rpm", rotors_rpm_);
    record.Set("flight_regime", regime_);
    record.Set("actuator_observation", actuators_);
    // The library does not say what its wing carries.
    record.Set("wing_lift_n", OnRotors() ? Json(0.0) : Json());
    record.Set("sensors", Json::Object());
    record.Set("energy_estimated", true);
    if (!OnRotors()) record.Set("tilt_deg", now_.tilt_deg);
    if (surfaces_deg_) record.SetList("control_surface_deg", *surfaces_deg_);
  }

 private:
  [[nodiscard]] bool OnRotors() const { return std::string_view(regime_) == kHover; }

  CockpitOutput now_;
  double time_s_;
  const char* regime_;
  Json actuators_;
  std::vector<double> rotors_rpm_;
  std::optional<std::array<double, 4>> surfaces_deg_;
};

[[nodiscard]] Json ActuatorsOf(const StickPractice::Cockpit& cockpit) {
  const auto text = cockpit.ActuatorObservation();
  return text ? Json::Parse(*text) : Json();
}

}  // namespace

// --------------------------------------------------------------------------------------------------- every aircraft

PracticeAircraft::State PracticeAircraft::Step(const Command& command, double elapsed_s) {
  for (const double value : {command.north_mps, command.east_mps, command.climb_mps, command.yaw_rate_deg_s, elapsed_s}) {
    if (!std::isfinite(value)) throw std::invalid_argument("유한한 조종 입력이 필요합니다.");
  }
  const double ticks = foundation::numeric::RoundToDigits(elapsed_s / step_s_, 0);
  if (!(1 <= ticks && ticks <= kMostTicks) || std::fabs(ticks * step_s_ - elapsed_s) > 1.e-9) {
    throw std::invalid_argument("기체의 물리 계산 간격과 일치하지 않습니다.");
  }
  return Fly(command, elapsed_s, static_cast<int>(ticks));
}

void PracticeAircraft::RequireWind(const WindVelocity& ned_mps, const std::string& profile) const {
  if (!HasLiveWind()) throw std::invalid_argument("설치된 기체 모델이 바람 변경을 지원하지 않습니다.");
  if (!engine::runtime::GustProfileNamed(profile) || !std::ranges::all_of(ned_mps, [](double v) { return std::isfinite(v); })) {
    throw std::invalid_argument("바람 설정을 확인하세요.");
  }
}

void PracticeAircraft::ChangeWind(const WindVelocity& ned_mps, const std::string& profile) {
  RequireWind(ned_mps, profile);
  Blow(ned_mps, profile, false);
}

void PracticeAircraft::TransitionWind(const WindVelocity& ned_mps, const std::string& profile) {
  RequireWind(ned_mps, profile);
  Blow(ned_mps, profile, true);
}

void PracticeAircraft::SetCruise(bool) { throw std::invalid_argument("이 기체에서는 순항 전환을 사용할 수 없습니다."); }

const char* WingChange::Regime() const {
  return Hovering() ? kHover : !asked ? kToHover : carries ? kCruise : kToCruise;
}

void WingChange::Tilted(double tilt_deg, bool at_speed) { carries = tilt_deg > (carries || at_speed ? kRaisedDeg : kTiltedDeg); }

// ---------------------------------------------------------------------------------------------- a KP-2 on its plant

VdtPractice::VdtPractice(std::shared_ptr<engine::runtime::FlownKp2> aircraft, double step_s)
    : PracticeAircraft(step_s), aircraft_(std::move(aircraft)), origin_s_(aircraft_->Look()->time_s) {}

std::optional<AircraftWind> VdtPractice::Wind() const {
  const engine::runtime::Kp2Wind& set = aircraft_->WindSetting();
  return AircraftWind{.ned_mps = set.base_mps, .local_ned_mps = aircraft_->PlantWind(), .profile = set.profile};
}

void VdtPractice::Blow(const WindVelocity& ned_mps, const std::string& profile, bool gradual) {
  if (!gradual && !change_.begun) return aircraft_->ChangeWind(ned_mps, profile);
  auto before = aircraft_->PlantWind();
  if (const auto& deck = aircraft_->Deck()) {
    const auto level = deck->ToSite({before[0], before[1]});
    before = {level.north, level.east, before[2]};
  }
  aircraft_->SetWindSetting({.base_mps = ned_mps,
                             .profile = profile,
                             .field = std::make_shared<ChangedWind>(ned_mps, *engine::runtime::GustProfileNamed(profile),
                                                                    before, change_.begun)});
  aircraft_->UpdateWind(0.);
}

void VdtPractice::SetCruise(bool enabled) {
  if (change_.Hovering()) {
    heading_deg_ = aircraft_->Look()->heading_deg;
    nose_deg_.reset();
    yields_deg_ = -kYieldsAfterS * kYieldsDegS;
    into_the_wind_ = knows_the_wind_ = false;
  }
  change_.asked = enabled;
}

PracticeAircraft::State VdtPractice::Fly(const Command& command, double elapsed_s, int /*ticks*/) {
  if (change_.Hovering()) return Report(aircraft_->Fly(command, elapsed_s));
  const std::shared_ptr<const Kp2Observation> seen = aircraft_->Fly(ForTheLaw(command, elapsed_s), elapsed_s);
  const double tilt_deg = TiltOf(*seen);
  change_.Tilted(tilt_deg);
  heading_deg_ = seen->heading_deg;
  if (!change_.asked && AtRest(tilt_deg, seen->north_mps, seen->east_mps)) {
    change_ = {};
    auto& request = aircraft_->Controller().request;
    request.handling.reset();
    request.route_speed_limit_mps.reset();
  }
  return Report(seen);
}

VdtPractice::Command VdtPractice::ForTheLaw(const Command& command, double elapsed_s) {
  const engine::control::Kp2Controller& law = aircraft_->Controller();
  auto& request = aircraft_->Controller().request;
  const double goal_mps = Hypot(command.north_mps, command.east_mps);
  request.cruise = change_.asked && goal_mps > 0.0;
  // No velocity on the way back: a hand that goes on pushing would keep it from coming to rest.
  Command flown{.climb_mps = command.climb_mps, .yaw_rate_deg_s = command.yaw_rate_deg_s};
  KeepNose(flown, elapsed_s);
  if (!request.cruise) return flown;
  change_.begun = true;
  request.handling = engine::control::FlightHandling::kNormal;
  // It holds the cruise speed of its aircraft: less is a limit to that, more a velocity along the nose on top of it.
  const double usual_mps = law.Pace().speeds.cruise_mps;
  request.route_speed_limit_mps = MinOf(goal_mps, usual_mps);
  if (goal_mps > usual_mps) {
    const double heading = Radians(heading_deg_);
    flown.north_mps = (goal_mps - usual_mps) * std::cos(heading);
    flown.east_mps = (goal_mps - usual_mps) * std::sin(heading);
  }
  return flown;
}

void VdtPractice::KeepNose(Command& flown, double elapsed_s) {
  if (flown.yaw_rate_deg_s != 0.0 || change_.carries) {
    nose_deg_.reset();
    return;
  }
  const double held_deg = Degrees(aircraft_->Controller().memory.heading_rad);
  const double gives_way_deg = TurnTo(held_deg, heading_deg_);
  if (!change_.asked) {
    nose_deg_.reset();
    if (std::fabs(gives_way_deg) > kNoseLeftDeg) flown.yaw_rate_deg_s = std::copysign(kNoseLeftDegS, gives_way_deg);
    return;
  }
  if (!nose_deg_) nose_deg_ = std::fabs(gives_way_deg) > kNoseGivesWayDeg ? heading_deg_ : held_deg;
  if (const std::optional<double> into_deg = IntoTheWind(flown.climb_mps)) {
    flown.yaw_rate_deg_s = ClampOf(kNoseBackPerS * TurnTo(held_deg, *into_deg), -kNoseBackDegS, kNoseBackDegS);
    const double away_deg = std::fabs(TurnTo(heading_deg_, *into_deg));
    flown.climb_mps *= ClampOf((kNoseLostDeg + kYieldsDeg - away_deg) / (kNoseLostDeg - kNoseGivesWayDeg), 0.0, 1.0);
    return;
  }
  flown.yaw_rate_deg_s = ClampOf(kNoseBackPerS * TurnTo(held_deg, *nose_deg_), -kNoseBackDegS, kNoseBackDegS);
  if (flown.climb_mps > 0.0) {
    const double more_deg_s = flown.climb_mps >= kLongWayUpMps ? kYieldsDegS : -kYieldsNoMoreDegS;
    yields_deg_ = ClampOf(yields_deg_ + more_deg_s * elapsed_s, -kYieldsAfterS * kYieldsDegS, kYieldsDeg);
    const double lost_deg = kNoseLostDeg + MaxOf(0.0, yields_deg_);
    const double away_deg = std::fabs(TurnTo(heading_deg_, *nose_deg_));
    flown.climb_mps *= ClampOf((lost_deg - away_deg) / (kNoseLostDeg - kNoseGivesWayDeg), kLeastShareOfClimb, 1.0);
  }
}

std::optional<double> VdtPractice::IntoTheWind(double climb_mps) {
  const engine::runtime::Kp2Wind& wind = aircraft_->WindSetting();
  const double from_deg = Degrees(std::atan2(-wind.base_mps[1], -wind.base_mps[0]));
  const double side_deg = std::fabs(TurnTo(*nose_deg_, from_deg));
  const double veers_deg = wind.profile == "veer" ? kVeersDeg : 0.0;
  // Once on its way it goes where its nose points.
  const bool from_there = !aircraft_->Controller().request.cruise &&
                          Hypot(wind.base_mps[0], wind.base_mps[1]) >= kStrongWindMps && side_deg >= kFromBesideDeg &&
                          side_deg - veers_deg <= kFromBehindDeg;
  into_the_wind_ = from_there && climb_mps >= (into_the_wind_ ? kAtTheTopMps : knows_the_wind_ ? kSagsMps : kLongWayUpMps);
  knows_the_wind_ = knows_the_wind_ || into_the_wind_;
  return into_the_wind_ ? std::optional(from_deg) : std::nullopt;
}

PracticeAircraft::State VdtPractice::Report(std::shared_ptr<const Kp2Observation> seen) const {
  State state = engine::runtime::FlownKp2::StateOf(seen);
  state.time_s -= origin_s_;
  state.hovering = change_.Hovering();  // however far a wind or a slow velocity turns its nacelles
  const std::optional<double> tilt_deg = state.hovering ? std::nullopt : std::optional(TiltOf(*seen));
  state.report = std::make_shared<VdtReport>(std::move(seen), state.time_s, aircraft_->Setup().aircraft->mass_kg, change_.Regime(),
                                             tilt_deg);
  return state;
}

// ------------------------------------------------------------------------------------------------------ a multirotor

MultirotorPractice::MultirotorPractice(std::shared_ptr<Runtime> aircraft, double step_s)
    : PracticeAircraft(step_s), aircraft_(std::move(aircraft)), origin_s_(aircraft_->Observe().time_s) {}

std::optional<AircraftWind> MultirotorPractice::Wind() const {
  std::optional<AircraftWind> wind = aircraft_->Wind();
  if (wind) wind->local_ned_mps = aircraft_->WindNow();
  return wind;
}

PracticeAircraft::State MultirotorPractice::Fly(const Command& command, double elapsed_s, int /*ticks*/) {
  return Report(aircraft_->Step(command, elapsed_s));
}

PracticeAircraft::State MultirotorPractice::Report(State state) const {
  state.time_s -= origin_s_;
  state.report = std::make_shared<MultirotorReport>(std::move(state.report), state.time_s);
  return state;
}

// ---------------------------------------------------------------------------------- a flight model that follows a stick

StickPractice::StickPractice(std::shared_ptr<Cockpit> cockpit, std::shared_ptr<const models::FlightModel> model, double step_s,
                             const WindVelocity& wind_ned_mps, const std::string& wind_profile, double climb_mps)
    : PracticeAircraft(step_s),
      cockpit_(std::move(cockpit)),
      model_(std::move(model)),
      dynamics_{.step_s = step_s},
      climb_mps_(climb_mps) {
  try {
    origin_s_ = cockpit_->Step({}, 1).physics_time_s;
    dynamics::CheckObservation(ActuatorsOf(*cockpit_), *model_, dynamics_, true);
    const bool blows = std::ranges::any_of(wind_ned_mps, [](double v) { return v != 0.0; });
    if (HasLiveWind() || blows || wind_profile != "steady") ChangeWind(wind_ned_mps, wind_profile);
  } catch (...) {
    cockpit_->Close();
    throw;
  }
}

std::optional<AircraftWind> StickPractice::Wind() const {
  if (!HasLiveWind()) return std::nullopt;
  return AircraftWind{.ned_mps = base_wind_mps_, .local_ned_mps = applied_wind_mps_, .profile = wind_profile_};
}

void StickPractice::Blow(const WindVelocity& ned_mps, const std::string& profile, bool gradual) {
  if (gradual || change_.begun) {
    old_wind_mps_ = applied_wind_mps_;
    wind_blend_s_ = WindBlendTime(old_wind_mps_, ned_mps, change_.begun);
    base_wind_mps_ = ned_mps;
  } else {
    cockpit_->SetWind(ned_mps);
    base_wind_mps_ = applied_wind_mps_ = ned_mps;
    wind_blend_s_ = 0.;
  }
  wind_profile_ = profile;
  gusts_ = *engine::runtime::GustProfileNamed(profile);
  wind_start_s_ = cockpit_->Step({}, 0).physics_time_s;
}

PracticeAircraft::State StickPractice::Observe() { return Report(cockpit_->Step({}, 0)); }

StickInput StickPractice::StickFor(const Command& command, const CockpitOutput& now) {
  double throttle = 0.0, ahead = 0.0, right = 0.0, turn_deg_s = 0.0;
  // On the ground, with no climb asked for, the hand lets go.
  if (now.grounded == 0.0 || command.climb_mps > 0) {
    const double heading = foundation::numeric::Radians(now.heading_deg);
    const double north = command.north_mps - now.north_mps, east = command.east_mps - now.east_mps;
    ahead = north * std::cos(heading) + east * std::sin(heading);
    right = east * std::cos(heading) - north * std::sin(heading);
    turn_deg_s = command.yaw_rate_deg_s;
    // The fine band of the hand controller: neutral in the middle, graded vertical speed to either side. The altitude hold
    // and the ground contact of the flight model do the rest.
    throttle = kNeutralThrottle;
    const double climb = MinOf(command.climb_mps, climb_mps_);
    const bool fast = climb > kBandClimbMps && -now.down_m > kLiftsOffM;
    if (fast) {
      const double missing = climb + now.down_mps;
      throttle = ClampOf(kFastThrottle + kFastThrottlePerMps * missing, kNeutralThrottle + kBandEdge + kBandWidth, kMostThrottle);
    } else if (climbs_fast_) {
      throttle = kBareThrottle;
    } else if (std::fabs(climb) > kLeastClimbMps) {
      const double demand = ClampOf(climb / (climb > 0 ? kBandClimbMps : kFullDescentMps), -1.0, 1.0);
      throttle += (demand > 0 ? kBandEdge : -kBandEdge) + kBandWidth * demand;
    }
    climbs_fast_ = fast;
  }
  return {.throttle = throttle,
          .roll = ClampOf(kStickPerMps * right - kStickPerDegree * now.roll_deg, -kMostRoll, kMostRoll),
          .pitch = ClampOf(-kStickPerMps * ahead - kStickPerDegree * now.pitch_deg, -kMostPitch, kMostPitch),
          .on_wing = 0.0,
          .yaw = ClampOf(turn_deg_s / kFullTurnDegS, -1.0, 1.0)};
}

StickInput StickPractice::HeldStick(const Command& command, const CockpitOutput& now, double elapsed_s) {
  if (!holds_place_) return StickFor(command, now);
  Command held = command;
  const double speed = Hypot(now.north_mps, now.east_mps);
  const bool stands = command.north_mps == 0.0 && command.east_mps == 0.0;
  braking_s_ = stands && speed >= kStillBrakingMps && now.grounded == 0.0 ? braking_s_ + elapsed_s : 0.0;
  if (now.grounded != 0.0) {
    waiting_s_ = 0.0;
    lean_mps_ = {};
  } else if (has_flown_on_wing_ && !stands && Hypot(command.north_mps, command.east_mps) < kGentleMps && speed < kStillBrakingMps) {
    const double learnt = kGentleLeanPerS * elapsed_s;
    lean_mps_[0] = ClampOf(lean_mps_[0] + learnt * (command.north_mps - now.north_mps), -kMostLeanMps, kMostLeanMps);
    lean_mps_[1] = ClampOf(lean_mps_[1] + learnt * (command.east_mps - now.east_mps), -kMostLeanMps, kMostLeanMps);
  } else if (stands && (speed < kStillBrakingMps || braking_s_ > kLongestBrakeS)) {
    waiting_s_ += elapsed_s;
    if (waiting_s_ > kPatienceS && (lean_mps_ != std::array{0.0, 0.0} || speed > kDriftMps)) {
      lean_mps_[0] = ClampOf(lean_mps_[0] - kLeanPerS * now.north_mps * elapsed_s, -kMostLeanMps, kMostLeanMps);
      lean_mps_[1] = ClampOf(lean_mps_[1] - kLeanPerS * now.east_mps * elapsed_s, -kMostLeanMps, kMostLeanMps);
    }
  } else {
    waiting_s_ = 0.0;
  }
  if (lean_mps_ != std::array{0.0, 0.0}) {
    held.north_mps += lean_mps_[0];
    held.east_mps += lean_mps_[1];
  }
  return StickFor(held, now);
}

StickInput StickPractice::WingStick(const Command& command, const CockpitOutput& now, double elapsed_s) {
  const models::HandCruise& hand = *model_->hand_cruise;
  const double speed = Hypot(now.north_mps, now.east_mps);
  const double most_turn = hand.MostTurnRadps(speed);
  // The cockpit pedal requests a fraction of the available lateral acceleration
  // on the wing. Convert the requested course rate at this ground speed. Using
  // the hover yaw rate in a crosswind can make the turn miss the pad entirely.
  const double full_turn = MinOf(kFullWingTurnRadps, most_turn);
  const double climb = ClampOf(command.climb_mps, -hand.climb_mps, hand.climb_mps) / kFullWingClimbMps;
  climb_stick_ += ClampOf(climb - climb_stick_, -kClimbStickPerS * elapsed_s, kClimbStickPerS * elapsed_s);
  StickInput stick{.throttle = kNeutralThrottle,
                   .roll = 0.0,
                   .pitch = climb_stick_,
                   .on_wing = 0.0,
                   .yaw = ClampOf(Radians(command.yaw_rate_deg_s) / full_turn, -1.0, 1.0)};
  if (!change_.asked) return stick;
  double goal = Hypot(command.north_mps, command.east_mps);
  if (goal > 0) {
    const double heading = Radians(now.heading_deg);
    const double wind = applied_wind_mps_[0] * std::cos(heading) + applied_wind_mps_[1] * std::sin(heading);
    goal = MaxOf(hand.slowest_ground_mps, ClampOf(goal, hand.slowest_mps, hand.fastest_mps) + wind);
  }
  at_speed_ = goal > 0 && speed > goal - kAtSpeedMps;
  const double behind = ClampOf((command.climb_mps + now.down_mps) / kBehindMps - 1.0, 0.0, 1.0);
  if (command.climb_mps > 0.0) goal -= behind * MaxOf(0.0, goal - speed);
  const double strain = (*cockpit_->Collective() - kHardWork) / (kNoMoreWork - kHardWork);
  const double faster = ClampOf(kSpeedPerS - strain, kLeastSpeedPerS, kSpeedPerS);
  lever_mps_ += ClampOf(goal - lever_mps_, -kSpeedPerS * elapsed_s, faster * elapsed_s);
  stick.throttle = ClampOf(Power(lever_mps_ / kOperatingMps, 2.0), kLeastLever, 1.0);
  stick.on_wing = 1.0;
  return stick;
}

CockpitOutput StickPractice::ComeBack(const Command& command, const CockpitOutput& now, double elapsed_s, int ticks) {
  // A law without a throttle of its own is ended by the library, once the rotors are upright and it is slow: only then the
  // rotors get the thrust of the hover. The others are ended here, at a standstill, by a moment without throttle.
  const bool has_throttle = *cockpit_->Collective() > 0.0;
  waits_for_library_ = waits_for_library_ || !has_throttle;
  if (has_throttle && (waits_for_library_ || AtRest(now.tilt_deg, now.north_mps, now.east_mps))) {
    const bool ended_by_library = waits_for_library_;
    change_ = {};
    waits_for_library_ = false;
    climb_stick_ = 0.0;
    if (ended_by_library) return cockpit_->Step(HeldStick(command, now, elapsed_s), ticks);
    const CockpitOutput ended = cockpit_->Step({}, 1);
    return ticks > 1 ? cockpit_->Step(HeldStick(command, ended, elapsed_s), ticks - 1) : ended;
  }
  return cockpit_->Step(WingStick(command, now, elapsed_s), ticks);
}

void StickPractice::SetCruise(bool enabled) {
  if (!model_->hand_cruise) PracticeAircraft::SetCruise(enabled);
  if (!cockpit_->Collective()) throw std::invalid_argument("설치된 기체 모델이 순항을 지원하지 않습니다.");
  has_flown_on_wing_ = has_flown_on_wing_ || enabled;
  change_.asked = enabled;
}

PracticeAircraft::State StickPractice::Fly(const Command& command, double elapsed_s, int ticks) {
  const CockpitOutput now = cockpit_->Step({}, 0);
  if (HasLiveWind() && (gusts_ != engine::runtime::GustProfile::kSteady || wind_blend_s_ > 0.)) {
    const double time = now.physics_time_s - wind_start_s_;
    WindVelocity local = engine::runtime::WindAt(base_wind_mps_, gusts_, time);
    const bool ramp = wind_blend_s_ > 0.;
    if (time < wind_blend_s_) local = engine::runtime::BlendWind(old_wind_mps_, local, time, wind_blend_s_);
    else wind_blend_s_ = 0.;
    if (local != applied_wind_mps_) {
      if (ramp || gusts_ == engine::runtime::GustProfile::kNatural) cockpit_->OverrideWind(local);
      else cockpit_->SetWind(local);
      applied_wind_mps_ = local;
    }
  }
  if (change_.asked && !change_.begun) {
    if (-now.down_m < kWingLawM) {
      const Command up{.climb_mps = climb_mps_, .yaw_rate_deg_s = command.yaw_rate_deg_s};
      return Report(cockpit_->Step(HeldStick(up, now, elapsed_s), ticks));
    }
    cockpit_->SetOperatingSpeed(kOperatingMps);
    change_.begun = true;
    lean_mps_ = {};
    waits_for_library_ = false;
    lever_mps_ = Hypot(now.north_mps, now.east_mps);
    climb_stick_ = 0.0;
  }
  if (change_.asked) {
    const CockpitOutput then = cockpit_->Step(WingStick(command, now, elapsed_s), ticks);
    change_.Tilted(then.tilt_deg, at_speed_);
    return Report(then);
  }
  if (change_.begun) {
    lever_mps_ = Hypot(now.north_mps, now.east_mps);
    return Report(ComeBack(command, now, elapsed_s, ticks));
  }
  return Report(cockpit_->Step(HeldStick(command, now, elapsed_s), ticks));
}

PracticeAircraft::State StickPractice::Report(const CockpitOutput& now) const {
  Json actuators = ActuatorsOf(*cockpit_);
  dynamics::CheckObservation(actuators, *model_, dynamics_);
  std::vector<double> rpm;
  for (const auto& [name, rotor] : actuators.At("rotors").AsRecord().Members()) {
    rpm.push_back(std::fabs(rotor.At("speed_radps").AsReal()) * 30 / kPi);
  }
  State state;
  state.time_s = now.physics_time_s - origin_s_;
  state.grounded = now.grounded != 0.0;
  state.north_m = now.north_m;
  state.east_m = now.east_m;
  state.altitude_m = -now.down_m;
  state.heading_deg = FloorModulo(now.heading_deg, 360.0);
  state.north_mps = now.north_mps;
  state.east_mps = now.east_mps;
  state.climb_mps = -now.down_mps;
  // They run down without ever reaching nothing: below a turn a minute they stand, and the battery is not used.
  state.rotors_turning = std::ranges::any_of(rpm, [](double speed) { return speed >= 1.0; });
  state.hovering = change_.Hovering();
  state.report = std::make_shared<StickReport>(now, state.time_s, change_.Regime(), std::move(actuators), std::move(rpm),
                                               cockpit_->ControlSurfaces());
  return state;
}

}  // namespace aerodt::solutions::aam::flight_simulation
