#pragma once

// Bounded, level places to give way to for an approach that is stopped behind another one.
//
// The leader stays where it is. The one that follows may move away only along a checked line; when it is too close already
// the distance has to grow, never to cross. These are goals of the pilot, not changes of the flight or of its permission to
// land.

#include <span>
#include <vector>

#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/engine/simulation/decision_policy.hpp"

namespace aerodt::solutions::aam::mission {

// Whether the aircraft can fly to the target (still) without meeting anybody. `rows` may hold the aircraft itself.
[[nodiscard]] bool IsSeparationClear(const engine::contracts::SeparationRow& own, const engine::contracts::Geodetic& target,
                                     std::span<const engine::contracts::SeparationRow> rows,
                                     const engine::simulation::PilotPolicy& policy);

// The places it could move to, the one straight away from the aircraft it yields to first. None when it may not move
// sideways any more, is not stopped or does not yield to anybody.
[[nodiscard]] std::vector<engine::contracts::Geodetic> SeparationCandidates(
    const engine::contracts::SeparationRow& own, std::span<const engine::contracts::SeparationRow> rows,
    const engine::simulation::PilotPolicy& policy);

}  // namespace aerodt::solutions::aam::mission
