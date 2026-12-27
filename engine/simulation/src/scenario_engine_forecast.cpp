// What is expected of the aircraft in the air: when each will be down, what the PSU makes of it, and what the pilots do about
// the others around them.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/arrival_allocation.hpp"
#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

namespace {

using contracts::ArrivalEnergyLevel;
using contracts::TrafficRow;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::Radians;
using foundation::records::OrNull;

constexpr double kMetresPerDegree = 111320.0;

struct FlatOffset {
  double north_m{};
  double east_m{};
};
[[nodiscard]] FlatOffset OffsetFrom(const Geodetic& origin, const Geodetic& place) {
  return {(place.latitude_deg - origin.latitude_deg) * kMetresPerDegree,
          (place.longitude_deg - origin.longitude_deg) * kMetresPerDegree * std::cos(Radians(origin.latitude_deg))};
}

// Whether it has rolled off its pad after the landing.
[[nodiscard]] bool HasLeftItsPad(const Aircraft& aircraft, double clear_radius_m) {
  const Geodetic& touchdown = aircraft.route->phases.at(aircraft.route->landing_index.value())->points.back();
  const FlatOffset offset = OffsetFrom(touchdown, aircraft.Position());
  return Hypot(offset.north_m, offset.east_m) >= clear_radius_m;
}

// How the others see it.
[[nodiscard]] TrafficRow TrafficRowOf(const Aircraft& aircraft, const Phase& phase) {
  const contracts::Telemetry& told = *aircraft.telemetry;
  const auto last_leg = static_cast<std::int64_t>(phase.points.size()) - 2;
  const std::int64_t leg = std::max<std::int64_t>(0, std::min(told.segment_index.value_or(0), last_leg));
  const Geodetic& from = phase.points.at(static_cast<std::size_t>(leg));
  const Geodetic& to = phase.points.at(static_cast<std::size_t>(leg) + 1);
  const FlatOffset along = OffsetFrom(from, to), own = OffsetFrom(from, aircraft.Position());

  TrafficRow row;
  row.aircraft_id = aircraft.aircraft_id;
  row.phase = aircraft.phase;
  row.position = aircraft.Position();
  row.motion = {.heading_deg = aircraft.heading,
                .speed_mps = aircraft.speed_mps,
                .ground_speed_mps = told.ground_speed_mps,
                .north_mps = told.north_mps,
                .east_mps = told.east_mps,
                .climb_mps = aircraft.climb_mps};
  row.route_phase = phase.stage_name;
  row.destination = aircraft.flight->destination;
  row.arrival_fato = aircraft.route->arrival->fato.value_or("");
  row.right_room_m = phase.detail.right_room_m.value_or(0.0);
  row.right_offset_m =
      (-along.east_m * own.north_m + along.north_m * own.east_m) / MaxOf(1.0, Hypot(along.north_m, along.east_m));
  row.resume_target = to;
  if (const Permit& clearance = aircraft.clearance) {
    row.sequence = static_cast<double>(clearance->sequence);
    row.requested_s = clearance->requested_s;
    row.approach_started_s = clearance->approach_started_s;
    row.final_authorized_s = clearance->final_authorized_s;
  }
  return row;
}

// It told the pilots of its charge already at this level, or at a worse one.
[[nodiscard]] bool IsWorse(ArrivalEnergyLevel level, std::optional<ArrivalEnergyLevel> last) {
  return !last || (*last == ArrivalEnergyLevel::kReserve && level == ArrivalEnergyLevel::kCritical);
}

}  // namespace

// ---- asking for a landing ----------------------------------------------------------------------

contracts::ArrivalRequestDecision ScenarioEngine::PilotArrivalRequestDecision(const AircraftPtr& aircraft) {
  RequireRoute(*aircraft);  // a person may ask without ever having been cleared to depart
  const RoutePtr route = aircraft->route;
  const double remaining_s = pilots || aircraft->external ? Remaining(aircraft)
                                                          : route->RemainingToTouchdown(aircraft->index, aircraft->elapsed);
  const auto descent_index =
      static_cast<std::int64_t>(route->descent_index ? *route->descent_index : route->landing_index.value());
  const bool near_entry = NearQueueEntry(aircraft);
  if (pilots && pilots->Abilities().arrival_request) {
    return pilots->DecideArrivalRequest({.remaining_s = remaining_s,
                                         .phase_index = aircraft->index,
                                         .descent_index = descent_index,
                                         .near_entry = near_entry});
  }
  // The rehearsal has no pilots, but somebody asks there as well, and it says that this is not a pilot's answer.
  const double lead_s = policy->pilot.arrival_request_lead_s;
  const bool due = remaining_s <= lead_s || aircraft->index >= descent_index || near_entry;
  const auto wait_s = std::max<std::int64_t>(1, static_cast<std::int64_t>(std::ceil(remaining_s - lead_s)));
  return {.due = due,
          .lead_s = lead_s,
          .remaining_s = remaining_s,
          .reason = due ? "kinematic pilot request criterion reached"
                        : "kinematic pilot waits " + std::to_string(wait_s) + " s",
          .owner = "pilot",
          .source = "kinematic-pilot"};
}

void ScenarioEngine::AskPsu(const AircraftPtr& aircraft, double now_s) {
  if (aircraft->clearance || !aircraft->route->landing_index) return;
  const contracts::ArrivalRequestDecision decision = PilotArrivalRequestDecision(aircraft);
  if (!decision.due) return;
  const FlightPtr flight = aircraft->flight;
  std::vector<std::string> stands = StandsOf(flight->destination);
  if (ground_control) {
    std::erase_if(stands, [&](const std::string& stand) { return !ArrivalCandidate(aircraft, stand); });
  }
  const Permit clearance = psu->RequestArrival({.flight_id = flight->flight_id,
                                                .pad = {flight->destination, ArrivalPadOf(*aircraft->route, *flight)},
                                                .stand = flight->arrival_stand,
                                                .earliest_s = now_s + decision.remaining_s,
                                                .now_s = now_s,
                                                .stands = std::move(stands),
                                                .defer_stand = policy->psu.assign_gate_after_touchdown});
  aircraft->clearance = clearance;
  if (clearance->stand && !clearance->stand->empty() && *clearance->stand != flight->arrival_stand) {
    RetargetArrivalGate(aircraft, *clearance->stand);
  }
  Record(now_s, "arrival_request", flight,
         {{"role", "pilot"},
          {"direction", "pilot_to_psu"},
          {"request_mode", "automatic"},
          {"trigger_reason", decision.reason},
          {"sequence", clearance->sequence},
          {"hold_s", foundation::numeric::RoundToDigits(clearance->hold_s, 1)},
          {"state", std::string(NameOf(clearance->state))},
          {"stand", OrNull(clearance->stand)},
          {"reason", clearance->reason}});
}

void ScenarioEngine::ReviewArrivalAllocation(const AircraftPtr& aircraft, double now_s, const ObservationsPtr& observations) {
  ReviewArrival(*this, aircraft, now_s, observations);
}

// ---- the forecast of a tick --------------------------------------------------------------------

// Whether it could begin the approach if the PSU cleared it now, and why not.
contracts::ArrivalObservation ScenarioEngine::ObserveArrival(const AircraftPtr& aircraft, double remaining_s, double now_s,
                                                             const ObservationsPtr& observations) {
  const PsuPolicy& rules = policy->psu;
  const std::string flight_id = aircraft->flight->flight_id;  // a copy: another stand gives the aircraft another row
  bool ready = true;
  std::string wait_reason;
  if (ground_control && rules.predictive_arrivals) {
    // At the final gate there is no deadline. The question where a hand-flown aircraft is writes its progress down, so it is
    // asked every time; of the others only when the answer is used.
    const std::optional<bool> at_gate = aircraft->external ? std::optional(AtFinalGate(aircraft)) : std::nullopt;
    ready = EnsureArrivalGate(aircraft, now_s, observations, std::nullopt, [&]() -> std::optional<double> {
      if (at_gate ? *at_gate : AtFinalGate(aircraft)) return std::nullopt;
      return now_s + remaining_s - policy->psu.prediction_buffer_s;
    });
    if (const auto& guidance = aircraft->telemetry->guidance; guidance && guidance->reason == "vertical_landing") ready = true;
    if (!ready) psu->ReleaseUncommittedStand(flight_id);
  }
  const Permit clearance = aircraft->clearance;
  if (!clearance->approach_started_s && aircraft->instruction->Yields()) {
    // It was sent behind somebody. A slot of its own, which it cannot use, would keep that one waiting.
    ready = false;
    wait_reason = "교통 분리 대기";
  }
  const ArrivalCapacityDecision capacity =
      ArrivalDepartureCapacity(clearance->vertiport, clearance->fato, flight_id, now_s);
  if (!capacity.Granted() && !clearance->final_authorized_s) {
    ready = false;
    wait_reason = capacity.reason;
  }
  const auto* const bay = psu->Waiting().reservations->Find(flight_id);
  if (ready && rules.predictive_arrivals && !clearance->approach_started_s && bay && (*bay)->state != BayState::kEnroute &&
      !QueueReturnClear(aircraft)) {
    // A free stand does not help an aircraft that cannot leave its bay: the pad goes to the next one that can.
    ready = false;
    wait_reason = "대기점 복귀 경로 확보 대기";
  }
  contracts::ArrivalObservation observed = scenario_energy::Observe(*this, aircraft, remaining_s);
  observed.eta_s = now_s + remaining_s;
  observed.remaining_s = remaining_s;
  observed.approach_ready = ready;
  observed.approach_wait_reason = std::move(wait_reason);
  const auto& descent = aircraft->route->descent_index;
  observed.holding = aircraft->phase == "hold" ||
                     (aircraft->hold_seconds > 0.0 && descent && aircraft->index >= static_cast<std::int64_t>(*descent));
  observed.manual = aircraft->external != nullptr;
  return observed;
}

void ScenarioEngine::RefreshPredictions(double now_s) {
  ArrivalObservations expected;
  std::vector<TrafficRow> traffic;
  const ObservationsPtr on_ground = ground_control ? GroundObservations() : std::make_shared<const Observations>();
  AssignLandedGates(now_s, on_ground);
  for (const auto& [id, aircraft] : *fleet) {
    if (!aircraft->flight || !aircraft->route) continue;
    if ((aircraft->phase == "gate_in" || (aircraft->clearance && aircraft->clearance->used_s && !aircraft->IsAirborne())) &&
        HasLeftItsPad(*aircraft, policy->psu.pad_clear_radius_m)) {
      ReleaseArrivalPad(aircraft, now_s);
    }
    if (!aircraft->IsAirborne() || aircraft->failed) continue;
    AskPsu(aircraft, now_s);
    ReviewArrivalAllocation(aircraft, now_s, on_ground);
    const double remaining_s = Remaining(aircraft);
    if (aircraft->clearance) {
      contracts::ArrivalObservation observed = ObserveArrival(aircraft, remaining_s, now_s, on_ground);
      if (const auto report = psu->Reserve().Assess(*aircraft->clearance, observed, now_s)) {
        DetailRecord detail{{"role", "psu"}};
        const Json told = report->ToRecord();
        for (const auto& [name, value] : told.AsRecord().Members()) detail.Set(name, value);
        Record(now_s, "arrival_priority", aircraft->flight, std::move(detail));
      }
      expected.insert_or_assign(aircraft->flight->flight_id, std::move(observed));
    }
    const RoutePtr route = aircraft->route;
    const auto last = static_cast<std::int64_t>(route->phases.size()) - 1;
    TrafficRow& row =
        traffic.emplace_back(TrafficRowOf(*aircraft, *route->phases.at(static_cast<std::size_t>(std::min(aircraft->index, last)))));
    const auto* const bay = psu->Waiting().reservations->Find(aircraft->flight->flight_id);
    row.psu_holding_assigned = bay != nullptr;
    row.reserve_level = static_cast<std::int64_t>(psu->Reserve().LevelOf(aircraft->flight->flight_id));
    row.reserve_deadline_s = psu->Reserve().DeadlineOf(aircraft->flight->flight_id);
    if (aircraft->clearance) {
      // An entry of 0 cannot be: the descent comes after the take-off.
      const auto entry = static_cast<std::int64_t>(route->descent_index.value_or(0) ? *route->descent_index
                                                                                   : route->landing_index.value());
      row.terminal_arrival_active =
          aircraft->index >= entry || NearQueueEntry(aircraft) || (bay && (*bay)->state != BayState::kEnroute);
    }
  }
  if (policy->psu.predictive_arrivals) SequenceArrivals(expected, traffic, now_s);
  InstructPilots(traffic, now_s);
}

// The PSU puts the arrivals in order; the pilots are told the order of this tick, and new stands are taken up.
void ScenarioEngine::SequenceArrivals(const ArrivalObservations& expected, std::vector<TrafficRow>& traffic, double now_s) {
  std::unordered_map<std::string, std::optional<std::string>> stands_before;
  for (const auto& [id, aircraft] : *fleet) {
    if (aircraft->clearance) stands_before.emplace(id, aircraft->clearance->stand);
  }
  psu->RefreshArrivals(expected, now_s, policy->psu.prediction_buffer_s);
  for (TrafficRow& row : traffic) {
    const Permit clearance = fleet->At(row.aircraft_id)->clearance;
    if (!clearance || clearance->released_s || clearance->prediction_s != now_s) continue;
    const auto observed = expected.find(clearance->flight_id);
    if (observed == expected.end()) continue;
    row.arrival_fato = clearance->fato;
    const auto& forecast = clearance->arrival_forecast;
    if (!forecast) {
      row.psu_slot_unavailable = !clearance->approach_s;
    } else if (forecast->order > 0) {
      row.psu_forecast = forecast;
      row.psu_order = forecast->order;
      row.manual = observed->second.manual;
      row.unimpeded_soc_pct = observed->second.unimpeded_touchdown_soc_pct;
      row.hold_soc_pct_per_s = observed->second.hold_soc_pct_per_s;
    }
  }
  for (const auto& [id, aircraft] : *fleet) {
    if (!aircraft->clearance || !aircraft->clearance->stand) continue;
    const std::string stand = *aircraft->clearance->stand;
    const auto before = stands_before.find(id);
    if (before == stands_before.end() || before->second != stand) RetargetArrivalGate(aircraft, stand);
  }
}

// Every aircraft in the air gets what its pilot decided about the others, or an empty instruction.
void ScenarioEngine::InstructPilots(const std::vector<TrafficRow>& traffic, double now_s) {
  contracts::PilotSeat::Instructions commands;
  if (pilots && pilots->Abilities().traffic_commands) commands = pilots->CommandTraffic(traffic, policy->pilot, now_s);
  if (SharesDeckAir()) {
    for (const auto& [id, aircraft] : *fleet) {
      if (aircraft->IsAirborne() && aircraft->flight && !aircraft->external) MovesOn(*aircraft, now_s);
    }
  }
  for (const auto& [id, aircraft] : *fleet) {
    if (!aircraft->IsAirborne()) continue;
    const std::shared_ptr<Instruction> before = aircraft->instruction;
    const auto* const command = commands.Find(id);
    const std::shared_ptr<Instruction> told = command ? Instruction::Of(*command) : std::make_shared<Instruction>();
    if (told->Yields()) {
      if (const GivingWay way = GivesWay(aircraft, now_s); way != GivingWay::kStops) {
        told->action = "monitor";
        told->reason = way == GivingWay::kPasses ? "항로를 따라 본 예측상 간격 유지, 비행 계속"
                                                 : "멈출 자리로 다른 기체 통과 예상, 비행 계속";
      }
    }
    // Its pilot, who sees straight ahead only, moves over to the right. Along the ways of both that may lead nearer.
    if (told->action == "avoid_right" && told->traffic_id &&
        MovesIntoTheWay(aircraft, *told->traffic_id, *told->right_m, now_s)) {
      told->action = "monitor";
      told->right_m.reset();
      told->reason = "우측 이동 때 간격 감소 예상, 항로 유지";
    }
    const double pace = PaceFor(aircraft, now_s);
    MovesOver(aircraft, now_s);
    // Of two only one slows down, and only when they come too close along their ways. Straight ahead both see the other one coming,
    // and when both slow down they meet all the same, a little later. Nobody else knows of it either.
    if (told->action == "slow" && told->traffic_id && pace == 1.0 &&
        (SlowsFor(*told->traffic_id, aircraft->aircraft_id, now_s) || HasLookedAt(*aircraft, *told->traffic_id, now_s))) {
      told->action = "monitor";
      told->speed_factor.reset();
      told->reason = "항로를 따라 본 예측상 감속 불필요, 비행 계속";
    }
    // One that keeps to the right for somebody slows down all the same.
    if (pace < 1.0 && !told->Yields()) told->speed_factor = foundation::numeric::MinOf(pace, told->speed_factor.value_or(1.0));
    if (pace < 1.0 && !told->Yields() && told->action != "avoid_right") {
      told->action = "slow";
      told->traffic_id = psu->Deck().StopOf(aircraft->flight->flight_id).traffic_id;
      told->reason = "항로 앞쪽 근접 예상, 미리 감속";
    }
    if (const double right_m = ComesPastAt(aircraft, now_s); !told->Yields() && right_m > told->right_m.value_or(0.0)) {
      told->action = "avoid_right";
      told->traffic_id = psu->Deck().StopOf(aircraft->flight->flight_id).comes_past;
      told->right_m = right_m;
      told->reason = "감속만으로 간격 부족, 항로 우측으로 통과";
    }
    aircraft->instruction = told;
    const FlightPtr flight = aircraft->flight;
    const auto said = [](const Instruction& one) { return one.action.value_or(""); };
    const bool same_order = told->traffic_order && before->traffic_order ? *told->traffic_order == *before->traffic_order
                                                                         : !told->traffic_order && !before->traffic_order;
    if (flight && (!said(*told).empty() || !said(*before).empty()) && (told->action != before->action || !same_order)) {
      DetailRecord detail{{"action", said(*told).empty() ? std::string("clear") : *told->action},
                          {"traffic_id", OrNull(told->traffic_id)}};
      if (told->traffic_order) detail.Set("traffic_order", told->traffic_order->ToRecord());
      Record(now_s, "traffic_advisory", flight, std::move(detail));
    }
    // A pilot who runs low says so once, and once more when it becomes critical.
    const auto& readback = told->arrival_readback;
    if (!readback || !readback->level || *readback->level == ArrivalEnergyLevel::kNormal) continue;
    const auto last = pilot_energy_reports.find(flight->flight_id);
    if (!IsWorse(*readback->level, last != pilot_energy_reports.end() ? std::optional(last->second) : std::nullopt)) continue;
    pilot_energy_reports[flight->flight_id] = *readback->level;
    Record(now_s, "pilot_energy_advisory", flight, readback->ToRecord().AsRecord());
  }
}

}  // namespace aerodt::engine::simulation
