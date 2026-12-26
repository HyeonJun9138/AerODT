#pragma once

// Motion along a closed lane of a street or a pavement, in metres and seconds. A road user slows down for every bend and
// for a stop of its own and picks up speed again, the same way in every round.

#include <array>
#include <cstddef>
#include <memory>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/foundation/geodesy/ground_point.hpp"

namespace aerodt::engine::simulation {

using foundation::geodesy::GroundPoint;

// Who moves on the streets and over them.
enum class StreetActorKind { kPerson, kCar, kVan, kBus, kBicycle, kScooter, kChild, kDog, kBird, kDrone };
[[nodiscard]] std::string_view NameOf(StreetActorKind kind);  // "person", "car", ...

// Longitudinal acceleration, braking, lateral acceleration, path smoothing half-length, and dwell at a designated stop.
struct MotionLimits {
  double acceleration_mps2{};
  double braking_mps2{};
  double lateral_acceleration_mps2{};
  double half_length_m{};
  double dwell_s{};
};
// Of the first six kinds, in their order. These are urban scenario parameters.
inline constexpr std::array<MotionLimits, 6> kMotionLimits{{
    {1.4, 2.0, 2.3, .45, 2.0},   // person
    {2.6, 4.0, 3.4, 1.6, 1.8},   // car
    {2.0, 3.3, 2.6, 1.9, 2.2},   // van
    {1.1, 2.0, 1.65, 2.8, 3.5},  // bus
    {1.4, 2.4, 2.1, .9, 1.0},    // bicycle
    {1.15, 2.7, 1.9, .86, 1.0},  // scooter
}};
// Throws std::invalid_argument for the others: they keep one pace, or follow no lane at all.
[[nodiscard]] const MotionLimits& LimitsOf(StreetActorKind kind);

[[nodiscard]] double DistanceBetween(const GroundPoint& a, const GroundPoint& b);
// How far along a line of straight pieces each of its points is.
[[nodiscard]] std::vector<double> ChainageOf(std::span<const GroundPoint> points);
// The direction of a step to the north and to the east, clockwise from north: 0 to 360 degrees.
[[nodiscard]] double HeadingOf(double north_m, double east_m);

struct StreetPose {
  GroundPoint place;
  double heading_deg{};
};

// A line of straight pieces that ends where it begins. A distance along it may be negative or many rounds long.
class ClosedLane {
 public:
  // Where a distance is on the line.
  struct Spot {
    double rounds{};       // whole ones before it
    double s_m{};          // how far into its round
    std::size_t corner{};  // the last point of the line it has passed
  };

  // The last point is the first one again.
  explicit ClosedLane(std::vector<GroundPoint> points);
  ClosedLane(const ClosedLane&) = default;
  ClosedLane& operator=(const ClosedLane&) = default;
  virtual ~ClosedLane() = default;

  [[nodiscard]] Spot Find(double distance_m) const;
  // Both throw std::invalid_argument for a negative distance so small that the round it is taken from is as long as before:
  // the spot has passed the last point, and no piece begins there.
  [[nodiscard]] GroundPoint PlaceAt(const Spot& spot) const;
  [[nodiscard]] StreetPose PoseAt(double distance_m) const;

  [[nodiscard]] const std::vector<GroundPoint>& Points() const { return points_; }
  [[nodiscard]] const std::vector<double>& Chainage() const { return chainage_m_; }
  [[nodiscard]] double Length() const { return chainage_m_.back(); }

 private:
  std::vector<GroundPoint> points_;
  std::vector<double> chainage_m_;
};

// The motion of one kind of road user on one lane. Everybody who moves the same way shares it, each at a time of its own.
class StreetMotion {
 public:
  // `stop_m`: where along the lane it stands for its dwell in every round, at the nearest step of the profile.
  StreetMotion(std::shared_ptr<const ClosedLane> lane, const MotionLimits& limits, double cruise_mps,
               std::optional<double> stop_m = std::nullopt);

  [[nodiscard]] StreetPose PoseAt(double distance_m) const;
  [[nodiscard]] double TimeAt(double distance_m) const;
  [[nodiscard]] double DistanceAt(double time_s) const;

  [[nodiscard]] const std::shared_ptr<const ClosedLane>& Lane() const { return lane_; }
  [[nodiscard]] double Length() const { return length_m_; }
  [[nodiscard]] double HalfLength() const { return half_length_m_; }
  // The profile: the lane in equal steps, the speed at the beginning of each and the time it is reached. Both lists end
  // with the beginning of the next round.
  [[nodiscard]] double Step() const { return step_m_; }
  [[nodiscard]] const std::vector<double>& Speeds() const { return speeds_mps_; }
  [[nodiscard]] const std::vector<double>& Times() const { return times_s_; }
  [[nodiscard]] double RoundTime() const { return times_s_.back(); }
  [[nodiscard]] std::optional<std::size_t> Stop() const { return stop_; }  // the step it stands at
  [[nodiscard]] double Dwell() const { return dwell_s_; }

 private:
  [[nodiscard]] GroundPoint IntegralAt(const ClosedLane::Spot& spot) const;
  [[nodiscard]] double DwellAt(std::size_t step) const { return stop_ == step ? dwell_s_ : 0.0; }

  std::shared_ptr<const ClosedLane> lane_;
  double half_length_m_;
  double dwell_s_;
  double length_m_;
  double step_m_{};
  std::optional<std::size_t> stop_;
  std::vector<GroundPoint> integrals_;  // of the place along the lane, from its beginning to each of its points
  std::vector<double> speeds_mps_;
  std::vector<double> times_s_;
};

}  // namespace aerodt::engine::simulation
