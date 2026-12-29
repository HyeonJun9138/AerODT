// Whose turn it is over a deck: a take-off and a landing beside each other follow one another. And who gives way to whom on the
// way there, by the ways they will fly.

#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>
#include <numeric>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/deck_plan.hpp"
#include "aerodt/engine/simulation/flown_way.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/engine/simulation/skid_transport.hpp"

namespace aerodt::engine::simulation {
namespace {

using contracts::DepartureBlocker;
using contracts::WayAhead;
using foundation::geodesy::GreatCircleDistance;
using models::FlightStage;

constexpr double kLooksEveryS = 1.0;
constexpr double kStillAsksS = 1.5;
constexpr double kBrakingRoomS = 5.0;  // at the speed of the approach
constexpr double kAskAheadS = 15.0;    // before its bay, so that whoever may go on does not stop there
constexpr double kPassAheadS = 25.0;   // before it leaves the published descent for its bay

// The plan of a deck.
constexpr double kSlackS = 8.0;              // by which two forecasts may be wrong against each other now
constexpr double kSlackGrowth = 0.04;        // and by how much more for every second ahead
constexpr double kFarAheadS = 600.0;         // most flights are at their destination by then
constexpr double kNearDeckM = 12000.0;       // farther away nobody matters to a deck
constexpr double kCrossingHorizonS = 240.0;  // for those who come to a bay or pass
constexpr double kSoonS = 240.0;             // whoever asks within this time has a place in the plan
constexpr double kStandsForS = 15.0;         // how long somebody who stands back is thought to stand there
constexpr double kRollsOffS = 45.0;          // from the touchdown until the pad is free
constexpr double kCarriedOffS = 100.0;       // the same when a robot has to come for it first
constexpr double kFliesOffS = 60.0;          // the same for a departure that is off the ground
constexpr double kNowS = 0.5;
constexpr double kNeverS = 3000.0;
constexpr double kRunsOutWithinS = 150.0;  // to its critical charge
constexpr double kDueMarginS = 60.0;
constexpr double kKeptWaitingS = 15.0;  // until an arrival looks for another pad than one a departure stands on
constexpr double kPatienceS = 60.0;     // until the arrivals on their way to a bay stand back for a departure
constexpr double kStandsBackAtMostS = 60.0;  // for that: longer waits are better spent on the ground

// Those who pass each other.
constexpr double kPassingRangeM = 2500.0;
constexpr double kPassingHorizonS = 75.0;
constexpr double kPassingSlackS = 4.0;
constexpr double kStandsAtLeastS = 10.0;  // once told to stop, unless going on keeps it clearly farther apart
constexpr double kClearlyLaterS = 4.0;
constexpr double kPacingRangeM = 9000.0;  // two that cross on their wings come together from there within the horizon
constexpr double kPacingHorizonS = 120.0;
constexpr double kPacingFollowsOnS = 60.0;  // one that crosses on its rotors is in the way for so long
constexpr double kFollowsWithinM = 1500.0;
constexpr double kFollowsHorizonS = 20.0;
constexpr double kFollowsWithinDeg = 20.0;   // of its own course
constexpr double kSlowsMps2 = 0.6;           // on the wing; measured in flight, .7 with every type
constexpr double kMovesRightWithinS = 60.0;  // it takes half of that
constexpr double kOffTheDeckM = 250.0;       // nobody waits for its column there
constexpr double kOffTheColumnM = 100.0;     // from there on it may wait for a moment before it joins a lane
constexpr double kJoinsForS = 15.0;          // two that fly on together for so long after they meet
constexpr double kJoinsWithinM = 150.0;    // of each other's ways then: the lane is 75 m wide
constexpr double kFarRightM = 80.0;          // as far as its pilot goes
constexpr double kClearlyWiderM = 20.0;      // more room beside the way than on it
constexpr double kBesideM = 360.0;           // two that pass each other are that near
constexpr double kHoldsItsSpeedMps = 1.5;    // so far below its lowest speed it still counts as flying at it
constexpr double kStaysSlow = .99;           // the pace of one that is as slow as its wing carries it, and has to stay so
constexpr double kSlowestPace = 0.75;        // of the speed it has; its pilot goes no lower for the sake of others
constexpr double kCrossingRangeM = 4000.0;
constexpr double kCrossesHorizonS = 150.0;
constexpr double kAsideHorizonS = 120.0;
constexpr double kStillGoesOnS = 4.0;  // until it has looked again: a forecast may be wrong by that
// From the word to stand until it brakes as hard as it may: 3 s in a hover, 6 s on the wing, whose rotors have to come up first.
constexpr double kReactsS = 2.5;
constexpr double kReactsPerMps = 0.12;
constexpr double kReactsAtMostS = 6.5;
constexpr double kClearlyNearer = 0.5;
constexpr double kAtLaneHorizonS = 95.0;
constexpr double kAtLaneRangeM = 8000.0;
constexpr double kLastCornerM = 2000.0;
constexpr double kLastLegM = 4000.0;  // on its wing it needs that much to stop
constexpr double kStraightOnDeg = 10.0;
constexpr double kBendsDeg = 40.0;  // once it has slowed down for its approach: it stops beside such a corner, not far behind it
constexpr double kSlowedDownMps = 40.0;
constexpr double kBesideLegM = 300.0;
constexpr double kBeforeLaneM = 50.0;  // more room than the two need: a forecast changes a little
constexpr double kLetsPassForS = 90.0;  // then those who come have seen it for long enough
constexpr double kKeepsRightS = 15.0;         // when its pilot moves over for somebody
constexpr double kPastWithinS = 30.0;
constexpr double kBackOnItsWayS = 20.0;  // one on its rotors
constexpr double kStepsAsideWithinS = 20.0;
constexpr double kStepsAsideRangeM = 1500.0;  // nobody comes farther in that time
constexpr double kTooNearM = 60.0;
constexpr double kTooNearUpM = 40.0;
constexpr double kPastM = 80.0;  // it goes on when nobody comes so near any more
constexpr double kStepM = 120.0;
constexpr double kWideEnoughM = 100.0;
constexpr double kStepsAtLeastS = 6.0;
constexpr double kStepsForS = 45.0;       // then it goes on as soon as nobody comes too near
constexpr double kClearlyFartherM = 10.0;  // than without the step
constexpr double kMakesRoomForS = 60.0;    // for somebody who waits for it
constexpr double kNoNearerM = 3.0;         // that much a forecast of the first metres may be wrong
constexpr double kSeenForS = 8.0;          // the way it moves tells where it is that long: in a turn it is 20 m off by then
constexpr double kStaysRightForS = 18.0;   // whoever moves to the right side of its corridor
constexpr double kTurnsAtMostDps = 6.0;
constexpr double kTurnsOnForS = 12.0;      // ever less
constexpr double kClimbsOnForS = 8.0;
constexpr double kLetsGoForS = 300.0;  // longer than any climb out of a column lasts
constexpr double kUnlikelyS = 1000.0;
constexpr double kStandsMps = 1.0;
constexpr double kStandsWithinM = 5.0;
constexpr double kAnsweredByThen = 0.63;   // of what was asked, after its reaction time
constexpr double kFollowsInS = 2.5;        // the aircraft, what its pilot asks for
constexpr double kShowsInS = 4.0;          // how fast it was asked to fly, with its rotors up
constexpr double kBrakesHardMps2 = 1.5;    // nobody is asked to slow down like that: it flies much faster than it should
// How hard it brakes for that at most: until its nacelles are up, afterwards, and how fast that grows. Measured with all types.
constexpr double kBrakesOnWingMps2 = 0.8;
constexpr double kBrakesOnRotorsMps2 = 2.3;
constexpr double kBrakesHarderMps3 = 0.7;
constexpr double kNacellesUpDps = 6.5;
constexpr double kNacellesWaitS = 1.5;     // before they begin to move
constexpr double kAnswersInS = 5.0;         // an aircraft that is told to fly more slowly into a hold
constexpr double kOnItsWingMps = 4.0;       // faster than its wing needs: there it brakes on its course
constexpr double kChangesHeightMps = 2.0;   // in a hold
constexpr double kStopsClimbingMps2 = 0.6;  // told to wait on its way up or down
constexpr double kUnlikelyHorizonS = 45.0;  // farther ahead nobody stops for what only a wrong forecast would bring
constexpr double kGoesFirstWeight = 20.0;   // to end a circular wait
constexpr double kLearns = 0.1;  // how much of the last landing goes into the usual time from the turn to the touchdown
constexpr std::array kMovesOverM{150.0, 300.0};  // out of the way of another one

[[nodiscard]] FlightStage StageNow(const Aircraft& aircraft) {
  const PhaseList& phases = aircraft.route->phases;
  const auto at = static_cast<std::size_t>(aircraft.index);
  return at < phases.size() ? phases[at]->stage : FlightStage::kGateIn;
}

// The pad it took off from.
[[nodiscard]] Geodetic PadLeftBy(const Aircraft& aircraft) {
  const PhaseList& phases = aircraft.route->phases;
  const auto takeoff = std::ranges::find(phases, FlightStage::kTakeoff, [](const PhasePtr& phase) { return phase->stage; });
  return takeoff != phases.end() && !(*takeoff)->points.empty() ? (*takeoff)->points.front() : aircraft.Position();
}

// From where it is now along the way it has, or along another one that begins the same. A departure that stands on its pad
// takes off.
[[nodiscard]] WayAhead AheadOf(const Aircraft& aircraft, const RoutePtr& way, std::optional<Geodetic> waits_at = std::nullopt) {
  const Route& route = *way;
  WayAhead ahead{.route = way, .observed = {}, .waits_at = waits_at};
  contracts::EtaObservation& observed = ahead.observed;
  observed.heading_deg = aircraft.heading;
  if (!aircraft.IsAirborne()) {
    const auto takeoff =
        std::ranges::find(route.phases, FlightStage::kTakeoff, [](const PhasePtr& phase) { return phase->stage; });
    observed.first_index = takeoff - route.phases.begin();
    observed.position = takeoff != route.phases.end() ? (*takeoff)->points.front() : aircraft.Position();
  } else {
    observed.first_index = aircraft.index;
    observed.segment_index = aircraft.telemetry->segment_index.value_or(0);
    observed.position = aircraft.Position();
    observed.velocity_ned_mps = aircraft.telemetry->velocity_ned_mps;
    observed.tilt_deg = aircraft.telemetry->tilt_deg;
  }
  observed.end_index = static_cast<std::int64_t>(route.landing_index ? *route.landing_index + 1 : route.phases.size());
  return ahead;
}

[[nodiscard]] AirLimits LimitsOf(const PilotPolicy& rules, double slack_s, double horizon_s) {
  return {rules.traffic_horizontal_m, rules.traffic_vertical_m, slack_s, kSlackGrowth, horizon_s};
}

[[nodiscard]] double GroundSpeed(const Aircraft& aircraft) {
  const auto velocity = aircraft.telemetry->velocity_ned_mps.value_or(std::array<double, 3>{});
  return std::hypot(velocity[0], velocity[1]);
}

// How much longer somebody who has landed stays on its pad. Held up there after the usual time nobody knows for how long: as long
// again.
[[nodiscard]] double StaysOnPadFor(double usual_s, double since_s) { return since_s < usual_s ? usual_s - since_s : since_s; }

// How hard an aircraft brakes at most, so long after its nacelles are up.
[[nodiscard]] double BrakesAtMost(double up_for_s) {
  return std::clamp(kBrakesOnWingMps2 + kBrakesHarderMps3 * up_for_s, kBrakesOnWingMps2, kBrakesOnRotorsMps2);
}

[[nodiscard]] double ReactsIn(double speed_mps) { return std::min(kReactsS + kReactsPerMps * speed_mps, kReactsAtMostS); }

// Whether its pilot flies to a place that comes after the bay on its route.
[[nodiscard]] bool PastBayLeg(const Aircraft& aircraft) {
  const auto descent = static_cast<std::int64_t>(*aircraft.route->descent_index);
  const std::optional<std::int64_t> bay_leg = aircraft.route->phases.at(*aircraft.route->descent_index)->detail.psu_bay_leg;
  return !bay_leg || aircraft.index > descent ||
         (aircraft.index == descent && aircraft.telemetry->segment_index.value_or(0) > *bay_leg);
}

[[nodiscard]] bool HasTurn(const Aircraft& aircraft) { return aircraft.clearance && aircraft.clearance->final_authorized_s; }

// Whether it stands in the air and waits.
[[nodiscard]] bool StandsAndWaits(const Aircraft& aircraft) {
  return aircraft.IsAirborne() && aircraft.hold && !HasTurn(aircraft) && GroundSpeed(aircraft) < kStandsMps;
}

[[nodiscard]] std::vector<DepartureBlocker> BlockersOf(const std::vector<DeckNeighbour>& neighbours) {
  std::vector<DepartureBlocker> blockers;
  blockers.reserve(neighbours.size());
  for (const DeckNeighbour& neighbour : neighbours) {
    blockers.push_back({.flight_id = neighbour.flight_id,
                        .aircraft_id = neighbour.aircraft_id,
                        .operation = std::string(NameOf(neighbour.operation)),
                        .reason = neighbour.standing == DeckStanding::kUnderWay   ? "under_way"
                                  : neighbour.standing == DeckStanding::kInTheWay ? "in_the_way"
                                  : neighbour.standing == DeckStanding::kOnThePad ? "on_the_pad"
                                  : neighbour.standing == DeckStanding::kOnTheWay ? "on_the_way"
                                                                                  : "first_in_order"});
  }
  return blockers;
}

// Where it leaves the published descent for its bay, as long as that is ahead of it. Behind a short approach it is the entry
// itself, at the end of the cruise.
[[nodiscard]] const Geodetic* BranchAhead(const Aircraft& aircraft) {
  const auto& descent_index = aircraft.route->descent_index;
  if (!descent_index) return nullptr;
  const Phase& descent = *aircraft.route->phases.at(*descent_index);
  const std::optional<std::int64_t> bay_leg = descent.detail.psu_bay_leg;
  if (!bay_leg || *bay_leg + 2 >= std::ssize(descent.points)) return nullptr;
  const auto index = static_cast<std::int64_t>(*descent_index);
  const bool ahead = aircraft.index + 1 == index ||
                     (aircraft.index == index && aircraft.telemetry->segment_index.value_or(*bay_leg) < *bay_leg);
  return ahead ? &descent.points[static_cast<std::size_t>(*bay_leg)] : nullptr;
}

}  // namespace

// Only where the rules take departures and arrivals as separated: there nobody else compares them. Without pilots nobody could
// stop at the edge.
bool ScenarioEngine::SharesDeckAir() const {
  return pilots && pilots->Abilities().flown_ways && terminal->rules.enabled && terminal->rules.assume_mixed_separated;
}

// As near to the pads of its destination as it may come without its turn. Whoever has a bay waits for it there: from the edge it
// would be sent back to the bay, and from the bay to the edge again.
bool ScenarioEngine::AtDeckEdge(const AircraftPtr& aircraft) {
  if (!SharesDeckAir() || aircraft->external || !aircraft->flight || !aircraft->route->descent_index) return false;
  const PilotPolicy& rules = policy->pilot;
  if (const auto bay = BayAside(*aircraft)) {
    return GreatCircleDistance(bay->target, aircraft->Position()) < kAskAheadS * rules.approach_horizontal_speed_mps;
  }
  if (aircraft->index < static_cast<std::int64_t>(*aircraft->route->descent_index)) return false;
  if (const auto* const found = psu->Waiting().reservations->Find(aircraft->flight->flight_id)) {
    const std::shared_ptr<BayReservation> bay = *found;
    const bool on_the_way = bay->state == BayState::kEnroute || bay->state == BayState::kReturning;
    if (!bay->planned_route || !on_the_way || PlannedBayPassed(aircraft, bay)) return true;
    return GreatCircleDistance(bay->target, aircraft->Position()) < kAskAheadS * rules.approach_horizontal_speed_mps;
  }
  const double reach_m = rules.traffic_horizontal_m + kBrakingRoomS * rules.approach_horizontal_speed_mps;
  const LayoutPtr layout = Layout(aircraft->flight->destination);
  const Geodetic here = aircraft->Position();
  return std::ranges::any_of(layout->fatos, [&](const models::LayoutFato& pad) {
    return GreatCircleDistance(models::LocalToGlobal(*layout->boarding.frame, pad.center->east_m, pad.center->north_m), here) <
           reach_m;
  });
}

// The bay of an arrival that has left its route for it, or stands there, and has not gone on from there yet. Null for all others.
std::shared_ptr<const BayReservation> ScenarioEngine::BayAside(const Aircraft& aircraft) const {
  if (!aircraft.flight || !aircraft.hold || !aircraft.route->descent_index) return nullptr;
  const auto* const found = psu->Waiting().reservations->Find(aircraft.flight->flight_id);
  if (!found || !(*found)->planned_route || (*found)->state == BayState::kEnroute || (*found)->state == BayState::kReturning)
    return nullptr;
  return PastBayLeg(aircraft) ? nullptr : *found;
}

// Whether it is as soon at its bay when it flies straight there as along its route. Then it does not go back to the route before.
bool ScenarioEngine::GoesAside(const AircraftPtr& aircraft, double now_s) {
  const auto bay = BayAside(*aircraft);
  DeckOrder::Stop& told = psu->Deck().StopOf(aircraft->flight->flight_id);
  if (!bay) return told.goes_aside = false;
  if (told.to_bay || told.goes_aside) return true;
  if (now_s - told.aside_looked_s >= kLooksEveryS) {
    told.aside_looked_s = now_s;
    const WayAhead along = AheadOf(*aircraft, aircraft->route, bay->target);
    told.goes_aside = FliesToWait(*aircraft, bay->target)->LastsFor() <= Foresee(along)->LastsFor() + kClearlyLaterS;
  }
  return told.goes_aside;
}

// Whether it goes on straight to its bay although somebody comes near: where it would stand they may come nearer still.
OnTheWayToBay ScenarioEngine::GoesOnToBay(const AircraftPtr& aircraft, const Geodetic& bay, double now_s) {
  DeckOrder::Stop& told = psu->Deck().StopOf(aircraft->flight->flight_id);
  if (now_s - told.to_bay_looked_s < kLooksEveryS) return told.to_bay_now;
  told.to_bay_looked_s = now_s;
  const FlownWayPtr straight = FliesToWait(*aircraft, bay);
  std::vector<Neighbour> others = Around(aircraft, kPassingRangeM, now_s, [](const Aircraft&) { return true; });
  const std::optional<Neighbour> departure = LetsGo(aircraft, straight, now_s);
  if (departure && std::ranges::find(others, departure->aircraft, &Neighbour::aircraft) == others.end())
    others.push_back(*departure);
  const AirLimits limits =
      departure ? LimitsOf(policy->pilot, kSlackS, kCrossingHorizonS) : LimitsOf(policy->pilot, kPassingSlackS, kPassingHorizonS);
  const Meeting goes = FirstMeeting(straight, others, limits);
  const OnTheWayToBay before = std::exchange(told.to_bay_now, OnTheWayToBay::kGoesOn);
  told.waits_for.clear();
  if (std::isinf(goes.in_s)) return told.to_bay_now;
  const Meeting stands = FirstMeeting(Stops(*aircraft, 0.0), others, limits);
  if (StandsBetter(stands, goes) >= (before == OnTheWayToBay::kWaits ? 0 : 1)) {
    told.waits_for = goes.aircraft_id;
    const AircraftPtr& other = fleet->At(goes.aircraft_id);
    told.to_bay_now = other->hold && GroundSpeed(*other) < kStandsMps ? OnTheWayToBay::kGoesAround : OnTheWayToBay::kWaits;
  }
  if (told.to_bay_now != OnTheWayToBay::kGoesAround && std::min(stands.nearness, goes.nearness) > kClearlyNearer) {
    const bool still_free =
        before == OnTheWayToBay::kMovesOver && told.moves_to &&
        std::isinf(FirstMeeting(FliesToWait(*aircraft, *told.moves_to), others, limits).in_s);
    if (!still_free) told.moves_to = PlaceBeside(aircraft, others, limits);
    if (told.moves_to) told.to_bay_now = OnTheWayToBay::kMovesOver;
  }
  return told.to_bay_now;
}

// From its bay it goes on with the rest of the approach, not from where it left its route.
void ScenarioEngine::GoOnFromBay(const AircraftPtr& aircraft) {
  if (!BayAside(*aircraft)) return;
  const std::size_t descent = *aircraft->route->descent_index;
  pilots->ContinueFrom(aircraft->aircraft_id, static_cast<std::int64_t>(descent),
                       *aircraft->route->phases[descent]->detail.psu_bay_leg + 1);
  psu->Deck().StopOf(aircraft->flight->flight_id).goes_on_from_bay = true;
}

// Whoever brakes from its wing keeps its course, past a corner of its route as well. It goes on with the next leg then: back to that
// corner it would fly towards those who come behind it.
void ScenarioEngine::GoOnPastCorner(const AircraftPtr& aircraft) {
  if (StageNow(*aircraft) != FlightStage::kCruise) return;
  const std::vector<Geodetic>& points = aircraft->route->phases.at(static_cast<std::size_t>(aircraft->index))->points;
  const auto corner = static_cast<std::size_t>(aircraft->telemetry->segment_index.value_or(0)) + 1;
  if (corner + 1 >= points.size()) return;
  const LocalOffset here = Relative(points[corner], aircraft->Position()), last = Relative(points[corner - 1], points[corner]),
                    next = Relative(points[corner], points[corner + 1]);
  const double next_m = std::hypot(next[0], next[1]);
  if (next_m < 1.0 || here[0] * last[0] + here[1] * last[1] <= 0.0 || here[0] * next[0] + here[1] * next[1] <= 0.0 ||
      std::abs(here[0] * next[1] - here[1] * next[0]) > kBesideLegM * next_m) {
    return;
  }
  pilots->ContinueFrom(aircraft->aircraft_id, aircraft->index, static_cast<std::int64_t>(corner));
}

// Whether it leaves the published descent for its bay within the next seconds.
bool ScenarioEngine::TurnsOffSoon(const Aircraft& aircraft) const {
  if (aircraft.hold || !aircraft.route) return false;
  const Geodetic* const branch = BranchAhead(aircraft);
  return branch && GreatCircleDistance(aircraft.Position(), *branch) <= kPassAheadS * policy->pilot.approach_horizontal_speed_mps;
}

// The way of an arrival straight on down the published descent, as long as its pilot has not turned off to its bay: the way
// through the bay costs three more stops and two minutes in a hover. Null when there is none, and `shortly_before` it turns off
// at any other time.
RoutePtr ScenarioEngine::WayPastBay(const AircraftPtr& aircraft, bool shortly_before) const {
  const RoutePtr& route = aircraft->route;
  const auto* const found = psu->Waiting().reservations->Find(aircraft->flight->flight_id);
  if (!found || !(*found)->planned_route || !BranchAhead(*aircraft) || (shortly_before && !TurnsOffSoon(*aircraft))) return nullptr;
  const std::size_t index = *route->descent_index;
  const PhasePtr descent = route->phases.at(index);
  const std::int64_t bay_leg = *descent->detail.psu_bay_leg;

  std::vector<Geodetic> points = descent->points;
  const auto seconds = [&](std::size_t from, std::size_t to) {
    double total_s = 0.0;
    for (std::size_t i = from; i < to; ++i) total_s += RouteLegEta(points[i], points[i + 1], descent);
    return total_s;
  };
  const auto leg = static_cast<std::size_t>(bay_leg);
  double detour_s = seconds(leg, leg + 2);
  // The end of its lane comes instead of the bay, if the way back from there does not lead over it anyway.
  const std::vector<Geodetic>& merge = descent->detail.lane_merge;
  const auto after_bay = points.erase(points.begin() + bay_leg + 1);
  const bool over_lane = !merge.empty() && IsSamePlace(*after_bay, merge.front());
  if (!over_lane) points.insert(after_bay, merge.begin(), merge.end());
  detour_s -= seconds(leg, leg + 1 + (over_lane ? 0 : merge.size()));
  PhaseDetail detail = descent->detail;
  detail.psu_rejoin.reset();
  detail.psu_original_entry.reset();
  detail.psu_direct.reset();
  detail.psu_bay_leg.reset();
  detail.psu_inbound.reset();
  PhaseList phases = route->phases;
  phases[index] = std::make_shared<const Phase>(descent->stage_name, descent->label, std::move(points),
                                                foundation::numeric::MaxOf(0.0, descent->duration_s - detour_s),
                                                descent->speed_mps, std::move(detail));
  auto way = std::make_shared<Route>(RouteKey::Of({route->key, "past-bay"}), std::move(phases), route->arrival, route->departure,
                                     route->flight_model);
  way->boarding = route->boarding;
  way->alighting = route->alighting;
  way->direct = route->direct;
  return way;
}

// It flies that way from now on, and its bay is free for others. False when its pilot is past the branch already.
bool ScenarioEngine::PassBay(const AircraftPtr& aircraft, const RoutePtr& way, double now_s) {
  const std::string& flight_id = aircraft->flight->flight_id;
  if (!pilots->Abilities().arrival_replacement || !pilots->CanReplaceArrival(aircraft->aircraft_id) ||
      !pilots->ReplaceArrival(aircraft->aircraft_id, way)) {
    return false;
  }
  const std::string slot = (*psu->Waiting().reservations->Find(flight_id))->slot;
  aircraft->route = way;
  ++aircraft->gate_revision;
  entry_forecasts->Erase(flight_id);
  psu->Waiting().Release(flight_id);
  aircraft->clearance->holding_assignment.reset();
  psu->Deck().StopOf(flight_id).past_bay = true;
  Record(now_s, "holding_passed", aircraft->flight, {{"slot", slot}});
  return true;
}

// An arrival that was let past its bay and has lost its turn before its descent has begun: whether it comes by a bay after all
// from now on, and asks again there. It keeps looking as long as every place is taken.
bool ScenarioEngine::ComesByBayAgain(const AircraftPtr& aircraft, double now_s) {
  const std::string& flight_id = aircraft->flight->flight_id;
  bool& past_bay = psu->Deck().StopOf(flight_id).past_bay;
  if (!past_bay || !pilots->CanReplaceArrival(aircraft->aircraft_id)) return false;
  const std::optional<WaitingRoute> by_bay = BuildWaitingRoute(aircraft, aircraft->flight, aircraft->route, now_s);
  if (!by_bay || !by_bay->reservation) return false;
  if (!pilots->ReplaceArrival(aircraft->aircraft_id, by_bay->route)) {
    psu->Waiting().Release(flight_id);
    return false;
  }
  past_bay = false;
  aircraft->route = by_bay->route;
  ++aircraft->gate_revision;
  entry_forecasts->Erase(flight_id);
  CommitWaitingRoute(by_bay->reservation, aircraft->flight, aircraft->route, now_s);
  return true;
}

// ---- the ways they fly ----

FlownWayPtr ScenarioEngine::Foresee(const WayAhead& ahead, bool stays) const {
  return std::make_shared<const FlownWay>(pilots->FlownWay(ahead, kFarAheadS, policy->pilot),
                                          psu->Deck().Origin(*ahead.observed.position), stays);
}
FlownWayPtr ScenarioEngine::Stands(const Geodetic& place) const {
  const contracts::FlownPlace here{0.0, place};
  return std::make_shared<const FlownWay>(std::span(&here, 1), psu->Deck().Origin(place), true);
}

// It goes on for a moment and flies to the place where it stands then: the one it was told, or as far on as it takes.
FlownWayPtr ScenarioEngine::Stops(const Aircraft& aircraft, double goes_on_s, const std::optional<Geodetic>& place) const {
  const double speed_mps = GroundSpeed(aircraft);
  if (speed_mps < 0.1) return Stands(aircraft.Position());
  return FliesToWait(aircraft, place.value_or(Ahead(aircraft, speed_mps * goes_on_s + BrakingWay(aircraft))), goes_on_s);
}

// Told to wait it still flies on while it brakes, from its wing for more than half a kilometre, and slowly to the place it was
// told from there.
FlownWayPtr ScenarioEngine::ComesToStand(const Aircraft& aircraft) const {
  const std::optional<Geodetic> fix = aircraft.hold ? aircraft.hold->fix : std::nullopt;
  if (GroundSpeed(aircraft) < kStandsMps && (!fix || GreatCircleDistance(aircraft.Position(), *fix) < kStandsWithinM))
    return Stands(aircraft.Position());
  return fix ? FliesToWait(aircraft, *fix) : Stops(aircraft, 0.0);
}

// The way to a place where it waits, by the law its pilot flies there: the velocity it asks for comes down to the speed of a hold
// and turns towards the place by so much in a second, and the aircraft follows that some seconds later. On its wing it brakes on
// its course first.
FlownWayPtr ScenarioEngine::FliesToWait(const Aircraft& aircraft, const Geodetic& place, double goes_on_s) const {
  constexpr double kStep = 0.5;
  constexpr double kDegrees = 180.0 / std::numbers::pi;
  const PilotPolicy& rules = policy->pilot;
  const Geodetic here = aircraft.Position();
  const auto flies = aircraft.telemetry->velocity_ned_mps.value_or(std::array<double, 3>{});
  const FlownWay to(std::array{contracts::FlownPlace{0.0, place}}, here, true);
  const std::array<double, 3> goal = to.PlaceAt(0.0).value();
  const double goal_up_m = place.altitude_m - here.altitude_m;
  // The speed it asks for so far from the place.
  const auto closes_in = [&](double left_m) {
    const double lag_mps = rules.approach_brake_mps2 * kAnswersInS;
    return std::min({rules.hold_speed_mps, rules.approach_gain * left_m,
                     std::sqrt(lag_mps * lag_mps + 2.0 * rules.approach_brake_mps2 * left_m) - lag_mps});
  };
  double north_m = 0.0, east_m = 0.0, up_m = 0.0;
  double north_mps = flies[0], east_mps = flies[1];
  const double speed_mps = std::hypot(north_mps, east_mps);
  const double least_mps = std::min(speed_mps, closes_in(std::hypot(goal[0], goal[1])));
  const double keeps = speed_mps > 0.1 && goes_on_s <= 0.0 ? std::max(least_mps, AskedSpeed(aircraft)) / speed_mps : 1.0;
  double asks_north = north_mps * keeps, asks_east = east_mps * keeps;
  const double rotors_up_s = goes_on_s + RotorsUpIn(aircraft);
  double up_mps = -flies[2];
  const bool climbs = std::abs(up_mps) > kChangesHeightMps;  // or comes down: that does not end at once
  std::vector<contracts::FlownPlace> path{{0.0, here}};
  for (double at_s = kStep; at_s < kFarAheadS; at_s += kStep) {
    const double left_north = goal[0] - north_m, left_east = goal[1] - east_m, left_m = std::hypot(left_north, left_east);
    const double now_mps = std::hypot(north_mps, east_mps);
    if (at_s > goes_on_s) {
      double wants_north = 0.0, wants_east = 0.0;
      if (std::min(now_mps, std::hypot(asks_north, asks_east)) > rules.wing_recover_mps + kOnItsWingMps) {
        wants_north = north_mps / now_mps * rules.hold_speed_mps;
        wants_east = east_mps / now_mps * rules.hold_speed_mps;
      } else if (left_m > 0.1) {
        wants_north = left_north / left_m * closes_in(left_m);
        wants_east = left_east / left_m * closes_in(left_m);
      }
      const double change = std::hypot(wants_north - asks_north, wants_east - asks_east);
      const double share = change > 0.0 ? std::min(1.0, rules.approach_brake_mps2 * kStep / change) : 0.0;
      asks_north += (wants_north - asks_north) * share;
      asks_east += (wants_east - asks_east) * share;
    }
    // It answers by a share in every second, but brakes no harder than it can.
    const double answers = std::hypot(asks_north - north_mps, asks_east - east_mps) / kFollowsInS;
    const double at_most = BrakesAtMost(at_s - rotors_up_s);
    const double follows = kStep / kFollowsInS * (answers > at_most ? at_most / answers : 1.0);
    north_mps += (asks_north - north_mps) * follows;
    east_mps += (asks_east - east_mps) * follows;
    north_m += north_mps * kStep;
    east_m += east_mps * kStep;
    if (climbs) {
      const double wants_mps = std::clamp((goal_up_m - up_m) / kStep, -kChangesHeightMps, kChangesHeightMps);
      if (at_s > goes_on_s) up_mps += std::clamp(wants_mps - up_mps, -kStopsClimbingMps2 * kStep, kStopsClimbingMps2 * kStep);
      up_m += up_mps * kStep;
    } else if (now_mps < rules.hold_speed_mps + 1.0) {
      up_m += std::clamp(goal_up_m - up_m, -kChangesHeightMps * kStep, kChangesHeightMps * kStep);
    }
    Geodetic there = Offset(here, std::atan2(east_m, north_m) * kDegrees, std::hypot(north_m, east_m));
    there.altitude_m = here.altitude_m + up_m;
    path.push_back({at_s, there});
    if (left_m < kStandsWithinM && std::hypot(north_mps, east_mps) < kStandsMps) break;
  }
  return std::make_shared<const FlownWay>(path, psu->Deck().Origin(here), true);
}

// The way it goes on from now when nobody tells it anything else: with its turn, or without a bay, down to its pad, else to its
// bay, where it stays. Whoever waits stays where it is, or flies to its bay if it has left its route for it and does not wait on
// the way there.
FlownWayPtr ScenarioEngine::GoesOn(const AircraftPtr& aircraft, double now_s) {
  DeckOrder::Ahead& known = psu->Deck().AheadOf(aircraft->flight->flight_id);
  const auto aside = HasTurn(*aircraft) ? nullptr : BayAside(*aircraft);
  const bool waits = aircraft->hold && !HasTurn(*aircraft) &&
                     (!aside || psu->Deck().StopOf(aircraft->flight->flight_id).to_bay_now == OnTheWayToBay::kWaits);
  const auto* const bay = HasTurn(*aircraft) ? nullptr : psu->Waiting().reservations->Find(aircraft->flight->flight_id);
  const DeckOrder::Goal goal = waits   ? DeckOrder::Goal::kNowhere
                               : aside ? DeckOrder::Goal::kAside
                               : bay   ? DeckOrder::Goal::kBay
                                       : DeckOrder::Goal::kPad;
  if (!known.way || known.route != aircraft->route || known.goal != goal || now_s - known.looked_s >= kLooksEveryS) {
    known = {now_s, aircraft->route, goal,
             waits   ? ComesToStand(*aircraft)
             : aside ? FliesToWait(*aircraft, aside->target)
                     : Released(aircraft)};
  }
  return known.way;
}
// The same for one that waits, as if it need not.
FlownWayPtr ScenarioEngine::Released(const AircraftPtr& aircraft) const {
  // Told to go on from its bay it does so in its next step. Until then it looks as if it still had to fly back to its route.
  if (HasTurn(*aircraft) && psu->Deck().StopOf(aircraft->flight->flight_id).goes_on_from_bay && !PastBayLeg(*aircraft))
    return Foresee(FromBay(*aircraft, true));
  const auto* const bay = HasTurn(*aircraft) ? nullptr : psu->Waiting().reservations->Find(aircraft->flight->flight_id);
  return Foresee(AheadOf(*aircraft, aircraft->route, bay ? std::optional((*bay)->target) : std::nullopt), bay != nullptr);
}

// The way down of an arrival that gets its turn now.
FlownWayPtr ScenarioEngine::ComesDown(const Aircraft& aircraft) const {
  return Foresee(BayAside(aircraft) ? FromBay(aircraft, true) : AheadOf(aircraft, aircraft.route));
}

// With its turn it stands over its pad, or on the way there, as long as somebody else is on that. For how long, as far as anybody
// can tell; nothing: it goes on.
double ScenarioEngine::WaitsOverPadFor(const Aircraft& aircraft, double now_s) const {
  if (!SharesDeckAir() || !aircraft.hold || !HasTurn(aircraft)) return 0.0;
  const std::string& port = aircraft.flight->destination;
  double waits_s = 0.0;
  for (const HeldResource& item : ActivePadItems()) {
    if (item.vertiport != port || item.holder == aircraft.flight->flight_id ||
        !SameFato(port, aircraft.clearance->fato, item.resource_id))
      continue;
    const auto holder = std::ranges::find_if(
        *fleet, [&](const auto& one) { return one.second->flight && one.second->flight->flight_id == item.holder; });
    if (holder == fleet->end()) continue;
    const Aircraft& other = *holder->second;
    const Permit permit = other.clearance;
    if (other.flight->destination == port && permit && permit->used_s) {
      const double usual_s = OnSkids(other.asset_id, other.aircraft_id) ? kCarriedOffS : kRollsOffS;
      waits_s = std::max(waits_s, StaysOnPadFor(usual_s, now_s - *permit->used_s));
    } else if (other.flight->origin == port) {
      waits_s = std::max(waits_s, other.IsAirborne() || psu->Deck().Leaves(item.holder, now_s) ? kFliesOffS : kNeverS);
    }
  }
  return waits_s;
}

// How much longer an arrival that has stopped on its way for take-offs stands there, until the last of them is past. Nothing: it
// waits for somebody else, or does not wait.
std::optional<double> ScenarioEngine::StandsBackFor(const AircraftPtr& aircraft, double now_s) {
  if (!aircraft->hold || !aircraft->hold->stands_back || HasTurn(*aircraft) || BayAside(*aircraft)) return std::nullopt;
  const AirLimits limits = LimitsOf(policy->pilot, kSlackS, kCrossingHorizonS);
  const FlownWayPtr goes_on = Released(aircraft);
  std::optional<double> stands_s;
  for (const auto& [id, other] : *fleet) {
    if (!other->flight || !other->route || other->failed || other->flight->origin != aircraft->flight->destination) continue;
    const FlightStage stage = StageNow(*other);
    const bool takes_off = other->IsAirborne() ? stage == FlightStage::kTakeoff || stage == FlightStage::kClimb
                                               : psu->Deck().Leaves(other->flight->flight_id, now_s);
    if (!takes_off) continue;
    const FlownWayPtr theirs = other->IsAirborne() ? GoesOn(other, now_s) : Foresee(AheadOf(*other, other->route));
    const TurnGap gap = GapBetween(*theirs, *goes_on, limits, false);
    if (gap.InTheWay()) stands_s = std::max(stands_s.value_or(0.0), gap.from_s);
  }
  return stands_s;
}

// Whether an arrival may be asked to stand back for a take-off for so long: with enough charge left for its own turn afterwards,
// and on its way there only once and not for long. On the ground a wait costs nothing. Whoever has the pad it comes for goes
// first all the same.
bool ScenarioEngine::CanStandBackFor(const Aircraft& arrival, const Aircraft& departure, double waits_s, double now_s) {
  if (HasPadOf(departure, arrival)) return true;
  if (!BayAside(arrival)) {
    const std::string& stood_back_for = psu->Deck().StopOf(arrival.flight->flight_id).stood_back_for;
    if (waits_s > kStandsBackAtMostS || (!stood_back_for.empty() && stood_back_for != departure.flight->flight_id)) return false;
  }
  return !psu->Reserve().RunsLow(arrival.flight->flight_id, now_s + waits_s);
}

// The time to its touchdown when it goes on now, as flown and not as the nominal times have it.
double ScenarioEngine::LandsIn(const AircraftPtr& aircraft, double now_s) { return GoesOn(aircraft, now_s)->LastsFor(); }

// ---- turns ----

// Its turn, and with it the pad: at once, or behind the one that lands there before it. A pad gives one turn at a time: by the
// moments of their turns the aircraft tell who lands first, and of two that got theirs together each might wait for the other.
bool ScenarioEngine::GiveTurn(const AircraftPtr& aircraft, const PadKey& pad, double now_s) {
  const bool just_given = std::ranges::any_of(*fleet, [&](const auto& entry) {
    const Aircraft& other = *entry.second;
    const Permit permit = other.clearance;
    return &other != aircraft.get() && other.flight && other.flight->destination == pad.vertiport && permit &&
           !permit->released_s && permit->final_authorized_s == now_s && SameFato(pad.vertiport, pad.fato, permit->fato);
  });
  if (just_given || !psu->CommitFinalArrival(aircraft->flight->flight_id, now_s, true)) return false;
  psu->Deck().Finish(aircraft->flight->flight_id);
  const double lands_in_s = LandsIn(aircraft, now_s);
  double& usual_s = psu->Deck().PortOf(pad.vertiport).lands_in_s;
  usual_s += kLearns * (lands_in_s - usual_s);
  Record(now_s, "final_arrival_authorized", aircraft->flight,
         {{"vertiport", pad.vertiport}, {"fato", pad.fato}, {"expected_s", lands_in_s}});
  return true;
}

// Its pad is taken out of service: it goes back to a bay and lands on another pad from there.
void ScenarioEngine::GiveTurnBack(const AircraftPtr& aircraft, double now_s) {
  const std::string& flight_id = aircraft->flight->flight_id;
  aircraft->clearance->final_authorized_s.reset();
  aircraft->clearance->approach_started_s.reset();
  ReleasePadsByOwner(flight_id, now_s);
  terminal->Release(flight_id, TerminalOperation::kArrival);
}

// Whether its operator has taken the pad out of service.
bool ScenarioEngine::PadClosed(const PadKey& pad, double now_s) const {
  const VertiportResourceMonitor* const monitor = psu->ResourceMonitor();
  return monitor && monitor->OutOfService(pad.vertiport, contracts::ResourceType::kFato, pad.fato, now_s);
}

// Whether that keeps it from landing there. One that has found no other pad by the time its reserve begins lands all the same.
bool ScenarioEngine::PadClosedTo(const Aircraft& aircraft, const PadKey& pad, double now_s) const {
  return PadClosed(pad, now_s) && psu->Reserve().LevelOf(aircraft.flight->flight_id) == ReserveLevel::kNone;
}

// Whether the pad works and nobody else has it. Out of service it takes one that goes straight down to it already, as hanging
// above it would only cost charge, and one that is down to its reserve.
bool ScenarioEngine::PadTakes(const Aircraft& aircraft, const PadKey& pad, double now_s) const {
  const std::string& flight_id = aircraft.flight->flight_id;
  if (psu->FatoUsable(pad, flight_id, now_s)) return true;
  if (aircraft.external || !HasTurn(aircraft) || !SharesDeckAir() || !PadClosed(pad, now_s)) return false;
  const auto& guidance = aircraft.telemetry->guidance;
  const bool goes_down = guidance && guidance->available && guidance->landing_yaw_mutable == false;
  if (!goes_down && PadClosedTo(aircraft, pad, now_s)) return false;
  const auto& reported = *psu->ResourceMonitor()->Resource(pad.vertiport, contracts::ResourceType::kFato, pad.fato, now_s);
  const auto left_to_it = [&flight_id](const std::optional<std::string>& holder) { return !holder || *holder == flight_id; };
  return left_to_it(reported.occupant_id) && left_to_it(reported.reservation_id);
}

// Whether somebody who had its turn before it has yet to land on the same pad.
bool ScenarioEngine::LandsBehind(const AircraftPtr& aircraft, const PadKey& pad) const {
  const Permit own = aircraft->clearance;
  return std::ranges::any_of(*fleet, [&](const auto& entry) {
    const AircraftPtr& other = entry.second;
    if (other == aircraft || !other->flight || other->flight->destination != pad.vertiport) return false;
    const Permit permit = other->clearance;
    if (!permit || permit->released_s || permit->used_s || !permit->final_authorized_s ||
        !SameFato(pad.vertiport, pad.fato, permit->fato)) {
      return false;
    }
    return std::pair(*permit->final_authorized_s, other->flight->flight_id) <
           std::pair(*own->final_authorized_s, aircraft->flight->flight_id);
  });
}

// Who will still be on its pad when it comes to its last seconds over it: whoever holds the pad, and whoever lands there first.
std::vector<DeckNeighbour> ScenarioEngine::PadKeepers(const AircraftPtr& aircraft, double now_s) {
  std::vector<DeckNeighbour> keepers;
  const Permit permit = aircraft->clearance;
  const std::string& port = aircraft->flight->destination;
  const double free_by_s = LandsIn(aircraft, now_s) - policy->psu.final_guard_s - policy->psu.prediction_buffer_s;
  const std::vector<HeldResource> held = ActivePadItems();
  for (const auto& [id, other] : *fleet) {
    if (other == aircraft || !other->flight || !other->route) continue;
    const std::string& their_id = other->flight->flight_id;
    const bool has_pad = std::ranges::any_of(held, [&](const HeldResource& item) {
      return item.holder == their_id && item.vertiport == port && SameFato(port, permit->fato, item.resource_id);
    });
    const Permit theirs = other->clearance;
    const bool lands = other->flight->destination == port && theirs && !theirs->released_s && theirs->final_authorized_s &&
                       SameFato(port, permit->fato, theirs->fato);
    const bool later =
        lands && permit->final_authorized_s &&
        std::pair(*theirs->final_authorized_s, their_id) > std::pair(*permit->final_authorized_s, aircraft->flight->flight_id);
    if ((!has_pad && !lands) || later) continue;
    const bool leaves = other->flight->origin == port && !lands;
    const bool stands = leaves && !other->IsAirborne();
    const double free_s = leaves ? kFliesOffS
                                 : StaysOnPadFor(OnSkids(other->asset_id, other->aircraft_id) ? kCarriedOffS : kRollsOffS,
                                                 theirs && theirs->used_s ? now_s - *theirs->used_s : -LandsIn(other, now_s));
    if (stands || free_s > free_by_s) {
      keepers.push_back({their_id, other->aircraft_id, leaves ? PadOperation::kDeparture : PadOperation::kArrival,
                         stands ? DeckStanding::kOnThePad : DeckStanding::kUnderWay});
    }
  }
  return keepers;
}

// With its turn it goes down its column behind the one that lands before it, and stops above it only when that one takes longer.
bool ScenarioEngine::PadFreeInTime(const AircraftPtr& aircraft, const PadKey& pad, double now_s) {
  return psu->FatoUsable(pad, ActivePadOwner(pad), now_s) && PadKeepers(aircraft, now_s).empty();
}

// Who goes first. To be asked in every step as long as the aircraft has to wait and nothing else keeps it.
std::vector<DepartureBlocker> ScenarioEngine::DeckBlockers(const AircraftPtr& aircraft, PadOperation operation, double now_s,
                                                           const RoutePtr& way) {
  DeckOrder& order = psu->Deck();
  const std::string& flight_id = aircraft->flight->flight_id;
  const std::string& vertiport = operation == PadOperation::kDeparture ? aircraft->flight->origin : aircraft->flight->destination;
  order.Ask(flight_id, now_s, way ? way : aircraft->route);
  DeckOrder::Port& port = order.PortOf(vertiport);
  if (now_s - port.looked_s >= kLooksEveryS || !port.keeps.contains(flight_id)) PlanDeckAt(vertiport, port, now_s);
  return BlockersOf(port.keeps[flight_id]);
}

// All who matter to one deck now and within the next minutes.
struct ScenarioEngine::DeckScene {
  struct User {
    AircraftPtr aircraft;
    PadOperation operation{};
    DeckStanding standing{};
    std::string pad;   // that of a landing; that of a take-off as long as it stands there
    double ready_s{};  // when it can begin
    FlownWayPtr way;   // from then on
    // An arrival that asks to go straight down past its bay: until it turns off to the bay, and how it comes from there instead.
    double turns_off_s{};
    double by_bay_s{};
    FlownWayPtr by_bay;
    double loses_s{};  // on its way so far, against the shorter one it asked for
  };
  std::vector<User> settled;  // they have had their turn
  std::vector<User> coming;   // arrivals without a turn, on their way to a bay or there; those of other ports that pass as well
  std::vector<User> jobs;     // those who ask for a turn, or will soon
  std::vector<User> keepers;  // of the pads; `ready_s`: when their pad is free, below zero for a landing that is in `settled`
};

ScenarioEngine::DeckScene ScenarioEngine::LookOverDeck(const std::string& vertiport, double now_s) {
  DeckScene scene;
  DeckOrder& order = psu->Deck();
  const LayoutPtr layout = Layout(vertiport);
  const Geodetic centre = models::LocalToGlobal(*layout->boarding.frame, 0.0, 0.0);
  const std::vector<HeldResource> held = ActivePadItems();
  for (const auto& [id, other] : *fleet) {
    if (!other->flight || !other->route || other->failed) continue;
    const models::FlightRow& flight = *other->flight;
    const std::string& their_id = flight.flight_id;
    const Permit permit = other->clearance;
    const bool leaves = flight.origin == vertiport, comes = flight.destination == vertiport;
    const bool landed = comes && permit && permit->used_s;
    const bool airborne = other->IsAirborne();
    const FlightStage stage = StageNow(*other);
    const std::string left_pad = leaves ? PadOf(other->route->departure, flight.departure_fato) : std::string();
    const std::string pad = permit ? permit->fato : flight.arrival_fato;
    const bool asks = order.Asks(their_id, now_s);
    const bool shut = comes && PadClosedTo(*other, {vertiport, pad}, now_s);  // it has to find another pad first
    bool is_job = false;
    if (!airborne && leaves) {
      const std::optional<double> ready_s = asks ? 0.0 : TaxiesFor(*other);
      if (order.Leaves(their_id, now_s)) {
        scene.settled.push_back(
            {other, PadOperation::kDeparture, DeckStanding::kUnderWay, left_pad, 0.0, Foresee(AheadOf(*other, other->route))});
      } else if (ready_s && *ready_s < kSoonS) {
        is_job = true;
        const RoutePtr way = asks ? order.WayOf(their_id) : nullptr;
        scene.jobs.push_back({other, PadOperation::kDeparture, DeckStanding::kAsks, left_pad, *ready_s,
                              Foresee(AheadOf(*other, way ? way : other->route))});
      }
    } else if (airborne && leaves && (stage == FlightStage::kTakeoff || stage == FlightStage::kClimb)) {
      scene.settled.push_back({other, PadOperation::kDeparture, DeckStanding::kUnderWay, {}, 0.0, GoesOn(other, now_s)});
    } else if (airborne && other->route->descent_index && other->route->landing_index && !(permit && permit->used_s)) {
      if (comes && HasTurn(*other)) {
        FlownWayPtr way = GoesOn(other, now_s);
        // Told on its way down to let somebody pass it does not go on at once.
        const bool lets_pass = other->hold && !order.StopOf(their_id).goes_on_from_bay;
        if (const double waits_s = std::max(WaitsOverPadFor(*other, now_s), lets_pass ? kStandsForS : 0.0); waits_s > 0.0)
          way = std::make_shared<const FlownWay>(way->After(waits_s));
        scene.settled.push_back({other, PadOperation::kArrival, DeckStanding::kUnderWay, pad, 0.0, std::move(way)});
      } else if (const auto* const bay = psu->Waiting().reservations->Find(their_id);
                 bay && GreatCircleDistance(other->Position(), centre) < kNearDeckM) {
        // It is in the air as well. That matters to a take-off: the next one does not begin as if it stood back there for good.
        const std::optional<double> back_s = comes ? StandsBackFor(other, now_s) : std::nullopt;
        scene.coming.push_back({other, PadOperation::kArrival, comes ? DeckStanding::kInTheWay : DeckStanding::kOnTheWay, pad, 0.0,
                                back_s ? std::make_shared<const FlownWay>(Released(other)->After(*back_s + kStandsForS))
                                       : GoesOn(other, now_s)});
        const bool stands = other->hold != nullptr, aside = BayAside(*other) != nullptr;
        if (comes && !shut && !asks && (aside || ((!stands || other->hold->stands_back) && FliesToBay(other, *bay)))) {
          const double ready_s = aside ? FliesToWait(*other, (*bay)->target)->LastsFor()
                                       : Released(other)->LastsFor() + (stands ? back_s.value_or(0.0) + kStandsForS : 0.0);
          if (ready_s > 0.0 && ready_s < kSoonS) {
            is_job = true;
            scene.jobs.push_back({other, PadOperation::kArrival, DeckStanding::kAsks, pad, ready_s, Foresee(FromBay(*other))});
          }
        }
      }
      if (comes && !shut && asks && !HasTurn(*other)) {
        is_job = true;
        const RoutePtr way = order.WayOf(their_id);
        scene.jobs.push_back({other, PadOperation::kArrival, DeckStanding::kAsks, pad, 0.0,
                              Foresee(BayAside(*other) ? FromBay(*other, true) : AheadOf(*other, way ? way : other->route))});
        if (const Geodetic* const branch = BranchAhead(*other); branch && way && way != other->route) {
          DeckScene::User& own = scene.jobs.back();
          own.turns_off_s = GreatCircleDistance(other->Position(), *branch) / policy->pilot.approach_horizontal_speed_mps;
          own.by_bay_s = Released(other)->LastsFor();
          own.by_bay = Foresee(FromBay(*other));
        }
      }
    }
    if (is_job) continue;
    // Whoever is still there after the usual time is held up. For how long nobody knows: as long again.
    const auto leaves_pad_in_s = [&](double landed_s) {
      return std::max(OnSkids(other->asset_id, other->aircraft_id) ? kCarriedOffS : kRollsOffS, now_s - landed_s);
    };
    for (const HeldResource& item : held) {
      if (item.holder != their_id || item.vertiport != vertiport) continue;
      const bool stands = leaves && !landed && !airborne && !order.Leaves(their_id, now_s);
      scene.keepers.push_back({other, leaves && !landed ? PadOperation::kDeparture : PadOperation::kArrival,
                               stands ? DeckStanding::kOnThePad : DeckStanding::kUnderWay, item.resource_id,
                               stands              ? kNeverS
                               : leaves && !landed ? kFliesOffS
                               : landed            ? leaves_pad_in_s(*permit->used_s)
                                                   : -1.0,
                               nullptr});
    }
  }
  return scene;
}

// Whether this departure has the pad the other one comes for: it stands there, or is still on its way to it.
bool ScenarioEngine::HasPadOf(const Aircraft& departure, const Aircraft& arrival) const {
  if (departure.IsAirborne() || !departure.route || !arrival.clearance || !arrival.flight ||
      arrival.flight->destination != departure.flight->origin)
    return false;
  return SameFato(departure.flight->origin, PadOf(departure.route->departure, departure.flight->departure_fato),
                  arrival.clearance->fato);
}

// Whether an arrival waits at its bay while a departure has its pad that does not leave yet: it waits there for those who come
// after it, for example, one behind the other, or something is in its way on the ground.
bool ScenarioEngine::WaitsForDepartureOnItsPad(const Aircraft& arrival, double now_s) const {
  const DeckOrder& order = psu->Deck();
  return SharesDeckAir() && order.Asks(arrival.flight->flight_id, now_s) &&
         order.WaitedFor(arrival.flight->flight_id, now_s) >= kKeptWaitingS && DepartureOnItsPad(arrival, now_s);
}

bool ScenarioEngine::DepartureOnItsPad(const Aircraft& arrival, double now_s) const {
  return std::ranges::any_of(*fleet, [&](const auto& one) {
    const Aircraft& other = *one.second;
    return other.flight && HasPadOf(other, arrival) && !psu->Deck().Leaves(other.flight->flight_id, now_s);
  });
}

// The best order of those who ask for the air over a deck, or will soon, and what it comes from.
struct ScenarioEngine::DeckOutlook {
  std::vector<DeckJob> plan;
  std::vector<TurnGap> gaps;                               // from the row to the column
  std::vector<double> apart_s;                             // the same by their ways alone, whoever has to go first
  std::vector<std::vector<const DeckScene::User*>> known;  // whom each settled gap is about
  // The arrivals that stop for a departure, or move over.
  std::vector<std::vector<std::pair<std::string, std::optional<Geodetic>>>> asked;
  DeckPlan best;
};

ScenarioEngine::DeckOutlook ScenarioEngine::OrderDeck(const std::string& vertiport, const DeckScene& scene,
                                                      const DeckOrder::Port& port, double now_s) {
  using User = DeckScene::User;
  DeckOrder& order = psu->Deck();
  const std::vector<User>& jobs = scene.jobs;
  const std::size_t count = jobs.size();
  DeckOutlook outlook;
  std::vector<DeckJob>& plan = outlook.plan;
  std::vector<TurnGap>& gaps = outlook.gaps;
  auto& known = outlook.known;
  auto& asked = outlook.asked;
  plan.resize(count);
  gaps.resize(count * count);
  known.resize(count);
  asked.resize(count);
  const auto gap = [&](std::size_t first, std::size_t second) -> TurnGap& { return gaps[first * count + second]; };
  const auto follows = [&](std::size_t job, const User& other, const TurnGap& from) {
    plan[job].settled.push_back({std::max(from.until_s, -kNeverS), std::min(from.from_s, kNeverS)});
    known[job].push_back(&other);
  };

  const AirLimits limits = LimitsOf(policy->pilot, kSlackS, kFarAheadS);
  const AirLimits near = LimitsOf(policy->pilot, kSlackS, kCrossingHorizonS);
  const double guard_s = policy->psu.final_guard_s + policy->psu.prediction_buffer_s;
  const ReservePriority& reserve = psu->Reserve();
  // A departure that has let others go first for long enough does not wait for somebody who can still stop for it.
  const auto stops_for = [&](const User& own, const User& other, const TurnGap& apart, std::optional<Geodetic>& moves_to) {
    if (own.operation != PadOperation::kDeparture || own.ready_s > 0.0 || !order.Claims(own.aircraft->flight->flight_id, now_s))
      return false;
    // Faster than in its approach it would lose far more than the time it stands.
    if (!NearQueueEntry(other.aircraft) && !BayAside(*other.aircraft)) return false;
    if (GroundSpeed(*other.aircraft) > policy->pilot.approach_horizontal_speed_mps + 2.0) return false;
    if (!CanStandBackFor(*other.aircraft, *own.aircraft, -apart.until_s, now_s)) return false;
    if (std::isinf(FirstMeeting(Stops(*other.aircraft, 0.0), {{own.aircraft, own.way}}, near).in_s)) return true;
    // It waits in its bay, and that is in the way of the departure: it moves over for as long as that takes.
    if (!BayAside(*other.aircraft)) return false;
    std::vector<Neighbour> around =
        Around(other.aircraft, kPassingRangeM, now_s, [&](const Aircraft& one) { return &one != own.aircraft.get(); });
    around.push_back({own.aircraft, own.way});
    moves_to = PlaceBeside(other.aircraft, around, near);
    return moves_to.has_value();
  };
  const auto clears_s = [](const User& user) {
    return OnSkids(user.aircraft->asset_id, user.aircraft->aircraft_id) ? kCarriedOffS : kRollsOffS;
  };
  for (std::size_t job = 0; job < count; ++job) {
    const User& own = jobs[job];
    const bool lands = own.operation == PadOperation::kArrival;
    for (const User& other : scene.settled) follows(job, other, GapBetween(*other.way, *own.way, limits));
    for (std::size_t other = 0; other < job; ++other) {
      gap(other, job) = GapBetween(*jobs[other].way, *own.way, limits);
      gap(job, other) = {-gap(other, job).from_s, -gap(other, job).until_s};
    }
    // A take-off stays clear of those who come to their bays, or pass. A landing does not fly through one that stands on its way.
    for (const User& other : scene.coming) {
      const bool in_the_way = other.standing == DeckStanding::kInTheWay;
      if (other.aircraft == own.aircraft || (lands && !in_the_way)) continue;
      const TurnGap apart = GapBetween(*other.way, *own.way, near, in_the_way);
      // It waits in its bay for the pad this take-off stands on. Only as long as it is on its way there is there anything to
      // wait for.
      if (!lands && in_the_way && SameFato(vertiport, own.pad, other.pad) &&
          apart.from_s >= kNeverS)
        continue;
      if (std::optional<Geodetic> moves_to; apart.InTheWay() && stops_for(own, other, apart, moves_to)) {
        asked[job].emplace_back(other.aircraft->flight->flight_id, moves_to);
        continue;
      }
      follows(job, other, apart);
    }
  }
  // The pad has to be free as well when a landing comes to its last seconds over it.
  for (std::size_t job = 0; job < count; ++job) {
    const User& own = jobs[job];
    if (own.operation != PadOperation::kArrival) continue;
    const double by_s = own.way->LastsFor() - guard_s;
    for (const User& other : scene.settled) {
      if (other.operation == PadOperation::kArrival && SameFato(vertiport, own.pad, other.pad)) {
        follows(job, other, {-kNeverS, other.way->LastsFor() + clears_s(other) - by_s});
      }
    }
    for (const User& other : scene.keepers) {
      if (SameFato(vertiport, own.pad, other.pad) && other.ready_s >= 0.0) follows(job, other, {-kNeverS, other.ready_s - by_s});
    }
    for (std::size_t other = 0; other < count; ++other) {
      if (other == job || !SameFato(vertiport, own.pad, jobs[other].pad)) continue;
      const bool lands = jobs[other].operation == PadOperation::kArrival;
      // Nor does it begin before whoever has the pad first is under way itself: a departure that is late then would stand below
      // it, and the two would wait for each other.
      double& from_s = gap(other, job).from_s;
      from_s = std::max({from_s, 0.0, (lands ? jobs[other].way->LastsFor() + clears_s(jobs[other]) : kFliesOffS) - by_s});
      if (!lands) gap(job, other).from_s = kNeverS;  // it stands on that pad
    }
  }
  for (const TurnGap& between : gaps) outlook.apart_s.push_back(between.from_s);
  // Nobody takes off across the way of a landing whose charge runs low: before that one is over its bay another take-off always
  // fits in, and each of them keeps it from getting there. Whoever has the pad that one comes for goes first all the same.
  const auto in_need = [&](const User& other) {
    return other.operation == PadOperation::kArrival && other.aircraft->flight->destination == vertiport &&
           reserve.RunsLow(other.aircraft->flight->flight_id, now_s);
  };
  for (std::size_t job = 0; job < count; ++job) {
    const User& own = jobs[job];
    if (own.operation != PadOperation::kDeparture || order.GoesFirst(own.aircraft->flight->flight_id, now_s)) continue;
    const auto delays = [&](const User& landing) {
      return in_need(landing) && !HasPadOf(*own.aircraft, *landing.aircraft) &&
             GapBetween(*own.way, *ComesDown(*landing.aircraft), limits).from_s > kNowS;
    };
    for (std::size_t other = 0; other < count; ++other) {
      if (other != job && delays(jobs[other])) gap(job, other).from_s = kNeverS;
    }
    for (const User& other : scene.coming) {
      if (std::ranges::find(jobs, other.aircraft, &User::aircraft) == jobs.end() && delays(other)) {
        follows(job, other, {-kNeverS, kNeverS});
      }
    }
  }
  // Somebody whose bay is in the way of a take-off, or of a landing, goes first. One that has yet to come to its bay leaves time
  // to go before it. Whoever ends a circular wait goes past the others where they stand now: they wait for it.
  for (std::size_t job = 0; job < count; ++job) {
    const AircraftPtr& own = jobs[job].aircraft;
    const bool goes_past = order.GoesFirst(own->flight->flight_id, now_s) && WayIsFree(own, now_s);
    for (std::size_t at = 0; at < known[job].size(); ++at) {
      if (known[job][at]->standing != DeckStanding::kInTheWay || plan[job].settled[at].from_s < kNeverS) continue;
      if (goes_past) {
        plan[job].settled[at] = {};
        continue;
      }
      const auto theirs = std::ranges::find(jobs, known[job][at]->aircraft, &User::aircraft);
      if (theirs == jobs.end()) continue;
      const auto other = static_cast<std::size_t>(theirs - jobs.begin());
      const bool in_time = plan[job].settled[at].until_s > kNowS;
      plan[job].settled[at] = {};
      if (in_time) continue;
      if (gap(other, job).from_s < kNeverS) gap(job, other).from_s = kNeverS;  // else this one is in the way of the other as well
    }
  }
  // So does whoever stands in the way of somebody to its bay: that one is not there before, however soon it seems to be.
  for (std::size_t job = 0; job < count; ++job) {
    if (jobs[job].operation != PadOperation::kArrival || jobs[job].ready_s <= 0.0) continue;
    const DeckOrder::Stop& told = order.StopOf(jobs[job].aircraft->flight->flight_id);
    if (told.waits_for.empty() || now_s - told.to_bay_looked_s > 2.0 * kLooksEveryS) continue;
    for (std::size_t other = 0; other < count; ++other) {
      if (jobs[other].aircraft->aircraft_id == told.waits_for && jobs[other].operation == PadOperation::kArrival &&
          jobs[other].ready_s <= 0.0 && gap(other, job).from_s < kNeverS) {
        gap(job, other).from_s = kNeverS;
      }
    }
  }
  std::vector<std::size_t> before;
  for (std::size_t job = 0; job < count; ++job) {
    const User& own = jobs[job];
    const std::string& flight_id = own.aircraft->flight->flight_id;
    const bool lands = own.operation == PadOperation::kArrival;
    DeckJob& one = plan[job];
    one.ready_s = own.ready_s;
    one.waited_s = own.loses_s + (own.ready_s > 0.0 ? 0.0 : order.WaitedFor(flight_id, now_s));
    const bool runs_low = lands && reserve.RunsLow(flight_id, now_s);
    const bool runs_out = runs_low && reserve.BeginsBy(flight_id) - now_s <= kRunsOutWithinS;
    one.weight = !lands ? 1.0 : runs_out ? 20.0 : runs_low ? 5.0 : 1.5;
    if (order.GoesFirst(flight_id, now_s)) one.weight *= kGoesFirstWeight;
    one.patience_s = lands ? 120.0 : 180.0;
    if (lands) {
      one.low_s = reserve.KeepsReserveUntil(flight_id) - now_s;
      one.due_s = reserve.BeginsBy(flight_id) - now_s - kDueMarginS;
      // Whoever would come down on its reserve has the next turn, even if somebody else would be faster.
      if (runs_low) one.due_s = std::min(one.due_s, 0.0);
      if (own.by_bay) one.due_s = std::min(one.due_s, own.turns_off_s);
    }
  }
  // Two landings may begin shortly one after the other, or else the second has to wait until the first is down. Nobody takes
  // that risk with one whose charge runs low: it begins first, however much time there seems to be until its pad is free.
  const auto more_urgent = [&](std::size_t one, std::size_t other) {
    const auto begins_by_s = [&](std::size_t job) { return reserve.BeginsBy(jobs[job].aircraft->flight->flight_id); };
    return in_need(jobs[one]) && jobs[one].ready_s <= 0.0 && begins_by_s(one) < begins_by_s(other);
  };
  for (std::size_t job = 0; job < count; ++job) {
    for (std::size_t other = 0; other < count; ++other) {
      if (other != job && more_urgent(job, other)) gap(job, other).from_s = std::max(gap(job, other).from_s, 0.0);
    }
  }
  if (port.order.size() == count) {
    for (const std::string& flight_id : port.order) {
      const auto found =
          std::ranges::find_if(jobs, [&](const User& user) { return user.aircraft->flight->flight_id == flight_id; });
      if (found != jobs.end()) before.push_back(static_cast<std::size_t>(found - jobs.begin()));
    }
    if (before.size() != count) before.clear();
  }
  outlook.best = PlanDeck(plan, gaps, before);
  return outlook;
}

// The order of all who use the air over one deck within the next minutes, and whom each that asks waits for.
void ScenarioEngine::PlanDeckAt(const std::string& vertiport, DeckOrder::Port& port, double now_s) {
  using User = DeckScene::User;
  DeckOrder& order = psu->Deck();
  DeckScene scene = LookOverDeck(vertiport, now_s);
  DeckOutlook outlook = OrderDeck(vertiport, scene, port, now_s);
  port.keeps.clear();
  // Straight down past its bay an arrival has the deck for itself from the moment it turns in. It saves two minutes with that,
  // and those who stand ready may wait for longer. It comes by its bay when all of them together lose less then.
  for (std::size_t job = 0; job < scene.jobs.size(); ++job) {
    if (!scene.jobs[job].by_bay) continue;
    DeckScene instead = scene;
    User& comes = instead.jobs[job];
    const std::string& flight_id = comes.aircraft->flight->flight_id;
    comes.loses_s = order.WaitedFor(flight_id, now_s) + comes.by_bay->LastsFor() - comes.way->LastsFor();
    comes.ready_s = comes.by_bay_s;
    comes.way = std::exchange(comes.by_bay, nullptr);
    DeckOutlook by_bay = OrderDeck(vertiport, instead, port, now_s);
    if (by_bay.best.order.front() == job || outlook.best.cost <= by_bay.best.cost) continue;
    std::vector<DeckNeighbour>& keeps = port.keeps[flight_id];
    for (const std::size_t one : by_bay.best.order) {
      if (one == job) break;
      const User& other = instead.jobs[one];
      keeps.push_back({other.aircraft->flight->flight_id, other.aircraft->aircraft_id, other.operation, other.standing});
    }
    scene = std::move(instead);
    outlook = std::move(by_bay);
  }
  const std::vector<User>& jobs = scene.jobs;
  const std::size_t count = jobs.size();
  const auto& [plan, gaps, apart_s, known, asked, best] = outlook;
  for (std::size_t first = 0; first < count; ++first) {
    for (std::size_t second = 0; second < count; ++second) {
      if (second == first) continue;
      const User &one = jobs[first], &other = jobs[second];
      port.spacing.Learn(one.operation == PadOperation::kArrival, other.operation == PadOperation::kArrival,
                         SameFato(vertiport, one.pad, other.pad), apart_s[first * count + second]);
    }
  }

  port.looked_s = now_s;
  port.order.clear();
  for (const std::size_t job : best.order) port.order.push_back(jobs[job].aircraft->flight->flight_id);
  const auto place = [&](std::size_t job) { return std::ranges::find(best.order, job) - best.order.begin(); };
  for (std::size_t job = 0; job < count; ++job) {
    const std::string& flight_id = jobs[job].aircraft->flight->flight_id;
    if (jobs[job].ready_s > 0.0) continue;
    std::vector<DeckNeighbour>& keeps = port.keeps[flight_id];
    const auto name = [&](const User& other) {
      const std::string& their_id = other.aircraft->flight->flight_id;
      if (std::ranges::find(keeps, their_id, &DeckNeighbour::flight_id) == keeps.end()) {
        keeps.push_back({their_id, other.aircraft->aircraft_id, other.operation, other.standing});
      }
    };
    if (best.start_s[job] <= kNowS) {
      // Of two that may go to the same pad now, one behind the other, the first one has its turn before the second gets it. A
      // landing also waits for a departure on its pad that cannot leave at all now: below it that one would never get away.
      const bool lands = jobs[job].operation == PadOperation::kArrival;
      for (std::size_t other = 0; other < count; ++other) {
        if (other == job || !SameFato(vertiport, jobs[job].pad, jobs[other].pad)) continue;
        if (place(other) < place(job) || (lands && jobs[other].operation == PadOperation::kDeparture)) name(jobs[other]);
      }
      if (!keeps.empty()) continue;
      for (const auto& [their_id, moves_to] : asked[job]) {
        DeckOrder::Stop& stop = order.StopOf(their_id);
        stop.lets_go = flight_id;
        stop.lets_go_s = now_s;
        if (moves_to) {
          stop.moves_to = moves_to;
          stop.to_bay_now = OnTheWayToBay::kMovesOver;
        }
      }
      continue;
    }
    bool only_coming = true;
    for (std::size_t at = 0; at < known[job].size(); ++at) {
      if (!plan[job].settled[at].InTheWay()) continue;
      const DeckStanding standing = known[job][at]->standing;
      only_coming = only_coming && (standing == DeckStanding::kInTheWay || standing == DeckStanding::kOnTheWay);
      name(*known[job][at]);
    }
    for (std::size_t other = 0; other < count; ++other) {
      if (other == job || place(other) > place(job) || best.start_s[other] + gaps[other * count + job].from_s <= kNowS) continue;
      only_coming = false;
      name(jobs[other]);
    }
    if (keeps.empty()) {  // it would begin between two others
      for (std::size_t at = 0; at < known[job].size(); ++at) {
        if (std::abs(plan[job].settled[at].from_s - best.start_s[job]) < 1.0e-6) name(*known[job][at]);
      }
    } else if (only_coming) {
      // As long as it stands there, those who come for its pad gain nothing by going first.
      const auto comes_for_its_pad = [&](const User& other) { return HasPadOf(*jobs[job].aircraft, *other.aircraft); };
      const bool wanted =
          std::ranges::any_of(scene.jobs, comes_for_its_pad) || std::ranges::any_of(scene.coming, comes_for_its_pad);
      order.Claim(flight_id, now_s, wanted ? 0.0 : kPatienceS);
    }
  }
}

// How long it still taxies to its pad, and until the robot that carries it there has driven off; nothing as long as it stands at
// its gate.
std::optional<double> ScenarioEngine::TaxiesFor(const Aircraft& aircraft) const {
  if (!aircraft.ground || StageNow(aircraft) != FlightStage::kGateOut || aircraft.ground->distance_m <= 0.0) return std::nullopt;
  const PhasePtr& taxi = aircraft.route->phases.at(static_cast<std::size_t>(aircraft.index));
  const double taxies_s = std::max(0.0, taxi->duration_s - aircraft.elapsed);
  return std::max(1.0, taxies_s + (aircraft.ground->carrier ? aircraft.ground->carrier->LeavesInS() : 0.0));
}

// An arrival on its way to its bay, as it goes on from there, or from where it is now.
WayAhead ScenarioEngine::FromBay(const Aircraft& aircraft, bool from_here) const {
  WayAhead ahead = AheadOf(aircraft, aircraft.route);
  const Route& route = *aircraft.route;
  const std::size_t descent = route.descent_index.value();
  const auto& points = route.phases.at(descent)->points;
  const std::optional<std::int64_t> bay_leg = route.phases[descent]->detail.psu_bay_leg;
  const std::int64_t leg = bay_leg ? std::min<std::int64_t>(*bay_leg + 1, std::ssize(points) - 1) : 0;
  ahead.observed.first_index = static_cast<std::int64_t>(descent);
  ahead.observed.segment_index = leg;
  if (from_here) return ahead;
  ahead.observed.position = points[static_cast<std::size_t>(leg)];
  ahead.observed.velocity_ned_mps = std::array<double, 3>{};
  return ahead;
}

// ---- who gives way on the way there ----

// The others in the air around it that `matters` names, and how they go on.
std::vector<ScenarioEngine::Neighbour> ScenarioEngine::Around(const AircraftPtr& aircraft, double range_m, double now_s,
                                                              const std::function<bool(const Aircraft&)>& matters) {
  std::vector<Neighbour> neighbours;
  const Geodetic here = aircraft->Position();
  for (const auto& [id, other] : *fleet) {
    if (other == aircraft || !other->flight || !other->route || other->failed || !other->IsAirborne() ||
        !other->route->landing_index || GreatCircleDistance(other->Position(), here) > range_m || !matters(*other)) {
      continue;
    }
    neighbours.push_back({other, SeenFromOthers(other, *aircraft, now_s)});
  }
  return neighbours;
}

// How it moves over to the right side of its corridor from where it is now. The way it is seen to go on leads straight to the end
// of its leg, or back to the middle first when it is on its rotors.
RightSide ScenarioEngine::KeepsRight(const Aircraft& aircraft, double right_m, double until_s) const {
  const double now_m = psu->Deck().MotionOf(aircraft.flight->flight_id).right_m;
  if (now_m <= 0.0) return {right_m, until_s};
  const std::vector<Geodetic>& points = aircraft.route->phases.at(static_cast<std::size_t>(aircraft.index))->points;
  const std::int64_t next =
      std::clamp<std::int64_t>(aircraft.telemetry->segment_index.value_or(0) + 1, 0, std::ssize(points) - 1);
  const double left_m = GreatCircleDistance(aircraft.Position(), points[static_cast<std::size_t>(next)]);
  const double back_s = std::max(1.0, left_m / std::max(1.0, aircraft.speed_mps));
  return {right_m, until_s, now_m, aircraft.speed_mps < policy->pilot.wing_stall_mps ? std::min(back_s, kBackOnItsWayS) : back_s};
}

// The way it goes on. One on its rotors that slows down for somebody hardly moves until that one has gone by. On its wing it
// comes later to all that lies farther on. The one it slows down for keeps out of that: of the two only one gives way, and that
// one goes on with it (PaceFor).
FlownWayPtr ScenarioEngine::SeenFromOthers(const AircraftPtr& aircraft, const Aircraft& by, double now_s) {
  FlownWayPtr way = GoesOn(aircraft, now_s);
  if (const double waits_s = WaitsOverPadFor(*aircraft, now_s); waits_s > 0.0)
    return std::make_shared<const FlownWay>(way->After(waits_s));
  const DeckOrder::Stop& stop = psu->Deck().StopOf(aircraft->flight->flight_id);
  // One that comes past somebody on the right side of its corridor, or keeps to the right as its pilot sees fit, flies there.
  // Whoever thinks that it is still in the middle moves right into its way.
  const double past_m = ComesPastAt(aircraft, now_s);
  const Instruction& told = *aircraft->instruction;
  const double keeps_m = aircraft->hold || told.action != "avoid_right" ? 0.0 : told.right_m.value_or(0.0);
  const double until_s = past_m > 0.0 ? stop.comes_past_until_s - now_s : keeps_m > 0.0 ? kKeepsRightS : 0.0;
  if (const RightSide moves = KeepsRight(*aircraft, std::max(past_m, keeps_m), until_s); moves.right_m + moves.now_m > 0.0)
    way = std::make_shared<const FlownWay>(way->ToTheRight(moves));
  if (aircraft->hold || stop.pace >= 1.0 || now_s - stop.paced_s >= kStillAsksS) return way;
  if (aircraft->speed_mps < policy->pilot.wing_stall_mps) return std::make_shared<const FlownWay>(way->After(stop.loses_s));
  if (stop.traffic_id == by.aircraft_id) return way;
  return std::make_shared<const FlownWay>(way->Slower(stop.loses_s, stop.loses_until_s - now_s));
}

// Whom it meets first on this way, and for how long the way keeps them apart. Infinite: it comes past everybody. Whoever it would
// meet only when the forecasts are wrong comes far behind anybody it is sure to meet.
ScenarioEngine::Meeting ScenarioEngine::FirstMeeting(const FlownWayPtr& own, const std::vector<Neighbour>& others,
                                                     const AirLimits& limits) {
  AirLimits exact = limits;
  exact.slack_s = exact.slack_growth = 0.0;
  Meeting first;
  for (const Neighbour& other : others) {
    double in_s = MeetsIn(*own, *other.way, limits);
    if (std::isinf(in_s)) continue;
    if (const double surely_s = MeetsIn(*own, *other.way, exact); std::isinf(surely_s)) {
      in_s += kUnlikelyS;
    } else {
      in_s = surely_s;
    }
    first.nearness += NearnessOf(*own, *other.way, exact);
    if (in_s < first.in_s) first = {in_s, other.aircraft->aircraft_id, first.nearness};
  }
  return first;
}

int ScenarioEngine::StandsBetter(const Meeting& stands, const Meeting& goes) {
  if (std::isinf(stands.in_s)) return 1;
  if (std::abs(stands.nearness - goes.nearness) > kClearlyNearer) return stands.nearness < goes.nearness ? 1 : -1;
  if (std::abs(stands.in_s - goes.in_s) > kClearlyLaterS) return stands.in_s > goes.in_s ? 1 : -1;
  return 0;
}

// The way it takes when it is let go first: down to its pad, when that is what it waits for. Null: it does not wait for the air.
FlownWayPtr ScenarioEngine::GoesFirstOn(const AircraftPtr& aircraft, double now_s) const {
  if (!aircraft->flight || !aircraft->route || !aircraft->route->landing_index) return nullptr;
  const bool asks = psu->Deck().Asks(aircraft->flight->flight_id, now_s);
  if (!aircraft->IsAirborne()) return asks ? Foresee(AheadOf(*aircraft, aircraft->route)) : nullptr;
  return SharesDeckAir() && !aircraft->external && asks && !HasTurn(*aircraft) ? ComesDown(*aircraft) : Released(aircraft);
}

// Who is in that way, of those who move and of those who stand. Two that wait for each other often stand beside each other's ways,
// each a little nearer than the limit: past somebody who stands there and waits it goes at a smaller distance.
std::vector<ScenarioEngine::Neighbour> ScenarioEngine::InTheWayOf(const AircraftPtr& aircraft, double now_s) {
  const FlownWayPtr way = GoesFirstOn(aircraft, now_s);
  const AirLimits limits = LimitsOf(policy->pilot, 0.0, kPassingHorizonS);
  AirLimits past = limits;
  if (SharesDeckAir()) past.horizontal_m = kPastM;
  std::vector<Neighbour> others = Around(aircraft, kPassingRangeM, now_s, [](const Aircraft&) { return true; });
  std::erase_if(others, [&](const Neighbour& other) {
    return std::isinf(FirstMeeting(way, {other}, StandsAndWaits(*other.aircraft) ? past : limits).in_s);
  });
  return others;
}

// Whether nobody is.
bool ScenarioEngine::WayIsFree(const AircraftPtr& aircraft, double now_s) {
  return GoesFirstOn(aircraft, now_s) && InTheWayOf(aircraft, now_s).empty();
}

// Whether those who stand in its way and wait, all of them in the same circle, can move over for it. They do so at once and stay
// there until it is past.
bool ScenarioEngine::MakesRoomFor(const AircraftPtr& aircraft, const std::vector<std::string>& members, double now_s) {
  const FlownWayPtr way = GoesFirstOn(aircraft, now_s);
  if (!way) return false;
  std::vector<std::pair<AircraftPtr, Geodetic>> moves;
  for (const Neighbour& other : InTheWayOf(aircraft, now_s)) {
    if (!StandsAndWaits(*other.aircraft) || other.aircraft->external ||
        !std::ranges::binary_search(members, other.aircraft->aircraft_id))
      return false;
    std::vector<Neighbour> around =
        Around(other.aircraft, kPassingRangeM, now_s, [&](const Aircraft& one) { return &one != aircraft.get(); });
    around.push_back({aircraft, way});
    std::optional<Geodetic> place = PlaceBeside(other.aircraft, around, LimitsOf(policy->pilot, kSlackS, kCrossingHorizonS));
    if (!place) place = PlaceOffTheWayOf({aircraft, way}, other.aircraft, now_s);
    if (!place) return false;
    moves.emplace_back(other.aircraft, *place);
  }
  for (const auto& [other, place] : moves) {
    DeckOrder::Stop& stop = psu->Deck().StopOf(other->flight->flight_id);
    stop.steps_aside = place;
    stop.steps_aside_s = now_s;
    stop.makes_room_until_s = now_s + kMakesRoomForS;
    stop.traffic_id = aircraft->aircraft_id;
  }
  return !moves.empty();
}

// What an aircraft does that is told to give way. A pilot sees straight ahead only; along the routes many who seem to meet do
// not, and one that stops may stop in the way of the other.
GivingWay ScenarioEngine::GivesWay(const AircraftPtr& aircraft, double now_s) {
  if (!SharesDeckAir() || aircraft->external || !aircraft->flight || !aircraft->route->landing_index) return GivingWay::kStops;
  DeckOrder::Stop& told = psu->Deck().StopOf(aircraft->flight->flight_id);
  if (now_s - told.gave_way_s < kLooksEveryS) return told.way;
  const bool stops_already = told.way == GivingWay::kStops && now_s - told.gave_way_s < kStillAsksS;
  told.gave_way_s = now_s;
  if (psu->Deck().GoesFirst(aircraft->flight->flight_id, now_s) && WayIsFree(aircraft, now_s))
    return told.way = GivingWay::kPasses;
  const std::vector<Neighbour> others = Around(aircraft, kPassingRangeM, now_s, [](const Aircraft&) { return true; });
  // Whoever stops already goes on only when it clearly comes past.
  const AirLimits limits = LimitsOf(policy->pilot, stops_already ? kSlackS : kPassingSlackS, kPassingHorizonS);
  const FlownWayPtr goes_on = aircraft->hold ? Released(aircraft) : GoesOn(aircraft, now_s);
  const Meeting flies = FirstMeeting(goes_on, others, limits);
  if (std::isinf(flies.in_s)) return told.way = GivingWay::kPasses;
  // Somebody may come past where it would stand, from behind for example. Then it goes on for as long as that keeps them apart.
  // One that comes past somebody else does not turn off beside them.
  const bool comes_past = now_s - told.comes_past_s < kStillAsksS;
  const Meeting stands = FirstMeeting(Stops(*aircraft, 0.0), others, limits);
  if (SlowsBetter(*aircraft, *goes_on, stands, others, limits)) return told.way = GivingWay::kGoesOn;
  return told.way = StandsBetter(stands, flies) < (comes_past ? 1 : 0) ? GivingWay::kGoesOn : GivingWay::kStops;
}

// Whether its own approach keeps it farther apart than a stop from where it is. On its wing an aircraft stops slowly; at the
// end of its cruise its rotors turn back and brake it twice as hard. It stops then, once it is slow.
bool ScenarioEngine::SlowsBetter(const Aircraft& aircraft, const FlownWay& goes_on, const Meeting& stands,
                                 const std::vector<Neighbour>& others, const AirLimits& limits) const {
  if (std::isinf(stands.in_s) || GroundSpeed(aircraft) < policy->pilot.wing_stall_mps) return false;
  const double slow_mps = policy->pilot.approach_horizontal_speed_mps + kHoldsItsSpeedMps;
  const double stands_s = goes_on.FasterFor(slow_mps) + ReactsIn(slow_mps) + slow_mps / (2.0 * policy->pilot.approach_brake_mps2);
  return StandsBetter(FirstMeeting(std::make_shared<const FlownWay>(goes_on.Until(stands_s)), others, limits), stands) >= 0;
}

// Whether one slows down for the sake of the other already.
bool ScenarioEngine::SlowsFor(const std::string& aircraft_id, const std::string& other_id, double now_s) {
  const AircraftPtr* const one = fleet->Find(aircraft_id);
  if (!one || !(*one)->flight || (*one)->hold) return false;
  const DeckOrder::Stop& stop = psu->Deck().StopOf((*one)->flight->flight_id);
  return stop.pace < 1.0 && now_s - stop.paced_s < kStillAsksS && stop.traffic_id == other_id;
}

// Where a place is on the way it flies, or on its course while it has no way before it.
std::optional<OnTheWay> ScenarioEngine::AheadOnItsWay(const Neighbour& own, const Geodetic& place, double within_m,
                                                      double beside_m) const {
  const Geodetic here = own.aircraft->Position();
  if (own.way && own.way->LastsFor() > kStillGoesOnS) return own.way->Passes(place, psu->Deck().Origin(here), within_m, beside_m);
  const auto flies = own.aircraft->telemetry->velocity_ned_mps.value_or(std::array<double, 3>{});
  const double speed_mps = std::hypot(flies[0], flies[1]);
  if (speed_mps < kStandsMps) return std::nullopt;
  const LocalOffset at = Relative(here, place);
  const double ahead_m = (at[0] * flies[0] + at[1] * flies[1]) / speed_mps,
               side_m = std::abs(at[0] * flies[1] - at[1] * flies[0]) / speed_mps;
  if (ahead_m <= 0.0 || ahead_m > within_m || side_m >= beside_m) return std::nullopt;
  return OnTheWay{ahead_m, side_m, {flies[0] / speed_mps, flies[1] / speed_mps}};
}

// How fast it may come up behind another one on its own way, round its corners too. That one may slow down as far as its wing
// carries it at any time, and where its approach begins it nearly stops, which its known way tells long before: whoever is
// faster needs the room to become as slow. Infinite: nobody flies ahead of it. `stands_too`: nor waits there for the same port,
// where there is no room to come past.
double ScenarioEngine::FollowsAt(const Neighbour& follower, const Neighbour& other, bool stands_too) const {
  constexpr double kFree = std::numeric_limits<double>::infinity();
  const PilotPolicy& rules = policy->pilot;
  const Aircraft &own = *follower.aircraft, &leader = *other.aircraft;
  const auto motion = [](const Aircraft& one) { return one.telemetry->velocity_ned_mps.value_or(std::array<double, 3>{}); };
  const std::array<double, 3> flies = motion(own), leads = motion(leader);
  const double speed_mps = std::hypot(flies[0], flies[1]), their_mps = std::hypot(leads[0], leads[1]);
  if (speed_mps < kStandsMps) return kFree;
  const bool stands = their_mps < kStandsMps;
  if (stands && !(stands_too && leader.hold && leader.flight->destination == own.flight->destination)) return kFree;
  const double stops_in_m = speed_mps * speed_mps / (2.0 * kSlowsMps2) + rules.traffic_horizontal_m;
  const std::optional<OnTheWay> at =
      AheadOnItsWay(follower, leader.Position(), std::max(kFollowsWithinM, stops_in_m), rules.traffic_horizontal_m);
  if (!at || at->ahead_m <= 0.0) return kFree;
  const double same_way_mps = at->heads[0] * leads[0] + at->heads[1] * leads[1];
  if (!stands && same_way_mps < their_mps * std::cos(kFollowsWithinDeg * std::numbers::pi / 180.0)) return kFree;
  const double ahead_m = at->ahead_m;
  // Above or below it, and not only now: the two ways may lead to the same height before it has come up to the other one.
  const double higher_m = leader.Position().altitude_m - own.Position().altitude_m;
  const double comes_up_s = std::clamp((ahead_m - rules.traffic_horizontal_m) / std::max(1.0, speed_mps - same_way_mps),
                                       kFollowsHorizonS, kPacingHorizonS);
  const auto keeps_above = [&] {
    if (std::abs(higher_m) < rules.traffic_vertical_m) return false;
    for (double at_s = kStillGoesOnS;; at_s += kStillGoesOnS) {
      const auto mine = follower.way ? follower.way->PlaceAt(at_s) : std::nullopt;
      const auto theirs = other.way ? other.way->PlaceAt(at_s) : std::nullopt;
      const double then_m =
          mine && theirs ? (*theirs)[2] - (*mine)[2] : higher_m - (leads[2] - flies[2]) * std::min(at_s, kFollowsHorizonS);
      if (higher_m * then_m <= 0.0 || std::abs(then_m) < rules.traffic_vertical_m) return false;
      if (at_s >= comes_up_s) return true;
    }
  };
  if (keeps_above()) return kFree;
  const auto within = [&](double room_m) {
    return std::sqrt(2.0 * kSlowsMps2 * std::max(0.0, room_m - rules.traffic_horizontal_m));
  };
  const double on_wing_mps = pilots->SlowestOnWing(*leader.route, rules);
  if (their_mps < on_wing_mps) return within(ahead_m);
  const double goes_on_s = std::max(0.0, other.way->FasterFor(on_wing_mps) - kFollowsHorizonS);
  return std::min(on_wing_mps + within(ahead_m), within(ahead_m + other.way->MeanSpeed(goes_on_s) * goes_on_s));
}

// Whether it flies behind the other one on the same way and is able to keep its distance: on its rotors always, on its wing as
// long as that carries it.
bool ScenarioEngine::KeepsBehind(const Neighbour& follower, const Neighbour& other) const {
  const double follows_mps = FollowsAt(follower, other);
  const Aircraft& own = *follower.aircraft;
  return !std::isinf(follows_mps) &&
         (own.speed_mps < policy->pilot.wing_stall_mps || follows_mps >= pilots->SlowestOnWing(*own.route, policy->pilot));
}

namespace {

// How far to the right of its corridor it may fly here.
[[nodiscard]] double RightRoom(const Aircraft& aircraft) {
  return std::min(kFarRightM,
                  aircraft.route->phases.at(static_cast<std::size_t>(aircraft.index))->detail.right_room_m.value_or(0.0));
}

}  // namespace

// How far to the right it flies to come past somebody; 0: it does not.
double ScenarioEngine::ComesPastAt(const AircraftPtr& aircraft, double now_s) {
  if (!SharesDeckAir() || aircraft->external || !aircraft->flight || aircraft->hold) return 0.0;
  if (now_s - psu->Deck().StopOf(aircraft->flight->flight_id).comes_past_s >= kStillAsksS) return 0.0;
  return RightRoom(*aircraft);
}

// Whether it comes nearer to the other one so far to the right of its way than on it.
bool ScenarioEngine::MovesIntoTheWay(const AircraftPtr& aircraft, const std::string& other_id, double right_m, double now_s) {
  const AircraftPtr* const other = fleet->Find(other_id);
  if (!SharesDeckAir() || aircraft->external || !aircraft->flight || !other || !(*other)->flight || !(*other)->IsAirborne()) {
    return false;
  }
  const AirLimits soon = LimitsOf(policy->pilot, kPassingSlackS, kMovesRightWithinS);
  const FlownWayPtr own = GoesOn(aircraft, now_s), theirs = SeenFromOthers(*other, *aircraft, now_s);
  // One that keeps to the right already does so until that is clearly worse: the other one answers to what it does.
  const double wider_m = aircraft->instruction->action == "avoid_right" ? kClearlyWiderM : 0.0;
  const FlownWayPtr moves = MovesOn(**other, now_s);
  const auto apart_at = [&](const RightSide& keeps) {
    const FlownWay flies = own->ToTheRight(keeps);
    return std::min(ApartFrom(flies, *theirs, soon), ApartFrom(flies, *moves, soon));
  };
  return apart_at(KeepsRight(*aircraft, right_m, kMovesRightWithinS)) < apart_at(KeepsRight(*aircraft, 0.0, 0.0)) - wider_m;
}

// By how much an aircraft slows down that would come too close to another one farther on: it loses the few seconds they lack in
// good time. Its pilot, who sees straight ahead only, notices that at the corner where the other one is slow already. Of two it
// is the one that has to lose less.
double ScenarioEngine::PaceFor(const AircraftPtr& aircraft, double now_s) {
  if (!SharesDeckAir() || aircraft->external || !aircraft->flight || !aircraft->route->landing_index) return 1.0;
  const PilotPolicy& rules = policy->pilot;
  const auto slowest = [&](const Aircraft& one) { return pilots->SlowestOnWing(*one.route, rules); };
  const auto slows_already = [&](const Aircraft& one) {
    const DeckOrder::Stop& stop = psu->Deck().StopOf(one.flight->flight_id);
    return stop.pace < 1.0 && now_s - stop.paced_s < kStillAsksS;
  };
  // On its wing, or on its rotors in a narrow bend; not in between, and not in its approach. On its rotors it goes on until it
  // hardly moves, but nobody who comes from his column is stopped there: on its climb it slows down when the pads are behind it.
  const auto may_slow = [&](const Aircraft& one) {
    const FlightStage stage = StageNow(one);
    if (one.hold || (stage != FlightStage::kCruise && stage != FlightStage::kClimb)) return false;
    if (stage == FlightStage::kClimb && GreatCircleDistance(PadLeftBy(one), one.Position()) < kOffTheColumnM) return false;
    if (one.speed_mps > slowest(one) - (slows_already(one) ? kHoldsItsSpeedMps : 0.0)) return true;
    return one.speed_mps < rules.wing_stall_mps &&
           (one.speed_mps > rules.approach_horizontal_speed_mps + 1.0 || slows_already(one));
  };
  const std::string& flight_id = aircraft->flight->flight_id;
  DeckOrder::Stop& told = psu->Deck().StopOf(flight_id);
  if (now_s - told.paced_s < kLooksEveryS) return told.pace;
  if (!may_slow(*aircraft)) return told.pace = 1.0;
  const bool goes_on_slowly = slows_already(*aircraft);
  told.paced_s = now_s;
  told.pace = 1.0;
  told.loses_s = 0.0;
  const AirLimits limits = LimitsOf(policy->pilot, kPassingSlackS, kPacingHorizonS);
  const FlownWayPtr own = GoesOn(aircraft, now_s);
  const std::vector<Neighbour> others = Around(aircraft, kPacingRangeM, now_s, [](const Aircraft&) { return true; });
  // Its wing carries it down to this speed. There it stays as long as it has to slow down.
  const double least_mps = aircraft->speed_mps < rules.wing_stall_mps ? 0.0 : slowest(*aircraft);
  const auto slowed = [&](double pace) {
    return std::max({pace, kSlowestPace, std::min(least_mps / aircraft->speed_mps, kStaysSlow)});
  };
  const std::string slows_for = goes_on_slowly ? told.traffic_id : std::string();
  const std::string beside = now_s - told.comes_past_s < kStillAsksS ? told.comes_past : std::string();
  const auto climbs = [](const Aircraft& one) { return StageNow(one) == FlightStage::kClimb; };
  const bool over_deck = climbs(*aircraft) && GreatCircleDistance(PadLeftBy(*aircraft), aircraft->Position()) < kOffTheDeckM;
  for (const Neighbour& other : others) {
    if (over_deck) break;
    const double pace = slowed(FollowsAt({aircraft, own}, other, true) / aircraft->speed_mps);
    if (pace >= told.pace) continue;
    told.pace = pace;
    told.traffic_id = other.aircraft->aircraft_id;
  }
  // How many seconds it loses until the two meet when it slows down from now on as far as its wing carries it. In its own approach
  // it does so anyway, and loses none.
  const auto loses_at_most = [&](const Aircraft& one, const FlownWay& way, double until_s, double least_mps) {
    double takes_s = 0.0, slowed_mps = std::max(one.speed_mps, least_mps);
    for (double at_s = 0.0; at_s < until_s; at_s += 1.0) {
      const auto [north, east] = way.VelocityAt(at_s + 0.5);
      const double flies_mps = std::max(kStandsMps, std::hypot(north, east));
      const double same_way_s = flies_mps / std::min(flies_mps, slowed_mps);
      takes_s += same_way_s;
      slowed_mps = std::max(least_mps, slowed_mps - kSlowsMps2 * same_way_s);
    }
    return takes_s - until_s;
  };
  // How much of that an aircraft needs to lose so many seconds until the two meet. From 1 on it cannot.
  const auto effort_for = [&](const TurnGap& gap, const Aircraft& one, const FlownWay& way, double loses_s, bool slows) {
    const double least_mps = one.speed_mps < rules.wing_stall_mps ? 0.0 : slowest(one);
    const double brakes_s = std::max(0.0, one.speed_mps - least_mps) / rules.approach_brake_mps2;
    const double at_most_s = least_mps > 0.0 ? loses_at_most(one, way, std::min(gap.meets_s, kPacingHorizonS), least_mps)
                                             : std::min(gap.meets_s, kPacingHorizonS) - brakes_s / 2.0;
    return (loses_s - (slows ? kClearlyLaterS : 0.0)) / std::max(1.0, at_most_s);
  };
  // Whether the two fly on together from where they meet: one of them climbs into the lane of the other one there. It is far
  // slower, so what counts is that one comes past the places of the other in the same direction, and not when.
  const auto joins = [&](const Neighbour& other, const TurnGap& gap) {
    const double then_s = gap.meets_s + kJoinsForS;
    const auto comes_past = [&](const FlownWay& one, const FlownWay& that) {
      const auto place = one.PlaceAt(then_s);
      const auto [north, east] = one.VelocityAt(then_s);
      for (double at_s = 0.0; place && at_s <= kPacingHorizonS; at_s += 2.0) {
        const auto there = that.PlaceAt(at_s);
        if (!there) return false;
        const auto [their_north, their_east] = that.VelocityAt(at_s);
        if (std::hypot((*place)[0] - (*there)[0], (*place)[1] - (*there)[1]) < kJoinsWithinM &&
            std::abs((*place)[2] - (*there)[2]) < rules.traffic_vertical_m &&
            north * their_north + east * their_east > 0.8 * std::hypot(north, east) * std::hypot(their_north, their_east)) {
          return true;
        }
      }
      return false;
    };
    return comes_past(*own, *other.way) || comes_past(*other.way, *own);
  };
  // The slower somebody climbs along its way, the higher it is there, and it meets those it would have passed below. It slows
  // down behind others only, and where it comes into the lane of somebody who cannot lose the time to come behind it: he may
  // have slowed down for a third one. Both are at the height of the lane there, and it waits a moment while its rotors carry it.
  if (climbs(*aircraft)) {
    for (const Neighbour& other : others) {
      if (StageNow(*other.aircraft) != FlightStage::kCruise || other.aircraft->hold) continue;
      const TurnGap gap = GapBetween(*other.way, *own, limits);
      if (std::isinf(gap.meets_s) || gap.from_s > kPacingHorizonS || !joins(other, gap) ||
          effort_for(gap, *other.aircraft, *other.way, -gap.until_s, slows_already(*other.aircraft)) < 1.0) {
        continue;
      }
      const double margin_s = limits.slack_s + limits.slack_growth * gap.meets_s;
      if (gap.from_s > -gap.until_s && effort_for(gap, *aircraft, *own, gap.from_s - margin_s, goes_on_slowly) >= 1.0) continue;
      const double pace = slowed(1.0 - gap.from_s / std::max(gap.meets_s, gap.from_s));
      if (gap.from_s > told.loses_s) {
        told.loses_s = gap.from_s;
        told.loses_until_s = now_s + gap.meets_s;
      }
      if (pace >= told.pace) continue;
      told.pace = pace;
      told.traffic_id = other.aircraft->aircraft_id;
    }
    return told.pace;
  }
  const double right_m = RightRoom(*aircraft);
  const AirLimits soon = LimitsOf(policy->pilot, kPassingSlackS, kMovesRightWithinS);
  const FlownWay on_the_right = own->ToTheRight(KeepsRight(*aircraft, right_m, kMovesRightWithinS));
  const FlownWay in_the_middle = own->ToTheRight(KeepsRight(*aircraft, 0.0, 0.0));
  for (const Neighbour& other : others) {
    // Of two on the same way the one behind acts. The one ahead would let it through right past itself.
    if (!std::isinf(FollowsAt(other, {aircraft, own}))) continue;
    const bool behind = !std::isinf(FollowsAt({aircraft, own}, other));
    // Before its approach somebody may come across their way on its rotors, and is in the way there for longer than they look ahead.
    AirLimits seen = limits;
    if (!behind && other.aircraft->flight->destination != aircraft->flight->destination) seen.follows_on_s = kPacingFollowsOnS;
    const TurnGap gap = GapBetween(*other.way, *own, seen);
    if (std::isinf(gap.meets_s)) continue;
    // Behind one that waits on its way it never gets through. It may still come past.
    const bool stands_there = gap.from_s > kPacingHorizonS;
    // The one slows down that can lose the time it has to lose the more easily.
    const auto effort = [&](const Aircraft& one, const FlownWay& way, double loses_s, bool slows) {
      return effort_for(gap, one, way, loses_s, slows);
    };
    // Somebody climbs into its lane. When it has no time to lose, that one comes behind it.
    if (climbs(*other.aircraft) && !stands_there && joins(other, gap) &&
        (SlowsFor(other.aircraft->aircraft_id, aircraft->aircraft_id, now_s) ||
         effort(*aircraft, *own, gap.from_s, goes_on_slowly) >= 1.0)) {
      continue;
    }
    // It comes past first, if not with all the room it wants: to come second it would have to lose far more. Not when the other
    // one has no speed to lose, on its wing for example.
    const bool comes_first = gap.from_s > -gap.until_s;
    const double margin_s = limits.slack_s + limits.slack_growth * gap.meets_s;
    if (comes_first && -gap.until_s < margin_s && !climbs(*other.aircraft) &&
        effort(*other.aircraft, *other.way, -gap.until_s, slows_already(*other.aircraft)) < 1.0) {
      continue;
    }
    // On its wing it cannot always come behind somebody who flies slowly through a narrow bend, or waits there. Then it comes
    // past on the right side of its corridor, moves there in good time, and stays there until they are past each other. Not when
    // the other one passes on that side anyway, or keeps to the right itself: it would come nearer. Nor when a third one comes
    // past there meanwhile. It moves over as well for somebody who crosses when neither of them can lose the time any more.
    // Where its own approach begins before that, it stays behind and stops (StopsBehind), unless they are beside each other.
    const double past_s = 2.0 * rules.traffic_horizontal_m / std::max(1.0, aircraft->speed_mps - other.aircraft->speed_mps);
    const auto has_room = [&] {
      if (other.aircraft->flight->destination != aircraft->flight->destination) return true;
      if (beside == other.aircraft->aircraft_id &&
          GreatCircleDistance(aircraft->Position(), other.aircraft->Position()) < kBesideM)
        return true;
      return own->FasterFor(least_mps - kHoldsItsSpeedMps) >= gap.meets_s + past_s;
    };
    const auto comes_past = [&] {
      const bool does_already = beside == other.aircraft->aircraft_id;
      const double there_m = ApartFrom(on_the_right, *other.way, soon), here_m = ApartFrom(in_the_middle, *other.way, soon);
      if (does_already) return there_m > here_m - kClearlyWiderM;
      if (there_m <= here_m || effort(*aircraft, *own, gap.from_s, goes_on_slowly) < 1.0) return false;
      if (!PassesAlong(*own, *other.way, gap.meets_s, 2.0 * rules.traffic_horizontal_m) &&
          (there_m < here_m + kClearlyWiderM ||
           effort(*other.aircraft, *other.way, -gap.until_s, slows_already(*other.aircraft)) < 1.0)) {
        return false;
      }
      return std::ranges::none_of(others, [&](const Neighbour& third) {
        if (third.aircraft == other.aircraft) return false;
        const double from_third_m = ApartFrom(on_the_right, *third.way, soon);
        return from_third_m < rules.traffic_horizontal_m / 2.0 && from_third_m < ApartFrom(in_the_middle, *third.way, soon);
      });
    };
    if (least_mps > 0.0 && gap.meets_s <= kMovesRightWithinS && has_room() && comes_past()) {
      told.comes_past = other.aircraft->aircraft_id;
      told.comes_past_s = now_s;
      told.comes_past_until_s = now_s + gap.meets_s + std::min(past_s, kPastWithinS);
    }
    if (stands_there) continue;
    // Nor does it come second any more, not even without a margin. Then it stays ahead: more slowly it would only come nearer.
    if (comes_first && effort(*aircraft, *own, gap.from_s - margin_s, goes_on_slowly) >= 1.0) continue;
    // On its rotors it nearly stops. That is of no use where somebody comes past, from behind on the same way for example, unless
    // it has lost its time and goes on before that one is there.
    // Once it does so it goes on again only when that is clearly better: half way it would be in the way after all.
    const auto may_stay = [&](const Aircraft& one, const FlownWayPtr& flies, const std::vector<Neighbour>& against, double loses_s) {
      if (one.speed_mps >= policy->pilot.wing_stall_mps) return true;
      const Meeting goes_on = FirstMeeting(flies, against, limits);
      const auto is_better = [&](const FlownWayPtr& way) {
        return StandsBetter(FirstMeeting(way, against, limits), goes_on) >= (slows_already(one) ? 0 : 1);
      };
      return is_better(Stops(one, 0.0)) || is_better(std::make_shared<const FlownWay>(flies->Slower(loses_s, gap.meets_s)));
    };
    if (!may_stay(*aircraft, own, others, gap.from_s)) continue;
    std::vector<Neighbour> around_other{{aircraft, own}};
    std::ranges::copy_if(others, std::back_inserter(around_other),
                         [&](const Neighbour& one) { return one.aircraft != other.aircraft; });
    // Nor of any where it stands on the way of the other one: that one slows down then.
    const auto blocks = [&](const Aircraft& one, const FlownWay& theirs) {
      return one.speed_mps < policy->pilot.wing_stall_mps &&
             !std::isinf(MeetsIn(theirs, *Stops(one, 0.0), LimitsOf(policy->pilot, 0.0, kPacingHorizonS)));
    };
    // Who slows down already for the other one goes on with it, as long as that is of use.
    const double my_effort = effort(*aircraft, *own, gap.from_s, goes_on_slowly);
    const double their_effort = effort(*other.aircraft, *other.way, -gap.until_s, slows_already(*other.aircraft));
    const bool i_go_on = slows_for == other.aircraft->aircraft_id && my_effort < 1.0;
    const bool they_go_on = SlowsFor(other.aircraft->aircraft_id, aircraft->aircraft_id, now_s) && their_effort < 1.0;
    // The other one stays ahead when it cannot lose enough. Nobody counts on that one: this one loses what it can then, if not
    // all it has to, where that keeps them farther apart.
    const double loses_s = gap.from_s / std::max(1.0, my_effort);
    const auto helps = [&] {
      if (comes_first || effort(*other.aircraft, *other.way, -gap.until_s - margin_s, slows_already(*other.aircraft)) < 1.0) return false;
      return my_effort < 1.0 || ApartFrom(own->Slower(loses_s, gap.meets_s), *other.way, limits) > ApartFrom(*own, *other.way, limits);
    };
    if (!behind && may_slow(*other.aircraft) && !climbs(*other.aircraft) &&
        std::tuple(blocks(*other.aircraft, *own), !they_go_on, their_effort, other.aircraft->flight->flight_id) <
            std::tuple(blocks(*aircraft, *other.way), !i_go_on, my_effort, flight_id) &&
        may_stay(*other.aircraft, other.way, around_other, -gap.until_s) && !helps()) {
      continue;
    }
    const double pace = slowed(1.0 - gap.from_s / std::max(gap.meets_s, gap.from_s));
    if (loses_s > told.loses_s) {
      told.loses_s = loses_s;
      told.loses_until_s = now_s + gap.meets_s;
    }
    if (pace < told.pace) {
      told.pace = pace;
      told.traffic_id = other.aircraft->aircraft_id;
    }
  }
  return told.pace;
}

bool ScenarioEngine::HasLookedAt(const Aircraft& aircraft, const std::string& other_id, double now_s) {
  const AircraftPtr* const other = fleet->Find(other_id);
  if (!SharesDeckAir() || aircraft.external || !aircraft.flight || !other || !(*other)->flight || !(*other)->route ||
      !(*other)->route->landing_index || (*other)->external || !(*other)->IsAirborne() ||
      GreatCircleDistance((*other)->Position(), aircraft.Position()) > kPacingRangeM) {
    return false;
  }
  // In its climb it does not slow down for those who cross, nor above the pads for anybody.
  const FlightStage stage = StageNow(aircraft);
  return stage == FlightStage::kClimb ||
         (stage == FlightStage::kCruise && now_s - psu->Deck().StopOf(aircraft.flight->flight_id).paced_s < kLooksEveryS);
}

// When its nacelles are up at the earliest.
double ScenarioEngine::RotorsUpIn(const Aircraft& aircraft) const {
  const double tilt_deg = aircraft.telemetry->tilt_deg.value_or(0.0);
  if (tilt_deg < 1.0) return 0.0;
  return (psu->Deck().MotionOf(aircraft.flight->flight_id).goes_over ? 0.0 : kNacellesWaitS) + tilt_deg / kNacellesUpDps;
}

// The speed its pilot asks for. The aircraft follows some seconds later: whoever brakes hard was asked to fly slowly already.
double ScenarioEngine::AskedSpeed(const Aircraft& aircraft) const {
  const double speed_mps = GroundSpeed(aircraft), after_s = ReactsIn(speed_mps);
  const DeckOrder::Motion& seen = psu->Deck().MotionOf(aircraft.flight->flight_id);
  const double least_mps = std::min(speed_mps, policy->pilot.hold_speed_mps);
  if (seen.brakes_mps2 > kBrakesHardMps2) return least_mps;
  double asks_mps = speed_mps - seen.brakes_mps2 * kFollowsInS;
  const DeckOrder::Ahead& known = psu->Deck().AheadOf(aircraft.flight->flight_id);
  if (aircraft.hold) {
    // What was asked before the word to wait is asked still. With its rotors up the aircraft would show it.
    if (seen.asks_mps > 0.0 && seen.looked_s - seen.up_since_s < kShowsInS) asks_mps = std::min(asks_mps, seen.asks_mps);
  } else if (known.way && known.route == aircraft.route && known.way->LastsFor() > after_s) {
    // On its route it goes over to its rotors at a certain place, and slows down for its approach soon after.
    const auto [north, east] = known.way->VelocityAt(after_s);
    asks_mps = std::min(asks_mps, speed_mps - (speed_mps - std::hypot(north, east)) / kAnsweredByThen);
  }
  return std::max(least_mps, asks_mps);
}

// The way it needs to stop, and the place that far ahead of it. `at_most`: when it does not brake yet. That can be told only by
// what is seen of it.
double ScenarioEngine::BrakingWay(const Aircraft& aircraft, bool at_most) const {
  constexpr double kStep = 0.5;
  const double rotors_up_s = RotorsUpIn(aircraft);
  double speed_mps = GroundSpeed(aircraft), asks_mps = at_most ? speed_mps : AskedSpeed(aircraft), way_m = 0.0;
  for (double at_s = kStep; speed_mps > 0.1 && at_s < kFarAheadS; at_s += kStep) {
    asks_mps = std::max(0.0, asks_mps - policy->pilot.approach_brake_mps2 * kStep);
    speed_mps += std::max((asks_mps - speed_mps) / kFollowsInS, -BrakesAtMost(at_s - rotors_up_s)) * kStep;
    way_m += speed_mps * kStep;
  }
  return way_m;
}

// So far on. On its wing an aircraft needs a long way to stop, which leads round the corners of its route. Slower than that it is
// on the course it flies, and as much lower or higher as it comes on the way there.
Geodetic ScenarioEngine::Ahead(const Aircraft& aircraft, double distance_m) const {
  const auto velocity = aircraft.telemetry->velocity_ned_mps.value_or(std::array<double, 3>{});
  const double speed_mps = std::hypot(velocity[0], velocity[1]);
  if (distance_m <= 1.0 || speed_mps < 0.1) return aircraft.Position();
  if (speed_mps >= policy->pilot.wing_stall_mps && aircraft.flight && !aircraft.hold &&
      AskedSpeed(aircraft) >= policy->pilot.wing_stall_mps) {
    const DeckOrder::Ahead& known = psu->Deck().AheadOf(aircraft.flight->flight_id);
    if (known.way && known.route == aircraft.route && known.way->LastsFor() > kStillGoesOnS) {
      return known.way->PlaceAfter(distance_m, aircraft.Position(), psu->Deck().Origin(aircraft.Position()));
    }
  }
  Geodetic place = Offset(aircraft.Position(), std::atan2(velocity[1], velocity[0]) * 180.0 / std::numbers::pi, distance_m);
  place.altitude_m -= velocity[2] / speed_mps * distance_m;
  return place;
}

// A place not far away where nobody comes past, nor on the way there: for whoever is in the way of another one where it would
// stand as well as where it goes on.
std::optional<Geodetic> ScenarioEngine::PlaceBeside(const AircraftPtr& aircraft, const std::vector<Neighbour>& others,
                                                    const AirLimits& limits) {
  return PlaceBeside(aircraft, [&](const Geodetic& place) {
    return std::isinf(FirstMeeting(FliesToWait(*aircraft, place), others, limits).in_s);
  });
}

// The same for an aircraft that stands in the way of `waits`, while that one stands and waits for it. The two are often nearer to
// each other than the limit then: on its way to the place it comes no nearer to anybody who is too near already, and once it is
// there it is clear of all of them and of that way.
std::optional<Geodetic> ScenarioEngine::PlaceOffTheWayOf(const Neighbour& waits, const AircraftPtr& aircraft, double now_s) {
  const AirLimits limits = LimitsOf(policy->pilot, kSlackS, kCrossingHorizonS);
  const Geodetic here = aircraft->Position();
  std::vector<Neighbour> others =
      Around(aircraft, kPassingRangeM, now_s, [&](const Aircraft& one) { return &one != waits.aircraft.get(); });
  others.push_back({waits.aircraft, Stands(waits.aircraft->Position())});
  return PlaceBeside(aircraft, [&](const Geodetic& place) {
    const FlownWayPtr moves = FliesToWait(*aircraft, place), stays = Stands(place);
    return std::isinf(MeetsIn(*stays, *waits.way, limits)) && std::ranges::all_of(others, [&](const Neighbour& other) {
      if (std::isinf(MeetsIn(*moves, *other.way, limits))) return true;
      AirLimits nearer = limits;
      nearer.horizontal_m = std::min(limits.horizontal_m, GreatCircleDistance(here, other.aircraft->Position()) - kNoNearerM);
      return std::isinf(MeetsIn(*moves, *other.way, nearer)) && std::isinf(MeetsIn(*stays, *other.way, limits));
    });
  });
}

// Beside it, or behind it, that it can reach over the roofs.
std::optional<Geodetic> ScenarioEngine::PlaceBeside(const AircraftPtr& aircraft,
                                                    const std::function<bool(const Geodetic&)>& is_good) {
  const auto velocity = aircraft->telemetry->velocity_ned_mps.value_or(std::array<double, 3>{});
  const double course_deg = std::hypot(velocity[0], velocity[1]) > kStandsMps
                                ? std::atan2(velocity[1], velocity[0]) * 180.0 / std::numbers::pi
                                : aircraft->heading.value_or(0.0);
  const Geodetic from = Ahead(*aircraft, BrakingWay(*aircraft));
  for (const double distance_m : kMovesOverM) {
    for (const double angle_deg : {90.0, -90.0, 135.0, -135.0, 45.0, -45.0, 180.0}) {
      const Geodetic place = Offset(from, course_deg + angle_deg, distance_m);
      if (QueueTransferOverGround(aircraft, place) && is_good(place)) return place;
    }
  }
  return std::nullopt;
}

// The departure that was given its turn because this one can stop, or move over, and the way it takes: as long as that meets the
// way this one would go on.
std::optional<ScenarioEngine::Neighbour> ScenarioEngine::LetsGo(const AircraftPtr& aircraft, const FlownWayPtr& way,
                                                                double now_s) {
  DeckOrder& order = psu->Deck();
  DeckOrder::Stop& stop = order.StopOf(aircraft->flight->flight_id);
  if (stop.lets_go.empty()) return std::nullopt;
  const auto found = std::ranges::find_if(
      *fleet, [&](const auto& one) { return one.second->flight && one.second->flight->flight_id == stop.lets_go; });
  if (found != fleet->end() && found->second->route && now_s - stop.lets_go_s < kLetsGoForS) {
    const AircraftPtr& other = found->second;
    const bool leaves = other->IsAirborne() || order.Leaves(stop.lets_go, now_s) || now_s - stop.lets_go_s < kStillAsksS;
    const FlownWayPtr theirs = other->IsAirborne() ? GoesOn(other, now_s) : Foresee(AheadOf(*other, other->route));
    if (leaves && !std::isinf(MeetsIn(*way, *theirs, LimitsOf(policy->pilot, kSlackS, kCrossingHorizonS))))
      return Neighbour{other, theirs};
  }
  stop.lets_go.clear();
  return std::nullopt;
}

// An arrival without its turn keeps out of the way of everybody who does not wait for it: a take-off, somebody who passes, a
// landing that has its turn, somebody who waits on its way. It goes on as far as it may and stops there. Its pilot, who sees
// straight ahead only, would stop in their way. Nothing: it may go on, or stopping helps no more.
std::optional<Geodetic> ScenarioEngine::StopsBefore(const AircraftPtr& aircraft, double now_s, bool on_its_way) {
  const std::string& flight_id = aircraft->flight->flight_id;
  const auto* const found = psu->Waiting().reservations->Find(flight_id);
  if (!on_its_way && (!found || !FliesToBay(aircraft, *found))) return std::nullopt;
  DeckOrder& order = psu->Deck();
  DeckOrder::Stop& stop = order.StopOf(flight_id);
  if (now_s - stop.looked_s < kLooksEveryS) return stop.at;
  stop.looked_s = now_s;
  stop.to_bay = false;
  if (order.GoesFirst(flight_id, now_s) && WayIsFree(aircraft, now_s)) return stop.at = std::nullopt;

  const FlownWayPtr flies = aircraft->hold ? Released(aircraft) : GoesOn(aircraft, now_s);
  const std::optional<Neighbour> departure = on_its_way ? std::nullopt : LetsGo(aircraft, flies, now_s);
  const AirLimits limits =
      departure ? LimitsOf(policy->pilot, kSlackS, kCrossingHorizonS) : LimitsOf(policy->pilot, kPassingSlackS, kCrossesHorizonS);
  std::vector<Neighbour> crossing =
      Around(aircraft, on_its_way ? kFollowsWithinM : kCrossingRangeM, now_s, [&](const Aircraft& one) {
        return !on_its_way || (one.flight && one.flight->destination == aircraft->flight->destination);
      });
  const double on_wing_mps = pilots->SlowestOnWing(*aircraft->route, policy->pilot);
  std::erase_if(crossing, [&](const Neighbour& other) {
    if (other.aircraft->clearance && other.aircraft->clearance->used_s) return true;
    if (KeepsBehind(other, {aircraft, flies})) return true;
    if (now_s - stop.comes_past_s < kStillAsksS && stop.comes_past == other.aircraft->aircraft_id) return true;
    if (on_its_way && GroundSpeed(*other.aircraft) >= on_wing_mps && other.way->FasterFor(on_wing_mps) >= kFollowsHorizonS)
      return true;
    const FlightStage stage = StageNow(*other.aircraft);
    if (HasTurn(*other.aircraft) || other.aircraft->hold || stage == FlightStage::kTakeoff || stage == FlightStage::kClimb ||
        (stage == FlightStage::kCruise && other.aircraft->flight->destination != aircraft->flight->destination)) {
      return false;
    }
    // Two that come to the same port: the one behind. On the same way that is plain to see: whoever comes up from behind on its
    // wing, and cannot stay there, stops in time and does not go past the other one down to the deck.
    if (!std::isinf(FollowsAt({aircraft, flies}, other))) return false;
    if (!std::isinf(FollowsAt(other, {aircraft, flies}))) return true;
    const TurnGap gap = GapBetween(*other.way, *flies, limits, false);
    return std::pair(gap.from_s, flight_id) > std::pair(-gap.until_s, other.aircraft->flight->flight_id);
  });
  for (const auto& [id, other] : *fleet) {
    // A departure that has let others go first for long enough.
    if (!on_its_way && other->flight && other->route && !other->IsAirborne() && order.Claims(other->flight->flight_id, now_s) &&
        GreatCircleDistance(other->Position(), aircraft->Position()) <= kCrossingRangeM) {
      const FlownWayPtr theirs = Foresee(AheadOf(*other, other->route));
      const TurnGap gap = GapBetween(*theirs, *flies, limits, false);
      if (CanStandBackFor(*aircraft, *other, gap.InTheWay() ? gap.from_s : 0.0, now_s)) crossing.push_back({other, theirs});
    }
  }
  if (departure && std::ranges::find(crossing, departure->aircraft, &Neighbour::aircraft) == crossing.end())
    crossing.push_back(*departure);
  const std::optional<Geodetic> before = std::exchange(stop.at, std::nullopt);
  const bool moved_over = std::exchange(stop.moves_over, false);
  const Meeting met = FirstMeeting(flies, crossing, limits);
  const bool just_told =
      before && aircraft->hold && aircraft->hold->stands_back && now_s - aircraft->hold->entered_s < kStandsAtLeastS;
  if (std::isinf(met.in_s) ? !just_told : !before && met.in_s > kUnlikelyS + kUnlikelyHorizonS) return std::nullopt;
  // Best it leaves the way of the other: straight to its bay, when that is free and no longer than along its route.
  if (!on_its_way) {
    const FlownWayPtr aside = FliesToWait(*aircraft, (*found)->target);
    if (aside->LastsFor() <= flies->LastsFor() + kClearlyLaterS && std::isinf(FirstMeeting(aside, crossing, limits).in_s)) {
      stop.to_bay = true;
      return std::nullopt;
    }
  }
  // It stops when that keeps them apart, or at least for longer than going on does, and at the last moment at which it does. A
  // departure has its turn because it stops: for that one it does so at once.
  Meeting stands = FirstMeeting(Stops(*aircraft, 0.0, before), crossing, limits);
  std::optional<Geodetic> at = before;
  if (before && !moved_over && !std::isinf(stands.in_s)) {
    // It is slower by now than it was when it chose the place, and stops earlier where that keeps them farther apart.
    const Geodetic sooner = Ahead(*aircraft, BrakingWay(*aircraft));
    if (GreatCircleDistance(aircraft->Position(), sooner) < GreatCircleDistance(aircraft->Position(), *before)) {
      const Meeting there = FirstMeeting(Stops(*aircraft, 0.0, sooner), crossing, limits);
      if (StandsBetter(there, stands) > 0) {
        stands = there;
        at = sooner;
      }
    }
  }
  // From its wing a stop takes kilometres. Of somebody it nearly keeps clear of it would only come nearer that way.
  const bool nearly_clear =
      !departure && met.nearness < kClearlyNearer && GroundSpeed(*aircraft) >= policy->pilot.wing_stall_mps;
  if (before) {
    if (StandsBetter(stands, met) >= 0 || (just_told && stands.nearness <= met.nearness + kClearlyNearer)) stop.at = at;
    stop.moves_over = moved_over && stop.at;
  } else if (!nearly_clear && StandsBetter(stands, met) > 0 && !SlowsBetter(*aircraft, *flies, stands, crossing, limits)) {
    const Meeting later = FirstMeeting(Stops(*aircraft, kStillGoesOnS), crossing, limits);
    if (departure || StandsBetter(later, met) <= 0 || (std::isinf(stands.in_s) && !std::isinf(later.in_s)))
      stop.at = Ahead(*aircraft, BrakingWay(*aircraft));
  }
  if (!on_its_way && std::min(stands.nearness, met.nearness) > kClearlyNearer) {
    if (const std::optional<Geodetic> place = PlaceBeside(aircraft, crossing, limits)) {
      stop.at = place;
      stop.moves_over = true;
    }
  }
  if (stop.at) {
    stop.traffic_id = met.aircraft_id;
    const auto theirs = std::ranges::find(crossing, met.aircraft_id, [](const Neighbour& one) { return one.aircraft->aircraft_id; });
    if (theirs != crossing.end() && theirs->aircraft->flight && theirs->aircraft->flight->origin == aircraft->flight->destination)
      stop.stood_back_for = theirs->aircraft->flight->flight_id;
  }
  return stop.at;
}

// Where an arrival stops before its approach begins: behind somebody who comes to the same port ahead of it and slows down for
// that already. Its wing does not carry it that slowly, and there is no room left to come past.
std::optional<Geodetic> ScenarioEngine::StopsBehind(const AircraftPtr& aircraft, double now_s) {
  if (!SharesDeckAir() || aircraft->external || !aircraft->flight || !aircraft->route || !aircraft->route->landing_index ||
      StageNow(*aircraft) != FlightStage::kCruise) {
    return std::nullopt;
  }
  if (const std::optional<Geodetic> aside = StepsAside(aircraft, now_s)) return aside;
  if (const std::optional<Geodetic> before_lane = StopsAtLane(aircraft, now_s)) return before_lane;
  const bool stands = aircraft->hold && aircraft->hold->stands_back && !psu->Deck().StopOf(aircraft->flight->flight_id).at_lane;
  if (aircraft->speed_mps < policy->pilot.wing_stall_mps && !stands) return std::nullopt;
  return StopsBefore(aircraft, now_s, true);
}

namespace {

// Whether its approach begins shortly. On its wing its way there has to be straight as well: while it brakes for a stop it keeps
// its course, and a corner it has missed it would fly back to. The slower it is the less far off it gets.
[[nodiscard]] bool IsRoundItsLastCorner(const Aircraft& aircraft, bool on_its_wing) {
  const std::size_t descent = aircraft.route->descent_index.value_or(0);
  if (descent == 0 || aircraft.index >= static_cast<std::int64_t>(descent)) return false;
  const std::vector<Geodetic>& cruise = aircraft.route->phases[descent - 1]->points;
  if (cruise.empty() || GreatCircleDistance(aircraft.Position(), cruise.back()) > (on_its_wing ? kLastLegM : kLastCornerM)) return false;
  if (!on_its_wing) return true;
  const auto flies = aircraft.telemetry->velocity_ned_mps.value_or(std::array<double, 3>{});
  const double speed_mps = std::hypot(flies[0], flies[1]);
  const double turns_at_most_deg = speed_mps < kSlowedDownMps ? kBendsDeg : kStraightOnDeg;
  const double along_mps = speed_mps * std::cos(turns_at_most_deg * std::numbers::pi / 180.0);
  const auto leads_straight_on = [&](const Geodetic& from, const Geodetic& to) {
    const LocalOffset leg = Relative(from, to);
    const double length_m = std::hypot(leg[0], leg[1]);
    return length_m < 1.0 || leg[0] * flies[0] + leg[1] * flies[1] >= length_m * along_mps;
  };
  for (std::size_t at = static_cast<std::size_t>(aircraft.index); at < descent; ++at) {
    const std::vector<Geodetic>& points = aircraft.route->phases[at]->points;
    const auto next = at == static_cast<std::size_t>(aircraft.index)
                          ? static_cast<std::size_t>(aircraft.telemetry->segment_index.value_or(0)) + 1
                          : std::size_t{1};
    for (std::size_t to = next; to < points.size(); ++to) {
      const bool now = at == static_cast<std::size_t>(aircraft.index) && to == next;
      if (!leads_straight_on(now ? aircraft.Position() : points[to - 1], points[to])) return false;
    }
  }
  return true;
}

}  // namespace

// Before its approach an arrival comes across the lane of those who fly the other way, and is slow there already. They are on the
// wing and cannot wait for it: it stands before their lane until they are past.
std::optional<Geodetic> ScenarioEngine::StopsAtLane(const AircraftPtr& aircraft, double now_s) {
  DeckOrder::Stop& stop = psu->Deck().StopOf(aircraft->flight->flight_id);
  const bool stands = aircraft->hold && aircraft->hold->stands_back;
  if (stands && !stop.at_lane) return std::nullopt;
  if (now_s - stop.lane_looked_s < kLooksEveryS) return stop.at_lane;
  stop.lane_looked_s = now_s;
  const std::optional<Geodetic> before = std::exchange(stop.at_lane, std::nullopt);
  // It counts from when it is slow: from its wing it needs more than a minute for that.
  const double slow_mps = policy->pilot.approach_horizontal_speed_mps + kHoldsItsSpeedMps;
  if (!before || aircraft->speed_mps > slow_mps) stop.lane_slow_s = now_s;
  if (before && stands && now_s - stop.lane_slow_s > kLetsPassForS) return std::nullopt;
  const bool on_its_wing = !before && aircraft->speed_mps >= policy->pilot.wing_stall_mps;
  if (!before && !IsRoundItsLastCorner(*aircraft, on_its_wing)) return std::nullopt;
  const std::vector<Neighbour> coming = Around(aircraft, kAtLaneRangeM, now_s, [&](const Aircraft& one) {
    return !one.hold && (StageNow(one) == FlightStage::kCruise || StageNow(one) == FlightStage::kClimb) &&
           GroundSpeed(one) >= policy->pilot.wing_stall_mps;
  });
  // Whoever stops already goes on only when it clearly comes past.
  const AirLimits limits = LimitsOf(policy->pilot, before ? kSlackS : kPassingSlackS, kAtLaneHorizonS);
  const FlownWayPtr goes_on = aircraft->hold ? Released(aircraft) : GoesOn(aircraft, now_s);
  const Meeting goes = FirstMeeting(goes_on, coming, limits);
  // On its wing nobody can tell well how hard it brakes already. It counts with the longest way it may need, and flies the last
  // part of that slowly. Where that is too far a shorter one may still do.
  const double needs_m = BrakingWay(*aircraft), at_most_m = on_its_wing ? BrakingWay(*aircraft, true) : needs_m;
  double lane_m = at_most_m;
  if (on_its_wing && !std::isinf(goes.in_s)) {
    const auto other = std::ranges::find(coming, goes.aircraft_id, [](const Neighbour& one) { return one.aircraft->aircraft_id; });
    lane_m = WayToLane(*goes_on, *other->way, limits) - kBeforeLaneM;
  }
  const Geodetic place = before.value_or(Ahead(*aircraft, std::max(needs_m, std::min(at_most_m, lane_m))));
  const Meeting stays = FirstMeeting(Stops(*aircraft, 0.0, place), coming, limits);
  // Half way from its wing to a stop nobody can tell well how it would go on. It becomes slow first.
  if (before && aircraft->speed_mps > slow_mps && std::isinf(stays.in_s)) return stop.at_lane = before;
  // On its wing it cannot wait until it is plain to see: later it would no longer come to a stop before the lane.
  if (std::isinf(goes.in_s) || (!before && !on_its_wing && goes.in_s > kUnlikelyS + kUnlikelyHorizonS)) return std::nullopt;
  // It begins to stand only where nobody comes past, and once it stands it goes on only when that is clearly better.
  if (before ? stays.nearness > goes.nearness + kClearlyNearer : stays.in_s < kUnlikelyS || StandsBetter(stays, goes) <= 0)
    return std::nullopt;
  // On its wing it needs a long way for that. It stops at the last moment at which that is enough, and not when it would stand in
  // the lane or behind it.
  if (on_its_wing && (needs_m > lane_m || GroundSpeed(*aircraft) * kStillGoesOnS + at_most_m < lane_m)) return std::nullopt;
  stop.traffic_id = goes.aircraft_id;
  stop.at_lane = place;
  return stop.at_lane;
}

// Where it gets to within seconds when it goes on turning and braking as it does now. A forecast follows the route and what the
// pilot is told. Shortly before two come past each other that may be wrong by more than the room they have.
FlownWayPtr ScenarioEngine::MovesOn(const Aircraft& aircraft, double now_s) const {
  DeckOrder::Motion& seen = psu->Deck().MotionOf(aircraft.flight->flight_id);
  const double since_s = now_s - seen.looked_s;
  if (seen.way && since_s < kLooksEveryS) return seen.way;
  constexpr double kDegrees = 180.0 / std::numbers::pi;
  const auto flies = aircraft.telemetry->velocity_ned_mps.value_or(std::array<double, 3>{});
  const double speed_mps = std::hypot(flies[0], flies[1]);
  const double course_deg = speed_mps < kStandsMps ? seen.course_deg : std::atan2(flies[1], flies[0]) * kDegrees;
  // Two looks in a row tell how it turns and brakes.
  const bool known = seen.way && since_s < 4.0 * kLooksEveryS;
  const bool turns = known && std::min(speed_mps, seen.speed_mps) > 5.0;
  const double turned_dps = turns ? std::remainder(course_deg - seen.course_deg, 360.0) / since_s : 0.0;
  const double brakes_mps2 = known ? std::max(0.0, (seen.speed_mps - speed_mps) / since_s) : 0.0;
  seen.turns_dps = std::clamp(turns ? std::midpoint(seen.turns_dps, turned_dps) : 0.0, -kTurnsAtMostDps, kTurnsAtMostDps);
  seen.brakes_mps2 = std::midpoint(seen.brakes_mps2, brakes_mps2);
  if (!known) seen.asks_mps = seen.right_m = 0.0;
  const Instruction& told = *aircraft.instruction;
  const double right_m = aircraft.hold || told.action != "avoid_right" ? 0.0 : told.right_m.value_or(0.0);
  if (known) seen.right_m += std::clamp(right_m - seen.right_m, -kMovesOverMps * since_s, kMovesOverMps * since_s);
  const double tilt_deg = aircraft.telemetry->tilt_deg.value_or(0.0);
  seen.goes_over = known && tilt_deg < seen.tilt_deg - 1.0;
  seen.tilt_deg = tilt_deg;
  seen.up_since_s = tilt_deg >= 1.0 ? 1.0e9 : std::min(known ? seen.up_since_s : now_s, now_s);
  seen.asks_mps = AskedSpeed(aircraft) - (known && aircraft.hold ? policy->pilot.approach_brake_mps2 * since_s : 0.0);
  seen.looked_s = now_s;
  seen.course_deg = course_deg;
  seen.speed_mps = speed_mps;
  std::vector<contracts::FlownPlace> path{{0.0, aircraft.Position()}};
  double heads_deg = course_deg, goes_mps = speed_mps;
  for (double at_s = 0.0; at_s < kSeenForS; at_s += 1.0) {
    Geodetic place = Offset(path.back().place, heads_deg, goes_mps);
    place.altitude_m -= flies[2] * std::max(0.0, 1.0 - at_s / kClimbsOnForS);
    path.push_back({at_s + 1.0, place});
    heads_deg += seen.turns_dps * std::max(0.0, 1.0 - at_s / kTurnsOnForS);
    goes_mps = std::max(0.0, goes_mps - brakes_mps2);
  }
  seen.way = std::make_shared<const FlownWay>(path, psu->Deck().Origin(aircraft.Position()), false);
  return seen.way;
}

// Who comes nearest on that way within seconds: by the forecasts, and by the way those on their wings move. Whoever passes above
// or below does not count.
ScenarioEngine::Pass ScenarioEngine::NearestPass(const FlownWay& flies, const std::vector<Neighbour>& others, double now_s) {
  const AirLimits soon{0.0, kTooNearUpM, 0.0, 0.0, kStepsAsideWithinS};
  Pass pass;
  for (const Neighbour& other : others) {
    double apart_m = ApartFrom(flies, *other.way, soon);
    if (GroundSpeed(*other.aircraft) >= policy->pilot.wing_stall_mps)
      apart_m = std::min(apart_m, ApartFrom(flies, *MovesOn(*other.aircraft, now_s), soon));
    if (apart_m < pass.apart_m) pass = {apart_m, other.aircraft->aircraft_id, GroundSpeed(*other.aircraft) >= policy->pilot.wing_stall_mps};
  }
  return pass;
}

namespace {

// Whether it comes past clearly wider when it goes on along its route than beside it. Its own motion may say otherwise for a
// moment, while it slows down for somebody else.
[[nodiscard]] bool IsFarBetter(double goes_on_m, double aside_m) {
  return goes_on_m >= kPastM && std::min(goes_on_m, kWideEnoughM) >= aside_m + kClearlyWiderM;
}

}  // namespace

// The last resort: whoever waits or creeps along on its rotors steps aside for somebody who is about to come past too near. It
// needs ten seconds and more for that, so it looks that far along the way of the other one.
std::optional<Geodetic> ScenarioEngine::StepsAside(const AircraftPtr& aircraft, double now_s) {
  if (!SharesDeckAir() || aircraft->external || !aircraft->flight || !aircraft->route || !aircraft->route->landing_index)
    return std::nullopt;
  DeckOrder::Stop& stop = psu->Deck().StopOf(aircraft->flight->flight_id);
  const FlightStage stage = StageNow(*aircraft);
  if ((stage != FlightStage::kCruise && stage != FlightStage::kDescent) || HasTurn(*aircraft) ||
      aircraft->speed_mps >= policy->pilot.wing_stall_mps) {
    stop.steps_aside.reset();
    return std::nullopt;
  }
  if (now_s - stop.near_looked_s < kLooksEveryS) return stop.steps_aside;
  stop.near_looked_s = now_s;
  const std::vector<Neighbour> others = Around(aircraft, kStepsAsideRangeM, now_s, [](const Aircraft&) { return true; });
  const auto nearest = [&](const FlownWay& flies) { return NearestPass(flies, others, now_s); };
  const auto goes_to = [&](const Geodetic& place) { return FliesToWait(*aircraft, place); };
  Pass comes;
  double goes_on_m = 0.0;  // how far apart they come past each other when it goes on along its route
  if (stop.steps_aside) {
    const double for_s = now_s - stop.steps_aside_s;
    const Pass back = nearest(*Released(aircraft));
    comes = nearest(*goes_to(*stop.steps_aside));
    // Somebody on its wing is past in a moment. For others it does not wait for ever.
    const bool waits_on = for_s < kStepsForS || back.on_its_wing;
    if (now_s >= stop.makes_room_until_s &&
        ((for_s >= kStepsAtLeastS && back.apart_m >= (waits_on ? kPastM : kTooNearM)) || IsFarBetter(back.apart_m, comes.apart_m))) {
      stop.steps_aside.reset();
      return std::nullopt;
    }
  } else {
    comes = nearest(*GoesOn(aircraft, now_s));
    goes_on_m = comes.apart_m;
    if (const Pass seen = nearest(*MovesOn(*aircraft, now_s)); seen.apart_m < comes.apart_m) comes = seen;
  }
  if (comes.apart_m >= kTooNearM) return stop.steps_aside;
  // Those on their wings may move to the right side of their corridors to come past it. It keeps clear of that side too.
  std::vector<Neighbour> on_the_right;
  for (const Neighbour& other : others) {
    const Aircraft& flies = *other.aircraft;
    if (flies.hold || flies.speed_mps < policy->pilot.wing_stall_mps || StageNow(flies) != FlightStage::kCruise ||
        ComesPastAt(other.aircraft, now_s) > 0.0) {
      continue;
    }
    if (const double right_m = RightRoom(flies); right_m > 0.0) {
      const FlownWay moves = other.way->ToTheRight({right_m, kStaysRightForS});
      on_the_right.push_back({other.aircraft, std::make_shared<const FlownWay>(moves)});
    }
  }
  const Geodetic from = Ahead(*aircraft, BrakingWay(*aircraft));
  const double course_deg = aircraft->heading.value_or(0.0);
  // Once it moves to one side it turns round only for a place that is far better.
  const double enough_m = comes.apart_m + (stop.steps_aside ? kClearlyWiderM : kClearlyFartherM);
  std::pair<double, double> best_m;  // from both sides of the others, and from their ways as they are
  std::optional<Geodetic> best;
  const auto consider = [&](const Geodetic& place) {
    const FlownWayPtr goes = goes_to(place);
    const double apart_m = std::min(kWideEnoughM, nearest(*goes).apart_m);
    if (apart_m <= enough_m) return;
    const std::pair there_m{std::min(apart_m, NearestPass(*goes, on_the_right, now_s).apart_m), apart_m};
    if (there_m <= best_m || !QueueTransferOverGround(aircraft, place)) return;
    best_m = there_m;
    best = place;
  };
  consider(from);  // to stop may be enough
  for (const double turn_deg : {90.0, -90.0, 135.0, -135.0, 180.0, 45.0, -45.0, 0.0}) {
    if (best_m.first >= kWideEnoughM) break;
    consider(Offset(from, course_deg + turn_deg, kStepM));
  }
  if (!best || IsFarBetter(goes_on_m, best_m.second)) return stop.steps_aside;
  if (!stop.steps_aside) stop.steps_aside_s = now_s;
  stop.steps_aside = best;
  stop.traffic_id = comes.aircraft_id;
  return stop.steps_aside;
}

// Nor does the one on its wing just fly on: in its corridor it moves over to the right when that keeps the two clearly farther
// apart. The one ahead may not be able to get out of its way, or not in time.
void ScenarioEngine::MovesOver(const AircraftPtr& aircraft, double now_s) {
  if (!SharesDeckAir() || aircraft->external || !aircraft->flight || !aircraft->route || !aircraft->route->landing_index ||
      aircraft->hold || aircraft->speed_mps < policy->pilot.wing_stall_mps || StageNow(*aircraft) != FlightStage::kCruise) {
    return;
  }
  DeckOrder::Stop& told = psu->Deck().StopOf(aircraft->flight->flight_id);
  const double right_m = RightRoom(*aircraft);
  if (right_m <= 0.0 || now_s - told.over_looked_s < kLooksEveryS) return;
  told.over_looked_s = now_s;
  const std::vector<Neighbour> others = Around(aircraft, kStepsAsideRangeM, now_s, [](const Aircraft&) { return true; });
  const FlownWayPtr goes_on = GoesOn(aircraft, now_s), moves = MovesOn(*aircraft, now_s);
  const RightSide goes_over = KeepsRight(*aircraft, right_m, kStaysRightForS), comes_back = KeepsRight(*aircraft, 0.0, 0.0);
  const auto nearest = [&](const FlownWayPtr& flies, const RightSide& keeps) {
    return NearestPass(flies->ToTheRight(keeps), others, now_s);
  };
  // Its motion as seen does not lead back to the middle by itself.
  const auto from_here = [](RightSide keeps) {
    keeps.back_s = std::numeric_limits<double>::infinity();
    return keeps;
  };
  const bool does_already = now_s - told.comes_past_s < kStillAsksS;
  const Pass by_route = nearest(goes_on, comes_back), as_seen = nearest(moves, from_here(comes_back));
  const Pass& here = by_route.apart_m <= as_seen.apart_m ? by_route : as_seen;
  if (here.apart_m >= (does_already ? kPastM : kTooNearM)) return;
  // Not when it comes nearer there by one of the two: somebody who crosses from the right passes behind it, for example.
  const double by_route_m = nearest(goes_on, goes_over).apart_m, as_seen_m = nearest(moves, from_here(goes_over)).apart_m;
  if (std::min(by_route_m, as_seen_m) < here.apart_m + (does_already ? -kClearlyWiderM : kClearlyFartherM)) return;
  if (!does_already && (by_route_m < std::min(by_route.apart_m, kPastM) || as_seen_m < std::min(as_seen.apart_m, kPastM))) return;
  told.comes_past = here.aircraft_id;
  told.comes_past_s = now_s;
  told.comes_past_until_s = std::max(told.comes_past_until_s, now_s + kStaysRightForS);
}

// Whoever gives way to somebody it sees ahead goes straight to its bay, out of the way of those behind it. When somebody crosses
// there, a take-off for example, it stands on its way instead.
std::optional<Geodetic> ScenarioEngine::StopsOnItsWay(const AircraftPtr& aircraft, double now_s) {
  const auto* const bay = psu->Waiting().reservations->Find(aircraft->flight->flight_id);
  if (!bay || !FliesToBay(aircraft, *bay)) return std::nullopt;
  DeckOrder::Stop& stop = psu->Deck().StopOf(aircraft->flight->flight_id);
  if (now_s - stop.chose_s < kLooksEveryS) return stop.beside;
  stop.chose_s = now_s;
  const std::vector<Neighbour> moving =
      Around(aircraft, kCrossingRangeM, now_s, [](const Aircraft& other) { return !other.hold; });
  const AirLimits limits = LimitsOf(policy->pilot, kPassingSlackS, kAsideHorizonS);
  const Meeting aside = FirstMeeting(FliesToWait(*aircraft, (*bay)->target), moving, limits);
  if (std::isinf(aside.in_s) || StandsBetter(FirstMeeting(Stops(*aircraft, 0.0, stop.beside), moving, limits), aside) <= 0) {
    stop.beside.reset();
  } else if (!stop.beside || !aircraft->hold || !aircraft->hold->stands_back) {
    stop.beside = Ahead(*aircraft, BrakingWay(*aircraft));
    stop.traffic_id = aircraft->instruction->traffic_id.value_or("");
  }
  return stop.beside;
}

// It waits on its way and goes on from there: its bay and its place in the order stay as they are.
Geodetic ScenarioEngine::StandBack(const AircraftPtr& aircraft, const Geodetic& stop, double now_s, double step_s) {
  const FlightPtr& flight = aircraft->flight;
  const std::string& traffic_id = psu->Deck().StopOf(flight->flight_id).traffic_id;
  const bool begins = !aircraft->hold || !aircraft->hold->stands_back;
  auto hold = std::make_shared<Hold>();
  hold->fix = stop;
  hold->entered_s = begins ? now_s : aircraft->hold->entered_s;
  hold->stands_back = true;
  aircraft->hold = hold;
  auto& port = holds->SetDefault(flight->destination);
  if (!port) port = std::make_shared<PortHolds>();
  port->Set(aircraft->aircraft_id, std::move(hold));
  aircraft->hold_seconds += step_s;
  if (begins) {
    const Permit& permit = aircraft->clearance;  // none: it is still far from its place in the order
    Record(now_s, "hold", flight, {{"sequence", permit ? Json(permit->sequence) : Json()}, {"crossing", traffic_id}});
  }
  auto told = std::make_shared<Instruction>(*aircraft->instruction);
  told->traffic_id = traffic_id;
  told->clearance = "hold";
  told->clearance_reason = "교차 교통 통과 대기";
  aircraft->instruction = std::move(told);
  return stop;
}

}  // namespace aerodt::engine::simulation
