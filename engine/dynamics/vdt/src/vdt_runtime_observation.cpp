#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <type_traits>
#include <unordered_map>
#include <utility>
#include <variant>

#include "aerodt/engine/dynamics/vdt/vdt_runtime.hpp"
#include "aerodt/engine/simulation/rotor_ground.hpp"
#include "aerodt/engine/simulation/vdt_electric.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "vdt_runtime_parts.hpp"

namespace aerodt::engine::dynamics::vdt {

using control::kRotorCount;
using foundation::math::Vector3;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::Power;
using runtime::kGearCount;
using runtime::Kp2Measurement;
using runtime::Kp2Observation;

namespace {

// The field of the Earth over Seoul (WMM 2025), horizontal and downward in microtesla. The declination is left out: the
// heading of the magnetometer is the true heading, as that of the JSBSim sensor was.
constexpr double kFieldNorthUt = 30.6;
constexpr double kFieldDownUt = 39.4;
constexpr double kSpeedOfSoundMps = 340.3;
constexpr double kStandstillRps = 1e-3;

[[nodiscard]] double PressureAltitudeM(double pressure_pa) {
  return 44330.77 * (1.0 - Power(MaxOf(pressure_pa, 1.0) / 101325.0, 0.190263));
}

// The electrics of either drive under the names of the screens.
[[nodiscard]] simulation::DriveTelemetry TelemetryOf(const RotorDrive& drive, const PmsmChannel& channel) {
  const PmsmReadings& motor = channel.MotorNow();
  const BusReadings bus = channel.BusNow().value_or(BusReadings{});
  return {.voltage_v = motor.voltage_v,
          .current_a = motor.current_a,
          .back_emf_v = motor.back_emf_v,
          .torque_nm = motor.torque_nm,
          .electrical_w = motor.electric_power_w,
          .bus_current_a = bus.current_a,
          .limited = drive.Limited() || bus.at_motor_current_peak};
}
[[nodiscard]] simulation::DriveTelemetry TelemetryOf(const RotorDrive& drive, const BldcChannel& channel) {
  const BldcReadings& motor = channel.MotorNow();
  const SpeedControllerReadings& controller = channel.ControllerNow();
  const double constant = drive.SpeedConstantRpmPerV();
  return {.voltage_v = controller.output_voltage_v,
          .current_a = motor.current_a,
          .back_emf_v = constant != 0.0 ? motor.speed_rpm / constant : 0.0,
          .torque_nm = motor.torque_nm,
          .electrical_w = motor.electric_power_w,
          .bus_current_a = controller.current_a * drive.Throttle(),
          .limited = drive.Limited() || controller.at_current_limit};
}

}  // namespace

Kp2Observation::Drive VdtRuntime::DriveNow(std::size_t rotor) const {
  const RotorDrive& drive = drives_[rotor];
  const MotorChannel& channel = plant_->Dynamics().Propulsion().Channels()[rotor];
  const PropellerReadings& propeller = PropellerOf(plant_->Dynamics(), rotor);
  const double turns = propeller.speed_rpm / 60.0;
  const double inflow = propeller.inflow_mps;
  const double thrust = propeller.thrust_n;
  const double diameter = drive.DiameterM();
  const bool turning = turns > kStandstillRps;

  Kp2Observation::Drive seen;
  seen.electric = std::visit([&](const auto& of) { return TelemetryOf(drive, of); }, channel);
  seen.electric.target_rpm = drive.TargetRps() * 60.0;
  seen.electric.target_thrust_n = drive.TargetThrustN();
  seen.electric.duty = drive.Throttle();
  seen.electric.shaft_w = propeller.power_w;
  seen.electric.inverter_current_a = seen.electric.current_a;
  seen.electric.inverter_drop_v = 0.0;
  seen.electric.pwm_us = 1000.0 + 1000.0 * drive.Throttle();
  seen.rpm = propeller.speed_rpm;
  seen.motor_rpm = std::visit([](const auto& of) { return of.MotorNow().speed_rpm; }, channel);
  seen.ground_force_n = plant_->GroundForcesN()[rotor];
  seen.ground_gain = plant_->GroundGains()[rotor];
  seen.thrust_n = thrust + seen.ground_force_n;
  seen.radius_m = diameter * 0.5;
  seen.advance_ratio = turning ? inflow / (turns * diameter) : 0.0;
  seen.axial_inflow_mps = inflow;
  seen.blade_deg = propeller.pitch_deg;
  seen.tip_mach = Hypot(kPi * diameter * turns, inflow) / kSpeedOfSoundMps;
  seen.thrust_coefficient =
      turning ? thrust / (propeller.air_density_kg_m3 * turns * turns * Power(diameter, 4)) : 0.0;
  seen.induced_mps =
      std::sqrt(MaxOf(0.0, thrust) / (2.0 * propeller.air_density_kg_m3 * kPi * Power(0.5 * diameter, 2)));
  seen.propeller_torque_nm = propeller.torque_nm;
  seen.propeller_load_w = propeller.power_w;
  return seen;
}

void VdtRuntime::ObserveSensors(Kp2Observation& seen, const Kp2Measurement& s) const {
  const auto& [roll, pitch, yaw] = s.attitude_rad;
  const double cph = std::cos(roll), sph = std::sin(roll), cth = std::cos(pitch), sth = std::sin(pitch);
  const double cps = std::cos(yaw), sps = std::sin(yaw);
  // North, east, down to body, row by row.
  const std::array<Vector3, 3> to_body{Vector3{cth * cps, cth * sps, -sth},
                                       Vector3{sph * sth * cps - cph * sps, sph * sth * sps + cph * cps, sph * cth},
                                       Vector3{cph * sth * cps + sph * sps, cph * sth * sps - sph * cps, cph * cth}};
  const RigidBody& body = plant_->Dynamics().Body();
  const Environment& air = body.Readings().environment;
  const Vector3& acceleration = acceleration_ned_mps2_;
  for (std::size_t i = 0; i < to_body.size(); ++i) {
    const Vector3& row = to_body[i];
    seen.imu.specific_force_mps2[i] =
        row.x * acceleration.x + row.y * acceleration.y + row.z * (acceleration.z - air.gravity_mps2);
    seen.magnetometer.field_body_ut[i] = row.x * kFieldNorthUt + row.z * kFieldDownUt;
  }
  seen.imu.angular_velocity_radps = {s.rates_radps.x, s.rates_radps.y, s.rates_radps.z};

  const foundation::geodesy::Geodetic place = body.Place().geodetic;
  seen.gps = {.latitude_deg = place.latitude_deg,
              .geocentric_latitude_deg = place.latitude_deg,
              .longitude_deg = place.longitude_deg,
              .altitude_m = stand_.placement.home.altitude_m + s.height_m,
              .velocity_ned_mps = {s.north_mps, s.east_mps, -s.climb_mps}};
  seen.barometer = {.pressure_pa = air.pressure_pa,
                    .altitude_m = PressureAltitudeM(air.pressure_pa),
                    .temperature_c = air.temperature_k - 273.15};
  const auto& field = seen.magnetometer.field_body_ut;
  seen.magnetometer.heading_deg = FloorModulo(Degrees(std::atan2(-field[1], field[0])), 360.0);
}

void VdtRuntime::ObserveAir(Kp2Observation& seen, const Kp2Measurement& s) const {
  const Vector3& air = s.body_air_mps;
  const double speed = std::sqrt(foundation::numeric::Sum({air.x * air.x, air.y * air.y, air.z * air.z}));
  const double alpha = std::abs(air.x) > 1e-9 ? std::atan2(air.z, air.x) : 0.0;
  const double beta = speed > 1e-9 ? std::asin(air.y / speed) : 0.0;
  const auto& [fx, fy, fz] = s.aero_force_n;
  const double ca = std::cos(alpha), sa = std::sin(alpha), cb = std::cos(beta), sb = std::sin(beta);
  seen.aero = {.alpha_deg = Degrees(alpha),
               .beta_deg = Degrees(beta),
               .dynamic_pressure_pa = s.dynamic_pressure_pa,
               .air_density_kgpm3 = s.air_density_kgpm3,
               .airspeed_mps = speed,
               .lift_n = fx * sa - fz * ca,
               .drag_n = -(fx * ca * cb + fy * sb + fz * sa * cb),
               .force_body_n = s.aero_force_n,
               .moment_body_nm = s.aero_moment_nm};
  const auto& [north, east, down] = s.wind_mps;
  seen.wind = {.profile = WindSetting().profile,
               .ned_mps = {north, east, down},
               .speed_mps = Hypot(north, east),
               .from_deg = north != 0.0 || east != 0.0 ? FloorModulo(Degrees(std::atan2(-east, -north)), 360.0) : 0.0};
}

void VdtRuntime::ObserveBattery(Kp2Observation& seen) const {
  const BatteryReadings& now = plant_->Dynamics().Propulsion().SharedBattery()->Readings();
  const double resistance = aircraft_->cell_resistance_ohm;
  const double cutoff_v = aircraft_->cell_cutoff_v;
  const auto count = [](std::int64_t cells) { return cells != 0 ? static_cast<double>(cells) : 1.0; };
  const simulation::CellBank cells{.open_circuit_v = now.cell_voltage_v + now.cell_current_a * resistance,
                                   .resistance_ohm = resistance,
                                   .series = count(now.cells_in_series),
                                   .parallel = count(now.cells_in_parallel)};
  const simulation::PackTelemetry pack{
      .soc_pct = 100.0 * now.charge,
      .voltage_v = now.voltage_v,
      .current_a = now.current_a,
      .cell_v = now.cell_voltage_v,
      .cell_ocv_v = cells.open_circuit_v,
      .cutoff_v = cutoff_v,
      .capacity_ah = now.capacity_ah,
      .energy_wh = energy_wh_,
      .power_w = now.power_w,
      .loss_w = now.current_a * now.current_a * resistance * cells.series / cells.parallel,
      .cell_temperature_c = now.temperature_c,
      .enabled = now.charge > 0.0 && now.cell_voltage_v > cutoff_v};
  seen.battery = pack;
  seen.battery_pct = pack.soc_pct;
  if (!cell_reserve_v_ || !(aircraft_->cell_rate_limit > 0.0)) return;
  // Only the ohmic drop is added back. The polarization by the present current stays part of the voltage that is there for the
  // next load.
  const double budget_a = simulation::DischargeCurrentA(cells, aircraft_->cell_rate_limit * pack.capacity_ah, cutoff_v,
                                                        *cell_reserve_v_);
  seen.discharge_limit_w = pack.enabled ? simulation::TerminalLimitW(cells, budget_a) : 0.0;
}

// A name that nothing on the blackboard has, a text and what is not finite show as nothing.
void VdtRuntime::ObserveRaw(Kp2Observation& seen) const {
  if (raw_keys.empty()) return;
  std::unordered_map<std::string, double> shown;
  plant_->Dynamics().ForEachReading([&](std::string_view group, std::string_view name, const auto& value) {
    if constexpr (std::is_arithmetic_v<std::remove_cvref_t<decltype(value)>>) {
      shown.insert_or_assign(PathOf(group, name), static_cast<double>(value));
    }
  });
  for (const std::string& key : raw_keys) {
    const auto found = shown.find(key);
    const bool usable = found != shown.end() && std::isfinite(found->second);
    seen.raw.emplace_back(key, usable ? std::optional(found->second) : std::nullopt);
  }
}

std::shared_ptr<Kp2Observation> VdtRuntime::LookNative() {
  const auto held = Hold();
  const Kp2Measurement s = Feedback();
  const control::Kp2Controller& law = Controller();
  const Vector3 attitude_deg{Degrees(s.attitude_rad.x), Degrees(s.attitude_rad.y), Degrees(s.attitude_rad.z)};
  if (!std::ranges::all_of(std::array{s.north_m, s.east_m, s.height_m, attitude_deg.x, attitude_deg.y, attitude_deg.z},
                           [](double value) { return std::isfinite(value); })) {
    throw std::runtime_error("VDT 상태가 유한 범위를 벗어났습니다.");
  }
  auto observation = std::make_shared<Kp2Observation>();
  Kp2Observation& seen = *observation;
  seen.time_s = TimeS();
  seen.altitude_m = MaxOf(0.0, s.height_m);
  seen.north_m = s.north_m;
  seen.east_m = s.east_m;
  seen.north_mps = s.north_mps;
  seen.east_mps = s.east_mps;
  seen.climb_mps = s.climb_mps;
  seen.heading_deg = FloorModulo(attitude_deg.z, 360.0);
  seen.roll_deg = attitude_deg.x;
  seen.pitch_deg = attitude_deg.y;
  seen.grounded = s.grounded;
  seen.front_tilt_deg = 90.0 - s.tilt_deg;
  seen.regime = runtime::RegimeOf(law.request.cruise, seen.front_tilt_deg);
  ObserveSensors(seen, s);

  seen.model = Setup().identifier;
  seen.database = aircraft_->database;
  seen.powertrain = Setup().powertrain;
  ObserveAir(seen, s);
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    const Vector3& arm = aircraft_->rotor_arms_m[i];
    seen.drives[i] = DriveNow(i);
    seen.drives[i].hub_agl_m =
        simulation::DiskHeight(s.height_m + stand_.datum_m, s.attitude_rad.x, s.attitude_rad.y, arm);
    seen.drives[i].hub_body_m = arm;
  }
  ObserveBattery(seen);
  seen.rates_deg_s = {Degrees(s.rates_radps.x), Degrees(s.rates_radps.y), Degrees(s.rates_radps.z)};
  const control::NacellePair& nacelles = law.Nacelles();
  seen.tilt_from_vertical_deg = s.front_tilts_deg;
  seen.tilt_target_from_vertical_deg = nacelles.TargetDeg();
  seen.tilt_rate_deg_s = nacelles.RatesDegS()[static_cast<std::size_t>(FloorModulo(Tick() - 1, std::int64_t{ControlTicks()}))];
  seen.surface_limit_deg = aircraft_->surface_limits_deg;
  seen.surface_deg = plant_->Dynamics().Body().Readings().commands.surfaces_deg;
  seen.surface_command_deg = commands_.surfaces_deg;
  seen.gear_compression_m = GearCompressionsM();
  for (std::size_t i = 0; i < kGearCount; ++i) {
    seen.gear_on_ground[i] = seen.gear_compression_m[i] > 0.0;
    seen.gear_load[i] = seen.gear_compression_m[i] / stand_.gear_rest_m[i];
  }
  seen.control = {.report = law.Report().value_or(control::ControlReport{}),
                  .preset = law.PresetName(),
                  .gains = law.Tuning().gains,
                  .manual_tilt_deg = law.request.manual_tilt_deg,
                  .transition = law.Transition().Snapshot()};
  ObserveRaw(seen);
  return observation;
}

}  // namespace aerodt::engine::dynamics::vdt
