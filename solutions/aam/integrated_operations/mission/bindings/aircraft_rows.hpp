#pragma once

// A row of `states()`, or one a tool or a test made, as an AircraftNow. What the program reads with `row[...]` has to be there,
// the rest may be missing. The row is only read.

#include <array>
#include <cmath>
#include <cstddef>
#include <initializer_list>
#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/engine/simulation/aircraft_now.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {

namespace rows {

namespace python = communication::python;
namespace contracts = engine::contracts;
using engine::simulation::AircraftNow;
using foundation::records::Json;
using foundation::records::Number;
using python::FieldIf;
using python::Key;

// `row[key]` as a value of this kind; a missing one is a KeyError, one of another kind a TypeError that names it.
template <typename Value>
void Demand(pybind11::handle row, const Key& key, Value& value) {
  const pybind11::object found = python::Field(row, key);
  try {
    python::Read(found, value);
  } catch (const pybind11::type_error& problem) {
    throw pybind11::type_error(pybind11::cast<std::string>(key.ptr()) + ": " + problem.what());
  }
}

// `row.get(key)`: nothing when it is missing or None.
template <typename Value>
void Take(pybind11::handle row, const Key& key, std::optional<Value>& value) {
  if (const pybind11::object found = FieldIf(row, key)) python::Read(found, value.emplace());
}

// `Contract(**members)`: every member a field, and every field there that has no value of its own.
template <contracts::ListsFields Contract>
[[nodiscard]] Contract FromMembers(pybind11::handle members, std::initializer_list<std::string_view> may_be_missing = {}) {
  static const std::vector<Key> keys = [] {
    std::vector<Key> made;
    contracts::ForEachField<Contract>([&](const auto& field) { made.emplace_back(std::string(field.name).c_str()); });
    return made;
  }();
  Contract contract;
  std::size_t at = 0;
  Py_ssize_t known = 0;
  contracts::ForEachField<Contract>([&](const auto& field) {
    const Key& key = keys[at++];
    pybind11::object value;
    try {
      value = python::Field(members, key);
    } catch (pybind11::error_already_set& error) {
      if (!error.matches(PyExc_KeyError)) throw;
      for (const std::string_view name : may_be_missing)
        if (name == field.name) return;
      throw pybind11::type_error("missing 1 required positional argument: '" + std::string(field.name) + "'");
    }
    ++known;
    python::Read(value, contract.*(field.member));
  });
  const Py_ssize_t count = PyObject_Size(members.ptr());
  if (count < 0) throw pybind11::error_already_set();
  if (count != known) throw pybind11::type_error("got an unexpected keyword argument");
  return contract;
}

// `row.get(key)`, but nothing for an empty one too.
[[nodiscard]] inline pybind11::object Filled(pybind11::handle row, const Key& key) {
  pybind11::object found = FieldIf(row, key);
  return python::Truthy(found) ? found : pybind11::object();
}

// Measured, if it is three finite numbers.
[[nodiscard]] inline std::optional<std::array<double, 3>> VelocityOf(pybind11::handle row) {
  static const Key kVelocity("velocity_ned_mps");
  const pybind11::object found = Filled(row, kVelocity);
  if (!found) return std::nullopt;
  const python::Items items(found);
  if (items.Size() != 3) return std::nullopt;
  std::array<double, 3> velocity{};
  for (std::size_t i = 0; i < 3; ++i) {
    velocity[i] = python::Real(items[i]);
    if (!std::isfinite(velocity[i])) return std::nullopt;
  }
  return velocity;
}

// What the energy model says of the aircraft.
inline void ReadEnergy(pybind11::handle row, AircraftNow& aircraft) {
  static const Key kBattery("battery_pct"), kEnergy("energy"), kPower("power_kw"), kCharge("charge_state");
  Take(row, kBattery, aircraft.battery_pct);
  if (const pybind11::object energy = Filled(row, kEnergy)) {
    Take(energy, kPower, aircraft.power_kw);
    Take(energy, kCharge, aircraft.charge_state);
  }
}

// The deck of the nearer end of the flight of this row; None when it names none, or none with a place.
[[nodiscard]] inline contracts::SharedPart<contracts::SurfaceReference> NearestDeck(pybind11::handle row,
                                                                                    engine::simulation::ScenarioEngine& engine) {
  static const Key kOrigin("origin"), kDestination("destination"), kLatitude("latitude_deg"), kLongitude("longitude_deg");
  std::vector<std::string> ends;
  for (const Key* const end : {&kOrigin, &kDestination})
    if (const pybind11::object vertiport = FieldIf(row, *end)) ends.emplace_back(python::Text(vertiport));
  if (ends.empty()) return {};
  const auto deck = engine.NearestDeck(ends, python::Real(python::Field(row, kLatitude)), python::Real(python::Field(row, kLongitude)));
  contracts::SharedPart<contracts::SurfaceReference> found;
  if (deck) found = *deck;
  return found;
}

}  // namespace rows

// A row as the engine gives it, all of it but the deck.
[[nodiscard]] inline engine::simulation::AircraftNow ReadAircraft(pybind11::handle row) {
  namespace python = communication::python;
  using namespace rows;
  static const Key kAircraft("aircraft_id"), kFlight("flight_id"), kPhase("phase"), kAsset("asset_id"), kEngine("engine"),
      kLatitude("latitude_deg"), kLongitude("longitude_deg"), kAltitude("altitude_m"), kHeading("heading_deg"),
      kSpeed("speed_mps"), kClimb("climb_mps"), kPitch("pitch_deg"), kRoll("roll_deg"), kTilt("tilt_deg"),
      kRotor("rotor_radps"), kSurfaces("control_surface_deg"), kActuators("actuator_observation"), kCarrier("skid_carrier"),
      kCharging("charging_connection"), kAirborne("airborne"), kHolding("holding"), kWaiting("ground_waiting"),
      kInstruction("instruction"), kAction("action"), kHold("hold_seconds"), kPose("replay_pose");
  AircraftNow aircraft;
  Demand(row, kLatitude, aircraft.latitude_deg);
  Demand(row, kLongitude, aircraft.longitude_deg);
  Demand(row, kAltitude, aircraft.altitude_m);
  Demand(row, kHeading, aircraft.heading_deg);
  std::optional<Number> speed;
  Demand(row, kSpeed, speed);
  aircraft.speed_mps = speed.value_or(0.0);
  std::optional<Number> climb;
  Take(row, kClimb, climb);
  aircraft.climb_mps = climb.value_or(0.0);
  aircraft.velocity_ned_mps = VelocityOf(row);
  Demand(row, kAircraft, aircraft.aircraft_id);
  Demand(row, kFlight, aircraft.flight_id);
  Demand(row, kAsset, aircraft.asset_id);
  Demand(row, kEngine, aircraft.engine);
  Demand(row, kPitch, aircraft.pitch_deg);
  Demand(row, kRoll, aircraft.roll_deg);
  Demand(row, kTilt, aircraft.tilt_deg);
  Take(row, kSurfaces, aircraft.control_surface_deg);
  Demand(row, kRotor, aircraft.rotor_radps);
  Demand(row, kPhase, aircraft.phase);
  if (const pybind11::object measured = FieldIf(row, kActuators))
    aircraft.actuator_observation = contracts::ActuatorObservation::FromRecord(python::ToJson(measured));
  aircraft.ground_waiting = python::Truthy(python::Field(row, kWaiting));
  Take(python::Field(row, kInstruction), kAction, aircraft.ground_action);
  if (const pybind11::object carrier = Filled(row, kCarrier))
    aircraft.skid_carrier = FromMembers<contracts::SkidCarrierPose>(carrier);
  if (const pybind11::object charging = Filled(row, kCharging))
    aircraft.charging_connection = FromMembers<contracts::ChargingConnection>(charging, {"state", "port_forward_m"});
  ReadEnergy(row, aircraft);
  aircraft.airborne = python::Truthy(FieldIf(row, kAirborne));
  aircraft.holding = python::Truthy(FieldIf(row, kHolding));
  std::optional<Number> hold;
  Take(row, kHold, hold);
  aircraft.hold_s = hold.value_or(std::numeric_limits<double>::quiet_NaN());  // nothing is known: nobody counts it
  if (const pybind11::object pose = Filled(row, kPose)) aircraft.replay_pose = std::make_shared<const Json>(python::ToJson(pose));
  return aircraft;
}

// All of it: the decks are those of this engine.
[[nodiscard]] inline engine::simulation::AircraftNow ReadAircraftAndDeck(pybind11::handle row,
                                                                         engine::simulation::ScenarioEngine& engine) {
  engine::simulation::AircraftNow aircraft = ReadAircraft(row);
  aircraft.surface_reference = rows::NearestDeck(row, engine);
  return aircraft;
}

// The part of a row that is written down. Tools and tests make short ones, so only what a line needs has to be there, and
// nothing at all for an aircraft without a flight: a place that is missing then is none, and nobody measures from it.
[[nodiscard]] inline engine::simulation::AircraftNow ReadRecordedAircraft(pybind11::handle row, bool has_flight) {
  namespace python = communication::python;
  using namespace rows;
  static const Key kAircraft("aircraft_id"), kFlight("flight_id"), kPhase("phase"), kLatitude("latitude_deg"),
      kLongitude("longitude_deg"), kAltitude("altitude_m"), kHeading("heading_deg"), kSpeed("speed_mps"), kHolding("holding"),
      kAirborne("airborne"), kHold("hold_seconds"), kPose("replay_pose");
  constexpr double kNowhere = std::numeric_limits<double>::quiet_NaN();
  AircraftNow aircraft;
  if (has_flight) {
    Demand(row, kAircraft, aircraft.aircraft_id);
    Demand(row, kFlight, aircraft.flight_id);
    Demand(row, kPhase, aircraft.phase);
    Demand(row, kLatitude, aircraft.latitude_deg);
    Demand(row, kLongitude, aircraft.longitude_deg);
    Demand(row, kAltitude, aircraft.altitude_m);
    Demand(row, kHeading, aircraft.heading_deg);
    Demand(row, kSpeed, aircraft.speed_mps);
    aircraft.holding = python::Truthy(python::Field(row, kHolding));
    ReadEnergy(row, aircraft);
    if (const pybind11::object pose = Filled(row, kPose)) aircraft.replay_pose = std::make_shared<const Json>(python::ToJson(pose));
  } else {
    std::optional<std::string> name, phase;
    std::optional<Number> latitude, longitude, altitude;
    Take(row, kAircraft, name);
    Take(row, kFlight, aircraft.flight_id);  // it may be an empty text
    Take(row, kPhase, phase);
    Take(row, kLatitude, latitude);
    Take(row, kLongitude, longitude);
    Take(row, kAltitude, altitude);
    aircraft.aircraft_id = std::move(name).value_or("");
    aircraft.phase = std::move(phase).value_or("");
    aircraft.latitude_deg = latitude.value_or(kNowhere);
    aircraft.longitude_deg = longitude.value_or(kNowhere);
    aircraft.altitude_m = altitude.value_or(kNowhere);
  }
  aircraft.airborne = python::Truthy(FieldIf(row, kAirborne));
  std::optional<Number> hold;
  Take(row, kHold, hold);
  aircraft.hold_s = hold.value_or(kNowhere);
  return aircraft;
}

}  // namespace aerodt::solutions::aam::mission
