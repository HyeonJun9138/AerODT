#include "aerodt/solutions/aam/mission/playback_capacity.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::numeric::CompensatedSum;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

constexpr double kStepS = .2;  // one decision step of the simulation
constexpr std::size_t kEnoughBeats = 5;

[[nodiscard]] double Middle(std::vector<double> values) {
  const auto middle = values.begin() + static_cast<std::ptrdiff_t>(values.size() / 2);
  std::nth_element(values.begin(), middle, values.end());
  return *middle;
}

// The fastest of `speeds` (sorted) that is not above `rate`, or the slowest there is.
[[nodiscard]] PlaybackSpeed AtMost(const std::vector<PlaybackSpeed>& speeds, double rate) {
  for (auto speed = speeds.rbegin(); speed != speeds.rend(); ++speed) {
    if (*speed <= rate + 1e-9) return *speed;
  }
  return speeds.front();
}

[[nodiscard]] PlaybackSpeed SlowerOf(PlaybackSpeed first, PlaybackSpeed second) { return second < first ? second : first; }

}  // namespace

PlaybackCapacity::PlaybackCapacity(std::vector<PlaybackSpeed> speeds) : speeds_(std::move(speeds)) {
  if (speeds_.empty()) throw std::out_of_range("tuple index out of range");
  const auto slower = [](const PlaybackSpeed& a, const PlaybackSpeed& b) { return a.Real() < b.Real(); };
  std::stable_sort(speeds_.begin(), speeds_.end(), slower);
  // The operator's own steps go before the levels: of two equal speeds the first one stays.
  levels_ = speeds_;
  for (const PlaybackSpeed& level : kPlaybackLevels) {
    if (speeds_.front() <= level && level <= speeds_.back()) levels_.push_back(level);
  }
  std::stable_sort(levels_.begin(), levels_.end(), slower);
  levels_.erase(std::unique(levels_.begin(), levels_.end()), levels_.end());
}

void PlaybackCapacity::Reset() {
  Pause();
  failed_.clear();
}

void PlaybackCapacity::Pause() {
  beats_.clear();
  speed_.reset();
  since_s_.reset();
  over_since_s_.reset();
  room_since_s_.reset();
}

void PlaybackCapacity::Observe(double now_s, const Heartbeat& took, PlaybackSpeed speed) {
  if (!speed_ || *speed_ != speed) {
    Pause();
    speed_ = speed;
    since_s_ = now_s;
  }
  if (now_s - *since_s_ < kWarmupS) return;
  for (const double seconds : {took.wall_s, took.simulated_s, took.engine_s}) {
    if (!std::isfinite(seconds) || seconds < 0) return;
  }
  if (took.wall_s <= 0) return;
  Beat& beat = beats_.emplace_back(Beat{now_s, took});
  if (took.busy_s && !(std::isfinite(*took.busy_s) && took.engine_s <= *took.busy_s)) beat.took.busy_s.reset();
  while (!beats_.empty() && now_s - beats_.front().at_s > kWindowS) beats_.pop_front();
}

bool PlaybackCapacity::Judged(double now_s) const {
  if (!since_s_ || now_s - *since_s_ < kSettleS) return false;
  CompensatedSum wall_s;
  for (const Beat& beat : beats_) wall_s.Add(beat.took.wall_s);
  return wall_s.Value() >= kWindowS / 2;
}

std::optional<double> PlaybackCapacity::Achieved() const {
  if (beats_.empty()) return std::nullopt;
  std::vector<double> rates;
  rates.reserve(beats_.size());
  for (const Beat& beat : beats_) rates.push_back(beat.took.simulated_s / beat.took.wall_s);
  return Middle(std::move(rates));
}

std::optional<PlaybackCapacity::Costs> PlaybackCapacity::MeasuredCosts() const {
  CompensatedSum simulated_s;
  CompensatedSum engine_s;
  CompensatedSum rest_s;
  std::size_t measured = 0;
  for (const auto& [at_s, took] : beats_) {
    simulated_s.Add(took.simulated_s);
    engine_s.Add(took.engine_s);
    if (!took.busy_s) continue;
    rest_s.Add(*took.busy_s - took.engine_s);
    ++measured;
  }
  if (simulated_s.Value() <= 0 || measured < kEnoughBeats) return std::nullopt;
  return Costs{engine_s.Value() / simulated_s.Value(), rest_s.Value() / static_cast<double>(measured)};
}

double PlaybackCapacity::SliceFor(double speed, double usual_s) const {
  if (!speed_ || *speed_ != speed || beats_.size() < kEnoughBeats) return usual_s;
  std::vector<double> cycles;
  cycles.reserve(beats_.size());
  for (const Beat& beat : beats_) cycles.push_back(beat.took.wall_s);
  const double needed_s = speed * Middle(std::move(cycles));
  const double limit_s = MaxOf(usual_s, MinOf(kMaxSliceS, std::ceil(needed_s / kStepS - 1e-9) * kStepS));
  if (speed <= 1) return limit_s;
  // Batching can amplify a brief overload: a slow advance asks for a larger one, delaying the controls again. Estimate only
  // physics time, so a slow connection, a lone pause or offline stepping cannot trigger the cap. Keep at least one complete
  // 200 ms simulation step.
  std::vector<double> costs;
  for (auto beat = beats_.rbegin(); beat != beats_.rbegin() + kEnoughBeats; ++beat) {
    if (!beat->took.busy_s || beat->took.simulated_s < kStepS - 1e-9) return limit_s;
    costs.push_back(beat->took.engine_s / beat->took.simulated_s);
  }
  const double cost = Middle(std::move(costs));
  if (limit_s * cost > kViewEngineS) {
    const double steps = MaxOf(1, std::floor(kViewEngineS / (cost * kStepS) + 1e-9));
    return MinOf(limit_s, steps * kStepS);
  }
  return limit_s;
}

std::optional<bool> PlaybackCapacity::KeepsUp(double speed) const {
  const auto costs = MeasuredCosts();
  if (!costs) return std::nullopt;
  const double engine_s = costs->engine_s / kDuty;
  const double rest_s = costs->rest_s / kDuty;
  const double load = speed * engine_s;
  if (load >= 1.0) return false;
  return speed * MaxOf(.1, (rest_s + kGapS) / (1.0 - load)) <= kMaxSliceS + 1e-9;
}

bool PlaybackCapacity::Behind(double now_s) const {
  if (!Judged(now_s)) return false;
  const auto achieved = Achieved();
  return achieved && *achieved < *speed_ * kBehind;
}

const PlaybackCapacity::Shortfall* PlaybackCapacity::SlowestRecent(double now_s) const {
  const Shortfall* slowest = nullptr;
  for (const Shortfall& failed : failed_) {
    if (now_s - failed.at_s < kRetryAfterS && (!slowest || failed.speed < slowest->speed)) slowest = &failed;
  }
  return slowest;
}

std::optional<PlaybackSpeed> PlaybackCapacity::Ceiling(double now_s) const {
  std::optional<PlaybackSpeed> below;
  if (const Shortfall* const failed = SlowestRecent(now_s)) {
    below = levels_.front();
    for (const PlaybackSpeed& level : levels_) {
      if (level < failed->speed) below = level;
    }
  }
  if (Behind(now_s)) {
    const PlaybackSpeed achieved = AtMost(levels_, *Achieved());
    return below ? SlowerOf(achieved, *below) : achieved;
  }
  return below;
}

std::optional<PlaybackSpeed> PlaybackCapacity::Allowed(double now_s) const {
  const auto ceiling = Ceiling(now_s);
  if (!ceiling) return std::nullopt;
  return AtMost(speeds_, *ceiling);
}

std::optional<PlaybackSpeed> PlaybackCapacity::Capacity(double now_s) const {
  if (Behind(now_s)) return Achieved();
  if (const Shortfall* const failed = SlowestRecent(now_s)) return failed->achieved;
  if (!Judged(now_s) || !KeepsUp(*speed_)) return std::nullopt;
  PlaybackSpeed fastest = *speed_;
  for (auto tenth = static_cast<std::int64_t>(*speed_ * 10) + 1; tenth < 201; ++tenth) {
    const double speed = static_cast<double>(tenth) / 10;
    if (!*KeepsUp(speed)) break;
    fastest = speed;
  }
  return fastest;
}

PlaybackSpeed PlaybackCapacity::Limit(PlaybackSpeed requested, PlaybackSpeed current, double now_s) {
  if (!speed_ || *speed_ != current || !Judged(now_s)) {
    over_since_s_.reset();
    room_since_s_.reset();
    return current;
  }
  if (Behind(now_s)) {
    room_since_s_.reset();
    const double achieved = *Achieved();
    const auto known =
        std::find_if(failed_.begin(), failed_.end(), [&](const Shortfall& failed) { return failed.speed == current; });
    if (known == failed_.end()) {
      failed_.push_back({current, now_s, achieved});
    } else {
      known->at_s = now_s;
      known->achieved = achieved;
    }
    if (!over_since_s_) over_since_s_ = now_s;
    if (now_s - *over_since_s_ >= kLowerAfterS && current > levels_.front()) {
      over_since_s_.reset();
      return SlowerOf(SlowerOf(requested, current), AtMost(levels_, achieved));
    }
    return current;
  }
  over_since_s_.reset();
  const auto up = std::find_if(levels_.begin(), levels_.end(), [&](const PlaybackSpeed& level) { return level > current; });
  if (up != levels_.end() && *up <= requested) {
    const auto ceiling = Ceiling(now_s);
    if ((!ceiling || *up <= *ceiling) && KeepsUp(*up).value_or(false)) {
      if (!room_since_s_) room_since_s_ = now_s;
      if (now_s - *room_since_s_ >= kRaiseAfterS) {
        room_since_s_.reset();
        return *up;
      }
      return current;
    }
  }
  room_since_s_.reset();
  return current;
}

}  // namespace aerodt::solutions::aam::mission
