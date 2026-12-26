#include "aerodt/intelligence/prediction/landing_assist/observation_grid.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace aerodt::intelligence::prediction::landing_assist {
namespace {

using engine::contracts::LandingPose;
using engine::contracts::SensorSweep;

// Returns this far below the deck surface are the ground beyond the edge (the deck is not there).
constexpr float kVoidBelowM = -3.0F;
// Returns higher than this above the deck are not about the deck surface (air, the vehicle's own space).
constexpr float kCeilingM = 8.0F;
// Returns this low are the deck itself showing through (between dust grains, round small things).
constexpr float kGroundM = 0.12F;
constexpr float kNothing = -std::numeric_limits<float>::infinity();

[[nodiscard]] std::uint8_t BitOf(std::string_view sensor) {
  if (sensor == "nose_down") return 1;
  if (sensor == "belly") return 2;
  if (sensor == "left") return 4;
  if (sensor == "right") return 8;
  if (sensor == "vertiport_lidar") return 16;
  return 32;
}

template <typename Real>
[[nodiscard]] GridSpec::Place Placed(const GridSpec& spec, Real x, Real y) {
  const auto origin = static_cast<Real>(spec.origin_m);
  const auto cell = static_cast<Real>(spec.cell_m);
  const Real column = std::floor((x - origin) / cell);
  const Real row = std::floor((y - origin) / cell);
  const auto size = static_cast<Real>(spec.size);
  // Asked before the numbers become whole ones: a point far outside has no place in them.
  if (!(column >= 0 && column < size && row >= 0 && row < size)) return {};
  return {static_cast<std::int64_t>(row) * spec.size + static_cast<std::int64_t>(column), true};
}

[[nodiscard]] float AtLeastOne(float value) { return std::max(value, 1.0F); }

// Each cell with its eight neighbours, taken together in this order. At the edge a cell stands for its missing neighbour.
template <typename Combine>
[[nodiscard]] std::vector<float> WithNeighbours(const std::vector<float>& values, int size, Combine&& combine) {
  std::vector<float> together = values;
  for (int row = 0; row < size; ++row) {
    for (int column = 0; column < size; ++column) {
      float& cell = together[static_cast<std::size_t>(row * size + column)];
      for (int dy = -1; dy <= 1; ++dy) {
        const int y = std::clamp(row + dy, 0, size - 1);
        for (int dx = -1; dx <= 1; ++dx) {
          if (dx == 0 && dy == 0) continue;
          const int x = std::clamp(column + dx, 0, size - 1);
          cell = combine(cell, values[static_cast<std::size_t>(y * size + x)]);
        }
      }
    }
  }
  return together;
}

}  // namespace

std::vector<CellCentre> GridSpec::Centres() const {
  std::vector<CellCentre> centres;
  centres.reserve(Count());
  const auto along = [this](int k) { return origin_m + cell_m * (k + 0.5); };
  for (int row = 0; row < size; ++row) {
    for (int column = 0; column < size; ++column) centres.push_back({along(column), along(row)});
  }
  return centres;
}

GridSpec::Place GridSpec::IndexOf(double x, double y) const { return Placed(*this, x, y); }
GridSpec::Place GridSpec::IndexOf(float x, float y) const { return Placed(*this, x, y); }

ObservationGrid::ObservationGrid(const GridSpec& spec, int frames, const engine::contracts::DeckBounds* deck)
    : spec_(spec), frames_(frames), cells_(spec.Count()), centres_(spec.Centres()), deck_(cells_, 1), slot_(-1) {
  if (frames < 1) throw std::invalid_argument("the grid needs at least one frame");
  if (deck) {
    for (std::size_t i = 0; i < cells_; ++i) {
      const auto [x, y] = centres_[i];
      deck_[i] = x > deck->x_min && x < deck->x_max && y > deck->y_min && y < deck->y_max;
    }
  }
  const std::size_t all = cells_ * static_cast<std::size_t>(frames);
  for (Ring* ring : {&count_, &elevated_, &z_sum_, &z_square_sum_, &range_sum_, &ground_}) ring->assign(all, 0.0F);
  z_max_.assign(all, kNothing);
  sources_.assign(cells_, 0);
  last_seen_.assign(cells_, -std::numeric_limits<double>::infinity());
}

void ObservationGrid::Advance(double t) {
  slot_ = (slot_ + 1) % frames_;
  const auto begin = static_cast<std::ptrdiff_t>(static_cast<std::size_t>(slot_) * cells_);
  const auto clear = [&](Ring& ring, float value) { std::fill_n(ring.begin() + begin, cells_, value); };
  for (Ring* ring : {&count_, &elevated_, &z_sum_, &z_square_sum_, &range_sum_, &ground_}) clear(*ring, 0.0F);
  clear(z_max_, kNothing);
  std::fill(sources_.begin(), sources_.end(), std::uint8_t{0});
  time_ = t;
}

void ObservationGrid::Add(const SensorSweep& sweep, const LandingPose* pose, double envelope_m) {
  const std::uint8_t bit = BitOf(sweep.sensor_id);
  const float origin_x = static_cast<float>(sweep.origin.x);
  const float origin_y = static_cast<float>(sweep.origin.y);
  const float origin_z = static_cast<float>(sweep.origin.z);
  const std::size_t frame = static_cast<std::size_t>(SlotBack(0)) * cells_;
  float self_x = 0.0F;
  float self_y = 0.0F;
  float self_low = 0.0F;
  float self_high = 0.0F;
  const float reach_square = static_cast<float>(envelope_m * envelope_m);
  if (pose) {
    self_x = static_cast<float>(pose->x);
    self_y = static_cast<float>(pose->y);
    self_low = static_cast<float>(pose->z + 0.3);
    self_high = static_cast<float>(pose->z + 3.4);
  }
  for (const auto& [x, y, z] : sweep.points) {
    if (pose) {
      const float dx = x - self_x;
      const float dy = y - self_y;
      if (dx * dx + dy * dy < reach_square && z > self_low && z < self_high) continue;
    }
    const GridSpec::Place place = spec_.IndexOf(x, y);
    if (!place.inside || !(z < kCeilingM)) continue;
    const auto cell = static_cast<std::size_t>(place.cell);
    // The ground below the edge is seen too: there is no deck in that cell.
    last_seen_[cell] = std::max(last_seen_[cell], sweep.measured_s);
    sources_[cell] |= bit;
    if (z < kVoidBelowM) continue;
    const std::size_t at = frame + cell;
    const float rx = x - origin_x;
    const float ry = y - origin_y;
    const float rz = z - origin_z;
    count_[at] += 1.0F;
    if (z > static_cast<float>(kElevatedM)) elevated_[at] += 1.0F;
    z_max_[at] = std::max(z_max_[at], z);
    z_sum_[at] += z;
    z_square_sum_[at] += z * z;
    range_sum_[at] += std::sqrt(rx * rx + ry * ry + rz * rz);
    if (std::abs(z) < kGroundM) ground_[at] += 1.0F;
  }
}

std::vector<double> ObservationGrid::Age(double t) const {
  std::vector<double> age(cells_);
  for (std::size_t i = 0; i < cells_; ++i) age[i] = t - last_seen_[i];
  return age;
}

CellMask ObservationGrid::Fresh() const {
  CellMask fresh(cells_);
  for (std::size_t i = 0; i < cells_; ++i) fresh[i] = time_ - last_seen_[i] <= kFreshS;
  return fresh;
}

CellMask ObservationGrid::Seen() const {
  CellMask seen(cells_);
  for (std::size_t i = 0; i < cells_; ++i) seen[i] = std::isfinite(last_seen_[i]);
  return seen;
}

std::vector<float> ObservationGrid::Total(const Ring& ring) const {
  std::vector<float> total(cells_, 0.0F);
  for (int slot = 0; slot < frames_; ++slot) {
    const std::span<const float> frame = Frame(ring, slot);
    for (std::size_t i = 0; i < cells_; ++i) total[i] += frame[i];
  }
  return total;
}

std::vector<CellFeatures> ObservationGrid::Features(const LandingPose* pose) const {
  const std::vector<float> count = Total(count_);
  const std::vector<float> elevated = Total(elevated_);
  const std::vector<float> z_sum = Total(z_sum_);
  const std::vector<float> z_square_sum = Total(z_square_sum_);
  const std::vector<float> range_sum = Total(range_sum_);
  const std::vector<float> ground = Total(ground_);
  std::vector<float> frames_seen(cells_, 0.0F);
  std::vector<float> frames_elevated(cells_, 0.0F);
  std::vector<float> frame_max_sum(cells_, 0.0F);
  std::vector<float> frame_max_square_sum(cells_, 0.0F);
  std::vector<float> z_max(cells_, kNothing);
  for (int slot = 0; slot < frames_; ++slot) {
    const std::span<const float> returns = Frame(count_, slot);
    const std::span<const float> raised = Frame(elevated_, slot);
    const std::span<const float> highest = Frame(z_max_, slot);
    for (std::size_t i = 0; i < cells_; ++i) {
      if (raised[i] > 0.0F) frames_elevated[i] += 1.0F;
      if (!(returns[i] > 0.0F)) continue;
      frames_seen[i] += 1.0F;
      frame_max_sum[i] += highest[i];
      frame_max_square_sum[i] += highest[i] * highest[i];
      z_max[i] = std::max(z_max[i], highest[i]);
    }
  }
  const auto frames = static_cast<float>(frames_);
  std::vector<float> near_max(cells_);
  std::vector<float> near_persistence(cells_);
  for (std::size_t i = 0; i < cells_; ++i) {
    if (!(frames_seen[i] > 0.0F)) z_max[i] = 0.0F;
    near_max[i] = std::clamp(z_max[i], 0.0F, 5.0F);
    near_persistence[i] = frames_elevated[i] / frames;
  }
  near_max = WithNeighbours(near_max, spec_.size, [](float a, float b) { return std::max(a, b); });
  near_persistence = WithNeighbours(near_persistence, spec_.size, [](float a, float b) { return a + b; });

  const float vehicle_height = pose ? static_cast<float>(pose->z / 30.0) : 0.0F;
  const int last = SlotBack(0);
  const std::span<const float> last_count = Frame(count_, last);
  const std::span<const float> last_max = Frame(z_max_, last);
  const std::span<const float> last_elevated = Frame(elevated_, last);
  std::vector<CellFeatures> features(cells_);
  for (std::size_t i = 0; i < cells_; ++i) {
    const float returns = AtLeastOne(count[i]);
    const float seen = AtLeastOne(frames_seen[i]);
    const float mean = z_sum[i] / returns;
    const float variance = std::max(z_square_sum[i] / returns - mean * mean, 0.0F);
    const float frame_max = frame_max_sum[i] / seen;
    const float frame_std = std::sqrt(std::max(frame_max_square_sum[i] / seen - frame_max * frame_max, 0.0F));
    const float last_z_max = last_count[i] > 0.0F ? last_max[i] : 0.0F;
    const double age = time_ - last_seen_[i];
    CellFeatures& row = features[i];
    row[CellFeature::kReturnsLog] = std::log1p(count[i]);
    row[CellFeature::kFramesSeen] = frames_seen[i] / frames;
    row[CellFeature::kPersistence] = frames_elevated[i] / seen;
    row[CellFeature::kElevatedShare] = elevated[i] / returns;
    row[CellFeature::kZMax] = std::clamp(z_max[i], -1.0F, 5.0F);
    row[CellFeature::kZMean] = std::clamp(mean, -1.0F, 5.0F);
    row[CellFeature::kZStd] = std::sqrt(variance);
    row[CellFeature::kZFrameMax] = std::clamp(frame_max, -1.0F, 5.0F);
    row[CellFeature::kRange] = range_sum[i] / returns / 100.0F;
    row[CellFeature::kLastZMax] = std::clamp(last_z_max, -1.0F, 5.0F);
    row[CellFeature::kLastElevated] = last_elevated[i] > 0.0F ? 1.0F : 0.0F;
    row[CellFeature::kNearZMax] = near_max[i];
    row[CellFeature::kNearPersistence] = near_persistence[i] / 9.0F;
    row[CellFeature::kVehicleHeight] = vehicle_height;
    row[CellFeature::kVehicleDistance] =
        pose ? static_cast<float>(std::hypot(centres_[i].x - pose->x, centres_[i].y - pose->y) / 20.0) : 0.0F;
    row[CellFeature::kAge] = static_cast<float>(std::clamp(age, 0.0, 10.0) / 5.0);
    row[CellFeature::kGroundShare] = ground[i] / returns;
    row[CellFeature::kZFrameStd] = std::clamp(frame_std, 0.0F, 3.0F);
  }
  return features;
}

CellMask ObservationGrid::RecentElevated(int frames) const {
  CellMask raised(cells_, 0);
  for (int back = 0; back < std::min(frames, frames_); ++back) {
    const std::span<const float> frame = Frame(elevated_, SlotBack(back));
    for (std::size_t i = 0; i < cells_; ++i) raised[i] |= frame[i] > 0.0F;
  }
  return raised;
}

CellMask ObservationGrid::Dense(int frames, int minimum) const {
  CellMask dense(cells_, 0);
  for (int back = 0; back < std::min(frames, frames_); ++back) {
    const std::span<const float> frame = Frame(count_, SlotBack(back));
    for (std::size_t i = 0; i < cells_; ++i) dense[i] |= frame[i] >= static_cast<float>(minimum);
  }
  return dense;
}

CellMask ObservationGrid::Measured() const {
  CellMask measured(cells_, 0);
  for (int slot = 0; slot < frames_; ++slot) {
    const std::span<const float> frame = Frame(count_, slot);
    for (std::size_t i = 0; i < cells_; ++i) measured[i] |= frame[i] > 0.0F;
  }
  return measured;
}

std::vector<float> ObservationGrid::Heights() const {
  std::vector<float> heights(cells_, kNothing);
  for (int slot = 0; slot < frames_; ++slot) {
    const std::span<const float> frame = Frame(z_max_, slot);  // minus infinity where a frame has no return
    for (std::size_t i = 0; i < cells_; ++i) heights[i] = std::max(heights[i], frame[i]);
  }
  for (float& height : heights) {
    if (height == kNothing) height = 0.0F;
  }
  return heights;
}

}  // namespace aerodt::intelligence::prediction::landing_assist
