#include "aerodt/engine/dynamics/multirotor/multirotor_runtime.hpp"

// What the instruments of a multirotor show, and the names the screens and the recorder read it under. Their order counts.

#include <algorithm>
#include <array>
#include <cmath>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::multirotor {

using foundation::math::Matrix3;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::Power;
using foundation::records::Json;
using foundation::records::RecordWriter;

namespace {

constexpr double kFieldNorthUt = 30.6, kFieldDownUt = 39.4;  // Seoul (WMM 2025), as the magnetometer of the KP-2 has it
constexpr double kRangefinderReachM = 40.0;
constexpr double kLeastRangeCosine = 0.2;  // leaning further, the beam misses the ground below

[[nodiscard]] Json Flags(const std::vector<bool>& flags) {
  Json::List listed;
  for (const bool flag : flags) listed.push_back(flag);
  return listed;
}

[[nodiscard]] Json RotorIds(const Airframe& airframe) {
  return Json::List(airframe.rotor_ids.begin(), airframe.rotor_ids.end());
}

void WriteSensors(RecordWriter& sensors, const MultirotorObservation& seen) {
  const MultirotorObservation::Sensors& read = seen.sensors;
  const auto open = [&](const char* name) {
    auto sensor = sensors.Open(name);
    sensor->Set("sequence", read.sequence);
    sensor->Set("time_s", seen.time_s);
    return sensor;
  };
  {
    const auto imu = open("imu");
    imu->SetList("orientation_wxyz", std::array{read.attitude.w, read.attitude.x, read.attitude.y, read.attitude.z});
    imu->SetList("angular_velocity_radps", std::array{seen.rates_radps.x, seen.rates_radps.y, seen.rates_radps.z});
    imu->SetList("specific_force_mps2", read.specific_force_mps2);
  }
  {
    const auto gps = open("gps");
    const auto& [north, east, down] = seen.velocity_ned_mps;
    gps->Set("latitude_deg", read.latitude_deg);
    gps->Set("longitude_deg", read.longitude_deg);
    gps->Set("altitude_m", read.msl_m);
    gps->SetList("velocity_ned_mps", std::array{north, east, down});
    gps->Set("has_3d_fix", true);
  }
  {
    const auto barometer = open("barometer");
    barometer->Set("pressure_pa", read.pressure_pa);
    barometer->Set("altitude_m", read.msl_m);
  }
  {
    const auto magnetometer = open("magnetometer");
    magnetometer->Set("heading_deg", read.magnetic_heading_deg);
    magnetometer->SetList("field_body_ut", read.field_body_ut);
  }
  const auto rangefinder = open("rangefinder");
  rangefinder->SetOrNull("distance_m", read.range_m);
  rangefinder->Set("valid", read.range_m.has_value());
}

void WriteRotors(RecordWriter& record, const MultirotorObservation::Rotors& rotors, const Airframe& airframe) {
  record.SetList("rpm", rotors.telemetry.rotor_rpm);
  record.SetList("target_rpm", rotors.telemetry.target_rpm);
  record.SetList("thrust_n", rotors.thrust_n);
  record.SetList("motor_torque_nm", rotors.motor_torque_nm);
  record.SetList("bus_power_w", rotors.telemetry.motor_bus_power_w);
  record.SetList("axial_inflow_mps", rotors.axial_inflow_mps);
  record.Set("failed", Flags(rotors.failed));
  record.Set("spin", TurningDirections(airframe));
}

void WriteBattery(RecordWriter& record, const MultirotorObservation::Pack& pack) {
  record.Set("soc_pct", 100.0 * pack.state.soc);
  record.Set("voltage_v", pack.state.voltage_v);
  record.Set("ocv_v", pack.open_circuit_v);
  record.Set("current_a", pack.state.current_a);
  record.Set("power_w", pack.state.power_w);
  record.Set("energy_wh", pack.state.energy_wh);
  record.Set("cell_v", pack.cell_v);
  record.Set("enabled", pack.enabled);
}

void WriteWind(RecordWriter& record, const MultirotorObservation::Wind& wind) {
  const auto [north, east, down] = wind.ned_mps;
  record.SetList("ned_mps", wind.ned_mps);
  record.Set("speed_mps", Hypot(north, east));
  record.Set("from_deg", north != 0 || east != 0 ? FloorModulo(Degrees(std::atan2(-east, -north)), 360.0) : 0.0);
  record.SetList("base_ned_mps", wind.base_ned_mps);
  record.Set("kind", wind.profile);
}

}  // namespace

Json TurningDirections(const Airframe& airframe) {
  Json::List names;
  for (const double way : airframe.layout.spin) names.push_back(way > 0 ? "ccw" : "cw");
  return names;
}

void MultirotorObservation::WriteTo(RecordWriter& record) const {
  record.Set("time_s", time_s);
  record.Set("north_m", north_m);
  record.Set("east_m", east_m);
  record.Set("altitude_m", altitude_m);
  record.Set("north_mps", velocity_ned_mps.x);
  record.Set("east_mps", velocity_ned_mps.y);
  record.Set("climb_mps", -velocity_ned_mps.z);
  record.Set("heading_deg", attitude_deg.z);
  record.Set("pitch_deg", attitude_deg.y);
  record.Set("roll_deg", attitude_deg.x);
  record.Set("grounded", grounded);
  record.SetList("rotors_rpm", rotors.telemetry.rotor_rpm);
  record.Set("flight_regime", "hover");
  record.Set("wing_lift_n", 0.0);
  record.Set("airspeed_mps", airspeed_mps);
  record.Set("battery_pct", 100.0 * battery.state.soc);
  WriteSensors(*record.Open("sensors"), *this);

  const auto own = record.Open("multirotor");
  own->Set("model", airframe->id);
  own->Set("engine", kMultirotorEngineId);
  own->Set("mass_kg", airframe->mass_kg);
  own->Set("rotor_ids", RotorIds(*airframe));
  WriteRotors(*own->Open("rotors"), rotors, *airframe);
  own->Set("thrust_total_n", rotors.telemetry.thrust_total_n);
  own->Set("weight_n", airframe->Weight());
  own->Set("power_w", battery.state.power_w);
  own->Set("energy_wh", battery.state.energy_wh);
  WriteBattery(*own->Open("battery"), battery);
  WriteWind(*own->Open("wind"), wind);
  own->SetList("rates_deg_s", std::array{Degrees(rates_radps.x), Degrees(rates_radps.y), Degrees(rates_radps.z)});
  const auto control = own->Open("control");
  if (diagnostics) diagnostics->WriteTo(*control);
  gains.WriteTo(*control->Open("gains"));
}

contracts::VelocityState MultirotorRuntime::StateOf(ObservationPointer observation) {
  const MultirotorObservation& seen = *observation;
  contracts::VelocityState state;
  state.time_s = seen.time_s;
  state.grounded = seen.grounded;
  state.north_m = seen.north_m;
  state.east_m = seen.east_m;
  state.altitude_m = seen.altitude_m;
  state.heading_deg = seen.attitude_deg.z;
  state.north_mps = seen.velocity_ned_mps.x;
  state.east_mps = seen.velocity_ned_mps.y;
  state.climb_mps = -seen.velocity_ned_mps.z;
  state.rotors_turning = std::ranges::any_of(seen.rotors.telemetry.rotor_rpm, [](double rpm) { return rpm != 0.0; });
  state.battery_pct = 100.0 * seen.battery.state.soc;
  state.report = std::move(observation);
  return state;
}

std::array<double, 3> MultirotorRuntime::SpecificForce(const Matrix3& body_to_ned) {
  const auto& [north, east, down] = plant_->Loads().acceleration_ned_mps2;
  std::array<double, 3> force{};
  for (int axis = 0; axis < 3; ++axis) {
    force[static_cast<std::size_t>(axis)] =
        body_to_ned(0, axis) * north + body_to_ned(1, axis) * east + body_to_ned(2, axis) * (down - kGravityMps2);
  }
  return force;
}

MultirotorRuntime::ObservationPointer MultirotorRuntime::Report() {
  auto seen = std::make_shared<MultirotorObservation>();
  const MultirotorState& now = plant_->Motion();
  const MultirotorLoads& loads = plant_->Loads();
  const Matrix3 body_to_ned = BodyToNed(now.attitude);
  const double height = -now.position_ned_m.z;
  seen->airframe = airframe_;
  seen->time_s = plant_->Time();
  seen->north_m = now.position_ned_m.x;
  seen->east_m = now.position_ned_m.y;
  seen->grounded = landed_ || Grounded();
  seen->altitude_m = seen->grounded ? 0.0 : MaxOf(0.0, height - datum_m_);
  seen->velocity_ned_mps = now.velocity_ned_mps;
  const Vector3 attitude = plant_->Attitude();
  seen->attitude_deg = {Degrees(attitude.x), Degrees(attitude.y), FloorModulo(Degrees(attitude.z), 360.0)};
  seen->rates_radps = now.rates_radps;
  plant_->ReadFlow(flow_);
  seen->airspeed_mps = flow_.air_body_mps.Norm();

  MultirotorObservation::Sensors& sensors = seen->sensors;
  sensors.sequence = tick_;
  sensors.attitude = now.attitude;
  sensors.specific_force_mps2 = SpecificForce(body_to_ned);
  for (int axis = 0; axis < 3; ++axis) {
    sensors.field_body_ut[static_cast<std::size_t>(axis)] =
        body_to_ned(0, axis) * kFieldNorthUt + body_to_ned(2, axis) * kFieldDownUt;
  }
  sensors.magnetic_heading_deg =
      FloorModulo(Degrees(std::atan2(-sensors.field_body_ut[1], sensors.field_body_ut[0])), 360.0);
  sensors.latitude_deg = home_.latitude_deg + seen->north_m / degree_.latitude_m;
  sensors.longitude_deg = home_.longitude_deg + seen->east_m / degree_.longitude_m;
  sensors.msl_m = home_.altitude_m + height;
  sensors.pressure_pa = 101325.0 * Power(1.0 - sensors.msl_m / 44330.77, 1.0 / 0.190263);  // the standard atmosphere
  if (const double cosine = body_to_ned(2, 2); cosine > kLeastRangeCosine && height / cosine <= kRangefinderReachM) {
    sensors.range_m = height / cosine;
  }

  seen->rotors = {.telemetry = plant_->Telemetry(),
                  .thrust_n = loads.thrust_n,
                  .motor_torque_nm = loads.motor_torque_nm,
                  .axial_inflow_mps = loads.flow.axial_mps,
                  .failed = plant_->FailedRotors()};
  const Battery& pack = plant_->Pack();
  seen->battery = {.state = pack.State(),
                   .open_circuit_v = pack.OpenCircuitVoltage(),
                   .cell_v = pack.CellVoltage(),
                   .enabled = pack.Enabled()};
  const Vector3& wind = plant_->Wind();
  seen->wind = {.ned_mps = {wind.x, wind.y, wind.z}, .base_ned_mps = base_wind_mps_, .profile = wind_profile_};
  seen->diagnostics = controller_->Diagnostics();
  seen->gains = controller_->gains;
  return seen;
}

}  // namespace aerodt::engine::dynamics::multirotor
