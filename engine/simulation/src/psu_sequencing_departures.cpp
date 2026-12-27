// The PSU's answers about departures: what is in the way, which pad, who moves together, and the slot.
#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <string_view>
#include <tuple>
#include <unordered_set>
#include <utility>

#include "aerodt/engine/simulation/psu_sequencing.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

// The lists here are the pads of one deck and the departures of the next minutes: too short for a set to pay.
[[nodiscard]] bool Contains(std::span<const std::string> names, const std::string& name) {
  return std::ranges::find(names, name) != names.end();
}

// Without what is there already, and without the ones left out.
[[nodiscard]] std::vector<std::string> Distinct(std::span<const std::string> names,
                                                std::span<const std::string> left_out = {}) {
  std::vector<std::string> distinct;
  for (const std::string& name : names) {
    if (!Contains(left_out, name) && !Contains(distinct, name)) distinct.push_back(name);
  }
  return distinct;
}

[[nodiscard]] bool HasReason(std::span<const PermitBlocker> blockers, BlockerReason reason) {
  return std::ranges::find(blockers, reason, &PermitBlocker::reason) != blockers.end();
}

// Whether an arrival that waits in the air comes before a departure whose path it crosses.
//
// It does once it has waited longer than a departure would cost it, and could begin its approach now.
[[nodiscard]] bool HasPriority(const ArrivalConflict& arrival, double now_s, double minimum_hold_s) {
  const Clearance& permit = *arrival.permit;
  if (!arrival.airborne || arrival.failed || !permit.Active() || !permit.stand || !permit.approach_s ||
      arrival.hold_seconds < minimum_hold_s) {
    return false;
  }
  if (permit.approach_started_s) return true;
  if (*permit.approach_s > now_s + 0.5) return false;
  if (arrival.bay) return *arrival.bay == BayState::kHolding && arrival.return_clear;
  return !arrival.told_to_yield;
}

}  // namespace

// ---- what is in the way ------------------------------------------------------------------------------------------------

// The engine may calculate that two terminal volumes overlap, but it does not decide what that means operationally. This is the
// single owner of the rules that turn those observations into blockers.
std::vector<PermitBlocker> PsuSequencer::DepartureBlockers(const DepartureSituation& situation) const {
  const auto& [vertiport, fato] = situation.pad;
  std::vector<PermitBlocker> blocked;
  for (const TerminalBlocker& claim : situation.terminal_conflicts) blocked.push_back(PermitBlocker::Of(claim));
  if (monitor_) {
    const auto* const state = monitor_->Resource(vertiport, contracts::ResourceType::kFato, fato, situation.now_s);
    if (!state || !state->Usable()) {
      PermitBlocker& closed = blocked.emplace_back();
      closed.reason = BlockerReason::kFatoUnavailable;
      closed.flight_id = "resource:" + vertiport + ":" + fato;
      closed.vertiport = vertiport;
      closed.fato = fato;
    }
  }
  for (const auto& [place, pad, owner] : situation.pad_occupants) {
    if (place != vertiport || owner == situation.flight_id || !Contains(situation.adjacent_fatos, pad)) continue;
    PermitBlocker& occupied = blocked.emplace_back();
    occupied.reason = BlockerReason::kPadOccupied;
    occupied.flight_id = owner;
    occupied.vertiport = place;
    occupied.fato = pad;
  }
  if (!situation.predictive_arrivals || !situation.terminal_enabled) return blocked;

  for (const auto& [key, permit] : unreleased_) {
    if (permit->kind != PadOperation::kArrival) continue;
    const auto reason = ProtectedArrival(*permit, situation);
    if (!reason) continue;
    PermitBlocker& arriving = blocked.emplace_back();
    arriving.reason = *reason;
    arriving.flight_id = permit->flight_id;
    arriving.vertiport = vertiport;
    arriving.fato = fato;
  }
  const double minimum_hold_s = MaxOf(tuning_->landing_separation_s, tuning_->mixed_separation_s);
  for (const ArrivalConflict& arrival : situation.arrival_conflicts) {
    const Clearance& permit = *arrival.permit;
    PermitBlocker blocker;
    blocker.flight_id = permit.flight_id;
    blocker.vertiport = permit.vertiport;
    blocker.fato = permit.fato;
    blocker.overlap = arrival.overlap;
    if (arrival.window) {
      // An initial approach is a future conflict, not current ground occupancy. Only a proven complete gap can bypass arrival
      // priority; the actual pad and terminal blockers above stay.
      if (arrival.window->fits) continue;
      blocker.reason = arrival.window->reason;
      blocker.departure_clear_s = arrival.window->departure_clear_s;
      blocker.arrival_guard_s = arrival.window->arrival_guard_s;
    } else {
      if (!HasPriority(arrival, situation.now_s, minimum_hold_s)) continue;
      if (situation.distinct_fatos_separated && vertiport == permit.vertiport && fato != permit.fato) continue;
      blocker.reason = BlockerReason::kWaitingArrivalPriority;
    }
    blocked.push_back(std::move(blocker));
  }
  return blocked;
}

// An arrival without a stand has none on purpose until it has touched down. Its pad is protected all the same, also where
// departures and arrivals are taken as separated: a departure that taxies there now could shut it out.
std::optional<BlockerReason> PsuSequencer::ProtectedArrival(const Clearance& arrival, const DepartureSituation& situation) const {
  if (!arrival.deferred_stand.value_or(false) || arrival.vertiport != situation.pad.vertiport ||
      arrival.fato != situation.pad.fato || arrival.flight_id == situation.flight_id || arrival.used_s || arrival.released_s) {
    return std::nullopt;
  }
  const double clear_by_s = situation.now_s + MaxOf(0.0, situation.taxi_s) + tuning_->mixed_separation_s;
  if (reserve_->LevelOf(arrival.flight_id) != ReserveLevel::kNone) return BlockerReason::kReserveArrivalPriority;
  if (reserve_->NeedsPad(arrival.flight_id, clear_by_s)) return BlockerReason::kArrivalWaitBudget;
  // On one pad the departure has to be through its climb as well before the other one lands.
  const bool comes_down =
      arrival.approach_started_s && arrival.eta_s && *arrival.eta_s <= clear_by_s + MaxOf(0.0, situation.climb_s);
  if (arrival.final_authorized_s || comes_down) return BlockerReason::kArrivalOnApproach;
  return std::nullopt;
}

DepartureDecision PsuSequencer::AssessDeparture(std::span<const PermitBlocker> blockers) const {
  if (blockers.empty()) return {PermitState::kGranted, "출발 검토 통과", nullptr};
  const auto any = [&](BlockerReason reason) { return HasReason(blockers, reason); };
  const char* const reason = any(BlockerReason::kFatoUnavailable)           ? "버티포트 보고상 출발 FATO 사용 불가"
                             : any(BlockerReason::kArrivalOnApproach)       ? "같은 패드 접근편 도착 전 이륙, 상승 시간 부족"
                             : any(BlockerReason::kArrivalWindowTooShort)   ? "도착 전 지상이동과 이륙 완료 시간 부족"
                             : any(BlockerReason::kDepartureWindowUnproven) ? "도착 전 출발 완료 예측 확인 대기"
                             : any(BlockerReason::kWaitingArrivalPriority)  ? "대기 도착편 우선, 지상 출발 순서 조정"
                                                                            : "이륙 경로 또는 패드 점유";
  return {PermitState::kHolding, reason, nullptr};
}

// ---- the slot ----------------------------------------------------------------------------------------------------------

DepartureDecision PsuSequencer::AuthorizeDeparture(const DepartureRequest& request, std::span<const PermitBlocker> blockers,
                                                   bool committed_arrival) {
  FollowToPad(request);
  DepartureDecision review = AssessDeparture(blockers);
  if (!review.Granted()) {
    if (HasReason(blockers, BlockerReason::kWaitingArrivalPriority)) Pad(request.pad).Release(request.flight_id);
    return review;
  }
  // Forecast vacate times are useful for sequencing but cannot release a pad. Only the operator's observed exit closes an
  // occupied slot.
  if (committed_arrival || PadCommitted(request.pad, request.flight_id)) {
    const std::string reason = "선행편의 공용 패드 이탈 확인 대기";
    DeferDeparture(request.flight_id, reason);
    return {PermitState::kHolding, reason, nullptr};
  }
  Permit permit = RequestDeparture(request);
  const double earliest_s = Pad(request.pad).Earliest(request.earliest_s, PadOperation::kDeparture,
                                                      tuning_->departure_separation_s, request.flight_id);
  if (request.earliest_s < MaxOf(permit->cleared_s, earliest_s)) {
    return {PermitState::kHolding, "공용 패드 운항 간격", std::move(permit)};
  }
  return {PermitState::kGranted, "이륙 경로 예약", std::move(permit)};
}

// The pads are chosen again while an aircraft waits on its stand. The one it no longer asks for is free, also when the answer
// for the new one is to wait.
void PsuSequencer::FollowToPad(const DepartureRequest& request) {
  const Permit permit = FindClearance(request.flight_id, PadOperation::kDeparture);
  if (!permit || permit->used_s || permit->released_s) return;
  const PadKey before{permit->vertiport, permit->fato};
  if (before == request.pad) return;
  Pad(before).Release(request.flight_id, PadOperation::kDeparture);
  permit->vertiport = request.pad.vertiport;
  permit->fato = request.pad.fato;
}

Permit PsuSequencer::RequestDeparture(const DepartureRequest& request) {
  Permit permit = FindClearance(request.flight_id, PadOperation::kDeparture);
  if (permit && (permit->used_s || permit->released_s)) return permit;
  FollowToPad(request);
  last_request_s_ = MaxOf(last_request_s_, request.now_s);
  PadTimeline& pad = Pad(request.pad);
  const double cleared_s = pad.Earliest(MaxOf(request.earliest_s, request.now_s), PadOperation::kDeparture,
                                        tuning_->departure_separation_s, request.flight_id);
  const double hold_s = MaxOf(0.0, cleared_s - request.earliest_s);
  const PermitState state = hold_s >= tuning_->minimum_hold_s ? PermitState::kHolding : PermitState::kGranted;
  if (permit) {
    permit->cleared_s = cleared_s;
    permit->hold_s = MaxOf(0.0, cleared_s - permit->wanted_s);
    permit->state = state;
    permit->reason = permit->Holding() ? "선행 출발 대기" : "출발 슬롯 재확인";
    pad.Release(request.flight_id);
    pad.Hold(cleared_s, tuning_->departure_separation_s, request.flight_id, PadOperation::kDeparture);
    return permit;
  }
  permit = std::make_shared<Clearance>();
  permit->flight_id = request.flight_id;
  permit->vertiport = request.pad.vertiport;
  permit->fato = request.pad.fato;
  permit->kind = PadOperation::kDeparture;
  permit->sequence = ++last_departure_number_;
  permit->state = state;
  permit->requested_s = request.now_s;
  permit->wanted_s = request.earliest_s;
  permit->cleared_s = cleared_s;
  permit->hold_s = hold_s;
  permit->reason = hold_s < tuning_->minimum_hold_s ? "대기 없음" : "선행 출발 대기";
  pad.Hold(cleared_s, tuning_->departure_separation_s, request.flight_id, PadOperation::kDeparture);
  Register(permit);
  return permit;
}

// Gives back only an unused departure booking after preparation fails.
bool PsuSequencer::DeferDeparture(const std::string& flight_id, const std::string& reason) {
  const Permit permit = FindClearance(flight_id, PadOperation::kDeparture);
  if (!permit || permit->used_s || permit->released_s) return false;
  Pad({permit->vertiport, permit->fato}).Release(flight_id, PadOperation::kDeparture);
  permit->state = PermitState::kHolding;
  permit->reason = reason;
  return true;
}

// ---- which way ---------------------------------------------------------------------------------------------------------

// Ground alternatives belong to the vertiport and airborne route geometry to the model side. Once those feasible alternatives
// and factual conflict observations are supplied, their ordering and operational selection belong here.
PlanChoice PsuSequencer::SelectDeparturePlan(std::span<const PlanCandidate> candidates, double now_s,
                                             std::span<const ArrivalEta> arrivals, const IsBlocked& is_blocked,
                                             const EntryWait& entry_wait) {
  if (candidates.empty()) throw std::invalid_argument("a departure needs at least one way to go");
  // The vertiport proposes static alternatives and attaches its live local occupancy facts. The PSU compares them with the
  // wider arrival, FATO and terminal picture; it does not search the taxi graph. The smallest is the best, the first of equals.
  using Score = std::tuple<bool, bool, double, std::size_t, double, double, std::int64_t, std::string_view, std::string_view,
                           std::string_view>;
  std::optional<Score> best;
  PlanChoice choice;
  for (std::size_t index = 0; index < candidates.size(); ++index) {
    const PlanCandidate& candidate = candidates[index];
    const double off_s = now_s + candidate.taxi_s;
    const double departure_wait_s =
        MaxOf(0.0, Pad(candidate.departure).Earliest(off_s, PadOperation::kDeparture, tuning_->departure_separation_s) - off_s);
    const double entry_wait_s = entry_wait ? MaxOf(0.0, entry_wait(index, now_s + departure_wait_s)) : 0.0;
    const double eta_s = now_s + departure_wait_s + entry_wait_s + candidate.to_touchdown_s;

    // The calendar of the arrival pad with everybody on the way to it who has not booked yet.
    PadTimeline forecast = Pad(candidate.arrival);
    std::unordered_set<std::string> booked;
    for (const PadSlot& slot : forecast.slots) booked.insert(slot.flight_id);
    for (const ArrivalEta& other : arrivals) {
      if (other.pad != candidate.arrival || booked.contains(other.flight_id)) continue;
      forecast.Hold(MaxOf(now_s, other.eta_s), tuning_->landing_separation_s, other.flight_id, PadOperation::kArrival);
    }
    const double landing_s = forecast.Earliest(eta_s, PadOperation::kArrival, tuning_->landing_separation_s);
    const bool blocked = is_blocked && is_blocked(index);

    const Score score{blocked,
                      candidate.ground_blocked,
                      landing_s,
                      forecast.slots.size(),
                      departure_wait_s,
                      -candidate.clear_distance_m,
                      candidate.ground_route_rank,
                      candidate.departure.fato,
                      candidate.arrival.fato,
                      candidate.ground_route_id};
    if (best && !(score < *best)) continue;
    best = score;
    choice = {index, departure_wait_s, entry_wait_s, MaxOf(0.0, landing_s - eta_s), landing_s};
  }
  return choice;
}

bool LeavesBefore(const BundleCandidate& a, const BundleCandidate& b) {
  return std::tie(a.off_block_s, a.flight_id) < std::tie(b.off_block_s, b.flight_id);
}

void SortBundle(std::vector<BundleCandidate>& candidates) { std::ranges::stable_sort(candidates, LeavesBefore); }

// Demand includes parked aircraft and already committed inbound flights. A full destination needs its own ready departure,
// continuing to a port with room or closing an exchange at the first origin. The caller must prepare every member's physical
// movement permissions before committing any member. These counts neither reserve a named gate nor release one.
std::vector<std::string> FindDepartureBundle(const std::string& flight_id, std::span<const BundleCandidate> candidates,
                                             const ParkingBalances& parking) {
  std::vector<BundleCandidate> sorted;
  if (!std::ranges::is_sorted(candidates, LeavesBefore)) {
    sorted.assign(candidates.begin(), candidates.end());
    SortBundle(sorted);
    candidates = sorted;
  }
  const auto first = std::ranges::find(candidates, flight_id, &BundleCandidate::flight_id);
  if (first == candidates.end()) return {};
  // Null for a port whose numbers make no sense.
  const auto balance_of = [&parking](const std::string& port) -> const ParkingBalance* {
    const auto found = parking.find(port);
    if (found == parking.end()) return nullptr;
    const auto& [capacity, demand] = found->second;
    const bool sound = std::isfinite(capacity) && capacity >= 0.0 && std::isfinite(demand) && demand >= 0.0;
    return sound ? &found->second : nullptr;
  };
  const ParkingBalance* const at_origin = balance_of(first->origin);
  if (!at_origin || at_origin->demand < 1.0) return {};

  // Breadth first: the shortest exchange wins, and of two the one whose flights come earlier.
  struct Step {
    const BundleCandidate* flight;
    std::ptrdiff_t previous;  // in the list, -1 for the first
  };
  std::vector<Step> steps{{&*first, -1}};
  std::unordered_set<std::string_view> reached{first->destination};
  const auto path_to = [&steps](std::size_t last) {
    std::vector<std::string> path;
    for (auto at = static_cast<std::ptrdiff_t>(last); at >= 0; at = steps[static_cast<std::size_t>(at)].previous) {
      path.push_back(steps[static_cast<std::size_t>(at)].flight->flight_id);
    }
    std::ranges::reverse(path);
    return path;
  };
  for (std::size_t at = 0; at < steps.size(); ++at) {
    const std::string& destination = steps[at].flight->destination;
    const ParkingBalance* const balance = balance_of(destination);
    if (!balance) continue;
    const auto [capacity, demand] = *balance;
    // Every intermediate port was full and exchanges exactly one stand. Only the final destination gains demand; closing at the
    // origin leaves its original demand intact, even if it was over capacity.
    if (destination == first->origin) {
      if (demand <= capacity) return path_to(at);
      continue;
    }
    if (demand < capacity) {
      if (demand + 1.0 <= capacity) return path_to(at);
      continue;
    }
    // An exchange cannot repair an already overfull destination: its one inbound and one outbound would leave that excess
    // unchanged.
    if (demand > capacity || demand < 1.0) continue;
    for (const BundleCandidate& next : candidates) {
      if (next.origin == destination && reached.insert(next.destination).second) {
        steps.push_back({&next, static_cast<std::ptrdiff_t>(at)});
      }
    }
  }
  return {};
}

// ---- pads kept for departures ------------------------------------------------------------------------------------------

// The rule is active only while a departure is due inside the caller's look-ahead. Existing arrival and closure effects form
// the baseline; the candidate landing is rejected only when it would reduce that baseline below the configured reserve. Thus
// four shared FATOs at 0.5 preserve two takeoff positions, while a pre-existing closure cannot deadlock a landing that does
// not consume any additional departure capacity.
ArrivalCapacityDecision PsuSequencer::ProtectDepartureCapacity(const CapacityQuestion& question) const {
  ArrivalCapacityDecision decision;
  // Only the pads shared with arrivals are subject to a departure capacity quota.
  const std::vector<std::string> takeoff = Distinct(question.takeoff_fatos, question.dedicated_takeoff_fatos);
  decision.pending_departures = Distinct(question.pending_departures);
  if (!question.enabled || decision.pending_departures.empty() || takeoff.empty()) {
    decision.state = PermitState::kGranted;
    decision.reason = takeoff.empty() ? "겸용 FATO 보호 대상 없음" : "임박한 출발편 없음, 착륙 FATO 사용 가능";
    return decision;
  }
  auto configured = static_cast<std::int64_t>(
      std::ceil(static_cast<double>(takeoff.size()) * MaxOf(0.0, MinOf(1.0, question.reserve_ratio))));
  // Some compact layouts cannot operate a landing and a departure at the same time at all. A quota greater than their geometric
  // capacity would forbid every landing, even with an empty deck.
  const auto& simultaneous = question.simultaneous_departure_capacity;
  if (simultaneous) configured = std::min(configured, std::max<std::int64_t>(0, *simultaneous));

  const bool committed = question.candidate_already_committed;
  bool taken_already = false;  // one of the pads the candidate needs is in use
  for (const std::string& fato : takeoff) {
    const bool in_use = Contains(question.currently_blocked_fatos, fato);
    const bool needed = Contains(question.candidate_blocked_fatos, fato);
    taken_already = taken_already || (in_use && needed);
    if (in_use || Contains(question.unavailable_fatos, fato)) continue;
    ++decision.available_before;
    if (!committed && needed) {
      decision.blocked_fatos.push_back(fato);
    } else {
      ++decision.available_after;
    }
  }
  decision.required = std::min(configured, decision.available_before);
  const std::string share = std::to_string(decision.available_after) + "/" + std::to_string(decision.required);
  if (!committed && simultaneous == 0 && taken_already) {
    decision.reason = "해당 FATO 선행 운항 종료 대기, 순차 이착륙";
  } else if (decision.available_after < decision.required && reserve_->LevelOf(question.arrival_id) == ReserveLevel::kEmergency) {
    // Only the share for departures that are still to come is given up. An aircraft on the pad, closed pads, final clearances
    // and paths that come too close stop the landing as before.
    decision.state = PermitState::kGranted;
    decision.reason = "비상 착륙을 위해 겸용 이착륙장의 출발 예비분 사용";
  } else if (decision.available_after < decision.required) {
    decision.reason = "이륙 FATO 보호 대기, " + share + "개만 유지";
  } else {
    decision.state = PermitState::kGranted;
    decision.reason = "이륙 FATO " + share + "개 보호";
  }
  return decision;
}

}  // namespace aerodt::engine::simulation
