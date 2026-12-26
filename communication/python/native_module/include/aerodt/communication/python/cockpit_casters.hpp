#pragma once

// What a cockpit hands over, between Python and C++: where its flight started, the stick of the pilot, the last sample of
// the aircraft. Python has them as lists and dicts. A number that is missing or None counts as 0.

#include <pybind11/pybind11.h>

#include <initializer_list>

#include "aerodt/solutions/aam/mission/cockpit_motion.hpp"

namespace aerodt::communication::python {

// `[longitude, latitude, altitude]`: ValueError unless there are three.
[[nodiscard]] foundation::geodesy::Geodetic StartPointOf(pybind11::handle origin);
// `{throttle, roll, pitch, yaw, flight_mode}`.
[[nodiscard]] solutions::aam::mission::PilotInput PilotInputOf(pybind11::handle command);
[[nodiscard]] solutions::aam::mission::AircraftMotion AircraftMotionOf(pybind11::handle sample);
// For a calculation that is about to use the place of a sample: KeyError when there is none, or for the first of these
// members it does not have.
void NeedPlace(pybind11::handle sample, std::initializer_list<const char*> members = {});

}  // namespace aerodt::communication::python
