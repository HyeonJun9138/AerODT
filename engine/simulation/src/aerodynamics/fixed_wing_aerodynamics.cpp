#include "aerodt/digital_twin/simulation/aerodynamics/fixed_wing_aerodynamics.hpp"

#include <algorithm>
#include <cmath>
#include <numbers>

namespace aerodt::digital_twin::simulation::aerodynamics {
namespace {

using foundation::math::Vector3;

double SeparatedFraction(double alpha, double stall_alpha) {
  constexpr double kStallBlendRad = 14.0 * std::numbers::pi / 180;
  const double t = std::clamp((std::abs(alpha) - stall_alpha) / kStallBlendRad, 0.0, 1.0);
  return t * t * (3 - 2 * t);
}

}  // namespace

FixedWingAerodynamics::FixedWingAerodynamics(FixedWingParameters parameters)
    : parameters_(parameters),
      mean_chord_m_(parameters.area_m2 / parameters.span_m),
      induced_drag_factor_(mean_chord_m_ / (std::numbers::pi * parameters.span_efficiency *
                                            parameters.span_m)) {}

FixedWingAirflow FixedWingAerodynamics::Measure(
    const contracts::VehicleState& state, const AerodynamicEnvironment& environment) const {
  const auto relative_ned = state.linear_velocity_ned_mps - environment.wind_velocity_ned_mps;
  const auto air = state.orientation_body_to_ned.Conjugate().Rotate(relative_ned);
  const double speed = air.Norm();
  return {.velocity_body_mps = air,
          .speed_mps = speed,
          .dynamic_pressure_pa = .5 * environment.air_density_kgpm3 * speed * speed,
          .alpha_rad = speed > .1 ? std::remainder(std::atan2(air.z, air.x) +
                                                      parameters_.incidence_rad, 2 * std::numbers::pi)
                                 : parameters_.incidence_rad,
          .beta_rad = std::atan2(air.y, std::hypot(air.x, air.z))};
}

double FixedWingAerodynamics::MaximumLiftCoefficient() const noexcept {
  return parameters_.lift_slope_per_rad * parameters_.stall_rad;
}

double FixedWingAerodynamics::AttachedLiftCoefficient(double alpha_rad) const {
  const double peak = MaximumLiftCoefficient();
  return std::clamp(parameters_.lift_slope_per_rad * alpha_rad, -peak, peak);
}

double FixedWingAerodynamics::DragCoefficient(double alpha_rad) const {
  const double cl = AttachedLiftCoefficient(alpha_rad);
  const double normal = std::sin(alpha_rad);
  const double attached_drag = induced_drag_factor_ * cl * cl;
  const double separated_drag = .22 + 1.35 * normal * normal;
  return parameters_.zero_lift_drag +
         std::lerp(attached_drag, separated_drag, SeparatedFraction(alpha_rad, parameters_.stall_rad));
}

double FixedWingAerodynamics::WeathercockCoefficient(double lateral_airflow_fraction) const {
  // The vertical tail's small-sideslip derivative saturates in broadside flow.
  return parameters_.stability_per_rad.z * (.36 * std::tanh(lateral_airflow_fraction / .36));
}

contracts::Wrench FixedWingAerodynamics::CalculateWrench(
    const FixedWingAirflow& air, const contracts::VehicleState& state,
    const Vector3& deflection_rad) const {
  if (air.speed_mps <= .1) return {};
  const auto& p = parameters_;
  const auto& velocity = air.velocity_body_mps;
  const auto direction = velocity / air.speed_mps;
  const double separated = SeparatedFraction(air.alpha_rad, p.stall_rad);
  const double cl = std::lerp(AttachedLiftCoefficient(air.alpha_rad),
                              .85 * std::sin(2 * air.alpha_rad), separated);
  // The lateral flow does not load the wing like a headwind. Span cross
  // airspeed gives upward lift in FRD with a smooth loss in pure side flow.
  const Vector3 span_axis{0, 1, 0};
  const double side = direction.y;
  const double wing_flow = std::max(0.0, 1 - side * side);
  const auto lift = span_axis.Cross(direction) * (cl * std::sqrt(wing_flow));
  const auto drag = direction * (DragCoefficient(air.alpha_rad) + .65 * side * side);
  const auto lateral_force = (span_axis - direction * side) * (-.55 * side);
  const double pressure_area = air.dynamic_pressure_pa * p.area_m2;

  const auto& rates = state.angular_velocity_body_radps;
  const double half_inverse_speed = .5 / std::max(air.speed_mps, 1.0);
  const double roll_rate = rates.x * p.span_m * half_inverse_speed;
  const double pitch_rate = rates.y * mean_chord_m_ * half_inverse_speed;
  const double yaw_rate = rates.z * p.span_m * half_inverse_speed;
  const double pitch_error = std::clamp(air.alpha_rad - p.trim_alpha_rad, -.6, .6);
  const double aileron = p.surface_moment_per_rad.x * deflection_rad.x * (1 - .7 * separated);
  const double elevator = p.surface_moment_per_rad.y * deflection_rad.y * (1 - .45 * separated);
  const double rudder = p.surface_moment_per_rad.z * deflection_rad.z * (1 - .4 * separated);
  const double roll_moment = p.stability_per_rad.x * side + p.rate_damping.x * roll_rate + aileron;
  const double pitch_moment = p.stability_per_rad.y * pitch_error +
                              p.rate_damping.y * pitch_rate + elevator;
  const double yaw_moment = WeathercockCoefficient(side) + p.rate_damping.z * yaw_rate +
                            rudder - .13 * aileron;
  return {.force_ned_n = state.orientation_body_to_ned.Rotate((lift - drag + lateral_force) * pressure_area),
          .torque_body_nm = Vector3{roll_moment * p.span_m, pitch_moment * mean_chord_m_,
                                    yaw_moment * p.span_m} * pressure_area};
}

}  // namespace aerodt::digital_twin::simulation::aerodynamics
