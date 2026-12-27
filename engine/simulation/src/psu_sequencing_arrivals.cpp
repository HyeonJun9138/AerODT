// The PSU's answers about arrivals: the landing number, the slot, the stand, and who may begin the approach.
#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <tuple>
#include <utility>

#include "aerodt/engine/simulation/arrival_sequence.hpp"
#include "aerodt/engine/simulation/psu_sequencing.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using contracts::ArrivalObservation;
using foundation::numeric::MaxOf;

// One that was never counted counts as none.
void CountUp(std::optional<std::int64_t>& revision) { revision = revision.value_or(0) + 1; }

[[nodiscard]] const std::string& FirstText(const std::string& first, const std::string& second) {
  return first.empty() ? second : first;
}

[[nodiscard]] bool SamePad(const Clearance& a, const Clearance& b) { return a.vertiport == b.vertiport && a.fato == b.fato; }

[[nodiscard]] bool IsUsable(const ArrivalObservation& observed, double now_s) {
  return std::isfinite(observed.eta_s) && std::isfinite(observed.remaining_s) && observed.remaining_s >= 0.0 &&
         std::isfinite(observed.pad_available_s.value_or(now_s));
}

// Whether a landing on one of the pads is certain. Its time is the predicted one, or the slot while there is no prediction.
[[nodiscard]] bool IsCommittedAt(const Clearance& permit, const std::string& vertiport, std::span<const std::string> fatos) {
  return permit.kind == PadOperation::kArrival && permit.Active() && permit.final_authorized_s &&
         permit.vertiport == vertiport && std::ranges::count(fatos, permit.fato) != 0;
}
[[nodiscard]] double LandingTimeOf(const Clearance& permit) { return permit.eta_s.value_or(permit.cleared_s); }

}  // namespace

// ---- requests ----------------------------------------------------------------------------------------------------------

Permit PsuSequencer::RequestArrival(const ArrivalRequest& request) {
  const auto& [flight_id, pad_key, stand, earliest_s, now_s, stands, defer_stand] = request;
  if (Permit existing = FindClearance(flight_id)) return existing;
  last_request_s_ = MaxOf(last_request_s_, now_s);
  PadTimeline& pad = Pad(pad_key);
  double cleared_s = pad.Earliest(MaxOf(earliest_s, now_s), PadOperation::kArrival, tuning_->landing_separation_s);

  const std::string& vertiport = pad_key.vertiport;
  const std::vector<std::string> choices = stands ? *stands : StandsAt(vertiport);
  if (stands) stand_choices_[flight_id] = choices;
  // Nobody knows the stands of this vertiport: the planned one is taken without asking.
  const bool unknown_stands = !stands && choices.empty();
  std::optional<std::string> chosen;
  if (!defer_stand) {
    const bool wanted = stand && !stand->empty() && (unknown_stands || std::ranges::count(choices, *stand) != 0);
    if (wanted && stands_->Free(vertiport, *stand, flight_id)) {
      chosen = stand;
    } else if (unknown_stands) {
      chosen = stand;
    } else if (tuning_->reassign_stand) {
      chosen = stands_->FirstFree(vertiport, choices, flight_id);
    }
  }
  std::string reason;
  if (defer_stand) {
    reason = "접지 후 GATE 배정";
  } else if (!chosen) {
    // Every stand is taken. The time one frees is not knowable here, so the aircraft is held for a look-again interval past its
    // own arrival rather than cleared onto a deck with nowhere to park.
    cleared_s = MaxOf(cleared_s, earliest_s + tuning_->stand_wait_s);
    reason = "주기장 대기";
  } else if (chosen != stand) {
    reason = "주기장 변경 " + stand.value_or("None") + " → " + *chosen;
  }
  const double hold_s = MaxOf(0.0, cleared_s - earliest_s);
  PermitState state = hold_s >= tuning_->minimum_hold_s ? PermitState::kHolding : PermitState::kGranted;
  if (hold_s > tuning_->maximum_hold_s) {
    state = PermitState::kRefused;
    if (reason.empty()) reason = "대기 한도 초과";
  }

  auto permit = std::make_shared<Clearance>();
  permit->flight_id = flight_id;
  permit->vertiport = vertiport;
  permit->fato = pad_key.fato;
  permit->stand = chosen;
  permit->kind = PadOperation::kArrival;
  permit->sequence = ++landing_numbers_[vertiport];
  permit->state = state;
  permit->requested_s = now_s;
  permit->wanted_s = earliest_s;
  permit->cleared_s = cleared_s;
  permit->hold_s = hold_s;
  permit->reason = FirstText(reason, state == PermitState::kGranted ? "대기 없음" : "선행 착륙 대기");
  permit->planned_stand = stand;
  permit->gate_revision = 0;
  permit->gate_reason = FirstText(reason, "계획 주기장 유지");
  permit->deferred_stand = defer_stand;
  if (state != PermitState::kRefused) {
    pad.Hold(cleared_s, tuning_->landing_separation_s, flight_id, PadOperation::kArrival);
    if (!choices.empty() && chosen) stands_->Reserve(vertiport, *chosen, flight_id);
  }
  Register(permit);
  return permit;
}

// Commits a prevalidated assignment; the permit goes on saying which stand was planned.
Permit PsuSequencer::AssignArrivalStand(const std::string& flight_id, const std::string& stand, const std::string& reason,
                                        const std::optional<std::string>& expected_departure) {
  Permit permit = FindClearance(flight_id);
  if (!permit || permit->state == PermitState::kRefused) throw std::invalid_argument("유효한 도착 허가가 없습니다");
  // Fail before anything is changed.
  if (expected_departure) {
    stands_->ReserveFuture(permit->vertiport, stand, flight_id, expected_departure);
  } else {
    stands_->Reserve(permit->vertiport, stand, flight_id);
  }
  if (permit->stand != stand) {
    if (permit->stand && !permit->stand->empty()) stands_->Unreserve(permit->vertiport, *permit->stand, flight_id);
    permit->stand = stand;
    CountUp(permit->gate_revision);
    permit->gate_reason = reason;
  }
  return permit;
}

// Reserves the replacement, commits the intent, then releases the old. `apply_route` is synchronous and must either accept
// atomically or leave the flight as it is. No physics step runs inside this transaction.
bool PsuSequencer::ReassignArrival(const std::string& flight_id, const std::string& fato, const std::optional<std::string>& stand,
                                   double eta_s, double now_s, const ApplyRoute& apply_route) {
  const Permit permit = FindClearance(flight_id);
  if (!permit || !permit->Active() || permit->used_s || fato == permit->fato) return false;
  const bool deferred = permit->deferred_stand.value_or(false);
  if (permit->approach_started_s && !deferred) return false;
  if (permit->final_authorized_s || deferred == stand.has_value()) return false;
  const bool in_need = reserve_->LevelOf(flight_id) != ReserveLevel::kNone;
  const bool closed = monitor_ && monitor_->OutOfService(permit->vertiport, contracts::ResourceType::kFato, permit->fato, now_s);
  if (deferred && !in_need && !closed && !Deck().Asks(flight_id, now_s)) return false;
  const std::string vertiport = permit->vertiport;
  const std::string old_fato = permit->fato;
  const std::string old_stand = permit->stand.value_or("");
  const bool had_reservation = stand && stands_->Reservation(vertiport, *stand) == flight_id;
  if (stand) stands_->Reserve(vertiport, *stand, flight_id);
  PadTimeline& pad = Pad({vertiport, fato});
  std::vector<PadSlot> old_slots = pad.slots;
  const double cleared_s =
      pad.Earliest(MaxOf(now_s, eta_s), PadOperation::kArrival, tuning_->landing_separation_s, flight_id);
  pad.Release(flight_id);
  pad.Hold(cleared_s, tuning_->landing_separation_s, flight_id, PadOperation::kArrival);
  const auto take_back = [&] {
    pad.slots = std::move(old_slots);
    if (stand && !had_reservation) stands_->Unreserve(vertiport, *stand, flight_id);
  };
  bool accepted = false;
  try {
    accepted = apply_route();
  } catch (...) {
    take_back();
    throw;
  }
  if (!accepted) {
    take_back();
    return false;
  }
  Pad({vertiport, old_fato}).Release(flight_id);
  if (!old_stand.empty() && old_stand != stand) stands_->Unreserve(vertiport, old_stand, flight_id);
  permit->fato = fato;
  permit->stand = stand;
  permit->cleared_s = cleared_s;
  permit->eta_s = eta_s;
  permit->prediction_s = now_s;
  permit->approach_s.reset();  // the normal prediction and approach checks must run again
  permit->arrival_forecast.reset();
  IssueApproachTime(*permit, now_s);
  permit->hold_s = MaxOf(0.0, cleared_s - permit->wanted_s);
  permit->state = PermitState::kHolding;
  CountUp(permit->revision);
  CountUp(permit->gate_revision);
  permit->gate_release_aircraft_id.reset();
  permit->gate_available_s.reset();
  permit->landing_staging.reset();
  if (deferred) {
    permit->reason = (in_need  ? "잔량 보호 착륙장 변경 "
                      : closed ? "닫힌 착륙장 변경 "
                               : "출발편이 있는 착륙장 변경 ") +
                     old_fato + " → " + fato + ", 접지 후 주기장 배정";
    permit->gate_reason = permit->reason;
    return true;
  }
  permit->reason = "착륙 자원 재배정 " + old_fato + "/" + FirstText(old_stand, "-") + " → " + fato + "/" + *stand;
  permit->gate_reason = permit->reason;
  std::vector<std::string> choices = StandsAt(vertiport);
  if (choices.empty()) choices.push_back(*stand);
  stand_choices_[flight_id] = std::move(choices);
  return true;
}

// An occupied gate cannot be overwritten by a predicted arrival time.
Permit PsuSequencer::ReconsiderArrival(const std::string& flight_id, double now_s) {
  Permit permit = FindClearance(flight_id);
  if (!permit || permit->stand || permit->state == PermitState::kRefused) return permit;
  const auto named = stand_choices_.find(flight_id);
  std::vector<std::string> choices = named != stand_choices_.end() ? named->second : StandsAt(permit->vertiport);
  if (!tuning_->reassign_stand) {
    std::erase_if(choices, [&](const std::string& stand) { return stand != permit->planned_stand; });
  }
  const auto stand = stands_->FirstFree(permit->vertiport, choices, flight_id);
  if (!stand) return permit;
  permit->stand = stand;
  stands_->Reserve(permit->vertiport, *stand, flight_id);
  permit->cleared_s = MaxOf(now_s, permit->cleared_s != 0.0 ? permit->cleared_s : now_s);
  permit->reason = "주기장 배정 " + *stand;
  return permit;
}

// An unusable tentative gate must not exclude another ready arrival. Issued approach commitments keep their gate until
// lifecycle release. This changes resource intent only; the engine retains the flown route.
bool PsuSequencer::ReleaseUncommittedStand(const std::string& flight_id) {
  const Permit permit = FindClearance(flight_id);
  if (!permit || permit->approach_started_s || permit->final_authorized_s || permit->used_s || permit->released_s) return false;
  if (permit->stand && !permit->stand->empty()) stands_->Unreserve(permit->vertiport, *permit->stand, flight_id);
  permit->stand.reset();
  permit->gate_release_aircraft_id.reset();
  permit->gate_available_s.reset();
  permit->landing_staging.reset();
  Suspend(*permit, last_request_s_, "주기장 재확보 대기");
  return true;
}

void PsuSequencer::Suspend(Clearance& permit, double now_s, std::string reason) {
  Pad({permit.vertiport, permit.fato}).Release(permit.flight_id);
  permit.approach_s.reset();
  permit.arrival_forecast.reset();
  permit.state = PermitState::kHolding;
  permit.reason = std::move(reason);
  IssueApproachTime(permit, now_s);
}

// ---- the sequence, booked anew -----------------------------------------------------------------------------------------

struct PsuSequencer::Expected {
  Permit permit;
  const ArrivalObservation* observed;
};

void PsuSequencer::SortExpected(std::vector<Expected>& arrivals, double now_s, double buffer_s) const {
  // The earliest moment an arrival could use a slot, which is the part of its wanted time that does not depend on the order
  // chosen here.
  const auto soonest = [&](const Expected& arrival) {
    return MaxOf(MaxOf(now_s, arrival.observed->eta_s) + buffer_s, arrival.observed->pad_available_s.value_or(now_s));
  };
  const auto manual = [&](const Expected& arrival) { return tuning_->manual_arrival_priority && arrival.observed->manual; };
  std::optional<double> by_hand_s;
  for (const Expected& arrival : arrivals) {
    if (manual(arrival)) by_hand_s = by_hand_s ? foundation::numeric::MinOf(*by_hand_s, soonest(arrival)) : soonest(arrival);
  }
  // A hand-flown aircraft books before the ones it is competing with, and only those. Anything that could be down and clear
  // before the pilot could even arrive stays in front: booking the whole calendar to the person would leave the deck idle while
  // an automatic arrival a minute from the threshold orbited, which is a blockade rather than a priority. Within each group the
  // one that can be there first goes first, so no order chosen here can idle the pad.
  const auto behind = [&](const Expected& arrival) {
    return by_hand_s && !manual(arrival) && !(soonest(arrival) + tuning_->landing_separation_s <= *by_hand_s);
  };
  // An approach already committed keeps its precedence whatever else is waiting: it is on final and nothing here is worth
  // moving it for.
  using Rank = std::tuple<bool, double, bool, double, bool, double, double, std::int64_t>;
  std::vector<std::pair<Rank, Expected>> ranked;
  ranked.reserve(arrivals.size());
  for (Expected& arrival : arrivals) {
    const Clearance& permit = *arrival.permit;
    const Rank rank{!permit.final_authorized_s, permit.final_authorized_s.value_or(0.0),
                    !permit.approach_started_s, permit.approach_started_s.value_or(0.0),
                    behind(arrival),            soonest(arrival),
                    permit.requested_s,         permit.sequence};
    ranked.emplace_back(rank, std::move(arrival));
  }
  std::ranges::stable_sort(ranked, {}, &std::pair<Rank, Expected>::first);
  std::ranges::transform(ranked, arrivals.begin(), [](auto& entry) { return std::move(entry.second); });
}

void PsuSequencer::RefreshArrivals(const ArrivalObservations& observations, double now_s, double buffer_s) {
  std::vector<Expected> expected;
  std::unordered_map<PadKey, double> occupied_until;
  for (const Permit& permit : Clearances(PadOperation::kArrival, PermitScope::kActive)) {
    if (permit->used_s) {
      if (!permit->arrival_forecast) continue;
      const double clear_s = *permit->used_s + permit->arrival_forecast->pad_vacate_s;
      double& until_s = occupied_until.try_emplace({permit->vertiport, permit->fato}, now_s).first->second;
      until_s = MaxOf(MaxOf(now_s, clear_s), until_s);
      continue;
    }
    const auto seen = observations.find(permit->flight_id);
    if (seen == observations.end()) continue;
    if (!IsUsable(seen->second, now_s)) {
      if (!permit->final_authorized_s) {
        Suspend(*permit, now_s, "유효한 도착 예측 대기");
        permit->eta_s.reset();
        permit->prediction_s.reset();
      }
      continue;
    }
    expected.push_back({permit, &seen->second});
    Pad({permit->vertiport, permit->fato}).Release(permit->flight_id);
  }
  SortExpected(expected, now_s, buffer_s);

  std::vector<ObservedArrival> waiting_arrivals;
  waiting_arrivals.reserve(expected.size());
  for (const auto& [permit, observed] : expected) waiting_arrivals.push_back({permit.get(), observed});
  const auto yields_to = reserve_->Precedence(waiting_arrivals, tuning_->landing_separation_s);

  // By pad, in the order the first of each comes.
  std::vector<std::pair<PadKey, std::vector<Expected>>> queues;
  for (const Expected& arrival : expected) {
    const auto& [permit, observed] = arrival;
    permit->eta_s = MaxOf(now_s, observed->eta_s);
    permit->prediction_s = now_s;
    if (const auto leader = yields_to.find(permit->flight_id); leader != yields_to.end()) {
      Suspend(*permit, now_s, "잔량 보호 우선 착륙 " + leader->second);
      continue;
    }
    // Initial approach keeps its place when it becomes ready again, but only final authority can override a departure reserve.
    if (!permit->final_authorized_s) {
      if (observed->approach_ready == false) {
        // A blocked exit is not an executable predecessor. Keep its number, but leave this capacity to an arrival that can use
        // it.
        const std::string gate_reason = permit->gate_reason.value_or("");
        Suspend(*permit, now_s, FirstText(observed->approach_wait_reason, FirstText(gate_reason, "도착 지상 경로 확보 대기")));
        continue;
      }
      const bool deferred = permit->deferred_stand.value_or(false);
      if (!deferred) ReconsiderArrival(permit->flight_id, now_s);
      if (!permit->stand && !deferred) {
        // No speculative pad booking when there is nowhere to taxi to.
        Suspend(*permit, now_s, "주기장 확보 대기");
        continue;
      }
    }
    const PadKey pad{permit->vertiport, permit->fato};
    auto queue = std::ranges::find(queues, pad, &std::pair<PadKey, std::vector<Expected>>::first);
    if (queue == queues.end()) queue = queues.insert(queues.end(), {pad, {}});
    queue->second.push_back(arrival);
  }
  for (const auto& [pad, queue] : queues) {
    std::vector<WaitingArrival> waiting;
    waiting.reserve(queue.size());
    for (const auto& [permit, observed] : queue) {
      WaitingArrival& arrival = waiting.emplace_back();
      arrival.observed = observed;
      arrival.sequence = permit->sequence;
      arrival.requested_s = permit->requested_s;
      arrival.wanted_s = permit->wanted_s;
      arrival.cleared_s = permit->cleared_s;
      arrival.approach_started_s = permit->approach_started_s;
      arrival.final_authorized_s = permit->final_authorized_s;
      if (permit->arrival_forecast) arrival.forecast_policy = permit->arrival_forecast->policy;
    }
    const auto until = occupied_until.find(pad);
    // The whole plan first: it is made from the slots of the previous tick, which booking overwrites.
    for (auto& [place, slot_s, forecast] :
         PlanArrivals(waiting, Pad(pad), now_s, buffer_s, *tuning_,
                      until != occupied_until.end() ? std::optional(until->second) : std::nullopt)) {
      const auto& [permit, observed] = queue[place];
      permit->arrival_forecast = std::make_shared<const contracts::ArrivalForecast>(std::move(forecast));
      Book(*permit, slot_s, observed->remaining_s, now_s, buffer_s);
    }
  }
}

void PsuSequencer::Book(Clearance& permit, double cleared_s, double remaining_s, double now_s, double buffer_s) {
  if (std::abs(cleared_s - permit.cleared_s) >= 0.5) CountUp(permit.revision);
  permit.cleared_s = cleared_s;
  permit.hold_s = MaxOf(0.0, cleared_s - permit.wanted_s);
  permit.approach_s = cleared_s - MaxOf(0.0, remaining_s) - buffer_s;
  permit.state = *permit.approach_s > now_s + 0.5 ? PermitState::kHolding : PermitState::kGranted;
  permit.reason = permit.approach_started_s ? "접근 진행, 도착 예측 갱신" : permit.Holding() ? "예측 슬롯 대기" : "예측 접근 가능";
  IssueApproachTime(permit, now_s);
  Pad({permit.vertiport, permit.fato}).Hold(cleared_s, tuning_->landing_separation_s, permit.flight_id, PadOperation::kArrival);
}

void PsuSequencer::IssueApproachTime(Clearance& permit, double now_s) const {
  if (!permit.approach_s) {
    permit.eat_s.reset();
    permit.eat_moved_s.reset();
    return;
  }
  const double wanted_s = *permit.approach_s;
  if (!permit.eat_s) {
    permit.eat_s = wanted_s;
    permit.eat_revision = 0;
    permit.eat_revised_s = now_s;
    permit.eat_moved_s = 0.0;
    return;
  }
  const double moved_s = wanted_s - *permit.eat_s;
  if (std::abs(moved_s) < tuning_->eat_revision_s) return;
  permit.eat_s = wanted_s;
  CountUp(permit.eat_revision);
  permit.eat_revised_s = now_s;
  permit.eat_moved_s = moved_s;
}

// ---- the approach ------------------------------------------------------------------------------------------------------

bool PsuSequencer::BeginApproach(const std::string& flight_id, double now_s, double headway_s, std::int64_t capacity) {
  const Permit permit = FindClearance(flight_id);
  if (!permit || !permit->Active() || permit->used_s || (!permit->stand && !permit->deferred_stand.value_or(false)) ||
      !permit->approach_s) {
    return false;
  }
  if (permit->approach_started_s) return true;
  if (now_s + 0.5 < *permit->approach_s) return false;
  std::int64_t begun = 0;
  bool too_close = false;
  bool overtaking = false;
  for (const auto& [key, other] : unreleased_) {
    if (other->kind != PadOperation::kArrival || !other->Unreleased() || !SamePad(*other, *permit)) continue;
    if (other->approach_started_s) {
      ++begun;
      too_close = too_close || now_s - *other->approach_started_s < headway_s;
    } else if (other != permit && other->Active() && (other->stand || other->deferred_stand.value_or(false)) &&
               other->approach_s && other->cleared_s < permit->cleared_s) {
      overtaking = true;
    }
  }
  if (begun >= capacity || too_close) {
    permit->reason = "선행 접근 간격 대기";
    return false;
  }
  // Never jump ahead of a ready, earlier slot just because fleet iteration happens to visit this aircraft first.
  if (overtaking) {
    permit->reason = "선행편 접근 개시 대기";
    return false;
  }
  permit->approach_started_s = now_s;
  permit->reason = "접근 허가, 최종 패드 재확인";
  return true;
}

// One final landing grant per pad, until the pad was observed to be free. Where the air over the deck is shared the turn there
// is the order of the landings: neither a slot nor the start of the approach may keep somebody from it, else the one in its bay
// would wait for the slot of one that cannot come past it.
bool PsuSequencer::CommitFinalArrival(const std::string& flight_id, double now_s, bool by_turn) {
  const Permit permit = FindClearance(flight_id);
  if (!permit || !permit->Active()) return false;
  if (permit->final_authorized_s) return true;
  if (by_turn) {
    if (!permit->approach_started_s) permit->approach_started_s = now_s;
  } else {
    const PadKey pad{permit->vertiport, permit->fato};
    const bool booked = std::ranges::any_of(Pad(pad).slots, [&](const PadSlot& slot) {
      return slot.flight_id == flight_id && slot.operation == PadOperation::kArrival;
    });
    if (!booked || PadCommitted(pad, flight_id)) return false;
  }
  permit->final_authorized_s = now_s;
  return true;
}

bool PsuSequencer::CommittedArrivalConflict(const std::string& vertiport, std::span<const std::string> adjacent_fatos,
                                            double needed_by_s) const {
  return std::ranges::any_of(unreleased_, [&](const auto& entry) {
    return IsCommittedAt(*entry.second, vertiport, adjacent_fatos) && LandingTimeOf(*entry.second) <= needed_by_s;
  });
}

std::optional<double> PsuSequencer::CommittedArrivalEarliest(const std::string& vertiport,
                                                             std::span<const std::string> adjacent_fatos) const {
  std::optional<double> earliest_s;
  for (const auto& [key, permit] : unreleased_) {
    if (!IsCommittedAt(*permit, vertiport, adjacent_fatos)) continue;
    const double landing_s = LandingTimeOf(*permit);
    if (std::isnan(landing_s)) return landing_s;
    earliest_s = earliest_s ? foundation::numeric::MinOf(*earliest_s, landing_s) : landing_s;
  }
  return earliest_s;
}

}  // namespace aerodt::engine::simulation
