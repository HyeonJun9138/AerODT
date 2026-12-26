#include "aerodt/data/simulation/risk_history.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::data::simulation {
namespace {

using engine::contracts::TwinEntity;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::records::Number;
using foundation::records::Numbers;

constexpr double kMostAgeSteps = 200.0;
constexpr double kSmallestSigmaM = 0.01;
constexpr double kLatestNavigationS = 1.0;  // older data says nothing about now
constexpr double kLeaseS = 15.0;
constexpr std::size_t kMostLeases = 128;
constexpr double kCameraAheadS = 2.0;

// The slot a moment falls into. A moment that rounding left just before a border belongs to the slot that begins there.
[[nodiscard]] double SlotOf(double moment) { return std::floor(moment / kRiskSlotS + 1e-7); }

[[nodiscard]] bool IsPlace(const Numbers<3>& position) {
  return std::isfinite(position[0]) && std::isfinite(position[1]) && std::isfinite(position[2]);
}

[[nodiscard]] double AgeSteps(const Number& now, const Number& first_time) {
  return MinOf(kMostAgeSteps, (now - first_time) / kRiskSlotS + 1);
}

void ForgetBefore(double number, std::vector<RiskHistory::Track::Slot>& slots) {
  std::erase_if(slots, [number](const RiskHistory::Track::Slot& slot) { return slot.number < number; });
}

[[nodiscard]] double OldestSlot(const Number& now) { return SlotOf(now) - static_cast<double>(kRiskSlots - 1); }

void RequireMoment(const Number& end) {
  if (std::isnan(end)) throw std::invalid_argument("cannot convert float NaN to integer");
  if (std::isinf(end)) throw std::overflow_error("cannot convert float infinity to integer");
}

}  // namespace

bool IsFollowed(std::string_view kind) {
  static constexpr std::string_view kFollowed[] = {"uam", "aircraft", "drone", "bird", "unknown"};
  return std::ranges::find(kFollowed, kind) != std::end(kFollowed);
}

std::optional<RiskSighting> SightingOf(const TwinEntity& entity, const Number& state_time) {
  static constexpr std::string_view kUnusable[] = {"stale", "frozen", "unavailable", "invalid"};
  static constexpr std::string_view kSimulators[] = {"scenario", "simulation", "native"};
  if (!IsFollowed(entity.kind)) return std::nullopt;
  const auto& pose = entity.display_observation;
  RiskSighting sighting{
      entity.entity_id,
      TrackOrigin{entity.continuity_id, entity.source, entity.provenance, pose ? std::optional(pose->context) : std::nullopt},
      entity.discontinuity, std::nullopt, std::nullopt};
  if (std::ranges::find(kUnusable, entity.quality) != std::end(kUnusable)) return sighting;
  if (entity.valid_until && *entity.valid_until < state_time) return sighting;

  const bool simulated =
      entity.derivation == "simulated" || std::ranges::find(kSimulators, entity.source) != std::end(kSimulators);
  if (!simulated && !pose && entity.derivation != "observed") return sighting;
  // The pose is what navigation accepted at the observed instant, not the current extrapolated place of the entity.
  std::optional<Number> observed_at = pose ? std::optional(pose->observation_time) : entity.observation_time;
  if (simulated) observed_at = entity.state_time;
  if (!observed_at || !std::isfinite(*observed_at)) return sighting;
  sighting.observed_at = observed_at;

  RiskSighting::Fix fix;
  fix.position_ecef_m = pose ? pose->position_ecef_m : entity.position_ecef_m;
  if (!IsPlace(fix.position_ecef_m)) return sighting;
  const auto& estimation = entity.estimation;
  if (!simulated && estimation && estimation->observation_age_s > kLatestNavigationS) return sighting;
  if (!simulated && !pose && std::abs(entity.state_time - *observed_at) > kLatestNavigationS) return sighting;
  fix.basis = simulated ? "experimental_simulation_state" : pose ? "accepted_navigation_observation" : "observed_track_state";
  if (estimation && std::isfinite(estimation->horizontal_sigma_m)) {
    if (estimation->horizontal_sigma_m > kSmallestSigmaM) {
      fix.sigma_m = estimation->horizontal_sigma_m;
    } else {
      fix.sigma_m = kSmallestSigmaM;
    }
    fix.covariance_basis = "posterior_horizontal_sigma_isotropic_approximation";
  }
  sighting.fix = fix;
  return sighting;
}

void RiskHistory::Observe(const Number& state_time, std::int64_t epoch, std::span<const RiskSighting> sightings,
                          double steady_s) {
  if (!std::isfinite(state_time)) return;
  const std::scoped_lock lock(mutex_);
  if (epoch_ != epoch || (last_time_ && state_time < *last_time_)) {
    by_id_.clear();
    tracks_.clear();
    leases_.clear();
    epoch_ = epoch;
    ++generation_;
  }
  EndLeases(steady_s);
  last_time_ = state_time;
  for (const RiskSighting& sighting : sightings) Take(sighting, state_time);
  const double oldest = OldestSlot(state_time);
  for (auto track = tracks_.begin(); track != tracks_.end();) {
    ForgetBefore(oldest, track->slots);
    track = track->slots.empty() ? Drop(track) : std::next(track);
  }
  MakeRoom(nullptr);
}

void RiskHistory::Observe(const Number& state_time, std::int64_t epoch, std::span<const TwinEntity> entities, double steady_s) {
  std::vector<RiskSighting> sightings;
  for (const TwinEntity& entity : entities) {
    if (auto sighting = SightingOf(entity, state_time)) sightings.push_back(std::move(*sighting));
  }
  Observe(state_time, epoch, sightings, steady_s);
}

bool RiskHistory::Observe(const CameraSighting& sighting, std::optional<std::int64_t> epoch) {
  const Number& time = sighting.time;
  if (!std::isfinite(time) || !IsPlace(sighting.position_ecef_m)) return false;
  const std::scoped_lock lock(mutex_);
  if (epoch != epoch_ || !last_time_) return false;
  // A sighting from the future of the twin's clock is a clock disagreement, not an observation; one much older than the window
  // is already outside it.
  if (time > *last_time_ + kCameraAheadS || time < *last_time_ - kRiskSlotS * kRiskSlots) return false;
  const TrackList::iterator track = TrackOf(sighting.entity_id, sighting.context, false, time);
  if (track->last_observed_at && time <= *track->last_observed_at) return false;
  track->last_observed_at = time;
  Keep(track, {time, sighting.position_ecef_m, MaxOf(kSmallestSigmaM, sighting.sigma_m),
               sighting.basis == "injected_test_state" ? "injected_assumed_10m_sigma" : "camera_range_from_apparent_size",
               sighting.basis, AgeSteps(time, track->first_time)});
  ForgetBefore(OldestSlot(*last_time_), track->slots);
  MakeRoom(&sighting.entity_id);
  return true;
}

void RiskHistory::Take(const RiskSighting& sighting, const Number& now) {
  TrackList::iterator track = TrackOf(sighting.entity_id, sighting.context, sighting.discontinuity, now);
  const std::optional<Number>& observed_at = sighting.observed_at;
  if (!observed_at || observed_at == track->last_observed_at) return;
  if (track->last_observed_at && *observed_at < *track->last_observed_at)
    track = TrackOf(sighting.entity_id, sighting.context, true, now);
  if (!sighting.fix) return;
  track->last_observed_at = observed_at;
  const RiskSighting::Fix& fix = *sighting.fix;
  Keep(track, {now, fix.position_ecef_m, fix.sigma_m, std::string(fix.covariance_basis), std::string(fix.basis),
               AgeSteps(now, track->first_time)});
}

// The track of this name; an empty one in its place if it was somebody else's.
RiskHistory::TrackList::iterator RiskHistory::TrackOf(const std::string& entity_id, const TrackContext& context,
                                                      bool begins_anew, const Number& now) {
  const auto found = by_id_.find(entity_id);
  if (found == by_id_.end()) {
    const auto track = tracks_.insert(tracks_.end(), Track{entity_id, context, now, std::nullopt, {}});
    by_id_.emplace(track->entity_id, track);
    return track;
  }
  const TrackList::iterator track = found->second;
  if (begins_anew || track->context != context) {
    track->context = context;
    track->first_time = now;
    track->last_observed_at.reset();
    track->slots.clear();
  }
  return track;
}

void RiskHistory::Keep(TrackList::iterator track, RiskObservation row) {
  const double number = SlotOf(row.time);
  auto kept = std::make_shared<const RiskObservation>(std::move(row));
  const auto slot = std::find_if(track->slots.rbegin(), track->slots.rend(),
                                 [number](const Track::Slot& candidate) { return candidate.number == number; });
  if (slot == track->slots.rend()) {
    track->slots.push_back({number, std::move(kept), nullptr});
  } else if (slot->first->time == kept->time) {
    *slot = {number, std::move(kept), nullptr};
  } else {
    slot->latest = std::move(kept);
  }
  tracks_.splice(tracks_.end(), tracks_, track);
}

RiskHistory::TrackList::iterator RiskHistory::Drop(TrackList::iterator track) {
  by_id_.erase(track->entity_id);
  return tracks_.erase(track);
}

// The longest unseen go first, but the selected ones and the newcomer only when nobody else is left.
void RiskHistory::MakeRoom(const std::string* newcomer) {
  if (tracks_.size() <= max_entities_) return;
  const auto is_held = [&](const std::string& entity_id) {
    return (newcomer && entity_id == *newcomer) ||
           std::ranges::any_of(leases_, [&](const Selected& selected) { return selected.entity_id == entity_id; });
  };
  for (auto track = tracks_.begin(); track != tracks_.end() && tracks_.size() > max_entities_;) {
    track = is_held(track->entity_id) ? std::next(track) : Drop(track);
  }
  while (tracks_.size() > max_entities_) Drop(tracks_.begin());
}

void RiskHistory::Lease(std::span<const std::string> entity_ids, std::optional<std::int64_t> epoch, double steady_s) {
  const std::scoped_lock lock(mutex_);
  if (epoch != epoch_) return;
  EndLeases(steady_s);
  const std::size_t limit = std::min(kMostLeases, max_entities_);
  std::vector<std::string_view> chosen;
  for (const std::string& entity_id : entity_ids) {
    if (chosen.size() == limit) break;
    if (std::ranges::find(chosen, entity_id) == chosen.end()) chosen.push_back(entity_id);
  }
  std::erase_if(leases_,
                [&](const Selected& selected) { return std::ranges::find(chosen, selected.entity_id) != chosen.end(); });
  for (const std::string_view entity_id : chosen) leases_.push_back({std::string(entity_id), steady_s + kLeaseS});
  if (leases_.size() > limit) leases_.erase(leases_.begin(), leases_.end() - static_cast<std::ptrdiff_t>(limit));
}

void RiskHistory::EndLeases(double steady_s) {
  std::erase_if(leases_, [steady_s](const Selected& selected) { return selected.until_s <= steady_s; });
}

RiskWindow RiskHistory::Window(std::string_view entity_id, const Number& end) const {
  RequireMoment(end);
  const std::scoped_lock lock(mutex_);
  return WindowOf(entity_id, end);
}

std::vector<RiskWindow> RiskHistory::Windows(std::span<const std::string> entity_ids, const Number& end,
                                             std::optional<std::int64_t> epoch) const {
  std::vector<RiskWindow> windows(entity_ids.size());
  const std::scoped_lock lock(mutex_);
  if (epoch != epoch_ || entity_ids.empty()) return windows;
  RequireMoment(end);
  for (std::size_t i = 0; i < windows.size(); ++i) windows[i] = WindowOf(entity_ids[i], end);
  return windows;
}

RiskWindow RiskHistory::WindowOf(std::string_view entity_id, const Number& end) const {
  RiskWindow window;
  const auto found = by_id_.find(entity_id);
  if (found == by_id_.end()) return window;
  const double oldest = OldestSlot(end);
  for (const Track::Slot& slot : found->second->slots) {
    const double place = slot.number - oldest;
    if (place < 0 || place >= static_cast<double>(kRiskSlots)) continue;
    if (slot.latest && slot.latest->time <= end) {
      window[static_cast<std::size_t>(place)] = slot.latest;
    } else if (slot.first->time <= end) {
      window[static_cast<std::size_t>(place)] = slot.first;
    }
  }
  return window;
}

std::optional<std::int64_t> RiskHistory::Epoch() const {
  const std::scoped_lock lock(mutex_);
  return epoch_;
}

std::int64_t RiskHistory::Generation() const {
  const std::scoped_lock lock(mutex_);
  return generation_;
}

std::optional<RiskHistory::Number> RiskHistory::LastTime() const {
  const std::scoped_lock lock(mutex_);
  return last_time_;
}

std::vector<RiskHistory::Track> RiskHistory::Tracks() const {
  const std::scoped_lock lock(mutex_);
  return {tracks_.begin(), tracks_.end()};
}

std::vector<RiskHistory::Selected> RiskHistory::Leases() const {
  const std::scoped_lock lock(mutex_);
  return leases_;
}

}  // namespace aerodt::data::simulation
