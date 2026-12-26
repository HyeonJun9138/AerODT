#pragma once

// A KP-2 state as a flight in Python hands it over, a dictionary, back in its type: what a record keeps and what the parts of
// a flight read. What a dictionary does not have is no value (NaN), so a test may give a state of three numbers.

#include <array>
#include <cstddef>
#include <limits>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/engine/runtime/flown_kp2.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

class StateReader {
 public:
  using Key = communication::python::Key;

  explicit StateReader(py::handle record) : record_(record ? py::reinterpret_borrow<py::object>(record) : py::object()) {}

  [[nodiscard]] StateReader In(const Key& key) const {
    return StateReader(Has() ? communication::python::FieldIf(record_, key) : py::object());
  }
  [[nodiscard]] StateReader At(std::size_t index) const {
    if (!Has() || index >= py::len(record_)) return StateReader(py::object());
    return StateReader(py::object(record_[py::int_(index)]));
  }
  [[nodiscard]] bool Has() const { return record_ && !record_.is_none(); }
  [[nodiscard]] bool IsTrue() const { return Has() && communication::python::Truthy(record_); }
  [[nodiscard]] double Number() const {
    return Has() ? communication::python::Real(record_) : std::numeric_limits<double>::quiet_NaN();
  }

  void Read(const Key& key, double& value) const { value = In(key).Number(); }
  template <std::size_t kParts>
  void Read(const Key& key, std::array<double, kParts>& values) const {
    const StateReader parts = In(key);
    for (std::size_t i = 0; i < kParts; ++i) values[i] = parts.At(i).Number();
  }
  void Read(const Key& key, models::NacelleValues& values) const {
    const StateReader pair = In(key);
    values = {pair.At(0).Number(), pair.At(1).Number()};
  }

 private:
  py::object record_;
};

[[nodiscard]] inline engine::runtime::Kp2Observation::Drive DriveFrom(const StateReader& record) {
  using communication::python::Key;
  static const Key kDuty("duty"), kThrust("thrust_n"), kTargetThrust("target_thrust_n"), kRpm("rpm"), kTargetRpm("target_rpm");
  static const Key kCurrent("current_a"), kBlade("blade_deg"), kInflow("axial_inflow_mps"), kHub("hub_agl_m");
  static const Key kGround("ground_force_n"), kLimited("limited");
  engine::runtime::Kp2Observation::Drive drive;
  record.Read(kDuty, drive.electric.duty);
  record.Read(kTargetThrust, drive.electric.target_thrust_n);
  record.Read(kTargetRpm, drive.electric.target_rpm);
  record.Read(kCurrent, drive.electric.current_a);
  drive.electric.limited = record.In(kLimited).IsTrue();
  record.Read(kThrust, drive.thrust_n);
  record.Read(kRpm, drive.rpm);
  record.Read(kBlade, drive.blade_deg);
  record.Read(kInflow, drive.axial_inflow_mps);
  record.Read(kHub, drive.hub_agl_m);
  record.Read(kGround, drive.ground_force_n);
  return drive;
}

[[nodiscard]] inline engine::simulation::PackTelemetry PackFrom(const StateReader& record) {
  using communication::python::Key;
  static const Key kCharge("soc_pct"), kVoltage("voltage_v"), kCurrent("current_a"), kCell("cell_v"), kOpen("cell_ocv_v");
  static const Key kCutoff("cutoff_v"), kPower("power_w"), kTemperature("cell_temperature_c");
  engine::simulation::PackTelemetry pack;
  record.Read(kCharge, pack.soc_pct);
  record.Read(kVoltage, pack.voltage_v);
  record.Read(kCurrent, pack.current_a);
  record.Read(kCell, pack.cell_v);
  record.Read(kOpen, pack.cell_ocv_v);
  record.Read(kCutoff, pack.cutoff_v);
  record.Read(kPower, pack.power_w);
  record.Read(kTemperature, pack.cell_temperature_c);
  return pack;
}

[[nodiscard]] inline engine::control::ControlReport ControlFrom(const StateReader& record) {
  using communication::python::Key;
  static const Key kRoll("roll_ref_deg"), kSideslip("sideslip_ref_deg"), kPitch("pitch_ref_deg"), kHeading("heading_ref_deg");
  static const Key kClimb("climb_ref_mps"), kSpeed("speed_ref_mps"), kTilt("tilt_ref_deg"), kResidual("residual");
  static const Key kTorque("torque_ref_nm"), kForce("force_ref_n"), kRotors("rotor_fraction");
  engine::control::ControlReport report;
  record.Read(kRoll, report.roll_deg);
  record.Read(kPitch, report.pitch_deg);
  record.Read(kHeading, report.heading_deg);
  record.Read(kClimb, report.climb_mps);
  record.Read(kSpeed, report.speed_mps);
  record.Read(kTilt, report.tilt.tilt_deg);
  record.Read(kResidual, report.residual);
  if (const StateReader sideslip = record.In(kSideslip); sideslip.Has()) report.sideslip_deg = sideslip.Number();
  if (record.In(kTorque).Has()) {
    std::array<double, 3> torque{}, force{};
    record.Read(kTorque, torque);
    record.Read(kForce, force);
    auto& allocation = report.allocation.emplace();
    allocation.torque_nm = {torque[0], torque[1], torque[2]};
    allocation.force_n = {force[0], force[1], force[2]};
    record.Read(kRotors, allocation.rotor_fraction);
  }
  return report;
}

[[nodiscard]] inline engine::runtime::Kp2Observation ObservationFrom(const py::handle& state) {
  using communication::python::Key;
  static const Key kTime("time_s"), kAltitude("altitude_m"), kNorth("north_m"), kEast("east_m"), kNorthward("north_mps");
  static const Key kEastward("east_mps"), kClimb("climb_mps"), kHeading("heading_deg"), kRoll("roll_deg"), kPitch("pitch_deg");
  static const Key kAirspeed("airspeed_mps"), kTilt("front_tilt_deg"), kGrounded("grounded");
  static const Key kSensors("sensors"), kImu("imu"), kSpecificForce("specific_force_mps2"), kVdt("vdt");
  static const Key kAero("aero"), kAlpha("alpha_deg"), kBeta("beta_deg"), kPressure("qbar_pa"), kLift("lift_n"), kDrag("drag_n");
  static const Key kWind("wind"), kNed("ned_mps"), kWindSpeed("speed_mps"), kWindFrom("from_deg"), kRates("rates_deg_s");
  static const Key kTilts("tilt_from_vertical_deg"), kTiltTargets("tilt_target_from_vertical_deg"), kTiltRates("tilt_rate_deg_s");
  static const Key kSurfaces("surface_deg"), kSurfaceTargets("surface_cmd_deg"), kDrives("drives"), kPack("battery");
  static const Key kDischargeLimit("discharge_limit_w"), kControl("control");

  const StateReader record(state);
  engine::runtime::Kp2Observation seen;
  record.Read(kTime, seen.time_s);
  record.Read(kAltitude, seen.altitude_m);
  record.Read(kNorth, seen.north_m);
  record.Read(kEast, seen.east_m);
  record.Read(kNorthward, seen.north_mps);
  record.Read(kEastward, seen.east_mps);
  record.Read(kClimb, seen.climb_mps);
  record.Read(kHeading, seen.heading_deg);
  record.Read(kRoll, seen.roll_deg);
  record.Read(kPitch, seen.pitch_deg);
  record.Read(kTilt, seen.front_tilt_deg);
  seen.grounded = record.In(kGrounded).IsTrue();
  record.In(kSensors).In(kImu).Read(kSpecificForce, seen.imu.specific_force_mps2);

  const StateReader vdt = record.In(kVdt), aero = vdt.In(kAero), wind = vdt.In(kWind), pack = vdt.In(kPack);
  record.Read(kAirspeed, seen.aero.airspeed_mps);
  aero.Read(kAlpha, seen.aero.alpha_deg);
  aero.Read(kBeta, seen.aero.beta_deg);
  aero.Read(kPressure, seen.aero.dynamic_pressure_pa);
  aero.Read(kLift, seen.aero.lift_n);
  aero.Read(kDrag, seen.aero.drag_n);
  wind.Read(kNed, seen.wind.ned_mps);
  wind.Read(kWindSpeed, seen.wind.speed_mps);
  wind.Read(kWindFrom, seen.wind.from_deg);
  vdt.Read(kRates, seen.rates_deg_s);
  vdt.Read(kTilts, seen.tilt_from_vertical_deg);
  vdt.Read(kTiltTargets, seen.tilt_target_from_vertical_deg);
  vdt.Read(kTiltRates, seen.tilt_rate_deg_s);
  vdt.Read(kSurfaces, seen.surface_deg);
  vdt.Read(kSurfaceTargets, seen.surface_command_deg);
  const StateReader drives = vdt.In(kDrives);
  for (std::size_t rotor = 0; rotor < seen.drives.size(); ++rotor) seen.drives[rotor] = DriveFrom(drives.At(rotor));
  seen.battery = PackFrom(pack);
  if (const StateReader limit = pack.In(kDischargeLimit); limit.Has()) seen.discharge_limit_w = limit.Number();
  seen.control.report = ControlFrom(vdt.In(kControl));
  return seen;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
