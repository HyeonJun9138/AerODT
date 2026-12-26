#pragma once

// Whoever Python code puts into the pilots' seat, as the day engine calls them.
//
//   SeatSlot<PilotSeat> pilots;
//   pilots.Set(given, PilotSeatOf(given));
//
// None, and whatever counts as false, gives an empty seat. Behind the program's own ScenarioPilots stands the C++ fleet itself, and
// a day flies without Python. For anything else, a class derived from it, an object with functions of its own, a stand-in of a
// test, there is an adapter that calls its Python methods, with the arguments the engine always gave them. Such an object may lack
// most of what a pilot does: `Abilities` tells. The adapter only points at it: whoever keeps the seat keeps the object too
// (SeatSlot).
//
// Which of these it is can change whenever Python code runs. Ask again before every run.
//
// The pilots get the rules as the record of the submodule "decision_policy" and routes as those of "mission_phases": a binding that
// calls this names both.

#include <pybind11/pybind11.h>

#include <memory>

#include "aerodt/engine/contracts/pilot_seat.hpp"

namespace aerodt::communication::python {

[[nodiscard]] std::shared_ptr<engine::contracts::PilotSeat> PilotSeatOf(pybind11::handle given);

}  // namespace aerodt::communication::python
