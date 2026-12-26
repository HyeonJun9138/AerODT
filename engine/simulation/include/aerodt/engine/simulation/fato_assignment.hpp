#pragma once

// The pads a waiting flight could use instead of the planned ones.
//
// A pair of pads counts when both take such a movement, a taxi way leads to the first one, and the network joins every end of the
// route that was changed. The waypoints a plan has named stay in their order. The PSU compares the pairs and chooses one: nothing
// is decided here, and the route of an aircraft that has left is not touched.

#include "aerodt/engine/simulation/scenario_engine.hpp"

namespace aerodt::engine::simulation {

// Every pair with a route of its own, and why the others have none. With a ground controller a pair stands there once for each
// taxi way. Throws std::invalid_argument with the first reason when no pair is left.
[[nodiscard]] DepartureOptions DepartureOptionsOf(ScenarioEngine& engine, const FlightPtr& flight);

}  // namespace aerodt::engine::simulation
