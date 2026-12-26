#pragma once

// What the bindings of the hand flying share: which aircraft and flight Python means, and the clock and the message numbers that
// a comparison may put into the Python modules.

#include "replaceable_engine.hpp"

#include <pybind11/pybind11.h>

#include <memory>
#include <string>

#include "aerodt/engine/simulation/hand_leg.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"

namespace aerodt::engine::simulation {

// What manual_procedure.py and manual_takeover.py have as `time` and `new_message_id` right now. A day of a comparison and some
// tests put their own there; without that nothing of Python is asked, and the leg can fly without its lock.
[[nodiscard]] std::shared_ptr<const HandFlyingSources> SourcesOfModules();

// The first thing in every function of Python that works on a leg.
inline void Refresh(const AircraftPtr& aircraft) {
  if (aircraft && aircraft->external) LegOf(*aircraft)->sources = SourcesOfModules();
}
inline void Refresh(ReplaceableEngine& engine, const std::string& aircraft_id) {
  engine.CheckThread();
  if (const AircraftPtr* const found = engine.fleet->Find(aircraft_id)) Refresh(*found);
}

}  // namespace aerodt::engine::simulation
