#include "aerodt/engine/runtime/vdt_deck.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <stdexcept>
#include <typeinfo>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/part_ptr.hpp"
#include "aerodt/models/ground_motion.hpp"

namespace aerodt::engine::runtime {
namespace {

using foundation::numeric::CeilToInteger;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::Radians;

constexpr double kStepS = 0.04;
constexpr double kAccelerationMps2 = 0.95;
constexpr double kBrakingMps2 = 1.8;
constexpr double kHalfWidthM = 3.0;
constexpr double kCornerReachedM = 1.5;

[[nodiscard]] double DistanceBetween(const LevelVector& from, const LevelVector& to) {
  return Hypot(to.north - from.north, to.east - from.east);
}

}  // namespace

void DeckFrame::Drive(std::vector<LevelVector> line, double heading_deg, double speed_limit_mps, double dock_radius_m) {
  if (line.size() < 2) throw std::invalid_argument("게이트와 FATO 사이의 유도로를 확인하세요.");
  line_ = std::move(line);
  stand_ = DeckStand{line_.front(), heading_deg};
  speed_limit_mps_ = speed_limit_mps;
  dock_radius_m_ = dock_radius_m;
  speed_mps_ = travel_m_ = yaw_rate_deg_s_ = 0.0;
  blocked_ = turning_ = false;
  driving_ = true;
}

DeckFrame::Nearest DeckFrame::NearestLeg(const LevelVector& place_m) const {
  Nearest nearest{.distance_m = std::numeric_limits<double>::infinity()};
  for (std::size_t i = 0; i + 1 < line_.size(); ++i) {
    const auto [north, east] = line_[i];
    const double u = line_[i + 1].north - north, v = line_[i + 1].east - east;
    const double along =
        ClampOf(((place_m.north - north) * u + (place_m.east - east) * v) / MaxOf(1e-9, u * u + v * v), 0.0, 1.0);
    const double gap = Hypot(place_m.north - north - u * along, place_m.east - east - v * along);
    if (gap <= nearest.distance_m) nearest = {gap, i + 1};
  }
  return nearest;
}

DeckGuidance DeckFrame::Guidance() const {
  if (line_.empty()) throw foundation::records::MissingPart(typeid(LevelVector), "a deck frame nobody drives yet");
  const LevelVector here = stand_.value().place_m;
  std::size_t next = NearestLeg(here).next_corner;
  if (next + 1 < line_.size() && DistanceBetween(here, line_[next]) < kCornerReachedM) ++next;
  const LevelVector& corner = line_[next];
  const double remaining = DistanceBetween(here, line_.back());
  return {.next_corner_m = corner,
          .bearing_deg = FloorModulo(Degrees(std::atan2(corner.east - here.east, corner.north - here.north)), 360.0),
          .next_m = DistanceBetween(here, corner),
          .remaining_m = remaining,
          .speed_mps = speed_mps_,
          .blocked = blocked_,
          .dock_radius_m = dock_radius_m_,
          .can_dock = remaining <= dock_radius_m_ && speed_mps_ == 0.0 && !turning_};
}

void DeckFrame::Advance(double dt_s, double drive, double steer) {
  // One frame can cover several pilot ticks at high playback speed. Releasing both sticks brakes. A carrier can turn on the
  // spot.
  DeckStand& stand = stand_.value();
  turning_ = std::abs(steer) > 0.001;
  yaw_rate_deg_s_ = ClampOf(steer, -1.0, 1.0) * models::kTaxiYawRateDps;
  const auto count = std::max<std::int64_t>(1, CeilToInteger(dt_s / kStepS));
  const double h = dt_s / static_cast<double>(count);
  for (std::int64_t step = 0; step < count; ++step) {
    const double target = ClampOf(drive, -1.0, 1.0) * speed_limit_mps_;
    const double rate = speed_mps_ * (target - speed_mps_) < 0 ? kBrakingMps2 : kAccelerationMps2;
    const double speed = speed_mps_ + ClampOf(target - speed_mps_, -rate * h, rate * h);
    const double turn = yaw_rate_deg_s_ * h;
    const double direction = Radians(stand.heading_deg + turn * 0.5);
    stand.heading_deg = FloorModulo(stand.heading_deg + turn, 360.0);
    const double way = (speed_mps_ + speed) * 0.5 * h;
    const LevelVector place{stand.place_m.north + way * std::cos(direction), stand.place_m.east + way * std::sin(direction)};
    blocked_ = NearestLeg(place).distance_m > kHalfWidthM;
    if (blocked_) {
      speed_mps_ = 0.0;
    } else {
      stand.place_m = place;
      speed_mps_ = speed;
      travel_m_ += way;
    }
  }
}

void DeckFrame::Park() {
  if (!driving_ || !Guidance().can_dock) throw std::invalid_argument("목표 구역 안에서 이동과 회전을 멈추세요.");
  driving_ = false;
  speed_mps_ = yaw_rate_deg_s_ = 0.0;
}

LevelVector DeckFrame::ToNative(const LevelVector& site) const {
  return {site.north * cosine_ + site.east * sine_, site.east * cosine_ - site.north * sine_};
}

LevelVector DeckFrame::ToSite(const LevelVector& native) const {
  return {native.north * cosine_ - native.east * sine_, native.east * cosine_ + native.north * sine_};
}

void DeckFrame::Release(const LevelMotion& native) {
  const DeckStand stand = stand_.value();
  turn_deg_ = models::TurnDelta(native.heading_deg, stand.heading_deg);
  cosine_ = std::cos(Radians(turn_deg_));
  sine_ = std::sin(Radians(turn_deg_));
  const LevelVector turned = ToSite(native.place_m);
  offset_m_ = {stand.place_m.north - turned.north, stand.place_m.east - turned.east};
  stand_.reset();
}

LevelMotion DeckFrame::Pose(const LevelMotion& native) const {
  if (stand_) {
    const double speed = driving_ ? speed_mps_ : 0.0, heading = Radians(stand_->heading_deg);
    return {stand_->place_m, {speed * std::cos(heading), speed * std::sin(heading)}, stand_->heading_deg};
  }
  const LevelVector turned = ToSite(native.place_m);
  return {{turned.north + offset_m_.north, turned.east + offset_m_.east},
          ToSite(native.velocity_mps),
          FloorModulo(native.heading_deg + turn_deg_, 360.0)};
}

void DeckFrame::Locate(LocatedObservation& observation) const {
  const LevelVector native = observation.motion.place_m;
  const LevelMotion pose = Pose(observation.motion);
  auto& gps_velocity = observation.gps_velocity_ned_mps;
  if (stand_) {
    gps_velocity = {pose.velocity_mps.north, pose.velocity_mps.east, gps_velocity[2]};
    observation.heading_reference_deg = pose.heading_deg;
    observation.yaw_rate_deg_s = driving_ ? yaw_rate_deg_s_ : 0.0;
    observation.gyro_yaw_radps = Radians(observation.yaw_rate_deg_s);
  } else {
    const LevelVector velocity = ToSite({gps_velocity[0], gps_velocity[1]});
    gps_velocity = {velocity.north, velocity.east, gps_velocity[2]};
    observation.heading_reference_deg = FloorModulo(observation.heading_reference_deg + turn_deg_, 360.0);
  }
  if (turn_deg_ != 0.0) {
    observation.wind_mps = ToSite(observation.wind_mps);
    if (observation.wind_speed_mps != 0.0) {
      observation.wind_from_deg = FloorModulo(observation.wind_from_deg + turn_deg_, 360.0);
    }
  }
  observation.compass_deg = pose.heading_deg;
  observation.motion = pose;
  observation.gps_latitude_deg += (pose.place_m.north - native.north) / metres_per_degree_[0];
  observation.gps_longitude_deg += (pose.place_m.east - native.east) / metres_per_degree_[1];
}

}  // namespace aerodt::engine::runtime
