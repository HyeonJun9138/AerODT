#pragma once

// Flight libraries and flights as they come from Python: the compiled ones as they are, anything else through a class that asks the
// Python object.
//
// Tests and tools fly with libraries of their own: one that only notes what it is asked for, one that hands it on to a compiled
// model. Such a library has `create(waypoints, yaw, landing_yaw, tuning, flight_weather=...)`, and `for_model(identifier)` when the
// aircraft model decides which one flies. What it makes has `advance(seconds, hold)`, which answers the seventeen numbers of
// PilotOutput, and whatever else of NativePilot it can do.
//
// What such an object raises arrives as ThrowPythonError makes it (python_object.hpp): after a ValueError, a RuntimeError or an OSError
// the aircraft cannot fly on, everything else is a defect of the program.

#include <pybind11/pybind11.h>

#include <memory>

#include "aerodt/communication/python/native_pilot.hpp"
#include "aerodt/solutions/aam/mission/vehicle_execution.hpp"

namespace aerodt::communication::python {

[[nodiscard]] std::shared_ptr<solutions::aam::mission::FlightLibraries> FlightLibrariesOf(const pybind11::object& libraries);

// The Python objects behind them, for whoever wants to look: what was given, or the class of the compiled one.
[[nodiscard]] pybind11::object FromFlightLibraries(const std::shared_ptr<solutions::aam::mission::FlightLibraries>& libraries);
[[nodiscard]] pybind11::object FromFlightPhysics(const std::shared_ptr<FlightPhysics>& flight);

}  // namespace aerodt::communication::python
