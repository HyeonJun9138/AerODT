#pragma once

// A drawn electric aircraft flown alone along a plan of the air taxi network, from the pad it leaves to the pad it comes to.
//
// The corridor of the plan supplies demands. Only positions, attitudes, rotor speeds and energy that the flight measured are
// written to its states in the air. Taxi and charge keep the motion the plan has for them.
//
// A flown leg takes as long as it takes, so the plan is timed again to what happened, and the ground is walked on that one:
//
//   const RouteFlight flight = FlyRoute(plan, design, 5.);
//   const RouteClock clock = TimeRoute(plan, flight.reached);
//   const RouteGround ground = WalkGround(legs_timed_again, clock.duration_s, plan.takeoff_s, flight, 5.);
//
// EstimateRoute is a quick look at the same corridor while the plan is edited. What cannot be flown is a std::invalid_argument
// ("field: reason") with the text for the screen.

#include <cstddef>
#include <optional>
#include <vector>

#include "aerodt/engine/contracts/flight_weather.hpp"
#include "aerodt/engine/runtime/kp2_wind.hpp"
#include "aerodt/engine/simulation/flight_simulation.hpp"
#include "aerodt/engine/simulation/native_flight_engine.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/models/electric_lab/design.hpp"
#include "aerodt/models/flight_mode.hpp"
#include "aerodt/models/flight_plan.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// ------------------------------------------------------------------------------------------------ what is flown

// The air of a plan that says nothing about its weather.
inline constexpr engine::contracts::FlightWeather kStandardDay{.temperature_c = 15., .pressure_hpa = 1013.25};

// What the flight needs of a plan. The first leg is the taxi out and the second the lift-off, the last three are the landing,
// the taxi in and the charge; the legs through the air lie between them.
struct RoutePlan {
  struct Leg {
    models::LegKind kind{};
    std::vector<foundation::geodesy::Geodetic> path{};  // each height over the datum of its own point
    double speed_mps{};
    double distance_m{};
    engine::simulation::LegBudget budget{};
  };

  std::vector<Leg> legs{};
  // When the taxi out is over, what is left in the battery then, and what the taxi took.
  double takeoff_s{};
  double takeoff_battery_pct{};
  double taxi_out_kwh{};
  // Of the aircraft the plan was made for, and what it is charged to.
  double battery_capacity_kwh{};
  double charge_power_kw{};
  double charge_target_pct{};
  engine::contracts::FlightWeather weather{kStandardDay};  // its rain and snow are not flown
  engine::runtime::GustProfile wind_profile{engine::runtime::GustProfile::kSteady};
  std::optional<engine::runtime::WindProgram> wind_program;
};

// ------------------------------------------------------------------------------------------------ the flight

// The aircraft at one instant in the air, with the digits it is stored with.
struct RouteState {
  double time_s{};  // of the plan
  std::size_t leg{};
  double share{};  // how far through the leg
  models::FlightMode mode{};
  double latitude_deg{};
  double longitude_deg{};
  double altitude_m{};
  double planned_altitude_m{};
  double height_error_m{};  // over the planned one
  double cross_track_m{};
  // The point of the plan whose datum the heights are measured from.
  std::size_t datum_leg{};
  std::size_t datum_point{};
  double heading_deg{};
  double roll_deg{};
  double pitch_deg{};
  double tilt_deg{};
  double speed_mps{};  // the climb included
  double climb_mps{};
  double power_kw{};
  double battery_pct{};
  double rotor_radps{};  // the fastest one
  std::vector<double> rotors_rpm{};
  double distance_done_m{};
};

// A leg that was flown: when it was over, and what was left in the battery.
struct LegEnd {
  double time_s{};
  double battery_pct{};
};
using ReachedLegs = std::vector<std::optional<LegEnd>>;  // for every leg of the plan; nothing for one that was not flown

struct RouteFlight {
  std::vector<RouteState> states{};  // from the lift-off to the touchdown, both included
  ReachedLegs reached{};
  double planned_s{};  // how long these legs were to take
  double flown_s{};    // how long they took
  double rho_kgpm3{};
  // Of the touchdown.
  double heading_deg{};
  double impact_mps{};
  double pad_error_m{};  // from the middle of the pad
};

// `rate_hz` states a second, 1 to 50.
[[nodiscard]] RouteFlight FlyRoute(const RoutePlan& plan, const models::electric_lab::ElectricDesign& design, double rate_hz);

// The same corner, climb and stopping limits, followed by a point with limited acceleration instead of the rigid body. The
// rotor-borne parts of the corridor take the power of a hover. Nothing when it does not get through every leg.
[[nodiscard]] std::optional<ReachedLegs> EstimateRoute(const RoutePlan& plan,
                                                       const models::electric_lab::ElectricDesign& design);

// ------------------------------------------------------------------------------------------------ the plan, timed again

struct RouteClock {
  std::vector<engine::simulation::LegClock> legs{};  // the first one, the taxi out, stays as it was planned and is left empty
  double duration_s{};
  double flight_duration_s{};    // to the start of the charge
  double energy_kwh{};           // without the charge
  double battery_landing_pct{};  // at the start of the charge
  double battery_end_pct{};
};
// Refuses a flight that comes down without the energy to taxi in, except for an estimate.
[[nodiscard]] RouteClock TimeRoute(const RoutePlan& plan, const ReachedLegs& reached, bool estimate = false);

// ------------------------------------------------------------------------------------------------ the ground

struct RouteGround {
  std::vector<engine::simulation::FlightState> before{};
  std::vector<engine::simulation::FlightState> after{};  // the last one is the end of the plan
};
// The legs are those of the plan that was timed again. Near the pad the aircraft turns on the ground from the way it taxis to
// the heading that was measured, and back; the measured one stays as it is.
[[nodiscard]] RouteGround WalkGround(engine::simulation::WalkedLegs& legs, double duration_s, double takeoff_s,
                                     const RouteFlight& flight, double rate_hz);

struct RouteSummary {
  std::size_t states{};
  // Of the whole plan.
  double battery_start_pct{};
  double battery_end_pct{};
  double battery_min_pct{};
  double distance_m{};
  // Of the flight.
  double max_altitude_m{};
  double max_speed_mps{};
  double max_bank_deg{};
  double max_tilt_deg{};
  double max_cross_track_m{};
};
[[nodiscard]] RouteSummary SummaryOf(const RouteGround& ground, const RouteFlight& flight);

}  // namespace aerodt::solutions::aam::aircraft_analysis
