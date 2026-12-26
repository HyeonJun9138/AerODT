#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/runtime/runtime_vdt_kp2.hpp"
#include "aerodt/engine/simulation/rotor_ground.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "runtime_vdt_kp2_channels.hpp"

namespace aerodt::engine::runtime {

using control::kRotorCount;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Radians;

namespace {

constexpr std::array kEngineReadings{"engine-rpm",       "advance-ratio",      "blade-angle",
                                     "helical-tip-Mach", "thrust-coefficient", "prop-induced-velocity_fps",
                                     "propeller-power-ftlbps"};
constexpr std::array kAircraftReadings{
    "sensor/imu/accelX_fps2",      "sensor/imu/accelY_fps2",      "sensor/imu/accelZ_fps2",    "sensor/imu/gyroX_rps",
    "sensor/imu/gyroY_rps",        "sensor/imu/gyroZ_rps",        "sensor/gps/lat_rad",        "sensor/gps/alt_m",
    "sensor/gps/long_rad",         "sensor/gps/vNorth_mps",       "sensor/gps/vEast_mps",      "sensor/gps/vDown_mps",
    "sensor/baro/press_static_psf", "sensor/baro/press_alt",      "sensor/baro/temp_C",        "aero/alpha-deg",
    "aero/beta-deg",               "velocities/vtrue-fps",        "aero/force/LIFT",           "aero/force/DRAG",
    "sensor/imu/magX_nT",          "sensor/imu/magY_nT",          "sensor/imu/magZ_nT"};
constexpr std::size_t kObservedCount =
    kRotorCount * kEngineReadings.size() + kAircraftReadings.size() + models::kControlSurfaceCount + 2 * kGearCount;

}  // namespace

std::vector<std::string> Kp2Runtime::ObservedNames() {
  std::vector<std::string> names;
  for (std::size_t rotor = 0; rotor < kRotorCount; ++rotor) {
    for (const char* name : kEngineReadings) names.push_back(EnginePath(rotor) + name);
  }
  names.insert(names.end(), kAircraftReadings.begin(), kAircraftReadings.end());
  for (const char* surface : kSurfaceNames) names.push_back(std::string("fcs/") + surface + "-cmd-norm");
  for (const char* name : {"WOW", "compression-ft"}) {
    for (std::size_t i = 0; i < kGearCount; ++i) names.push_back("gear/unit[" + std::to_string(i) + "]/" + name);
  }
  return names;
}

std::shared_ptr<Kp2Observation> Kp2Runtime::LookNative() {
  RequireOpen();
  const auto held = Hold();
  const Kp2Measurement s = Feedback();
  const control::Kp2Controller& controller = Controller();
  const models::Kp2AircraftModel& aircraft = *Setup().aircraft;
  std::array<double, kObservedCount> values;
  channels_.observed->Read(values);
  Taken next(values);

  auto observation = std::make_shared<Kp2Observation>();
  Kp2Observation& seen = *observation;
  const double roll = Degrees(s.attitude_rad.x), pitch = Degrees(s.attitude_rad.y), yaw = Degrees(s.attitude_rad.z);
  if (!std::ranges::all_of(std::array{s.north_m, s.east_m, s.height_m, roll, pitch, yaw},
                           [](double value) { return std::isfinite(value); })) {
    throw std::runtime_error("KP2 상태가 유한 범위를 벗어났습니다.");
  }

  const std::array tilts{Radians(s.front_tilts_deg.right), 0.0, Radians(s.front_tilts_deg.left), 0.0};
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    Kp2Observation::Drive& drive = seen.drives[i];
    const Vector3& arm = aircraft.rotor_arms_m[i];
    drive.electric = power_.drives[i]->Telemetry();
    drive.rpm = s.rotor_rpm[i];
    drive.motor_rpm = next.Number();
    drive.thrust_n = s.rotor_thrust_n[i];
    drive.advance_ratio = next.Number();
    drive.axial_inflow_mps =
        simulation::RotorAxialSpeed(s.body_air_mps, s.rates_radps, arm, std::sin(tilts[i]), std::cos(tilts[i]));
    drive.blade_deg = next.Number();
    drive.tip_mach = next.Number();
    drive.thrust_coefficient = next.Number();
    drive.induced_mps = next.Number() * kFoot;
    drive.propeller_torque_nm = s.rotor_drag_nm[i];
    drive.propeller_load_w = next.Number() * simulation::kWattsPerFootPoundPerSecond;
    drive.hub_agl_m = simulation::DiskHeight(s.height_m + stand_.datum_m, s.attitude_rad.x, s.attitude_rad.y, arm);
    drive.radius_m = 0.5 * aircraft.rotor_diameter_m;
    drive.ground_gain = ground_gain_[i];
    drive.ground_force_n = ground_force_n_[i];
    drive.hub_body_m = arm;
  }

  seen.time_s = TimeS();
  seen.altitude_m = foundation::numeric::MaxOf(0.0, s.height_m);
  seen.north_m = s.north_m;
  seen.east_m = s.east_m;
  seen.north_mps = s.north_mps;
  seen.east_mps = s.east_mps;
  seen.climb_mps = s.climb_mps;
  seen.heading_deg = FloorModulo(yaw, 360.0);
  seen.roll_deg = roll;
  seen.pitch_deg = pitch;
  seen.grounded = s.grounded;
  seen.front_tilt_deg = 90.0 - s.tilt_deg;
  seen.regime = RegimeOf(controller.request.cruise, seen.front_tilt_deg);
  seen.battery_pct = BatteryCharge() * 100;

  seen.imu.specific_force_mps2 = next.List<3>(kFoot);
  seen.imu.angular_velocity_radps = next.List<3>();
  const double geocentric = next.Number();
  seen.gps.altitude_m = next.Number();
  seen.gps.latitude_deg = GeodeticLatitudeDeg(geocentric, seen.gps.altitude_m);
  seen.gps.geocentric_latitude_deg = Degrees(geocentric);
  seen.gps.longitude_deg = Degrees(next.Number());
  seen.gps.velocity_ned_mps = next.List<3>();
  seen.barometer.pressure_pa = next.Number() * kPoundPerSquareFoot;
  seen.barometer.altitude_m = next.Number() * kFoot;
  seen.barometer.temperature_c = next.Number();
  seen.aero.alpha_deg = next.Number();
  seen.aero.beta_deg = next.Number();
  seen.aero.airspeed_mps = next.Number() * kFoot;
  seen.aero.lift_n = next.Number() * kPoundForce;
  seen.aero.drag_n = next.Number() * kPoundForce;
  seen.aero.dynamic_pressure_pa = s.dynamic_pressure_pa;
  seen.aero.air_density_kgpm3 = s.air_density_kgpm3;
  seen.aero.force_body_n = s.aero_force_n;
  seen.aero.moment_body_nm = s.aero_moment_nm;
  const auto [mag_x, mag_y, mag_z] = next.List<3>();
  seen.magnetometer.field_body_ut = {mag_x * 0.001, mag_y * 0.001, mag_z * 0.001};
  seen.magnetometer.heading_deg = FloorModulo(Degrees(std::atan2(-mag_y, mag_x)), 360.0);

  seen.model = Setup().identifier;
  seen.powertrain = Setup().powertrain;
  const auto& [north, east, down] = s.wind_mps;
  seen.wind = {.profile = WindSetting().profile,
               .ned_mps = {north, east, down},
               .speed_mps = foundation::numeric::Hypot(north, east),
               .from_deg = north != 0.0 || east != 0.0 ? FloorModulo(Degrees(std::atan2(-east, -north)), 360.0) : 0.0};
  std::visit([&](const auto& battery) { seen.battery = battery->Telemetry(); }, power_.battery);
  if (cell_reserve_v_) {
    seen.discharge_limit_w = std::get<std::shared_ptr<simulation::Battery>>(power_.battery)->DischargeLimitW(*cell_reserve_v_);
  }
  seen.rates_deg_s = {Degrees(s.rates_radps.x), Degrees(s.rates_radps.y), Degrees(s.rates_radps.z)};
  const control::NacellePair& nacelles = controller.Nacelles();
  seen.tilt_from_vertical_deg = s.front_tilts_deg;
  seen.tilt_target_from_vertical_deg = nacelles.TargetDeg();
  seen.tilt_rate_deg_s = nacelles.RatesDegS()[static_cast<std::size_t>(FloorModulo(Tick() - 1, std::int64_t{ControlTicks()}))];
  seen.surface_limit_deg = aircraft.surface_limits_deg;
  for (std::size_t i = 0; i < models::kControlSurfaceCount; ++i) {
    seen.surface_deg[i] = s.surfaces[i] * aircraft.surface_limits_deg[i];
    seen.surface_command_deg[i] = next.Number() * aircraft.surface_limits_deg[i];
  }
  for (bool& pressed : seen.gear_on_ground) pressed = next.Number() != 0.0;
  seen.gear_compression_m = next.List<kGearCount>(kFoot);
  for (std::size_t i = 0; i < kGearCount; ++i) {
    const double rest = stand_.gear_rest_m[i];
    seen.gear_load[i] = rest > 1e-5 ? seen.gear_compression_m[i] / rest : 0.0;
  }
  seen.control = {.report = controller.Report().value_or(control::ControlReport{}),
                  .preset = controller.PresetName(),
                  .gains = controller.Tuning().gains,
                  .manual_tilt_deg = controller.request.manual_tilt_deg,
                  .transition = controller.Transition().Snapshot()};
  seen.reference_shift_chords = Setup().reference_shift_chords;
  for (const std::string& key : raw_keys) {
    const double value = plant_->Read(key);
    seen.raw.emplace_back(key, std::isfinite(value) ? std::optional(value) : std::nullopt);
  }
  return observation;
}

}  // namespace aerodt::engine::runtime
