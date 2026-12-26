#pragma once

// The way of a plan as something to fly along: points in metres north and east of the pad, how fast each stretch may be flown,
// and what is asked of the aircraft where it is.

#include <cstddef>
#include <optional>
#include <span>
#include <utility>
#include <vector>

#include "aerodt/engine/control/electric_design.hpp"
#include "aerodt/engine/runtime/electric_lab_motion.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/route.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// `value` between the two; the upper one has the last word.
[[nodiscard]] double Limited(double value, double low, double high);
// The same angle from -180 up to 180.
[[nodiscard]] double Turn(double degrees);

class Corridor {
 public:
  // What the demands depend on, measured from the pad.
  struct Motion {
    double north_m{};
    double east_m{};
    double altitude_m{};
    double speed_mps{};
    double heading_deg{};
  };

  // Keeps the legs where they are. Throws std::invalid_argument for a plan without a way through the air.
  Corridor(std::span<const RoutePlan::Leg> legs, std::optional<double> stall_mps);

  // The demand for the leg the aircraft is on. It moves on to the next leg when it gets there.
  [[nodiscard]] engine::control::VelocityDemand Guide(const Motion& motion);
  // The measured state on the leg of the last Guide.
  [[nodiscard]] RouteState Sample(const engine::runtime::ElectricFlightState& state, double time_s) const;

  [[nodiscard]] std::size_t Leg() const { return leg_; }
  [[nodiscard]] bool IsLiftOff() const { return leg_ == kLiftOffLeg; }
  [[nodiscard]] bool IsLanding() const { return leg_ == landing_; }
  [[nodiscard]] double StartCourseDeg() const { return nodes_.front().course_deg; }
  [[nodiscard]] double PadErrorM(double north_m, double east_m) const;
  [[nodiscard]] double StationM() const { return station_m_; }  // how far along the way through the air
  [[nodiscard]] double LengthM() const { return length_m_; }

 private:
  static constexpr std::size_t kLiftOffLeg = 1;

  struct Node {
    double north_m{};
    double east_m{};
    double height_m{};
    std::size_t point_leg{};  // the point of the plan it stands for
    std::size_t point{};
    // Of the stretch that begins here.
    double course_deg{};
    std::size_t leg{};
    double speed_mps{};
  };
  struct Stretch {
    double begin_m{};
    double end_m{};
  };
  struct Place {
    double north_m{};
    double east_m{};
    double height_m{};
    const Node* node{};  // the one before it
  };

  void AddLeg(std::size_t leg);
  void SlowDownForDescents(double stall_mps);
  void Locate(double north_m, double east_m);
  [[nodiscard]] Place PlaceAt(double station_m) const;
  [[nodiscard]] double SpeedLimitAt(double look_m) const;

  std::span<const RoutePlan::Leg> legs_;
  std::size_t landing_{};
  foundation::geodesy::Geodetic pad_;
  double metres_per_longitude_{};
  double air_distance_m_{};

  std::vector<Node> nodes_;
  std::vector<double> marks_m_;  // how far along each node is
  std::vector<Stretch> stretches_;  // of each leg
  std::vector<std::pair<double, double>> corners_;  // (how far along, the speed there), in this order
  double length_m_{};

  std::size_t leg_{kLiftOffLeg};
  double share_{};
  std::size_t segment_{};
  double station_m_{};
  double cross_m_{};
};

}  // namespace aerodt::solutions::aam::aircraft_analysis
