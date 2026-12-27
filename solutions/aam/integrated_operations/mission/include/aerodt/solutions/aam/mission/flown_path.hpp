#pragma once

// The way of one aircraft along its route, second by second, as its pilot will fly it.
//
// route_eta.hpp gives the times of a whole flight for the order of landing. Over a deck two aircraft pass each other with a few
// seconds between them, and there the nominal times are half a minute wrong: an aircraft lifts off at two metres a second, turns
// its nose at the top, slows down for every corner and comes to a stop over the pad. This follows the rules of route_pilot.cpp
// with a point that has a speed and no mass. Against flown days: a take-off within 1 to 9 s up to 1,500 m from the pad, a landing
// within 2 to 15 s at the pad.

#include <optional>
#include <vector>

#include "aerodt/engine/contracts/pilot_seat.hpp"
#include "aerodt/models/vehicle_flight_models.hpp"
#include "aerodt/solutions/aam/mission/route_eta.hpp"
#include "aerodt/solutions/aam/mission/wind_in_turns.hpp"

namespace aerodt::solutions::aam::mission {

// From where the aircraft is observed to the beginning of phase `observed.end_index`, or until it stands at `stops_at` on the way
// there. It ends earlier at `horizon_s`. Only the place where it is when that place is not on its way.
[[nodiscard]] std::vector<engine::contracts::FlownPlace> FlownPath(
    const Route& route, const PilotPolicy& policy, const models::EtaPerformance& timing, const EtaObservation& observed,
    double horizon_s, const std::optional<engine::contracts::Geodetic>& stops_at = {}, const GroundVector& wind_mps = {});

}  // namespace aerodt::solutions::aam::mission
