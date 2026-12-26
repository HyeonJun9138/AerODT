#include "aerodt/engine/simulation/street_actor_motion.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using namespace foundation::numeric;

// The last mark at or before `value`. The first one is zero, and `value` is never less.
[[nodiscard]] std::size_t LastPassed(std::span<const double> marks, double value) {
  return static_cast<std::size_t>(std::upper_bound(marks.begin(), marks.end(), value) - marks.begin()) - 1;
}

}  // namespace

std::string_view NameOf(StreetActorKind kind) {
  static constexpr std::array<std::string_view, 10> kNames{"person",  "car",   "van", "bus",  "bicycle",
                                                           "scooter", "child", "dog", "bird", "drone"};
  return kNames[static_cast<std::size_t>(kind)];
}

const MotionLimits& LimitsOf(StreetActorKind kind) {
  const auto index = static_cast<std::size_t>(kind);
  if (index >= kMotionLimits.size()) throw std::invalid_argument("no motion limits for a " + std::string(NameOf(kind)));
  return kMotionLimits[index];
}

double DistanceBetween(const GroundPoint& a, const GroundPoint& b) { return Hypot(a.north_m - b.north_m, a.east_m - b.east_m); }

std::vector<double> ChainageOf(std::span<const GroundPoint> points) {
  std::vector<double> chainage;
  chainage.reserve(points.size() + 1);
  chainage.push_back(0.0);
  for (std::size_t i = 1; i < points.size(); ++i)
    chainage.push_back(chainage.back() + DistanceBetween(points[i - 1], points[i]));
  return chainage;
}

double HeadingOf(double north_m, double east_m) { return FloorModulo(Degrees(std::atan2(east_m, north_m)), 360.0); }

ClosedLane::ClosedLane(std::vector<GroundPoint> points) : points_(std::move(points)), chainage_m_(ChainageOf(points_)) {
  if (points_.size() < 2) throw std::invalid_argument("a closed lane needs at least two points");
}

ClosedLane::Spot ClosedLane::Find(double distance_m) const {
  const auto [rounds, s] = DivMod(distance_m, Length());
  return {rounds, s, LastPassed(chainage_m_, s)};
}

GroundPoint ClosedLane::PlaceAt(const Spot& spot) const {
  const std::size_t i = spot.corner;
  if (i + 1 >= points_.size()) throw std::invalid_argument("not enough values to unpack (expected 2, got 1)");
  const GroundPoint &a = points_[i], &b = points_[i + 1];
  const double f = (spot.s_m - chainage_m_[i]) / (chainage_m_[i + 1] - chainage_m_[i]);
  return {a.north_m + f * (b.north_m - a.north_m), a.east_m + f * (b.east_m - a.east_m)};
}

StreetPose ClosedLane::PoseAt(double distance_m) const {
  const double s = FloorModulo(distance_m, Length());
  const Spot spot{0.0, s, LastPassed(chainage_m_, s)};
  const GroundPoint place = PlaceAt(spot);
  const GroundPoint &a = points_[spot.corner], &b = points_[spot.corner + 1];
  return {place, HeadingOf(b.north_m - a.north_m, b.east_m - a.east_m)};
}

StreetMotion::StreetMotion(std::shared_ptr<const ClosedLane> lane, const MotionLimits& limits, double cruise_mps,
                           std::optional<double> stop_m)
    : lane_(std::move(lane)), half_length_m_(limits.half_length_m), dwell_s_(limits.dwell_s), length_m_(lane_->Length()) {
  const auto count = static_cast<std::size_t>(std::max<std::int64_t>(4, RoundToInteger(std::ceil(length_m_ / 1.25))));
  step_m_ = length_m_ / static_cast<double>(count);
  // The integral of a linear path has an exact quadratic expression in each segment.
  const std::vector<GroundPoint>& points = lane_->Points();
  const std::vector<double>& chainage = lane_->Chainage();
  integrals_.reserve(points.size());
  integrals_.push_back({0.0, 0.0});
  for (std::size_t i = 0; i + 1 < points.size(); ++i) {
    const double ds = chainage[i + 1] - chainage[i];
    const GroundPoint &a = points[i], &b = points[i + 1], &before = integrals_.back();
    integrals_.push_back({before.north_m + .5 * ds * (a.north_m + b.north_m), before.east_m + .5 * ds * (a.east_m + b.east_m)});
  }
  std::vector<double> headings(count);
  for (std::size_t i = 0; i < count; ++i) headings[i] = PoseAt(static_cast<double>(i) * step_m_).heading_deg;

  const auto after = [count](std::size_t i) { return i + 1 == count ? 0 : i + 1; };
  const auto before = [count](std::size_t i) { return i == 0 ? count - 1 : i - 1; };
  const double cruise_squared = Power(cruise_mps, 2);
  std::vector<double> squared(count);
  for (std::size_t i = 0; i < count; ++i) {
    const double turn = FloorModulo(headings[after(i)] - headings[before(i)] + 180, 360) - 180;
    const double curvature = std::fabs(Radians(turn)) / (2 * step_m_);
    squared[i] = MinOf(cruise_squared, limits.lateral_acceleration_mps2 / MaxOf(curvature, 1e-6));
  }
  if (stop_m) {
    stop_ = static_cast<std::size_t>(FloorModulo(RoundToInteger(*stop_m / step_m_), static_cast<std::int64_t>(count)));
    squared[*stop_] = 0.0;
  }
  // A cyclic forward/backward pass propagates the speed constraints across the seam.
  for (int pass = 0; pass < 2; ++pass) {
    for (std::size_t i = 0; i < count; ++i)
      squared[i] = MinOf(squared[i], squared[before(i)] + 2 * limits.acceleration_mps2 * step_m_);
    for (std::size_t i = count; i-- > 0;) squared[i] = MinOf(squared[i], squared[after(i)] + 2 * limits.braking_mps2 * step_m_);
  }
  speeds_mps_.reserve(count + 1);
  for (const double value : squared) speeds_mps_.push_back(std::sqrt(value));
  speeds_mps_.push_back(speeds_mps_.front());
  times_s_.reserve(count + 1);
  times_s_.push_back(0.0);
  for (std::size_t i = 0; i < count; ++i) {
    const double duration = Quotient(2 * step_m_, speeds_mps_[i] + speeds_mps_[i + 1]);
    times_s_.push_back(times_s_.back() + duration + DwellAt(i));
  }
}

GroundPoint StreetMotion::IntegralAt(const ClosedLane::Spot& spot) const {
  const std::vector<GroundPoint>& points = lane_->Points();
  const std::vector<double>& chainage = lane_->Chainage();
  const std::size_t i = std::min(spot.corner, points.size() - 2);
  const GroundPoint &a = points[i], &b = points[i + 1], &round = integrals_.back(), &part = integrals_[i];
  const double ds = spot.s_m - chainage[i];
  const double f = Quotient(.5 * ds, chainage[i + 1] - chainage[i]);
  return {spot.rounds * round.north_m + part.north_m + ds * (a.north_m + f * (b.north_m - a.north_m)),
          spot.rounds * round.east_m + part.east_m + ds * (a.east_m + f * (b.east_m - a.east_m))};
}

StreetPose StreetMotion::PoseAt(double distance_m) const {
  // Average the path over the body length. The tangent is the difference
  // between the two ends, so wheelbase-scale corners have a continuous heading.
  const ClosedLane::Spot rear = lane_->Find(distance_m - half_length_m_), front = lane_->Find(distance_m + half_length_m_);
  const GroundPoint a = IntegralAt(rear), b = IntegralAt(front);
  const GroundPoint p = lane_->PlaceAt(rear), q = lane_->PlaceAt(front);
  return {{(b.north_m - a.north_m) / (2 * half_length_m_), (b.east_m - a.east_m) / (2 * half_length_m_)},
          HeadingOf(q.north_m - p.north_m, q.east_m - p.east_m)};
}

double StreetMotion::TimeAt(double distance_m) const {
  const auto [rounds, s] = DivMod(distance_m, length_m_);
  if (std::isnan(s)) throw std::invalid_argument("cannot convert float NaN to integer");
  const std::size_t i = std::min(static_cast<std::size_t>(s / step_m_), speeds_mps_.size() - 2);
  const double x = MaxOf(0.0, s - static_cast<double>(i) * step_m_);
  if (x == 0.0) return rounds * RoundTime() + times_s_[i];
  const double v = speeds_mps_[i], w = speeds_mps_[i + 1];
  const double moving = 2 * x / (v + std::sqrt(MaxOf(0.0, v * v + (w * w - v * v) * x / step_m_)));
  return rounds * RoundTime() + times_s_[i] + DwellAt(i) + moving;
}

double StreetMotion::DistanceAt(double time_s) const {
  const auto [rounds, t] = DivMod(time_s, RoundTime());
  const std::size_t i = std::min(LastPassed(times_s_, t), speeds_mps_.size() - 2);
  const double dt = MaxOf(0.0, t - times_s_[i] - DwellAt(i));
  const double v = speeds_mps_[i], w = speeds_mps_[i + 1];
  const double a = (w * w - v * v) / (2 * step_m_);
  return rounds * length_m_ + static_cast<double>(i) * step_m_ + dt * (v + .5 * a * dt);
}

}  // namespace aerodt::engine::simulation
