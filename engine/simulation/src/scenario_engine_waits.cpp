// Waits that never end. Every few seconds all who wait are asked for whom, and where that goes round in a circle for longer
// than a wait takes by itself, one of them goes first: the one with the least charge, or else the longest wait, among those
// whose way is free. The others then have nobody to wait for. When nobody's way is free, those who stand in one move over.
#include <algorithm>
#include <cmath>
#include <functional>
#include <optional>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/engine/simulation/wait_cycles.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::RoundToDigits;

namespace {

constexpr double kLooksEveryS = 5.0;
constexpr double kCircularS = 45.0;   // two who give way to each other sort that out in less
constexpr double kGoesFirstS = 60.0;  // and then the next one is tried

[[nodiscard]] bool ShareTwo(const std::vector<std::string>& a, const std::vector<std::string>& b) {
  return std::ranges::count_if(a, [&](const std::string& one) { return std::ranges::binary_search(b, one); }) >= 2;
}

}  // namespace

// Of everybody who does not move, for whom it waits. By the rules that keep it, whatever they are.
std::vector<Wait> ScenarioEngine::WaitsNow(double now_s) {
  std::vector<Wait> waits;
  DeckOrder& deck = psu->Deck();
  for (const auto& [id, aircraft] : *fleet) {
    if (aircraft->failed || aircraft->external || !aircraft->instruction) continue;
    const Instruction& told = *aircraft->instruction;
    const auto add = [&](const std::string& other, bool by_order = false) {
      if (other != id && fleet->Contains(other)) waits.push_back({id, other, by_order});
    };
    if (told.blocked_by && told.WaitsOnGround()) {
      for (const std::string& other : *told.blocked_by) add(other, told.reason == kWaitsInLine);
    }
    if (!aircraft->flight) continue;
    const std::string& flight_id = aircraft->flight->flight_id;
    if (deck.Asks(flight_id, now_s)) {
      const auto& keeps = deck.PortOf(aircraft->IsAirborne() ? aircraft->flight->destination : aircraft->flight->origin).keeps;
      if (const auto kept = keeps.find(flight_id); kept != keeps.end()) {
        for (const DeckNeighbour& other : kept->second) add(other.aircraft_id, other.standing == DeckStanding::kAsks);
      }
    }
    if (!aircraft->IsAirborne() || !aircraft->hold) continue;
    if (aircraft->hold->stands_back) add(deck.StopOf(flight_id).traffic_id);
    // On the way to its bay it stands, or looks for a way round somebody who stands there: neither gets it on.
    if (const auto* const bay = psu->Waiting().reservations->Find(flight_id);
        bay && ((*bay)->state == BayState::kBlocked || (*bay)->state == BayState::kMoving))
      add(deck.StopOf(flight_id).waits_for);
    if (told.Yields() && told.traffic_id) add(*told.traffic_id);
    if (aircraft->clearance && aircraft->clearance->final_authorized_s && SharesDeckAir()) {
      for (const DeckNeighbour& other : PadKeepers(aircraft, now_s)) add(other.aircraft_id);
    }
  }
  return waits;
}

void ScenarioEngine::LookForCircularWaits(double now_s) {
  if (!pilots || now_s - circular_waits_looked_s < kLooksEveryS) return;
  circular_waits_looked_s = now_s;
  const std::vector<Wait> waits = WaitsNow(now_s);
  std::vector<CircularWait> still;
  for (std::vector<std::string>& members : WaitCycles(waits)) {
    const auto known =
        std::ranges::find_if(circular_waits, [&](const CircularWait& one) { return ShareTwo(one.members, members); });
    CircularWait one = known != circular_waits.end() ? *known : CircularWait{.members = {}, .since_s = now_s};
    one.members = std::move(members);
    // When nobody's way was free it is looked at again at once.
    const bool in_vain = SharesDeckAir() && one.released.empty();
    if (now_s - one.since_s >= kCircularS && (in_vain || now_s - one.released_s >= kGoesFirstS)) ReleaseOne(one, waits, now_s);
    still.push_back(std::move(one));
  }
  for (const CircularWait& before : circular_waits) {
    if (before.released_s < 0.0 ||
        std::ranges::any_of(still, [&](const CircularWait& one) { return ShareTwo(one.members, before.members); }))
      continue;
    Record(now_s, "circular_wait_ended", FlightOf(fleet->At(before.members.front())),
           {{"aircraft", Json::List(before.members.begin(), before.members.end())},
            {"lasted_s", RoundToDigits(now_s - before.since_s, 1)}});
  }
  circular_waits = std::move(still);
}

// The flight it is on, or the next one of an aircraft at its gate.
FlightPtr ScenarioEngine::FlightOf(const AircraftPtr& aircraft) const {
  if (aircraft->flight || !aircraft->HasNextFlight()) return aircraft->flight;
  const auto* const next = flights->Find(aircraft->flights->at(static_cast<std::size_t>(aircraft->next_flight)));
  return next ? *next : nullptr;
}

void ScenarioEngine::ReleaseOne(CircularWait& circle, const std::vector<Wait>& waits, double now_s) {
  const auto inside = [&](const Wait& wait) {
    return std::ranges::binary_search(circle.members, wait.who) && std::ranges::binary_search(circle.members, wait.for_whom);
  };
  using Rank = std::tuple<bool, int, double>;
  AircraftPtr first;
  Rank best;
  std::vector<std::pair<Rank, AircraftPtr>> kept;  // their ways are not free
  for (const std::string& id : circle.members) {
    const AircraftPtr& aircraft = fleet->At(id);
    const FlightPtr flight = FlightOf(aircraft);
    const bool stands = !aircraft->flight;  // at its gate
    const bool may_go =
        stands ? std::ranges::all_of(waits, [&](const Wait& wait) { return wait.who != id || !inside(wait) || wait.by_order; })
               : WayIsFree(aircraft, now_s) && !(aircraft->IsAirborne() && DepartureOnItsPad(*aircraft, now_s));
    if (!flight) continue;
    // Whoever was sent first already and is still here cannot go, whatever its way looks like.
    const double waited_s = stands           ? now_s - std::max(flight->off_block_s, aircraft->ready_s)
                            : aircraft->hold ? now_s - aircraft->hold->entered_s
                                             : psu->Deck().WaitedFor(flight->flight_id, now_s);
    const Rank rank(id != circle.released, static_cast<int>(psu->Reserve().LevelOf(flight->flight_id)), waited_s);
    if (!may_go) {
      if (!stands) kept.emplace_back(rank, aircraft);
    } else if (!first || rank > best) {
      std::tie(first, best) = std::pair(aircraft, rank);
    }
  }
  bool makes_room = false;
  if (!first && SharesDeckAir() && now_s - circle.room_s >= kGoesFirstS) {
    std::ranges::sort(kept, std::greater{}, [](const auto& one) { return one.first; });
    makes_room = std::ranges::any_of(kept, [&](const auto& one) { return MakesRoomFor(one.second, circle.members, now_s); });
    if (makes_room) circle.room_s = now_s;
  }
  if (!first && !makes_room && now_s - circle.released_s < kGoesFirstS) return;  // nothing new
  circle.released_s = now_s;
  circle.released = first ? first->aircraft_id : std::string();
  if (first) psu->Deck().LetGoFirst(FlightOf(first)->flight_id, now_s + kGoesFirstS);
  Json::List edges;
  for (const Wait& wait : waits) {
    if (inside(wait)) edges.push_back(Json::List{wait.who, wait.for_whom});
  }
  Record(now_s, "circular_wait", FlightOf(first ? first : fleet->At(circle.members.front())),
         {{"aircraft", Json::List(circle.members.begin(), circle.members.end())},
          {"waits", std::move(edges)},
          {"lasted_s", RoundToDigits(now_s - circle.since_s, 1)},
          {"goes_first", first ? Json(first->aircraft_id) : Json()},
          {"reason", first        ? "순환 대기 해소, 길이 빈 기체 우선"
                     : makes_room ? "순환 대기 해소, 옆에 선 기체가 길을 비움"
                                  : "순환 대기, 길이 빈 기체 없음"}});
}

}  // namespace aerodt::engine::simulation
