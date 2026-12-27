#pragma once

// What the pilots are told and what they answer, between Python and C++.
//
// Python keeps the rows, the samples and the rules of the pilots as dicts. These functions read the names a calculation needs
// straight out of them and nothing else: a row carries everything its aircraft last reported, the long record of the actuators
// too, and there is one for every aircraft at every step.

#include <pybind11/pybind11.h>

#include <memory>
#include <string>

#include "aerodt/engine/contracts/pilot_seat.hpp"
#include "aerodt/engine/contracts/pilot_vehicle.hpp"
#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/engine/simulation/decision_policy.hpp"
#include "aerodt/engine/simulation/mission_phases.hpp"

namespace aerodt::communication::python {

// The rules: a `PilotPolicy`, or a dict with some of its names. What is missing has the value the screens start with; names
// nobody knows are passed over.
[[nodiscard]] engine::simulation::PilotPolicy PilotPolicyOf(pybind11::handle rules);

// The route itself. A test may bring an object of its own with the attributes `phases` (each with `stage`, `points`,
// `speed_mps`) and `descent_index`: a route is made of it.
[[nodiscard]] std::shared_ptr<const engine::simulation::Route> RouteOf(pybind11::handle route);

// The members latitude_deg, longitude_deg and altitude_m of a row. KeyError without them.
[[nodiscard]] engine::contracts::Geodetic PlaceOf(pybind11::handle row);
[[nodiscard]] engine::contracts::ObservedMotion MotionOf(pybind11::handle row);
// KeyError without an identifier, a phase or a place.
[[nodiscard]] engine::contracts::TrafficRow TrafficRowOf(pybind11::handle row);
// For questions that do not depend on where an aircraft is, like the readback of its slot: its row may leave out all three.
[[nodiscard]] engine::contracts::TrafficRow TrafficRowWithoutPlaceOf(pybind11::handle row);
// The row of an aircraft that waits: `instruction` and `guidance` as the engine has them, or nothing of them.
[[nodiscard]] engine::contracts::SeparationRow SeparationRowOf(pybind11::handle row);
// The row of an aircraft in the air for a pilot on the pad, and the dict such a pilot in Python is told.
[[nodiscard]] engine::contracts::TrafficInSight TrafficInSightOf(pybind11::handle row);
[[nodiscard]] pybind11::dict FromTrafficInSight(const engine::contracts::TrafficInSight& seen);

// The answer of a pilot to one step. A pilot of the program gives all 24 names; a KeyError names one the engine cannot do
// without.
[[nodiscard]] engine::contracts::PilotSample SampleOf(pybind11::handle answer);
[[nodiscard]] pybind11::dict FromSample(const engine::contracts::PilotSample& sample);

[[nodiscard]] engine::contracts::GuidanceStatus GuidanceStatusOf(pybind11::handle guidance);
[[nodiscard]] pybind11::dict FromGuidanceStatus(const engine::contracts::GuidanceStatus& guidance);
// The measurements of the actuators: the text of the flight model and the dict it says.
[[nodiscard]] std::shared_ptr<const std::string> ActuatorTextOf(pybind11::handle observation);
[[nodiscard]] pybind11::object FromActuatorText(const std::shared_ptr<const std::string>& text);

}  // namespace aerodt::communication::python
