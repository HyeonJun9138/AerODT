#include "aerodt/engine/simulation/psu_sequencing.hpp"

#include <algorithm>
#include <iterator>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using contracts::ResourceType;
using foundation::numeric::MaxOf;
using foundation::numeric::RoundToDigits;

Tuning TuningOf(const PsuPolicy& policy) {
  Tuning tuning;
  tuning.landing_separation_s = policy.fato_landing_separation_s;
  tuning.departure_separation_s = policy.fato_departure_separation_s;
  tuning.mixed_separation_s = policy.fato_mixed_separation_s;
  tuning.minimum_hold_s = policy.minimum_hold_s;
  tuning.maximum_hold_s = policy.maximum_hold_s;
  tuning.stand_wait_s = policy.stand_wait_s;
  tuning.reassign_stand = policy.reassign_stand;
  tuning.arrival_sequence_policy = contracts::ArrivalSequencePolicyOf(policy.arrival_sequence_policy);
  return tuning;
}

// ---- the day -----------------------------------------------------------------------------------------------------------

PsuSequencer::PsuSequencer(StandsOf stands_of, std::shared_ptr<Tuning> tuning, double now_s)
    : stands_of_(std::move(stands_of)),
      tuning_(tuning ? std::move(tuning) : std::make_shared<Tuning>()),
      waiting_(std::make_shared<HoldingQueue>()),
      stands_(std::make_shared<LocalStandTable>()),
      last_request_s_(now_s) {}

void PsuSequencer::AttachVertiports(std::shared_ptr<contracts::VertiportOperatorSeat> operators, double now_s) {
  auto monitor = std::make_shared<VertiportResourceMonitor>();
  operators->Subscribe(monitor);
  operators->PublishAll(now_s);
  monitor_ = std::move(monitor);
  stands_ = std::make_shared<ReportedStandTable>(monitor_, std::move(operators));
}

void PsuSequencer::Reset() {
  reserve_->Reset();
  deck_.Reset();
  pads_.Clear();
  waiting_->reservations->Clear();
  // The operators report the new day by themselves (ResetObservations). A sequencer on its own owns its table of stands.
  if (monitor_) {
    monitor_->Clear();
  } else {
    stands_ = std::make_shared<LocalStandTable>();
  }
  landing_numbers_.clear();
  permits_->Clear();
  unreleased_.Clear();
  stand_choices_.clear();
  log_.clear();
  last_departure_number_ = 0;
  last_request_s_ = 0.0;
}

std::vector<Permit> PsuSequencer::Holds() const {
  std::vector<Permit> held;
  std::ranges::copy_if(log_, std::back_inserter(held),
                       [&](const Permit& permit) { return permit->hold_s >= tuning_->minimum_hold_s; });
  return held;
}

HoldStatistics PsuSequencer::Statistics() const {
  const std::vector<Permit> held = Holds();
  HoldStatistics statistics;
  statistics.requests = std::ssize(log_);
  statistics.held = std::ssize(held);
  statistics.held_arrivals =
      std::ranges::count_if(held, [](const Permit& permit) { return permit->kind == PadOperation::kArrival; });
  statistics.refused = std::ranges::count_if(log_, [](const Permit& permit) { return permit->state == PermitState::kRefused; });
  if (held.empty()) return statistics;
  std::vector<double> seconds;
  seconds.reserve(held.size());
  for (const Permit& permit : held) seconds.push_back(permit->hold_s);
  std::ranges::sort(seconds);
  const double total = foundation::numeric::Sum(seconds);
  statistics.hold_seconds_total = RoundToDigits(total, 1);
  statistics.hold_seconds_mean = RoundToDigits(total / static_cast<double>(seconds.size()), 1);
  statistics.hold_seconds_median = RoundToDigits(seconds[seconds.size() / 2], 1);
  statistics.hold_seconds_max = RoundToDigits(seconds.back(), 1);
  return statistics;
}

// ---- permits -----------------------------------------------------------------------------------------------------------

void PsuSequencer::Register(const Permit& permit) {
  const PermitKey key{permit->flight_id, permit->kind};
  permits_->Set(key, permit);
  unreleased_.Set(key, permit);
  log_.push_back(permit);
}

Permit PsuSequencer::FindClearance(const std::string& flight_id, PadOperation operation) const {
  const auto* const permit = permits_->Find({flight_id, operation});
  return permit ? *permit : nullptr;
}

std::vector<Permit> PsuSequencer::Clearances(std::optional<PadOperation> operation, PermitScope scope) const {
  std::vector<Permit> found;
  for (const auto& [key, permit] : scope == PermitScope::kAll ? *permits_ : unreleased_) {
    if (operation && permit->kind != operation) continue;
    if (scope == PermitScope::kActive && !permit->Active()) continue;
    if (scope == PermitScope::kUnreleased && !permit->Unreleased()) continue;
    found.push_back(permit);
  }
  return found;
}

void PsuSequencer::MarkUsed(const std::string& flight_id, PadOperation operation, double now_s) {
  const Permit permit = FindClearance(flight_id, operation);
  if (!permit || permit->used_s) return;
  permit->used_s = now_s;
  if (operation == PadOperation::kArrival) reserve_->Finish(flight_id);
  std::vector<ObservedOperation>& observed = Pad({permit->vertiport, permit->fato}).observed;
  const double margin_s =
      MaxOf(MaxOf(tuning_->landing_separation_s, tuning_->departure_separation_s), tuning_->mixed_separation_s);
  std::erase_if(observed, [&](const ObservedOperation& begun) { return !(begun.start_s + margin_s > now_s); });
  observed.push_back({now_s, flight_id, operation});
}

Permit PsuSequencer::Complete(const std::string& flight_id, PadOperation operation, double now_s) {
  Permit permit = FindClearance(flight_id, operation);
  if (!permit) return nullptr;
  if (!permit->released_s) permit->released_s = now_s;
  if (operation == PadOperation::kArrival) reserve_->Finish(flight_id);
  unreleased_.Erase({flight_id, operation});
  Pad({permit->vertiport, permit->fato}).Release(flight_id);
  return permit;
}

void PsuSequencer::Forget(const std::string& flight_id) {
  stand_choices_.erase(flight_id);
  for (const PadOperation operation : {PadOperation::kArrival, PadOperation::kDeparture}) {
    const PermitKey key{flight_id, operation};
    unreleased_.Erase(key);
    const Permit permit = FindClearance(flight_id, operation);
    if (!permit) continue;
    permits_->Erase(key);
    Pad({permit->vertiport, permit->fato}).Release(flight_id, operation);
    if (permit->stand && !permit->stand->empty()) stands_->Unreserve(permit->vertiport, *permit->stand, flight_id);
  }
}

// ---- pads and stands ---------------------------------------------------------------------------------------------------

PadTimeline& PsuSequencer::Pad(const PadKey& pad) {
  if (const auto* const known = pads_.Find(pad)) return **known;
  return *pads_.Set(pad, std::make_shared<PadTimeline>(tuning_, pad.vertiport + ":" + pad.fato));
}

bool PsuSequencer::PadCommitted(const PadKey& pad, const std::string& flight_id) const {
  return std::ranges::any_of(unreleased_, [&](const auto& entry) {
    const Clearance& permit = *entry.second;
    return permit.vertiport == pad.vertiport && permit.fato == pad.fato && permit.flight_id != flight_id &&
           (permit.used_s || permit.final_authorized_s);
  });
}

bool PsuSequencer::FatoUsable(const PadKey& pad, const std::optional<std::string>& flight_id,
                              std::optional<double> now_s) const {
  return !monitor_ || monitor_->Usable(pad.vertiport, ResourceType::kFato, pad.fato, flight_id, now_s);
}

std::vector<HeldResource> PsuSequencer::FatoOccupants(std::optional<double> now_s) const {
  if (!monitor_) return {};
  return monitor_->Occupants(ResourceType::kFato, now_s);
}

std::vector<std::string> PsuSequencer::StandsAt(const std::string& vertiport) const {
  if (!stands_of_) return {};
  return stands_of_(vertiport);
}

void PsuSequencer::TakeStand(const std::string& vertiport, const std::string& stand, const std::string& aircraft_id) {
  stands_->Occupy(vertiport, stand, aircraft_id);
}

void PsuSequencer::LeaveStand(const std::string& vertiport, const std::string& stand,
                              const std::optional<std::string>& aircraft_id) {
  stands_->Leave(vertiport, stand, aircraft_id);
}

}  // namespace aerodt::engine::simulation
