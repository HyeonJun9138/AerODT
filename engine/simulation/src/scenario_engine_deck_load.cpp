// When to leave, by how busy the decks are (deck_load.hpp).
//
// An aircraft that would have to wait over its destination waits on its stand instead, where that costs no charge. And it stays
// there as long as others would take off and land before it: standing on its pad it would keep the landings from it.
#include <algorithm>
#include <limits>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/scenario_engine.hpp"

namespace aerodt::engine::simulation {
namespace {

constexpr double kTaxiS = 90.0;      // from a stand to a pad, for those who have not chosen their pad yet
constexpr double kLiftsOffS = 30.0;  // a take-off that is under way began about that long ago
constexpr double kKeptWaitingS = 15.0;  // an arrival that has asked for so long is not on its way down in a moment

[[nodiscard]] std::vector<DeckUse> InOrder(std::vector<DeckUse> uses) {
  std::ranges::stable_sort(uses, {}, &DeckUse::from_s);
  return uses;
}

}  // namespace

// Who is about to use the air over that deck, moving or at its gate.
std::shared_ptr<const std::vector<DeckComing>> ScenarioEngine::ComingOver(const std::string& vertiport) {
  if (dispatch) {
    if (const auto found = dispatch->coming.find(vertiport); found != dispatch->coming.end()) return found->second;
  }
  const double now_s = time_s;
  auto coming = std::make_shared<std::vector<DeckComing>>();
  DeckOrder& order = psu->Deck();
  const double lands_in_s = order.PortOf(vertiport).lands_in_s;
  for (const auto& [id, other] : *fleet) {
    const FlightPtr flight = FlightOf(other);
    if (!flight || other->failed) continue;
    const std::string& flight_id = flight->flight_id;
    if (!other->flight || !other->route) {
      if (flight->origin != vertiport || !other->IsParked()) continue;
      double ready_s = std::max({flight->off_block_s, other->ready_s, now_s});
      if (const auto* const booked = entry_forecasts->Find(flight_id)) ready_s = std::max(ready_s, (*booked)->departure_s);
      coming->push_back({flight_id, {.from_s = ready_s + kTaxiS, .pad = flight->departure_fato}, false});
      continue;
    }
    if (flight->origin == vertiport) {
      const std::string pad = PadOf(other->route->departure, flight->departure_fato);
      if (order.Leaves(flight_id, now_s)) {
        coming->push_back({flight_id, {.from_s = now_s, .begun = true, .pad = pad}, true});
      } else if (other->IsAirborne()) {
        if (other->phase == "takeoff")
          coming->push_back({flight_id, {.from_s = now_s - kLiftsOffS, .begun = true, .pad = pad}, true});
      } else if (order.Asks(flight_id, now_s)) {
        coming->push_back({flight_id, {.from_s = now_s - order.WaitedFor(flight_id, now_s), .pad = pad}, true});
      } else if (const auto taxies_s = TaxiesFor(*other)) {
        coming->push_back({flight_id, {.from_s = now_s + *taxies_s, .pad = pad}, true});
      }
    }
    const Permit permit = other->clearance;
    if (flight->destination != vertiport || !other->route->landing_index || (permit && permit->used_s) ||
        other->index > static_cast<std::int64_t>(*other->route->landing_index)) {
      continue;
    }
    DeckUse use{.from_s = now_s, .lands = true, .pad = permit ? permit->fato : ArrivalPadOf(*other->route, *flight)};
    if (permit && permit->final_authorized_s) {
      use.from_s = *permit->final_authorized_s;
      use.begun = true;
    } else {
      use.from_s =
          order.Asks(flight_id, now_s) ? now_s - order.WaitedFor(flight_id, now_s) : now_s + Remaining(other) - lands_in_s;
    }
    coming->push_back({flight_id, std::move(use), true});
  }
  if (dispatch) dispatch->coming.insert_or_assign(vertiport, coming);
  return coming;
}

// How long an arrival waits over that deck that could begin its landing at `own.from_s`. Those who still stand at their gates
// count as well: the arrivals as far as they booked before this one, and the departures there, except for one that leaves its
// gate for this one: it waits as long as this one does. `mature`: they do not. Somebody who cannot leave is always about to, and
// two of them would send each other back for ever.
double ScenarioEngine::WaitsOverDeck(const std::string& vertiport, const std::string& flight_id, const DeckUse& own,
                                     bool mature) {
  const DeckOrder::Port& port = psu->Deck().PortOf(vertiport);
  const auto coming = ComingOver(vertiport);
  std::vector<DeckUse> before;
  const auto counts = [&](const DeckComing& other) {
    return other.moves || (!mature && std::ranges::find(leaves_together, other.flight_id) == leaves_together.end());
  };
  for (const DeckComing& other : *coming) {
    if (other.flight_id != flight_id && counts(other) && other.use.from_s < own.from_s) before.push_back(other.use);
  }
  if (!mature) {
    for (const auto& [owner, booking] : *entry_forecasts) {
      if (owner == flight_id) break;
      if (booking->key.vertiport != vertiport || std::ranges::find(*coming, owner, &DeckComing::flight_id) != coming->end())
        continue;
      const double begins_s = booking->entry_s + booking->landing_offset_s.value_or(0.0) - port.lands_in_s;
      if (begins_s < own.from_s) before.push_back({.from_s = begins_s, .lands = true, .pad = booking->key.fato.value_or("")});
    }
  }
  return BeginsBehind(InOrder(std::move(before)), own, port.spacing, time_s) - own.from_s;
}

// How long a departure would stand on its pad if it left its stand now. Whoever was ready after it does not go before it, so its
// time comes. The pad is its own from then on: while an arrival waits in the air for that very pad, longer than it does itself, it
// stays on its stand until that one is down, however soon its own time seems to come.
double ScenarioEngine::WaitsOnItsPad(const Aircraft& aircraft, const models::FlightRow& flight, const std::string& pad,
                                     double taxi_s) {
  const DeckUse own{.from_s = std::max(flight.off_block_s, aircraft.ready_s) + taxi_s, .pad = pad};
  const DeckOrder& order = psu->Deck();
  const auto coming = ComingOver(flight.origin);  // held here: outside of a pass nobody else keeps the list
  std::vector<DeckUse> before;
  for (const DeckComing& other : *coming) {
    if (!other.moves || other.flight_id == flight.flight_id || other.use.from_s >= own.from_s) continue;
    if (other.use.lands && order.Asks(other.flight_id, time_s) && order.WaitedFor(other.flight_id, time_s) >= kKeptWaitingS &&
        SameFato(flight.origin, other.use.pad, pad)) {
      return std::numeric_limits<double>::infinity();
    }
    before.push_back(other.use);
  }
  return BeginsBehind(InOrder(std::move(before)), own, psu->Deck().PortOf(flight.origin).spacing, time_s) - time_s - taxi_s;
}

}  // namespace aerodt::engine::simulation
