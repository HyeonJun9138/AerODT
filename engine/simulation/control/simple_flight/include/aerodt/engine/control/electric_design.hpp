#pragma once

// Velocity and attitude cascade and geometry-dependent mixer for electric design studies.
//
// Aircraft axes are forward, right, down. Mixer rows use forward force, upward force, roll, pitch, yaw. The bounded solver of
// wls_allocation.hpp keeps every drive within what it can give, and so enforces a lost one.
//
// Of the flight the controller knows what it is told in each step; between steps it keeps the heading it holds, its trim, the
// attitude it commands and the last thrusts, from which the next allocation starts.

#include <array>
#include <cstddef>
#include <span>
#include <vector>

#include "aerodt/engine/control/wls_allocation.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/electric_lab/design.hpp"

namespace aerodt::engine::control {

// `value` between -limit and limit; -limit for one that is no number.
[[nodiscard]] double HeldWithin(double value, double limit);
// The same direction between -pi and pi.
[[nodiscard]] double WrappedHeading(double heading_rad);
// A share of the way from 0 to 1 that leaves and reaches the ends without a slope. Outside it stays at the end.
[[nodiscard]] double SmoothShare(double share);

// Of the attitude loop: moments for each radian and each radian a second, about roll, pitch and yaw.
struct DesignGains {
  foundation::math::Vector3 kp;
  foundation::math::Vector3 kd;
  double omega_radps{};    // crossover of the roll loop
  double lag_s{};          // of motor and propeller
  double velocity_gain{};  // speed error to acceleration, per second

  [[nodiscard]] foundation::records::Json ToRecord() const;
};
[[nodiscard]] DesignGains GainsOf(const models::electric_lab::ElectricDesign& design,
                                  const foundation::math::Vector3& inertia_kgm2);

// What is asked of a flight: a velocity over the ground and a rate of turn.
struct VelocityDemand {
  double north_mps{};
  double east_mps{};
  double climb_mps{};
  double yaw_rate_deg_s{};
};

class DesignController {
 public:
  using Wrench = std::array<double, 5>;  // a row of the mixer each

  // The flight at the beginning of a step.
  struct Motion {
    foundation::math::Vector3 attitude_rad{};  // roll, pitch, yaw
    foundation::math::Vector3 rates_radps{};   // body
    foundation::math::Vector3 velocity_ned_mps{};
    double airspeed_mps{};  // along the forward axis
    double rho_kgpm3{};
    foundation::math::Vector3 air_moment_nm{};  // on the body
    foundation::math::Vector3 air_force_n{};    // in the level frame that turns with the heading
    double tilt_rad{};                          // of the tilting drives, 0 upright
    double wind_down_mps{};
  };
  struct Goal {
    double tilt_rad{};
    Wrench wrench{};  // for the drives
  };

  DesignController(const models::electric_lab::ElectricDesign& design, const models::electric_lab::DesignReport& report,
                   double heading_rad);

  // Where the drives should point after this step and what they should give together.
  [[nodiscard]] Goal Steer(double dt_s, const VelocityDemand& demand, const Motion& motion);
  // The thrust of each drive for that wrench, none above its `upper_n`, with the tilting ones at `tilt_rad`. Good until the
  // next call.
  const std::vector<double>& Mix(double tilt_rad, const Wrench& goal, std::span<const double> upper_n);
  // What these thrusts give together, with the drives as they pointed in the last Mix.
  [[nodiscard]] Wrench WrenchOf(std::span<const double> thrust_n) const;

  [[nodiscard]] std::size_t DriveCount() const { return arms_.size(); }
  [[nodiscard]] const DesignGains& Gains() const { return gains_; }
  // The part of each drive's thrust that points forward and up, as in the last Mix.
  [[nodiscard]] std::span<const double> Forward() const { return forward_; }
  [[nodiscard]] std::span<const double> Upward() const { return upward_; }
  // What a unit of thrust of each drive gives: the rows of a Wrench one after the other, a drive a column.
  [[nodiscard]] std::span<const double> Effect() const { return effect_; }
  // The moment the last Steer wants, and the most the control surfaces give of it either way.
  [[nodiscard]] const foundation::math::Vector3& MomentRequest() const { return moment_request_; }
  [[nodiscard]] const foundation::math::Vector3& SurfaceLimits() const { return surface_limits_; }
  [[nodiscard]] double Heading() const { return heading_; }
  [[nodiscard]] double Trim() const { return trim_; }

  void SetHeading(double heading_rad) { heading_ = heading_rad; }
  void ClearTrim() { trim_ = 0.; }

 private:
  struct DriveArm {
    double forward_m{};
    double right_m{};
    double down_m{};
    double reaction_m{};  // reaction torque for each newton of thrust, signed by its spin
  };

  // The aircraft.
  models::electric_lab::ElectricDesign design_;
  models::electric_lab::DesignCoefficients wing_;
  models::electric_lab::DesignDerivatives surfaces_;
  double stall_mps_{};
  double weight_n_{};
  DesignGains gains_;
  std::vector<DriveArm> arms_;
  Wrench scale_{};

  // The flight.
  double heading_{};
  double trim_{};
  double command_roll_{};
  double command_pitch_{};
  foundation::math::Vector3 moment_request_;
  foundation::math::Vector3 surface_limits_;
  std::vector<double> forward_;
  std::vector<double> upward_;
  std::vector<double> effect_;
  ThrustAllocation last_;

  // Memory of a step.
  std::vector<double> scaled_effect_;
  std::vector<double> preferred_;
  std::vector<double> lower_;
};

}  // namespace aerodt::engine::control
