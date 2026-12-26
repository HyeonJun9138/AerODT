#pragma once

// The dict of a leg as a rotation_estimate.hpp option, and an estimate back in a copy of that dict: whatever else the caller
// keeps in it comes along.

#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/models/rotation_estimate.hpp"
#include "day_values.hpp"

namespace aerodt::models::bindings {

// What a leg need not say.
[[nodiscard]] inline RotationOption ExtrasFrom(py::handle leg) {
  namespace python = communication::python;
  static const python::Key kFromFato("from_fato"), kToFato("to_fato"), kTurnaround("turnaround_s"), kSurveyed("surveyed"),
      kDistance("route_distance_m"), kMeter("meter_id");
  static const python::NumberField<RotationOption> kDefaulted[] = {
      {python::Key("cruise_s"), &RotationOption::cruise_s},
      {python::Key("taxi_out_mps"), &RotationOption::taxi_out_mps},
      {python::Key("taxi_in_mps"), &RotationOption::taxi_in_mps},
      {python::Key("crossing_gap_s"), &RotationOption::crossing_gap_s},
      {python::Key("terminal_gap_s"), &RotationOption::terminal_gap_s},
      {python::Key("cruise_gap_s"), &RotationOption::cruise_gap_s},
      {python::Key("meter_gap_s"), &RotationOption::meter_gap_s}};
  RotationOption option;
  for (const auto& [name, member] : kDefaulted) {
    if (const py::object value = python::FieldIf(leg, name)) option.*member = python::Real(value);
  }
  option.from_fato = TextOrEmpty(python::FieldIf(leg, kFromFato));
  option.to_fato = TextOrEmpty(python::FieldIf(leg, kToFato));
  option.meter_id = TextOrEmpty(python::FieldIf(leg, kMeter));
  option.surveyed = python::Truthy(python::FieldIf(leg, kSurveyed));
  if (const py::object turnaround = python::FieldIf(leg, kTurnaround)) option.turnaround_s = python::Real(turnaround);
  if (const py::object distance = python::FieldIf(leg, kDistance)) option.route_distance_m = python::Real(distance);
  return option;
}

// The seconds of the phases in the air: KeyError for one that is not there.
inline void ReadPhases(py::handle leg, RotationOption& option) {
  namespace python = communication::python;
  static const python::Key kTakeoff("takeoff_s"), kLanding("landing_s");
  static const python::NumberField<RotationOption> kPhases[] = {{python::Key("climb_s"), &RotationOption::climb_s},
                                                                {python::Key("descent_s"), &RotationOption::descent_s},
                                                                {python::Key("air_s"), &RotationOption::air_s}};
  const py::object takeoff = python::Field(leg, kTakeoff);
  const py::object landing = python::Field(leg, kLanding);
  option.takeoff_s = python::Real(takeoff);
  option.whole_takeoff_s = PyLong_Check(takeoff.ptr());
  option.landing_s = python::Real(landing);
  option.whole_landing_s = PyLong_Check(landing.ptr());
  python::ReadNumbers(leg, kPhases, option);
}

// All of a leg of a network.
[[nodiscard]] inline RotationOption OptionFrom(py::handle leg) {
  namespace python = communication::python;
  static const python::Key kPath("route_path");
  static const python::NumberField<RotationOption> kGround[] = {
      {python::Key("gate_out_s"), &RotationOption::gate_out_s},
      {python::Key("gate_in_s"), &RotationOption::gate_in_s},
      {python::Key("airborne_reference_s"), &RotationOption::airborne_reference_s}};
  RotationOption option = ExtrasFrom(leg);
  const python::Items nodes(python::Field(leg, kPath));
  std::vector<std::string> path;
  for (std::size_t i = 0; i < nodes.Size(); ++i) path.push_back(AnyText(nodes[i]));
  option.route_path = std::make_shared<const std::vector<std::string>>(std::move(path));
  ReadPhases(leg, option);
  python::ReadNumbers(leg, kGround, option);
  return option;
}

// Seconds as they are written: a whole number where they always were one.
[[nodiscard]] inline py::object Seconds(double value, bool whole) {
  return whole ? py::object(py::int_(static_cast<std::int64_t>(value))) : py::object(py::float_(value));
}

[[nodiscard]] inline py::dict PricedRecord(py::handle leg, const PricedOption& priced) {
  namespace python = communication::python;
  static const python::Key kClimb("climb_s"), kDescent("descent_s");
  py::dict record = NewDict(leg);
  if (priced.energy.fixed_kwh) {  // the way has a shape: its phases were looked at too
    record["takeoff_s"] = Seconds(priced.takeoff_s, priced.whole_takeoff_s);
    record["landing_s"] = Seconds(priced.landing_s, priced.whole_landing_s);
    // A longer time of the leg itself stays the number it is.
    if (python::Real(python::Field(leg, kClimb)) != priced.climb_s) record["climb_s"] = priced.climb_s;
    if (python::Real(python::Field(leg, kDescent)) != priced.descent_s) record["descent_s"] = priced.descent_s;
    record["air_s"] = Seconds(priced.air_s, priced.whole_takeoff_s && priced.whole_landing_s);
  }
  record["energy_kwh"] = priced.energy.kwh;
  if (priced.energy.fixed_kwh) record["fixed_kwh"] = *priced.energy.fixed_kwh;
  record["contingency_pct"] = priced.energy.contingency_pct;
  record["required_pct"] = priced.required_pct;
  return record;
}

}  // namespace aerodt::models::bindings
