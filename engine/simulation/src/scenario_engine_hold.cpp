// Waiting in the air: beside the approach in a rehearsal, or at a place of its own when there is no bay.

#include <algorithm>
#include <cmath>
#include <iterator>
#include <limits>
#include <memory>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::geodesy::GreatCircleDistance;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::records::OrNull;

constexpr double kCorridorClearanceDeg = 35.0;  // a place to wait is at least this far beside every corridor
constexpr double kHoldBaseM = 300.0;            // the lowest one above the deck
constexpr double kHoldTierM = 120.0;            // and from there to the next
constexpr double kHoldRingM = 600.0;

[[nodiscard]] double OrNow(double cleared_s, double now_s) { return cleared_s != 0.0 ? cleared_s : now_s; }

}  // namespace

// The three phases of a hold, or nothing when the aircraft may carry on.
//
// It leaves the route where it would start down the approach, waits beside it and comes back to the same point. Any later and
// it would wait on the approach, the one place where nobody may.
std::optional<HoldPlan> ScenarioEngine::HoldPhases(const AircraftPtr& aircraft, const PhasePtr& finished, double now_s,
                                                   const ObservationsPtr& observations) {
  const Permit clearance = aircraft->clearance;
  if (!clearance || !aircraft->route->descent_index) return std::nullopt;
  const bool returning = finished->stage_name == "hold_return";
  if (aircraft->index - 1 != static_cast<std::int64_t>(*aircraft->route->descent_index) && !(ground_control && returning)) {
    return std::nullopt;
  }
  bool gate_ready = !ground_control || EnsureArrivalGate(aircraft, now_s, observations);
  const ArrivalCapacityDecision capacity =
      ArrivalDepartureCapacity(clearance->vertiport, clearance->fato, aircraft->flight->flight_id, now_s);
  gate_ready = gate_ready && capacity.Granted();
  // Its slot is only a prediction: the one before it can still stand on the pad and wait for a robot. The pad is claimed once,
  // at the beginning of the last leg, never because a time has come.
  double wait = MaxOf(0.0, OrNow(clearance->cleared_s, now_s) - now_s - aircraft->route->RemainingToTouchdown(aircraft->index, 0.0));
  if (ground_control && gate_ready && (returning || !clearance->Holding() || wait < psu->CurrentTuning().minimum_hold_s)) {
    gate_ready = CommitFinalArrival(aircraft, {clearance->vertiport, clearance->fato}, now_s);
    if (!gate_ready) clearance->gate_reason = "선행편 착륙장 이탈 대기";
  }
  if (returning && gate_ready) {
    aircraft->hold = nullptr;
    if (const auto* const waiting = holds->Find(aircraft->flight->destination)) (*waiting)->Erase(aircraft->aircraft_id);
    psu->Waiting().Release(aircraft->flight->flight_id);
    return std::nullopt;
  }
  if (aircraft->hold && !returning) return std::nullopt;
  if (!clearance->Holding() && gate_ready) return std::nullopt;
  if (!gate_ready) {
    wait = MaxOf(MaxOf(wait, psu->CurrentTuning().stand_wait_s), psu->CurrentTuning().minimum_hold_s);
    auto told = std::make_shared<Instruction>();
    told->clearance = "hold";
    told->clearance_reason = !capacity.Granted() ? std::optional(capacity.reason) : clearance->gate_reason;
    aircraft->instruction = std::move(told);
  }
  if (wait < psu->CurrentTuning().minimum_hold_s) return std::nullopt;

  const Geodetic entry = finished->points.back();
  // Drawn to fit the wait: two thirds of it at most go into the way out and back.
  const PsuPolicy& rules = policy->psu;
  const double speed = rules.hold_speed_mps;
  const double radius = MinOf(rules.hold_radius_m, MaxOf(rules.hold_min_radius_m, wait * speed / 3.0));
  Geodetic fix = entry;
  HoldPlace slot;
  if (obstacles) {
    const Separation separation{policy->pilot.traffic_horizontal_m, policy->pilot.traffic_vertical_m};
    const std::unique_ptr<BayCandidates> candidates = QueueCandidates(aircraft);
    const auto claim = psu->Waiting().Reserve(aircraft->flight->flight_id, aircraft->flight->destination, *candidates, entry, now_s,
                                              separation, [&](const Geodetic& point) { return HoldingLegClear(entry, point); });
    if (claim) {
      fix = claim->target;
      slot = claim->slot;
    }
  } else {
    const HoldingFix found = HoldingFixAt(aircraft->flight->destination, entry, radius);
    fix = found.point;
    slot = found.slot;
  }
  aircraft->hold_slot = slot;
  const double travel = GreatCircleDistance(entry, fix);
  const double leg_s = speed != 0.0 ? travel / speed : 0.0;
  // One that has used its wait up on the way still stops: turning out of the corridor and straight back is no waiting.
  const double station = MaxOf(rules.hold_min_station_s, wait - 2.0 * leg_s);
  PhaseDetail out, still;
  out.hold_seconds = still.hold_seconds = RoundToDigits(wait, 1);
  still.sequence = clearance->sequence;
  return HoldPlan{
      std::make_shared<const Phase>("hold_exit", "역천이, 대기 지점 이동", std::vector{entry, fix}, leg_s, speed, std::move(out)),
      std::make_shared<const Phase>("hold", "PSU 대기", std::vector{fix, fix}, station, 0.0, std::move(still)),
      std::make_shared<const Phase>("hold_return", "접근 복귀", std::vector{fix, entry}, leg_s, speed)};
}

void ScenarioEngine::EnterHold(const AircraftPtr& aircraft, const HoldPlan& plan, double now_s) {
  const RoutePtr route = aircraft->route;
  PhaseList phases = route->phases;
  phases.insert(std::next(phases.begin(), static_cast<std::ptrdiff_t>(aircraft->index)), {plan.exit, plan.hold, plan.back});
  auto rebuilt = std::make_shared<Route>(route->key, std::move(phases), route->arrival, route->departure, route->flight_model);
  rebuilt->direct = route->direct;
  rebuilt->boarding = route->boarding;
  rebuilt->alighting = route->alighting;
  aircraft->route = std::move(rebuilt);
  auto hold = std::make_shared<Hold>();
  hold->entered_s = now_s;
  hold->seconds = plan.exit->detail.hold_seconds.value_or(0.0);
  if (aircraft->clearance) hold->sequence = aircraft->clearance->sequence;
  hold->slot = aircraft->hold_slot;  // kept here, so that the next one to wait for this deck gets another
  aircraft->hold = hold;
  aircraft->hold_seconds += *hold->seconds;
  aircraft->elapsed = 0.0;
  aircraft->phase = "hold_exit";
  const std::string& port = aircraft->flight->destination;
  if (!holds->Contains(port)) holds->Set(port, std::make_shared<PortHolds>());
  holds->At(port)->Set(aircraft->aircraft_id, hold);
  Record(now_s, "hold", aircraft->flight,
         {{"seconds", RoundToDigits(*hold->seconds, 1)}, {"sequence", OrNull(hold->sequence)}});
}

// The place clear of the corridors and of everybody who waits already from which the aircraft is back soonest.
HoldingFix ScenarioEngine::HoldingFixAt(const std::string& vertiport, const Geodetic& entry, std::optional<double> radius_m) {
  const auto* const record = vertiports->Find(vertiport);
  const Geodetic centre{record ? (*record)->latitude_deg.value_or(entry.latitude_deg) : entry.latitude_deg,
                        record ? (*record)->longitude_deg.value_or(entry.longitude_deg) : entry.longitude_deg, 0.0};
  std::vector<HoldSlot> used;
  std::vector<Geodetic> occupied;
  if (const auto* const waiting = holds->Find(vertiport)) {
    for (const auto& [id, holder] : **waiting) {
      if (const auto* const slot = std::get_if<HoldSlot>(&holder->slot)) used.push_back(*slot);
      if (holder->fix) occupied.push_back(*holder->fix);
    }
  }
  const std::set<std::int64_t>* const ways = corridors->Find(vertiport);
  std::vector<std::pair<std::int64_t, double>> clear;
  for (std::int64_t index = 0; index < kHoldSlots; ++index) {
    const double bearing = static_cast<double>(index) * (360.0 / static_cast<double>(kHoldSlots));
    if (!ways || std::none_of(ways->begin(), ways->end(), [&](std::int64_t corridor) {
          return AngleBetween(bearing, static_cast<double>(corridor)) < kCorridorClearanceDeg;
        })) {
      clear.emplace_back(index, bearing);
    }
  }
  if (clear.empty()) throw std::invalid_argument("접근 회랑과 분리된 대기 구역이 없습니다");
  const PsuPolicy& rules = policy->psu;
  const PilotPolicy& pilot = policy->pilot;
  const double minimum = MaxOf(kHoldMinRadiusM, rules.hold_min_radius_m);
  const double maximum = MaxOf(minimum, radius_m.value_or(rules.hold_radius_m));
  const double inbound =
      foundation::geodesy::InitialBearing(centre.latitude_deg, centre.longitude_deg, entry.latitude_deg, entry.longitude_deg);
  const double distance = GreatCircleDistance(centre, entry);
  const double horizontal_speed = MaxOf(1.0, MinOf(rules.hold_speed_mps, pilot.approach_horizontal_speed_mps));
  const double vertical_speed = MaxOf(0.1, MinOf(pilot.climb_rate_mps, pilot.descent_rate_mps));
  const double deck_height = DeckHeightOf(vertiport);
  // A full ring is followed by a wider one: nobody climbs through somebody else's height, and no place is given twice.
  for (std::int64_t ring = 0;; ++ring) {
    const double wider = static_cast<double>(ring) * kHoldRingM;
    std::optional<std::tuple<double, double, std::int64_t, std::int64_t>> best;
    HoldingFix found;
    for (const auto& [index, bearing] : clear) {
      const double projection = distance * std::cos(foundation::numeric::Radians(AngleBetween(bearing, inbound)));
      const double radius = MinOf(maximum + wider, MaxOf(minimum + wider, projection));
      Geodetic point = Offset(centre, bearing, radius);
      const double travel = GreatCircleDistance(entry, point);
      for (std::int64_t tier = 0; tier < kHoldTiers; ++tier) {
        const HoldSlot slot{index, tier, ring};
        if (std::find(used.begin(), used.end(), slot) != used.end()) continue;
        point.altitude_m = deck_height + kHoldBaseM + static_cast<double>(tier) * kHoldTierM;
        // Rings of two sizes can put two places over each other.
        if (std::any_of(occupied.begin(), occupied.end(), [&](const Geodetic& other) {
              return std::abs(point.altitude_m - other.altitude_m) < pilot.traffic_vertical_m &&
                     GreatCircleDistance(point, other) < pilot.traffic_horizontal_m;
            })) {
          continue;
        }
        const double return_s = MaxOf(travel / horizontal_speed, std::abs(point.altitude_m - entry.altitude_m) / vertical_speed);
        const std::tuple rank(return_s, travel, tier, index);
        if (best && !(rank < *best)) continue;
        best = rank;
        found = {point, slot};
      }
    }
    if (best) return found;
  }
}

// Whether an earlier approach still has the pad before it. One that was sent to a waiting bay has given it up until it rejoins:
// else the last aircraft would wait for it, and it could not move because the last one blocks its way.
bool ArrivalAhead(const Permit& clearance, const std::vector<Permit>& clearances, const std::string& vertiport,
                  const std::string& fato) {
  const auto rank = [](const Clearance& permit) {
    return std::tuple(permit.approach_started_s.value_or(std::numeric_limits<double>::infinity()), permit.requested_s,
                      std::string_view(permit.flight_id));
  };
  return std::any_of(clearances.begin(), clearances.end(), [&](const Permit& other) {
    return other->kind == PadOperation::kArrival && other != clearance && other->vertiport == vertiport && other->fato == fato &&
           !other->released_s && other->approach_started_s && !other->holding_assignment && rank(*other) < rank(*clearance);
  });
}

}  // namespace aerodt::engine::simulation
