#include "aerodt/solutions/aam/aircraft_analysis/pilot_check.hpp"

#include <cmath>
#include <cstddef>
#include <memory>

#include "aerodt/engine/runtime/electric_lab_aircraft.hpp"
#include "aerodt/engine/runtime/electric_lab_motion.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/flight_simulation/drone_flight.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using engine::runtime::ElectricFlight;
using engine::runtime::ElectricFlightFailure;
using engine::runtime::ElectricFlightState;
using engine::runtime::ElectricLabAircraft;
using flight_simulation::DroneFlight;
using flight_simulation::FlightPhase;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::records::Json;
using models::electric_lab::ElectricDesign;

namespace {

constexpr std::string_view kFailureNames[]{"attitude", "battery", "ground", "takeoff", "settling",
                                           "speed",    "braking", "impact", "tracking"};

// The flight in tenths of a second.
constexpr double kTickS = .1;
constexpr int kTakeoffTicks = 60;
constexpr int kLandingTick = 300;
constexpr int kLastTick = 510;

// What the pilot does with the sticks at this moment; nothing while they stay as they are.
[[nodiscard]] std::optional<Json> SticksAt(int tick) {
  switch (tick) {
    case kTakeoffTicks: return Json::Object({{"forward", .68}});
    case 115: return Json::Object({{"right", .46}, {"yaw", .27}});
    case 155: return Json::Object({{"right", -.46}, {"yaw", -.27}});
    case 195: return Json::Object({{"forward", -.55}});
    case 238: return Json::Object();
    default: return std::nullopt;
  }
}

}  // namespace

flight_simulation::FlightProfile PilotLimitsOf(const ElectricDesign& design, bool wing) {
  flight_simulation::FlightProfile limits;
  limits.speed_mps = MinOf(design.cruise_mps, wing ? 16. : 22.);
  limits.climb_mps = 4.;
  limits.descent_mps = 2.8;
  limits.yaw_rate_deg_s = wing ? 55. : 95.;
  limits.cruise_supported = wing;
  limits.rotor_span_m = design.span_m;
  return limits;
}

std::string_view NameOf(PilotFailure failure) { return kFailureNames[static_cast<std::size_t>(failure)]; }

PilotCheck CheckWithPilot(const ElectricDesign& design, const PilotConditions& conditions) {
  const auto aircraft = std::make_shared<ElectricLabAircraft>(
      ElectricFlight(design, {.heading_deg = conditions.heading_deg, .wind_ned_mps = conditions.wind_ned_mps}));
  const auto limits = PilotLimitsOf(design, aircraft->Flight().Report().geometry.wing);
  flight_simulation::FlightScenario free_flight;
  free_flight.id = "free";
  DroneFlight flight(aircraft, {}, limits, free_flight, {.mode = conditions.mode});
  flight.Action("takeoff", {});

  PilotCheck check;
  ElectricFlightState state;
  double height_m = 0.;  // when it flies away
  foundation::numeric::CompensatedSum squares;
  std::size_t count = 0;
  for (int tick = 0; tick < kLastTick; ++tick) {
    if (tick == kTakeoffTicks && flight.Phase() != FlightPhase::kFlying) {
      check.failure = PilotFailure::kTakeoff;
      break;
    }
    if (const auto sticks = SticksAt(tick)) flight.SetInput(*sticks);
    if (tick == kLandingTick) flight.Action("land", {});
    (void)flight.Step(kTickS);
    state = aircraft->Flight().Observe();
    check.grade.peak_deg = MaxOf(MaxOf(check.grade.peak_deg, std::fabs(state.roll_deg)), std::fabs(state.pitch_deg));
    check.max_speed_mps = MaxOf(check.max_speed_mps, state.speed_mps);
    const bool on_the_ground = flight.Phase() == FlightPhase::kReady;
    if (state.aborted) {
      check.failure = *state.aborted == ElectricFlightFailure::kAttitude ? PilotFailure::kAttitude : PilotFailure::kBattery;
      break;
    }
    if (tick < kLandingTick && on_the_ground) {
      check.failure = PilotFailure::kGround;
      break;
    }
    if (tick == kTakeoffTicks - 1) height_m = state.altitude_m;
    if (kTakeoffTicks <= tick && tick < kLandingTick) {
      squares.Add(Power(state.altitude_m - height_m, 2));
      ++count;
    }
    if (tick == kLandingTick - 1) check.stop_mps = foundation::numeric::Hypot(state.north_mps, state.east_mps);
    if (tick > kLandingTick && on_the_ground) break;
  }

  FlightGrade& grade = check.grade;
  grade.height_rms_m = std::sqrt(squares.Value() / static_cast<double>(count > 0 ? count : 1));
  if (!check.failure) {
    if (!state.grounded || flight.Phase() != FlightPhase::kReady) {
      check.failure = PilotFailure::kSettling;
    } else if (check.max_speed_mps < MinOf(1., .2 * limits.speed_mps.Value())) {
      check.failure = PilotFailure::kSpeed;
    } else if (check.stop_mps > 1.) {
      check.failure = PilotFailure::kBraking;
    } else if (state.impact_mps > 1.1) {
      check.failure = PilotFailure::kImpact;
    } else if (grade.height_rms_m > 1.5 || grade.peak_deg > 48.) {
      check.failure = PilotFailure::kTracking;
    }
  }
  grade.passed = !check.failure;
  grade.score = check.failure
                    ? kFailedScore
                    : grade.height_rms_m + check.stop_mps + .2 * state.impact_mps + .25 * Power(grade.peak_deg / 25, 2);
  grade.impact_mps = state.impact_mps;
  grade.energy_wh = state.energy_wh;
  grade.duration_s = state.time_s;
  flight.Close();
  return check;
}

Json PilotCheck::ToRecord() const {
  return Json::Object({{"case", "pilot"},
                       {"passed", grade.passed},
                       {"reason", failure ? Json(NameOf(*failure)) : Json()},
                       {"score", grade.score},
                       {"peak_deg", grade.peak_deg},
                       {"height_rms_m", grade.height_rms_m},
                       {"impact_mps", grade.impact_mps},
                       {"energy_wh", grade.energy_wh},
                       {"duration_s", grade.duration_s},
                       {"max_mps", max_speed_mps},
                       {"stop_mps", stop_mps}});
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
