#pragma once

// Which part of its plan a hand-flown aircraft follows, seen from outside.
//
// The clock of the plan stops while a pilot flies by hand, and nobody knows where he means to go. A forecast still needs
// a route to assume. This one is derived from where the aircraft is, how it moves and how far it has come: a geometric
// reference for a conditional forecast, NOT the pilot's active intent.

#include <span>
#include <string_view>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/prediction.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"

namespace aerodt::solutions::aam::mission {

// One leg of the plan. It only points at the names and places of whoever keeps the plan, such as a Phase of the route.
struct PlannedLeg {
  std::string_view stage;
  double speed_mps{};
  std::span<const foundation::geodesy::Geodetic> path;
};

// The nearest segment that is not behind the aircraft and does not lie before the one it was on, and everything after it
// up to the landing or the next stand; `target_index` is the leg it begins in. `previous`, the last answer for this
// aircraft, keeps it from falling back onto a neighbouring segment it has already flown. No waypoints when the plan has
// no segment left.
//
// Of the entity: name, time, phase, place, heading and velocity.
[[nodiscard]] engine::contracts::UamPredictionIntent ManualReference(
    const engine::contracts::TwinEntity& entity, std::span<const PlannedLeg> legs,
    const engine::contracts::UamPredictionIntent* previous = nullptr);

}  // namespace aerodt::solutions::aam::mission
