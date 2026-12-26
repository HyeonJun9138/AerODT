#include "aerodt/engine/runtime/flown_kp2.hpp"

// The observation under the names the screens, the recorder and the flights in Python read. The order counts: the columns of a
// recorded flight follow it.

namespace aerodt::engine::runtime {

using foundation::records::Json;
using foundation::records::RecordWriter;

namespace {

[[nodiscard]] std::array<double, 3> PartsOf(const Vector3& vector) { return {vector.x, vector.y, vector.z}; }
[[nodiscard]] std::array<double, 2> PartsOf(const models::NacelleValues& values) { return {values.left, values.right}; }

void WriteSensors(RecordWriter& sensors, const Kp2Observation& seen) {
  {
    const auto imu = sensors.Open("imu");
    imu->SetList("specific_force_mps2", seen.imu.specific_force_mps2);
    imu->SetList("angular_velocity_radps", seen.imu.angular_velocity_radps);
  }
  {
    const auto gps = sensors.Open("gps");
    gps->Set("latitude_deg", seen.gps.latitude_deg);
    gps->Set("geocentric_latitude_deg", seen.gps.geocentric_latitude_deg);
    gps->Set("longitude_deg", seen.gps.longitude_deg);
    gps->Set("altitude_m", seen.gps.altitude_m);
    gps->Set("has_3d_fix", true);
    gps->SetList("velocity_ned_mps", seen.gps.velocity_ned_mps);
  }
  {
    const auto barometer = sensors.Open("barometer");
    barometer->Set("pressure_pa", seen.barometer.pressure_pa);
    barometer->Set("altitude_m", seen.barometer.altitude_m);
    barometer->Set("temperature_c", seen.barometer.temperature_c);
  }
  const auto magnetometer = sensors.Open("magnetometer");
  magnetometer->SetList("field_body_ut", seen.magnetometer.field_body_ut);
  magnetometer->Set("heading_deg", seen.magnetometer.heading_deg);
}

void WriteAir(RecordWriter& vdt, const Kp2Observation& seen) {
  {
    const auto aero = vdt.Open("aero");
    aero->Set("alpha_deg", seen.aero.alpha_deg);
    aero->Set("beta_deg", seen.aero.beta_deg);
    aero->Set("qbar_pa", seen.aero.dynamic_pressure_pa);
    aero->Set("rho_kg_m3", seen.aero.air_density_kgpm3);
    aero->Set("tas_mps", seen.aero.airspeed_mps);
    aero->Set("lift_n", seen.aero.lift_n);
    aero->Set("drag_n", seen.aero.drag_n);
    aero->SetTuple("force_body_n", PartsOf(seen.aero.force_body_n));
    aero->SetTuple("moment_body_nm", PartsOf(seen.aero.moment_body_nm));
  }
  const auto wind = vdt.Open("wind");
  wind->Set("profile", seen.wind.profile);
  wind->SetTuple("ned_mps", seen.wind.ned_mps);
  wind->Set("speed_mps", seen.wind.speed_mps);
  wind->Set("from_deg", seen.wind.from_deg);
  wind->Set("up_mps", -seen.wind.ned_mps[2]);
}

void WriteDrive(RecordWriter& record, const Kp2Observation::Drive& drive, Kp2Powertrain powertrain) {
  if (powertrain == Kp2Powertrain::kKfds) {
    simulation::WriteOriginalDrive(record, drive.electric);
  } else {
    drive.electric.WriteTo(record);
  }
  record.Set("rpm", drive.rpm);
  record.Set("motor_rpm", drive.motor_rpm);
  record.Set("thrust_n", drive.thrust_n);
  if (powertrain == Kp2Powertrain::kVdt) {  // which has its own order
    record.Set("ground_force_n", drive.ground_force_n);
    record.Set("ground_gain", drive.ground_gain);
    record.Set("radius_m", drive.radius_m);
  }
  record.Set("advance_ratio", drive.advance_ratio);
  record.Set("axial_inflow_mps", drive.axial_inflow_mps);
  record.Set("blade_deg", drive.blade_deg);
  record.Set("tip_mach", drive.tip_mach);
  record.Set("ct", drive.thrust_coefficient);
  record.Set("induced_mps", drive.induced_mps);
  record.Set("prop_torque_nm", drive.propeller_torque_nm);
  record.Set("prop_load_w", drive.propeller_load_w);
  record.Set("hub_agl_m", drive.hub_agl_m);
  if (powertrain != Kp2Powertrain::kVdt) {
    record.Set("radius_m", drive.radius_m);
    record.Set("ground_gain", drive.ground_gain);
    record.Set("ground_force_n", drive.ground_force_n);
  }
  record.SetTuple("hub_body_m", PartsOf(drive.hub_body_m));
}

void WriteControl(RecordWriter& record, const Kp2Observation::Control& control) {
  control.report.WriteTo(record);
  record.Set("preset", control.preset ? Json(*control.preset) : nullptr);
  record.Set("gains", control.gains.ToRecord());
  record.SetOrNull("manual_tilt_deg", control.manual_tilt_deg);
  record.Set("transition", Json::Object());
  control.transition.WriteTo(*record.Open("transition"));
}

}  // namespace

void Kp2Observation::WriteTo(RecordWriter& record) const {
  record.Set("time_s", time_s);
  record.Set("altitude_m", altitude_m);
  record.Set("north_m", north_m);
  record.Set("east_m", east_m);
  record.Set("north_mps", north_mps);
  record.Set("east_mps", east_mps);
  record.Set("climb_mps", climb_mps);
  record.Set("heading_deg", heading_deg);
  record.Set("roll_deg", roll_deg);
  record.Set("pitch_deg", pitch_deg);
  record.Set("grounded", grounded);
  record.Set("front_tilt_deg", front_tilt_deg);
  record.Set("flight_regime", NameOf(regime));
  record.Set("airspeed_mps", aero.airspeed_mps);
  record.Set("wing_lift_n", aero.lift_n);
  record.SetList("rotors_rpm", std::array{drives[2].rpm, drives[0].rpm, drives[1].rpm, drives[3].rpm});
  record.Set("battery_pct", battery_pct);
  record.Set("sensors", Json::Object());
  WriteSensors(*record.Open("sensors"), *this);

  record.Set("vdt", Json::Object());
  const auto vdt = record.Open("vdt");
  vdt->Set("model", model);
  if (powertrain == Kp2Powertrain::kVdt) vdt->Set("aircraft", database);
  vdt->Set("powertrain", NameOf(powertrain));
  WriteAir(*vdt, *this);
  vdt->Set("drives", Json::Array());
  for (const Drive& drive : drives) WriteDrive(*vdt->Append("drives"), drive, powertrain);
  {
    const auto pack = vdt->Open("battery");
    std::visit([&](const auto& telemetry) { telemetry.WriteTo(*pack); }, battery);
    if (discharge_limit_w) pack->Set("discharge_limit_w", *discharge_limit_w);
  }
  vdt->SetList("rates_deg_s", rates_deg_s);
  vdt->SetList("tilt_from_vertical_deg", PartsOf(tilt_from_vertical_deg));
  vdt->SetList("tilt_target_from_vertical_deg", PartsOf(tilt_target_from_vertical_deg));
  vdt->SetList("tilt_rate_deg_s", PartsOf(tilt_rate_deg_s));
  vdt->SetList("surface_limit_deg", surface_limit_deg);
  vdt->SetList("surface_deg", surface_deg);
  vdt->SetList("surface_cmd_deg", surface_command_deg);
  vdt->Set("gear_wow", Json::List(gear_on_ground.begin(), gear_on_ground.end()));
  vdt->SetList("gear_compression_m", gear_compression_m);
  vdt->SetList("gear_load", gear_load);
  WriteControl(*vdt->Open("control"), control);
  vdt->Set("reference_shift_chords", reference_shift_chords);
  vdt->Set("raw", Json::Object());
  const auto shown = vdt->Open("raw");
  for (const auto& [name, value] : raw) shown->SetOrNull(name, value);
}

}  // namespace aerodt::engine::runtime
