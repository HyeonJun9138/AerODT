// Who comes to the entry of a port when: an aircraft leaves its stand late enough to arrive behind the others.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <span>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::numeric::MaxOf;

constexpr double kWaitsInTheAirS = 45.0;    // over its destination: a forecast that far ahead is no better than that
constexpr double kWorthAnotherPadS = 30.0;  // earlier than on its own
constexpr double kLeastStepS = 5.0;
constexpr int kLooksForPlaces = 20;

[[nodiscard]] PhasePtr GateOutOf(const Route& route) {
  const auto found = std::ranges::find(route.phases, "gate_out", [](const PhasePtr& phase) { return phase->stage_name; });
  return found != route.phases.end() ? *found : nullptr;
}

// Which way it looks when it comes to its pad.
[[nodiscard]] std::optional<double> HeadingAfterTaxi(const PhasePtr& gate_out, const Aircraft& aircraft) {
  return gate_out ? gate_out->AtFraction(1.0).heading_deg : aircraft.heading;
}

template <typename Counts>
[[nodiscard]] double SecondsOf(std::span<const PhasePtr> phases, Counts counts) {
  foundation::numeric::CompensatedSum seconds;
  for (const PhasePtr& phase : phases) {
    if (counts(*phase)) seconds.Add(phase->duration_s);
  }
  return seconds.Value();
}

}  // namespace

std::string PadOf(const std::shared_ptr<const RouteEnd>& end, const std::string& planned) {
  return end && end->fato && !end->fato->empty() ? *end->fato : planned;
}

std::string EntryWaitReason(const models::FlightRow& flight) {
  return "도착 " + flight.destination + " / " + flight.arrival_fato + " 진입 순서 대기 (주기장 유지)";
}

// Reads the order and books nothing. An aircraft that waits on its stand gives way to everybody before it, never the other way
// round. Every arrival pad has an order of its own, unless the rules give the port only one.
std::shared_ptr<EntryBooking> ScenarioEngine::PreviewArrivalEntry(const AircraftPtr& aircraft, const FlightPtr& flight,
                                                                  const RoutePtr& route, double now_s, bool cached_only,
                                                                  const std::shared_ptr<EntryBooking>& mature_booking) {
  auto slot = std::make_shared<EntryBooking>();
  slot->key.vertiport = flight->destination;
  if (!route->descent_index) {
    slot->entry_s = slot->departure_s = now_s;
    return slot;
  }
  const PsuPolicy& rules = policy->psu;
  const std::string& own_id = flight->flight_id;
  if (const std::string pad = ArrivalPadOf(*route, *flight); rules.entry_per_fato && !pad.empty()) slot->key.fato = pad;
  const EntryKey& key = slot->key;

  const auto before_descent = std::span(route->phases).first(*route->descent_index);
  double lead_s = 60.0 + 1.5 * SecondsOf(before_descent, [](const Phase&) { return true; });
  // Comparing pads may not fly the route of every pair once: it takes an estimate that is there already, or the plan's times.
  if (pilots && (cached_only ? pilots->Abilities().cached_entry_estimate : pilots->Abilities().entry_estimates)) {
    const PhasePtr gate_out = GateOutOf(*route);
    const contracts::EntryRequest request{route, HeadingAfterTaxi(gate_out, *aircraft)};
    const auto estimate_s = cached_only ? pilots->CachedEntryEstimate(request) : pilots->EstimateToEntry(request);
    if (estimate_s) lead_s = (gate_out ? gate_out->duration_s : 0.0) + *estimate_s;
  }
  // The touchdowns are kept apart, not the entries: from two directions both can need the pad together.
  double offset_s = SecondsOf(
      route->phases, [](const Phase& phase) { return phase.stage_name == "descent" || phase.stage_name == "landing"; });
  if (route->landing_index && CountsAsFlown(*aircraft)) {
    // The others are counted as they fly. The nominal times of the approach are minutes short of that: with them it would leave
    // behind somebody whom it follows in truth, and meet another one over the pad.
    const PhasePtr gate_out = GateOutOf(*route);
    const contracts::EtaObservation from_take_off{.heading_deg = HeadingAfterTaxi(gate_out, *aircraft),
                                                  .end_index = static_cast<std::int64_t>(*route->landing_index) + 1};
    offset_s = (gate_out ? gate_out->duration_s : 0.0) + pilots->RemainingRouteEstimate(*route, policy->pilot, from_take_off) +
               scenario_energy::OverPadSeconds(*aircraft, *route, policy->pilot) - lead_s;
  }
  const double desired_s = now_s + lead_s + offset_s;
  double touchdown_s = desired_s;
  const double spacing_s = EntrySpacing(rules, psu->CurrentTuning().landing_separation_s);

  std::unordered_map<std::string, double> others;  // their touchdowns
  // Somebody flies this one by hand: it waits for aircraft that fly, not for the plans of those that stand. Otherwise its
  // departure would move away from the pilot with every new forecast.
  const bool passes_waiting = aircraft->external && psu->CurrentTuning().manual_arrival_priority;
  // Where one order serves the whole port and departures have a reserve, an aircraft leaves only behind the traffic that flies.
  const bool protects_stream = !key.fato && !aircraft->external && rules.arrival_sequence_policy == "reserve";
  // A booking whose time has come does not look at the others that still stand: each would send the other one back for ever.
  if (!mature_booking && !passes_waiting) {
    for (const auto& [owner, booking] : *entry_forecasts) {
      if (owner == own_id) break;  // whoever booked later does not push it back
      if (booking->key != key) continue;
      const double landing_offset_s = booking->landing_offset_s.value_or(offset_s);
      const double travel_s = booking->entry_s + landing_offset_s - booking->departure_s;
      others[owner] = MaxOf(booking->entry_s + landing_offset_s, now_s + travel_s);  // it cannot come before it has flown
    }
  }
  const auto place_of = [this](const std::string& owner) {
    std::int64_t place = 0;
    for (const auto& [booked, booking] : *entry_forecasts) {
      if (booked == owner) return place;
      ++place;
    }
    return std::int64_t{-1};
  };
  for (const auto& [id, other] : *fleet) {
    const FlightPtr flown = other->flight;
    const RoutePtr way = other->route;
    if (!flown || !way || !way->landing_index || flown->flight_id == own_id) continue;
    const std::string& owner = flown->flight_id;
    if (other->index > static_cast<std::int64_t>(*way->landing_index) || other->phase == Aircraft::kParked ||
        other->phase == "charge" || other->phase == "gate_in") {
      others.erase(owner);
      continue;
    }
    if (flown->destination != key.vertiport || (key.fato && ArrivalPadOf(*way, *flown) != *key.fato)) continue;
    if (protects_stream) {
      // A short way can catch up with the flight before it when that one taxies for long: it has to be in the air first.
      if (other->departed_s) touchdown_s = MaxOf(touchdown_s, desired_s + *other->departed_s + spacing_s - now_s);
      if (!other->IsAirborne()) {
        touchdown_s = MaxOf(touchdown_s, desired_s + MaxOf(1.0, rules.prediction_buffer_s));
        continue;
      }
    }
    if (mature_booking && !other->IsAirborne()) {
      // It rolls already, but it has booked behind this one, and until it flies its booking counts.
      const auto* const booked = entry_forecasts->Find(owner);
      if (booked && (*booked)->key == key) {
        const double own_entry_s = mature_booking->entry_s, other_entry_s = (*booked)->entry_s;
        if (other_entry_s > own_entry_s + 1e-6 ||
            (std::abs(other_entry_s - own_entry_s) <= 1e-6 && place_of(owner) > place_of(own_id))) {
          continue;
        }
      }
    }
    // Also one that waits in the air past its time: with the way back from its bay, and not before its slot.
    double eta_s = now_s + Remaining(other);
    if (const Permit permit = other->clearance; permit && !permit->released_s && permit->approach_s) {
      eta_s = MaxOf(eta_s, permit->cleared_s - rules.prediction_buffer_s);
    }
    if (protects_stream) touchdown_s = MaxOf(touchdown_s, eta_s + spacing_s);
    others[owner] = eta_s;
  }

  std::vector<double> touchdowns;
  touchdowns.reserve(others.size());
  for (const auto& [owner, expected_s] : others) touchdowns.push_back(expected_s);
  std::ranges::sort(touchdowns);
  const auto keep_apart = [&] {
    double previous_s = -std::numeric_limits<double>::infinity();
    for (const double expected_s : touchdowns) {
      const double occupied_s = MaxOf(expected_s, previous_s + spacing_s);
      previous_s = occupied_s;
      if (std::abs(touchdown_s - occupied_s) < spacing_s) touchdown_s = occupied_s + spacing_s;
    }
  };
  keep_apart();
  // Others take off and land there on the pads beside. It would have to let them go first in the air: it waits on its stand.
  if (SharesDeckAir() && !aircraft->external) {
    const double lands_in_s = psu->Deck().PortOf(key.vertiport).lands_in_s;
    for (int again = 0; again < kLooksForPlaces; ++again) {
      const DeckUse own{.from_s = touchdown_s - lands_in_s, .lands = true, .pad = key.fato.value_or("")};
      const double waits_s = WaitsOverDeck(key.vertiport, own_id, own, mature_booking != nullptr);
      if (waits_s <= kWaitsInTheAirS) break;
      touchdown_s += MaxOf(waits_s - kWaitsInTheAirS, kLeastStepS);
      keep_apart();
    }
  }
  slot->entry_s = touchdown_s - offset_s;
  slot->departure_s = now_s + (touchdown_s - desired_s);
  slot->landing_offset_s = offset_s;
  return slot;
}

// Whether it may go now. The first question books a place in the order, and that place stays; only its time moves back when
// traffic is in the way.
bool ScenarioEngine::MeterArrivalEntry(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route, double now_s) {
  if (!route->descent_index) return true;
  const auto tell_to_wait = [&](const EntryBooking& booking) {
    auto told = std::make_shared<Instruction>();
    told->action = "departure_wait";
    told->reason = EntryWaitReason(*flight);
    told->entry_s = booking.entry_s;
    told->ready_s = booking.departure_s;
    aircraft->instruction = std::move(told);
  };
  if (const auto* const known = entry_forecasts->Find(flight->flight_id)) {
    const std::shared_ptr<EntryBooking> booked = *known;
    if (now_s + 1e-6 >= booked->departure_s) {
      if (PadClosed({flight->destination, flight->arrival_fato}, now_s) &&
          TakesOtherPad(aircraft, flight, route, booked->departure_s, now_s)) {
        return false;
      }
      const auto slot = PreviewArrivalEntry(aircraft, flight, route, now_s, true, booked);
      if (slot->departure_s <= now_s + 0.5) return true;  // the times it was promised stay as they are
      if (TakesOtherPad(aircraft, flight, route, slot->departure_s - kWorthAnotherPadS, now_s)) return false;
      const auto landing_offset_s = slot->landing_offset_s ? slot->landing_offset_s : booked->landing_offset_s;
      *booked = *slot;
      booked->landing_offset_s = landing_offset_s;
      ForgetReadyDepartures();
    }
    tell_to_wait(*booked);
    return false;
  }
  std::shared_ptr<EntryBooking> slot;
  if (pilots && pilots->Abilities().prepared_entry_estimate) {
    if (!pilots->PrepareEntryEstimate({route, HeadingAfterTaxi(GateOutOf(*route), *aircraft)})) {
      auto told = std::make_shared<Instruction>();
      told->action = "departure_wait";
      told->reason = "진입 순서 예측 준비 중 (주기장 유지)";
      aircraft->instruction = std::move(told);
      return false;
    }
    slot = PreviewArrivalEntry(aircraft, flight, route, now_s, true);
  } else {
    slot = PreviewArrivalEntry(aircraft, flight, route, now_s);
  }
  const double desired_s = slot->entry_s - (slot->departure_s - now_s);
  entry_forecasts->Set(flight->flight_id, std::make_shared<EntryBooking>(*slot));
  ForgetReadyDepartures();
  assigned_plans->Set(flight->flight_id, {flight, route});
  if (slot->entry_s <= desired_s + 0.5) return true;
  tell_to_wait(*slot);
  return false;
}

}  // namespace aerodt::engine::simulation
