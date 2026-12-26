#pragma once

// Whoever Python code puts into the seats of the ground control and of the vertiport operators, as C++ calls them.
//
//   SeatSlot<GroundControlSeat> ground_control;
//   ground_control.Set(given, GroundControlSeatOf(given));
//
// None gives an empty seat. Behind the program's own classes stands the C++ object itself. For anything else, a class derived
// from them, an object with functions of its own, a stand-in of a test, there is an adapter that calls its Python methods, with
// the arguments and records they always got. It only points at the object: whoever keeps the seat keeps the object too (SeatSlot).
//
// Which of these it is can change whenever Python code runs. Ask again before every run.

#include <pybind11/pybind11.h>

#include <memory>

#include "aerodt/engine/contracts/ground_control_seat.hpp"
#include "aerodt/engine/contracts/vertiport_operator_seat.hpp"

namespace aerodt::communication::python {

[[nodiscard]] std::shared_ptr<engine::contracts::GroundControlSeat> GroundControlSeatOf(pybind11::handle given);
[[nodiscard]] std::shared_ptr<engine::contracts::VertiportOperatorSeat> VertiportOperatorSeatOf(pybind11::handle given);

}  // namespace aerodt::communication::python
