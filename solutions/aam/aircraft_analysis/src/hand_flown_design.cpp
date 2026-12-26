#include "aerodt/solutions/aam/aircraft_analysis/hand_flown_design.hpp"

#include <cmath>
#include <memory>

#include "aerodt/engine/runtime/electric_lab_motion.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/numeric/headings.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::TurnTo;

namespace {

// Slower than this it has come to rest on its rotors.
constexpr double kAtRestMps = .5;
// Its controller gives in to a strong wind: 15 m/s carried a small one along at half a metre a second, so that it never came to rest,
// never landed and never went home. It leans against that. Against a wind from behind it can only lift its nose, which is not enough
// where the wind is far above the speed its wing stalls at: there it turns round, and its rotors pull.
constexpr double kGentleMps = 2.;
constexpr double kLeanPerS = .5;
constexpr double kMostLeanMps = 4.;
constexpr double kFacesTheWindAbove = 1.25;
constexpr double kTurnPerS = .5;
constexpr double kTurnDegS = 12.;
// Above this share of its power a rotor has nothing left to hold it upright with. What a hand asks for gives way at once and comes back
// slowly, and a part of it stays: a turn on the spot takes a rotor to its end, too.
constexpr double kAtItsEnd = .95;
constexpr double kGivesWayPerS = 4.;
constexpr double kComesBackPerS = .5;
constexpr double kLeastShare = .3;
// On its wing a climb costs it speed and nothing else: from the first of these shares of its stall speed on it gets more of the climb it
// is asked for, from the second all of it.
constexpr double kCarriedFrom = 1.2;
constexpr double kCarriedWhole = 1.6;
constexpr double kGravityMps2 = 9.80665;
// Every drawn wing keeps its height in a turn with this bank, with the formulas and with AVL.
constexpr double kWingBankDeg = 20.;
[[nodiscard]] double TurnMps2() { return kGravityMps2 * std::tan(Radians(kWingBankDeg)); }
// Standing in a headwind that carries its wing already, a small one that was to climb with 3 m/s went over its nose.
[[nodiscard]] double ClimbMps(double stall_mps) { return MinOf(3., .18 * stall_mps); }

// The same measurement, with the change between rotors and wing as a pilot sees it.
class SeenByHand final : public engine::contracts::AircraftReport {
 public:
  SeenByHand(std::shared_ptr<const engine::contracts::AircraftReport> measured, const char* regime)
      : measured_(std::move(measured)), regime_(regime) {}
  void WriteTo(foundation::records::RecordWriter& record) const override {
    measured_->WriteTo(record);
    record.Set("flight_regime", regime_);
  }

 private:
  std::shared_ptr<const engine::contracts::AircraftReport> measured_;
  const char* regime_;
};

}  // namespace

std::optional<models::HandCruise> HandCruiseOf(const models::electric_lab::ElectricDesign& design) {
  const models::electric_lab::DesignReport report = models::electric_lab::ReportOf(design);
  if (!report.wingborne) return std::nullopt;
  const double cruise_mps = design.cruise_mps;
  // Flown with every shape of the program: at nine tenths of its cruise speed each of them still climbs, unless its wing is
  // near its stall there. Each brakes with a little more than 2.2 m/s2.
  models::HandCruise hand;
  hand.lowest_m = 30.;
  hand.usual_mps = cruise_mps;
  hand.slowest_mps = MinOf(cruise_mps, MaxOf(.9 * cruise_mps, 1.5 * report.wingborne->stall_mps));
  hand.fastest_mps = 1.1 * cruise_mps;
  hand.turn_mps2 = TurnMps2();
  hand.climb_mps = ClimbMps(report.wingborne->stall_mps);
  hand.stop_lag_s = .5;
  hand.stop_lag_climbing_s = 1.;
  // The heavy ones have so little to stop a turn with that they swung to and fro for as long as they were to look one way.
  hand.turn_lag_s = 3.;
  hand.slow_brake = models::HandCruise::SlowBrake{.brake_mps2 = 2.2, .until_mps = 8.};
  return hand;
}

HandFlownDesign::State HandFlownDesign::Seen(State measured) {
  change_.carries = aircraft_.Flight().Observe().regime == engine::runtime::ElectricFlightRegime::kCruise;
  measured.hovering = change_.Hovering();
  measured.report = std::make_shared<SeenByHand>(std::move(measured.report), change_.Regime());
  return measured;
}

HandFlownDesign::State HandFlownDesign::Observe() { return Seen(aircraft_.Observe()); }

void HandFlownDesign::LeanAgainstTheWind(Command& flown, double elapsed_s) {
  const State now = aircraft_.Observe();
  auto& [lean_north, lean_east] = lean_mps_;
  if (now.grounded || Hypot(flown.north_mps, flown.east_mps) > kGentleMps) {
    lean_mps_ = {};
    return;
  }
  // One that still brakes learns nothing, unless it is too much of this that carries it along.
  const double missing_north = flown.north_mps - now.north_mps, missing_east = flown.east_mps - now.east_mps;
  if (Hypot(now.north_mps, now.east_mps) < kGentleMps || lean_north * missing_north + lean_east * missing_east < 0.) {
    const double learnt = kLeanPerS * elapsed_s;
    lean_north += learnt * ClampOf(missing_north, -kGentleMps, kGentleMps);
    lean_east += learnt * ClampOf(missing_east, -kGentleMps, kGentleMps);
    if (const double lean = Hypot(lean_north, lean_east); lean > kMostLeanMps) {
      lean_north *= kMostLeanMps / lean;
      lean_east *= kMostLeanMps / lean;
    }
  }
  flown.north_mps += lean_north;
  flown.east_mps += lean_east;
}

double HandFlownDesign::AirMps(const State& now) const {
  const auto& [north, east, down] = aircraft_.Flight().Wind();
  return Hypot(now.north_mps - north, now.east_mps - east);
}

void HandFlownDesign::KeepToItsWing(Command& flown, bool stands) {
  const State now = aircraft_.Observe();
  const auto& wing = aircraft_.Flight().Report().wingborne;
  if (!wing || now.grounded) return;
  if (const double air_mps = AirMps(now); air_mps > wing->stall_mps) {
    // Turned as fast as on its rotors a small one went over its nose, standing in 12 m/s and on its way back from the wing.
    const double most_deg_s = Degrees(TurnMps2() / air_mps);
    flown.yaw_rate_deg_s = ClampOf(flown.yaw_rate_deg_s, -most_deg_s, most_deg_s);
    flown.climb_mps = MinOf(flown.climb_mps, ClimbMps(wing->stall_mps));
  }
  const auto& [north, east, down] = aircraft_.Flight().Wind();
  if (stands && Hypot(north, east) > kFacesTheWindAbove * wing->stall_mps) {
    // Turned across it, it sank by twenty metres.
    const double into_the_wind_deg = TurnTo(now.heading_deg, Degrees(std::atan2(-east, -north)));
    flown.yaw_rate_deg_s = holds_place_ ? ClampOf(kTurnPerS * into_the_wind_deg, -kTurnDegS, kTurnDegS) : 0.;
  }
}

void HandFlownDesign::AskForWhatIsLeft(Command& flown, double elapsed_s) {
  const bool at_its_end = aircraft_.Flight().Observe().saturation > kAtItsEnd;
  share_ = ClampOf(share_ + elapsed_s * (at_its_end ? -kGivesWayPerS : kComesBackPerS), kLeastShare, 1.);
  const State now = aircraft_.Observe();
  const auto& wing = aircraft_.Flight().Report().wingborne;
  const double carried = wing && change_.asked && change_.carries ? ClampOf((AirMps(now) / wing->stall_mps - kCarriedFrom) / (kCarriedWhole - kCarriedFrom), 0., 1.) : 0.;
  if (flown.climb_mps > 0.) flown.climb_mps *= share_ + (1. - share_) * carried;
  // Where the air carries the wing a wind would take it along.
  if (!wing || change_.asked || change_.begun || AirMps(now) > wing->stall_mps) return;
  flown.north_mps = now.north_mps + share_ * (flown.north_mps - now.north_mps);
  flown.east_mps = now.east_mps + share_ * (flown.east_mps - now.east_mps);
}

HandFlownDesign::State HandFlownDesign::Step(const Command& command, double elapsed_s) {
  const bool on_the_way_back = change_.begun && !change_.asked;
  const bool stands = on_the_way_back || (!change_.asked && Hypot(command.north_mps, command.east_mps) <= kGentleMps);
  Command flown = command;
  if (on_the_way_back) {
    // A hand that goes on pushing would keep it from coming to rest.
    flown.north_mps = flown.east_mps = 0.;
    LeanAgainstTheWind(flown, elapsed_s);
  } else if (change_.asked && (command.north_mps != 0. || command.east_mps != 0.)) {
    change_.begun = true;
    // The controller of a design takes its velocity over the ground. What carries the wing is the speed through the air.
    const auto& [north, east, down] = aircraft_.Flight().Wind();
    flown.north_mps += north;
    flown.east_mps += east;
  } else if (holds_place_ && !change_.asked) {
    LeanAgainstTheWind(flown, elapsed_s);
  }
  KeepToItsWing(flown, stands);
  AskForWhatIsLeft(flown, elapsed_s);
  State state = aircraft_.Step(flown, elapsed_s);
  if (on_the_way_back && Hypot(state.north_mps, state.east_mps) < kAtRestMps) change_ = {};
  return Seen(std::move(state));
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
