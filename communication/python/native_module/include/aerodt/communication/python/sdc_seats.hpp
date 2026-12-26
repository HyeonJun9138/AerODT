#pragma once

// Whoever Python code puts into the seats of the satellite twin (engine/contracts/sdc.hpp), as a C++ run asks them.
//
//   SeatSlot<sdc::ObservationModel> observation;
//   observation.Set(given, ObservationModelOf(given));
//
// None gives an empty seat. One of the program's own models is asked as the C++ object it is. For anything else (a class
// derived from one of them, another team's model, a stand-in of a test) there is an adapter that calls the methods
// engine/contracts/sdc.py names. It hands over plain dicts and lists, copies of what the run has, and holds the interpreter
// lock while it asks, so a run may let go of the lock whoever sits in its seats. What the object raises reaches the caller
// as it is.
//
// An adapter only points at its object: whoever keeps the seat keeps the object too (SeatSlot).

#include <pybind11/pybind11.h>

#include <memory>
#include <optional>
#include <vector>

#include "aerodt/engine/contracts/sdc.hpp"

namespace aerodt::communication::python {

[[nodiscard]] std::shared_ptr<engine::contracts::sdc::SatelliteModel> SatelliteModelOf(pybind11::handle given);
[[nodiscard]] std::shared_ptr<engine::contracts::sdc::CommunicationModel> CommunicationModelOf(pybind11::handle given);
[[nodiscard]] std::shared_ptr<engine::contracts::sdc::ObservationModel> ObservationModelOf(pybind11::handle given);
[[nodiscard]] std::shared_ptr<engine::contracts::sdc::ResourceModel> ResourceModelOf(pybind11::handle given);
[[nodiscard]] std::shared_ptr<engine::contracts::sdc::MissionExecutionModel> MissionExecutionModelOf(pybind11::handle given);
[[nodiscard]] std::shared_ptr<engine::contracts::sdc::OperatingFunctions> OperatingFunctionsOf(pybind11::handle given);

// The commands in an answer of somebody's operating functions. Nothing when it is no list; what is no command in it is told
// apart by whoever carries them out.
[[nodiscard]] std::optional<std::vector<engine::contracts::sdc::Command>> CommandsOf(pybind11::handle answer);

}  // namespace aerodt::communication::python
