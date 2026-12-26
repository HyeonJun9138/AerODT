#include "aerodt/engine/simulation/pad_timeline.hpp"

#include <algorithm>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::MaxOf;

std::string_view NameOf(PadOperation operation) { return operation == PadOperation::kArrival ? "arrival" : "departure"; }

PadOperation PadOperationOf(std::string_view name) {
  if (name == "arrival") return PadOperation::kArrival;
  if (name == "departure") return PadOperation::kDeparture;
  throw std::invalid_argument("a pad takes arrivals and departures, not " + std::string(name));
}

double PadTimeline::Separation(PadOperation before, PadOperation after) const {
  if (before != after) return tuning_->mixed_separation_s;
  return after == PadOperation::kArrival ? tuning_->landing_separation_s : tuning_->departure_separation_s;
}

double PadTimeline::Earliest(double wanted_s, PadOperation operation, double duration_s,
                             std::optional<std::string_view> exclude) const {
  double moment = wanted_s;
  for (const ObservedOperation& begun : observed) {
    if (begun.flight_id != exclude) moment = MaxOf(moment, begun.start_s + Separation(begun.operation, operation));
  }
  for (const PadSlot& slot : slots) {
    if (slot.flight_id == exclude) continue;
    // The candidate is over before this slot needs the pad: it fits.
    if (moment + MaxOf(duration_s, Separation(operation, slot.operation)) <= slot.start_s) return moment;
    moment = MaxOf(MaxOf(moment, slot.end_s), slot.start_s + Separation(slot.operation, operation));
  }
  return moment;
}

void PadTimeline::Hold(double start_s, double duration_s, const std::string& flight_id, PadOperation operation) {
  const auto later = std::ranges::upper_bound(slots, start_s, {}, &PadSlot::start_s);
  slots.insert(later, PadSlot{start_s, start_s + duration_s, flight_id, operation});
}

void PadTimeline::Release(std::string_view flight_id, std::optional<PadOperation> operation) {
  std::erase_if(slots, [&](const PadSlot& slot) {
    return slot.flight_id == flight_id && (!operation || slot.operation == operation);
  });
}

}  // namespace aerodt::engine::simulation
