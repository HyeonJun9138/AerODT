// The catalogue of satellites and the sweep over it.

#include <algorithm>
#include <cmath>
#include <utility>

#include "aerodt/engine/live_twin/state_synchronization.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

void SatelliteCatalogue::Add(SatelliteEntry entry) {
  const auto [known, is_new] = latest_.try_emplace(entry.identifier, Known{latest_.size(), entries_.size()});
  known->second.last_place = entries_.size();
  objects_.push_back(known->second.object);
  entries_.push_back(std::move(entry));
}

const SatelliteEntry* SatelliteCatalogue::Find(const std::string& identifier) const {
  const auto found = latest_.find(identifier);
  return found == latest_.end() ? nullptr : &entries_[found->second.last_place];
}

SatelliteModel SatelliteModel::FromRecord(const foundation::records::Json& definition) {
  SatelliteModel read;
  read.model_id = definition.At("model_id").AsText();
  read.max_epoch_age_s = definition.At("max_epoch_age_seconds").AsReal();
  read.max_future_epoch_s = definition.At("max_future_epoch_seconds").AsReal();
  read.max_update_jump_m = definition.At("max_update_jump_m").AsReal();
  read.view_margin_deg = definition.RealOr("view_margin_deg", read.view_margin_deg);
  return read;
}

SatellitesDue LiveSynchronizer::Due(const std::string& source, const std::shared_ptr<const SatelliteCatalogue>& catalogue,
                                    double target_time, bool scoped, double sweep_s) {
  RequireMoment(target_time);  // before the sweep moves on
  const std::scoped_lock locked(ticking_);
  Sweep& sweep = sweeps_[source];
  if (sweep.catalogue != catalogue) sweep = {catalogue, std::vector<bool>(catalogue->ObjectCount()), 0, std::nullopt};
  const std::size_t size = catalogue->Size();
  SatellitesDue due;
  if (!scoped || size == 0) {
    sweep.cursor = 0;
    sweep.swept_at.reset();
    due.places.resize(size);
    for (std::size_t place = 0; place < size; ++place) due.places[place] = place;
    return due;
  }
  const double elapsed = sweep.swept_at ? MaxOf(0.0, target_time - *sweep.swept_at) : sweep_s;
  const double share = sweep_s <= 0 ? 1.0 : MinOf(1.0, elapsed / sweep_s);
  const std::size_t count = std::min(size, static_cast<std::size_t>(std::ceil(static_cast<double>(size) * share)));
  std::vector<bool> swept(catalogue->ObjectCount());
  for (std::size_t step = 0; step < count; ++step) {
    const std::size_t place = (sweep.cursor + step) % size;
    due.places.push_back(place);
    swept[catalogue->ObjectOf(place)] = true;
  }
  for (std::size_t place = 0; place < size; ++place) {
    const std::size_t object = catalogue->ObjectOf(place);
    if (sweep.overhead[object] && !swept[object]) due.places.push_back(place);
  }
  sweep.cursor = (sweep.cursor + count) % size;
  sweep.swept_at = target_time;
  return due;
}

std::map<std::string, std::vector<std::string>> LiveSynchronizer::Overhead() const {
  const std::scoped_lock locked(ticking_);
  std::map<std::string, std::vector<std::string>> overhead;
  for (const auto& [source, sweep] : sweeps_) {
    auto& identifiers = overhead[source];
    for (std::size_t place = 0; place < sweep.catalogue->Size(); ++place) {
      if (sweep.overhead[sweep.catalogue->ObjectOf(place)]) identifiers.push_back((*sweep.catalogue)[place].identifier);
    }
  }
  return overhead;
}

}  // namespace aerodt::engine::live_twin
