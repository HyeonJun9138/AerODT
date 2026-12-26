#pragma once

// The taxiways of a vertiport layout, the dict that a deck is authored in, as the ground control reads them.

#include <pybind11/pybind11.h>

#include "aerodt/engine/contracts/ground_control_seat.hpp"

namespace aerodt::communication::python {

// None and an empty layout have no taxiways. Nodes without a name or without two coordinates are left out.
[[nodiscard]] engine::contracts::TaxiGraph ToTaxiGraph(pybind11::handle layout);
// A layout with nothing but its taxiways.
[[nodiscard]] pybind11::dict FromTaxiGraph(const engine::contracts::TaxiGraph& graph);

}  // namespace aerodt::communication::python
