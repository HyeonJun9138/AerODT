#pragma once

// What a cockpit hands to the procedures on the stand, between Python and C++: the decks, the sample of the aircraft, the
// stick, and what PSU says. Python has them as lists and dicts, or the sample as the object of manual_flight.

#include <pybind11/pybind11.h>

#include <optional>
#include <vector>

#include "aerodt/solutions/aam/mission/manual_ground.hpp"

namespace aerodt::communication::python {

// `[(outline, down), ...]` with the points of an outline as (north, east), as departure_surface answers them.
[[nodiscard]] std::vector<solutions::aam::mission::ContactDeck> ContactDecksOf(pybind11::handle decks);
// Nothing before the first sample (None or an empty one). KeyError without a time, a place or a heading. Only a clear `False`
// is on the ground, and a speed that is not reported could be any.
[[nodiscard]] std::optional<solutions::aam::mission::GroundSample> GroundSampleOf(pybind11::handle sample);
// The stick like PilotInputOf (cockpit_casters.hpp), but a lever nobody reports does not count as shut.
[[nodiscard]] solutions::aam::mission::PilotInput GroundStickOf(pybind11::handle command);
// The advice of a running day; without one (None) everything in it is empty.
[[nodiscard]] solutions::aam::mission::StandAdvice StandAdviceOf(pybind11::handle advice);

}  // namespace aerodt::communication::python
