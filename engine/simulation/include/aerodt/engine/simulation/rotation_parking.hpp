#pragma once

// Does every aircraft find a stand at the end of the day?
//
// While service runs, a full port can exchange gates. After its last departure, however, no amount of waiting makes a ninth
// aircraft fit on eight stands. That is known from the plan alone, before anything moves.

#include <cstdint>
#include <memory>
#include <string>

#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/flight_schedule.hpp"

namespace aerodt::engine::simulation {

// The stands of each port. A port that is not here takes any number of aircraft: nobody has drawn its deck.
using StandCounts = foundation::records::OrderedMap<std::string, std::int64_t>;

inline constexpr std::int64_t kMostParkingExclusions = 3;

// Whether every aircraft ends the day on a stand of its own. It looks at nothing of a flight but where the last one of an
// aircraft goes. Throws MissingField like FitParking.
[[nodiscard]] bool HasParking(const models::DaySchedule& day, const StandCounts& stands);

// Before a plan is accepted: the day itself when every aircraft ends on a stand of its own, otherwise a copy without the
// smallest set of last flights that has to be omitted for it, which `planning_exclusions` then names. An aircraft that loses
// its last flight stays at the origin of it and needs a stand there, also when it flies nothing at all any more.
// Throws std::invalid_argument with the sentence for the user when kMostParkingExclusions are not enough or no flight is left,
// and MissingField for an aircraft whose flight is not in the day.
[[nodiscard]] std::shared_ptr<const models::DaySchedule> FitParking(std::shared_ptr<const models::DaySchedule> day,
                                                                    const StandCounts& stands);

// The runtime may decline an infeasible plan but cannot rewrite a confirmed one. Throws std::invalid_argument for the first
// port with more aircraft than stands.
void RequireParking(const models::DaySchedule& day, const StandCounts& stands);

}  // namespace aerodt::engine::simulation
