#pragma once

// Another pad or stand for an arrival that has not begun its approach; for one whose charge runs low until its final clearance.
// The aircraft is not moved: the route it has flown stays, and only the part from the descent on is exchanged, or from its bay
// on.

#include <optional>
#include <string>

#include "aerodt/engine/simulation/scenario_engine.hpp"

namespace aerodt::engine::simulation {

inline constexpr double kArrivalReviewSeconds = 5.0;  // between two reviews of one flight
inline constexpr double kArrivalSwitchGainS = 15.0;   // a change has to save more than this

// The flight and its route when it lands on `fato` and parks on `stand`. Nothing when no way leads there from where its descent
// begins or, with a bay it keeps, from that bay. `known` keeps the answers.
[[nodiscard]] std::optional<PlannedFlight> ReroutedArrival(ScenarioEngine& engine, const Aircraft& aircraft,
                                                           const std::string& fato, const std::string& stand,
                                                           ArrivalReview::Routes& known);

// Looks for a better pad and stand and takes it. True when something was changed.
bool ReviewArrival(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s, ObservationsPtr observations = {});

}  // namespace aerodt::engine::simulation
