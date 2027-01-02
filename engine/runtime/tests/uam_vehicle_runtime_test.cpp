#include <cmath>
#include <iostream>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/runtime/uam_vehicle_runtime.hpp"

namespace {

using aerodt::engine::runtime::LoadAeroDTAirTaxiRuntimeConfig;
using aerodt::engine::runtime::UamVehicleRuntime;
using aerodt::engine::simulation::control::simple_flight::ControlAxes;
using aerodt::engine::simulation::control::simple_flight::FlightMode;
using aerodt::engine::simulation::control::simple_flight::PositionYawRateGoalNed;
using aerodt::engine::simulation::control::simple_flight::VelocityYawAngleGoalNed;

void Near(double actual, double expected, double tolerance, const char* label) {
  if (std::abs(actual - expected) > tolerance) {
    std::cerr << label << ": expected " << expected << ", got " << actual << '\n';
    throw std::runtime_error("Native UAM runtime assertion failed.");
  }
}

const auto& RotorById(const auto& outputs, const char* id) {
  for (const auto& output : outputs) {
    if (output.id == id) return output.value;
  }
  throw std::runtime_error("Expected rotor output was not found.");
}

void TestRuntimePreservesPreviousWrenchOrder() {
  UamVehicleRuntime runtime(LoadAeroDTAirTaxiRuntimeConfig());
  const ControlAxes full_throttle{.throttle = 1.0};

  const auto first = runtime.Advance(full_throttle);
  if (first.state.entity_id != "UAM1" || first.state.vehicle.time.step != 1) {
    throw std::runtime_error("Runtime did not emit the configured entity snapshot.");
  }
  if (first.sensors.imu.size() != 1 || !first.sensors.gps.empty() ||
      !first.sensors.cameras.empty()) {
    throw std::runtime_error("Runtime sensor phase does not follow physics.");
  }
  Near(first.state.vehicle.position_ned_m.z, -4.0, 1e-12,
       "first-step position before gravity displacement");
  Near(first.state.vehicle.linear_acceleration_ned_mps2.z, 9.80665, 1e-12,
       "first-step acceleration uses zero previous wrench");
  if (!(first.next_step_wrench.force_ned_n.z < 0.0)) {
    throw std::runtime_error("Rotor wrench was not prepared for the next step.");
  }

  const auto second = runtime.Advance(full_throttle);
  if (second.state.vehicle.time.step != 2 ||
      !(second.state.vehicle.linear_acceleration_ned_mps2.z < 9.80665)) {
    throw std::runtime_error("Second physics step did not consume the pending rotor wrench.");
  }
}

void TestRuntimeMapsPackageActuatorIds() {
  UamVehicleRuntime runtime(LoadAeroDTAirTaxiRuntimeConfig());
  const auto tick = runtime.Advance({.roll = 0.2, .throttle = 0.5});

  // Actuator order is FR, RL, FL, RR while model declaration order starts at FL.
  const auto& front_right = RotorById(tick.rotors, "Prop_FR_actuator");
  const auto& front_left = RotorById(tick.rotors, "Prop_FL_actuator");
  if (!(front_left.filtered_control > front_right.filtered_control)) {
    throw std::runtime_error("Runtime mapped mixer rows by vector position instead of actuator ID.");
  }
  if (tick.tilts.size() != 4 || tick.control_surfaces.size() != 3 ||
      tick.actuator_commands.size() != 11) {
    throw std::runtime_error("Runtime omitted a configured UAM actuator.");
  }
}

void TestResetClearsPendingWrench() {
  UamVehicleRuntime runtime(LoadAeroDTAirTaxiRuntimeConfig());
  static_cast<void>(runtime.Advance({.throttle = 1.0}));
  runtime.Reset();
  Near(runtime.PendingWrench().force_ned_n.Norm(), 0.0, 1e-12,
       "pending wrench after reset");
  Near(runtime.State().position_ned_m.z, -4.0, 1e-12, "configured reset position");
  if (runtime.State().time.step != 0) {
    throw std::runtime_error("Runtime reset did not reset simulation time.");
  }
}

void TestPositionGoalRunsControllerInsideNativeTick() {
  UamVehicleRuntime runtime(LoadAeroDTAirTaxiRuntimeConfig());
  const auto tick = runtime.AdvancePositionGoal(PositionYawRateGoalNed{
      .position_ned_m = {1.0, 0.0, -5.0},
      .yaw_rate_body_radps = 0.1,
  });
  if (tick.state.vehicle.time.step != 1 ||
      !(tick.controller_output.pitch < 0.0) ||
      !(tick.controller_output.yaw > 0.0) ||
      !(tick.controller_output.throttle > 0.5)) {
    throw std::runtime_error(
        "Position goal was not converted to native SimpleFlight controls.");
  }
  Near(tick.controller_output.tilt, 0.0, 1e-12,
       "multirotor position controller tilt");
}

void TestResetForgetsWhatTheControllerReported() {
  auto config = LoadAeroDTAirTaxiRuntimeConfig();
  config.model_based_tiltrotor_control = true;
  UamVehicleRuntime runtime(std::move(config));
  if (!runtime.AdvancePositionGoal(PositionYawRateGoalNed{.position_ned_m = {0., 0., -10.}}).model_based_diagnostics) {
    throw std::runtime_error("The model controller did not report what it did.");
  }
  runtime.Reset();
  if (runtime.Advance({.throttle = 0.5}).model_based_diagnostics) {
    throw std::runtime_error("A new flight reports the controller of the one before.");
  }
}

void TestVelocityGoalDrivesNativeTiltrotorTransition() {
  using aerodt::engine::contracts::VehicleState;
  UamVehicleRuntime runtime(LoadAeroDTAirTaxiRuntimeConfig());
  VehicleState state;
  state.position_ned_m.z = -14.0;
  state.linear_velocity_ned_mps.x = 5.0;
  runtime.Reset(state);

  const VelocityYawAngleGoalNed goal{
      .velocity_ned_mps = {5.0, 0.0, 0.0},
      .yaw_angle_ned_rad = 0.0,
  };
  auto tick = runtime.AdvanceVelocityGoal(goal, true);
  for (int count = 1; count < 9; ++count) {
    tick = runtime.AdvanceVelocityGoal(goal, true);
  }
  if (tick.transition.mode != FlightMode::fixed_wing ||
      tick.transition.speed_confirmation_count != 9) {
    throw std::runtime_error(
        "Native runtime did not enter fixed-wing mode after speed confirmation.");
  }
  Near(tick.controller_output.tilt, 0.0, 1e-12,
       "runtime transition switch-tick tilt");

  tick = runtime.AdvanceVelocityGoal(goal, true);
  if (!(tick.transition.fixed_wing_blend > 0.0) ||
      !(tick.controller_output.tilt > 0.0) ||
      !(tick.actuator_commands[4] > 0.0)) {
    throw std::runtime_error(
        "Native runtime did not route transition blend to tilt actuators.");
  }

  tick = runtime.AdvanceVelocityGoal(goal, false);
  if (tick.transition.mode != FlightMode::multirotor) {
    throw std::runtime_error(
        "Native runtime ignored the multirotor flight-mode request.");
  }
}

void TestRuntimeConsumesTypedContactObservation() {
  using aerodt::engine::contracts::ContactObservation;
  using aerodt::engine::contracts::VehicleState;
  UamVehicleRuntime runtime(LoadAeroDTAirTaxiRuntimeConfig());
  VehicleState state;
  state.position_ned_m.z = -3.9;
  state.linear_velocity_ned_mps.z = 1.0;
  runtime.Reset(state);

  const ContactObservation contact{
      .has_collided = true,
      .normal_ned = {0.0, 0.0, -1.0},
      .collision_position_ned_m = {0.0, 0.0, -4.0},
      .impact_point_ned_m = {0.0, 0.0, -3.0},
      .penetration_depth_m = 0.02,
  };
  const auto landed = runtime.Advance(ControlAxes{}, contact);
  if (!runtime.IsGrounded() || !landed.state.is_grounded ||
      landed.state.vehicle.time.step != 1) {
    throw std::runtime_error(
        "Runtime did not consume the typed landing observation.");
  }
  Near(landed.state.vehicle.position_ned_m.z, -4.021, 1e-12,
       "runtime landed position");

  const auto held = runtime.Advance(ControlAxes{});
  if (!runtime.IsGrounded() || !held.state.is_grounded ||
      held.state.vehicle.time.step != 2) {
    throw std::runtime_error("Runtime did not retain the ground latch.");
  }
}

void TestWindChangesBetweenTicksAndResetsWithTheAircraft() {
  auto config = LoadAeroDTAirTaxiRuntimeConfig();
  config.fast_physics.aerodynamic_environment.wind_velocity_ned_mps = {1., 0., 0.};
  UamVehicleRuntime aircraft(config), neighbour(config);
  const auto first = aircraft.Advance(ControlAxes{.throttle = .65});
  aircraft.SetWind({0., -6., 0.});
  Near(aircraft.Environment().wind_velocity_ned_mps.y, -6., 0., "updated crosswind");
  Near(neighbour.Environment().wind_velocity_ned_mps.y, 0., 0., "independent aircraft");
  Near(aircraft.PendingWrench().force_ned_n.z, first.next_step_wrench.force_ned_n.z, 0., "previous wrench");
  if (aircraft.Advance(ControlAxes{}).state.vehicle.time.step != 2)
    throw std::runtime_error("Changing wind reset the simulation clock.");
  Near(aircraft.Environment().wind_velocity_ned_mps.y, -6., 0., "wind across ticks");
  aircraft.Reset();
  Near(aircraft.Environment().wind_velocity_ned_mps.x, 1., 0., "original wind on reset");
  Near(aircraft.Environment().wind_velocity_ned_mps.y, 0., 0., "crosswind cleared");
  config.flight_weather.emplace();
  UamVehicleRuntime station(config);
  try {
    station.SetWind({0., 3., 0.});
    throw std::runtime_error("Changed an immutable departure station.");
  } catch (const std::invalid_argument&) {}
}

void TestWindChangeKeepsTheFlightClockAndTheStation() {
  using namespace aerodt::engine::runtime;
  WindProgram wind({}, GustProfile::kSteady, 20.);
  wind.Change(60., -4., 4., "natural");
  Near(wind.At(39.)[0], 0., 0., "no change before the request");
  Near(wind.At(40.)[1], 0., 0., "continuous onset");
  const auto middle = wind.At(42.);
  if (!(middle[0] < 0 && middle[1] > 0 && middle[1] < 4.)) throw std::runtime_error("northwest ramp");
  const auto repeated = WindProgram::Decode(wind.Encode());
  double low = 100., high = 0.;
  for (int i = 0; i < 900; ++i) {
    const double time = 46. + i * .1;
    const auto [n, e, d] = wind.At(time);
    const double speed = std::sqrt(n * n + e * e);
    if (!(n < 0. && e > 0. && std::abs(d) < .6 && speed > 4. && speed < 7.))
      throw std::runtime_error("wind strayed from the prevailing northwest");
    Near(repeated.At(time)[0], n, 0., "runner wind round trip");
    low = std::min(low, speed);
    high = std::max(high, speed);
  }
  if (high - low < .7) throw std::runtime_error("constant natural wind");
  const auto tracked = wind.Mean(42.);
  wind.Change(62., 0., 0., "steady");
  Near(wind.Mean(42.)[1], tracked[1], 0., "guidance retarget during ramp");
  Near(wind.At(42.)[0], middle[0], 0., "retarget during ramp");
  Near(wind.At(48.)[1], 0., 0., "calm restored");
  WindProgram reverse({0., 6., 0.}, GustProfile::kSteady);
  reverse.Change(10., 0., -6., "steady");
  Near(reverse.At(12.5)[1], 0., 0., "opposing winds meet at calm");
  Near(reverse.At(15.)[1], -6., 0., "exact end of wind shift");
  double previous = 6.;
  for (int tick = 1; tick <= 1250; ++tick) {
    const auto v = reverse.At(10. + .004 * tick);
    if (v[0] != 0. || v[1] > previous || previous - v[1] > .01441)
      throw std::runtime_error("wind step in reversal");
    previous = v[1];
  }
  Near(reverse.At(10.004)[1], 6., .00003, "soft start");
  Near(reverse.At(14.996)[1], -6., .00003, "soft stop");
  auto config = LoadAeroDTAirTaxiRuntimeConfig();
  config.flight_weather.emplace();
  config.flight_weather->temperature_c = 33.;
  config.flight_weather->wind_east_mps = 1.;
  UamVehicleRuntime aircraft(config);
  aircraft.OverrideWind({-4., 4., 0.});
  const auto state = aircraft.Advance(ControlAxes{}).state.vehicle;
  Near(aircraft.Environment().wind_velocity_ned_mps.x, -4., 0., "live station override");
  Near(aircraft.Environment().air_density_kgpm3,
       config.flight_weather->AtHeight(config.initial_position_ned_m.z - state.position_ned_m.z).air_density_kgpm3,
       1e-12, "preserve density");
  aircraft.Reset();
  Near(aircraft.Environment().wind_velocity_ned_mps.y, 1., 0., "return to departure");
}

void TestPlannedWindUsesTheSameClockAsHandFlight() {
  using aerodt::engine::runtime::GustProfile;
  auto config = LoadAeroDTAirTaxiRuntimeConfig();
  config.flight_weather.emplace();
  config.flight_weather->wind_north_mps = 6.;
  config.wind_profile = GustProfile::kVeer;
  UamVehicleRuntime aircraft(config);
  auto state = aircraft.State();
  state.time.elapsed = std::chrono::seconds(10);
  aircraft.Reset(state);
  const auto first = aircraft.Advance(ControlAxes{}).state.vehicle;
  const auto wind = aircraft.Environment().wind_velocity_ned_mps;
  Near(wind.x, 9. / std::sqrt(2.), 1e-10, "gust strength");
  Near(wind.y, wind.x, 1e-10, "first gust turns right");
  Near(wind.z, -1.2, 1e-10, "updraft");
  Near(aircraft.Environment().air_density_kgpm3,
       config.flight_weather->AtHeight(config.initial_position_ned_m.z - first.position_ned_m.z).air_density_kgpm3,
       1e-12, "gust retains the station atmosphere");
  state.time.elapsed = std::chrono::seconds(34);
  aircraft.Reset(state);
  Near(aircraft.Environment().wind_velocity_ned_mps.y, -wind.y, 1e-10, "next gust turns left");
  aircraft.Reset();
  Near(aircraft.Environment().wind_velocity_ned_mps.x, 6., 0., "station wind restored on reset");
}

void TestWeatherFollowsAltitudeWithoutResettingTheController() {
  auto config = LoadAeroDTAirTaxiRuntimeConfig();
  const ControlAxes full{.throttle = 1.0};
  UamVehicleRuntime dry(config);
  const double nominal = dry.Advance(full).next_step_wrench.force_ned_n.z;
  config.flight_weather.emplace();
  config.flight_weather->temperature_c = 35;
  UamVehicleRuntime warm(config);
  Near(warm.Advance(full).next_step_wrench.force_ned_n.z / nominal,
       288.15 / 308.15, 1e-10, "temperature changed rotor thrust");
  auto high = warm.State();
  high.position_ned_m.z = config.initial_position_ned_m.z - 1000;
  high.linear_velocity_ned_mps = {0,0,-10};
  warm.Reset(high);
  Near(warm.Environment().air_density_kgpm3, config.flight_weather->AtHeight(1000).air_density_kgpm3,
       1e-12, "altitude on reset");
  const auto tick = warm.Advance(full);
  const double height = config.initial_position_ned_m.z - tick.state.vehicle.position_ned_m.z;
  Near(warm.Environment().air_density_kgpm3, config.flight_weather->AtHeight(height).air_density_kgpm3,
       1e-12, "environment follows new position");
  Near(tick.next_step_wrench.force_ned_n.z / nominal,
       warm.Environment().air_density_kgpm3 / 1.225, 1e-10, "pending thrust at altitude");
  warm.Reset();
  Near(warm.Advance(full).next_step_wrench.force_ned_n.z / nominal,
       288.15 / 308.15, 1e-10, "return to launch");
}

}  // namespace

int main() {
  try {
    TestWindChangeKeepsTheFlightClockAndTheStation();
    TestPlannedWindUsesTheSameClockAsHandFlight();
    TestWeatherFollowsAltitudeWithoutResettingTheController();
    TestWindChangesBetweenTicksAndResetsWithTheAircraft();
    TestRuntimePreservesPreviousWrenchOrder();
    TestRuntimeMapsPackageActuatorIds();
    TestResetClearsPendingWrench();
    TestResetForgetsWhatTheControllerReported();
    TestPositionGoalRunsControllerInsideNativeTick();
    TestVelocityGoalDrivesNativeTiltrotorTransition();
    TestRuntimeConsumesTypedContactObservation();
    std::cout << "AERODT_NATIVE_UAM_RUNTIME=PASS\n";
    return 0;
  } catch (const std::exception& exception) {
    std::cerr << "AERODT_NATIVE_UAM_RUNTIME=FAIL: " << exception.what() << '\n';
    return 1;
  }
}
