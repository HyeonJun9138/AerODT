#pragma once

// How long it takes to fly between the decks of a request, over the network that the operator drew and at the speeds the pilot
// set: one plan for every ordered pair and every two pads that can serve it, worked out once and used for every flight.
//
// The plan that is scheduled is the plan that will be flown. A missing corridor never becomes an invented straight line: a
// pair that the network does not join is blocked, with the reason.

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/demand_profile.hpp"
#include "aerodt/models/flight_plan.hpp"
#include "aerodt/models/network_slots.hpp"
#include "aerodt/models/route_network.hpp"
#include "aerodt/models/schedule_planning.hpp"
#include "aerodt/models/uam_operating_profile.hpp"
#include "aerodt/solutions/aam/mission/timetable_port.hpp"
#include "aerodt/solutions/aam/mission/turnaround_planning.hpp"

namespace aerodt::solutions::aam::mission {

struct TimingSources {
  const TimetablePorts& ports;
  const models::RouteNetwork& network;
  const TimedAircraft& aircraft;
  models::OperatingProfile profile;
  models::PlanningValues planning;
  PlanningSurvey* survey{};  // may be null: nobody looks at the roofs
  // The way between every two pads, for a search that prices the walk at the stand and the cabin it chooses; else the first
  // one that can be flown, with people who walk to it.
  bool every_pad{};
};

struct BlockedLeg {
  models::DeckLeg leg;
  std::string reason;
};

struct LegTimings {
  std::vector<models::RotationLeg> legs;  // in the order of their names; each with one option at least
  std::vector<BlockedLeg> blocked;

  [[nodiscard]] std::vector<std::string> Notes() const;  // "VP1 → VP2: reason"
};

// Told before each leg: which one it is, from 1, and how many there are.
using LegProgress = std::function<void(std::int64_t, std::int64_t)>;

// `pairs` are flown both ways.
[[nodiscard]] LegTimings TimeLegs(const std::vector<models::DeckLeg>& pairs, const TimingSources& sources,
                                  const LegProgress& progress = {});

// The seconds a timetable needs of a plan: the lift, the air between lift and touchdown however the route was split, the ground
// at both ends, and the stand phase the plan ends with. With the floors of `planning`.
[[nodiscard]] models::RotationOption OptionOf(const models::FlightPlan& plan, const models::PlanningValues& planning);

// An option as the program writes it.
[[nodiscard]] foundation::records::Json ToRecord(const models::RotationOption& option);

}  // namespace aerodt::solutions::aam::mission
