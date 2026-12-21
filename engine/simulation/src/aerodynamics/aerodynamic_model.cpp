#include "aerodt/digital_twin/simulation/aerodynamics/aerodynamic_model.hpp"

#include <algorithm>
#include <cmath>
#include <numbers>
#include <stdexcept>

namespace aerodt::digital_twin::simulation::aerodynamics {
namespace {

using contracts::Wrench;
using foundation::math::Quaternion;
using foundation::math::Vector3;

constexpr double kMinimumAerodynamicSpeedMps = 0.1;
constexpr double kDirectionTolerance = 1e-12;

Vector3 NormalizeOrZero(const Vector3& value) {
  const double norm = value.Norm();
  return norm > kDirectionTolerance ? value / norm : Vector3{};
}

double PiecewiseCoefficient(double alpha, double stall_alpha, double base_slope,
                            double stall_slope) {
  if (alpha > stall_alpha) {
    return std::max(base_slope * stall_alpha + stall_slope * (alpha - stall_alpha), 0.0);
  }
  if (alpha < -stall_alpha) {
    return std::min(-base_slope * stall_alpha + stall_slope * (alpha + stall_alpha), 0.0);
  }
  return base_slope * alpha;
}

void ValidateDirection(const Vector3& direction, const char* name) {
  if (!direction.IsFinite() || direction.Norm() <= kDirectionTolerance) {
    throw std::invalid_argument(name);
  }
}

// Incoming face-normal momentum flux. For liquid-water equivalent mm/h,
// dividing by 3600 gives kg/(s m^2), then by fall speed gives kg/m^3.
double ImpactPressure(double water_mm_h, double fall_mps, double air_normal_mps,
                      double normal_down) noexcept {
  const double incoming = std::max(0., air_normal_mps - fall_mps * normal_down);
  return (water_mm_h / (3600. * fall_mps)) * incoming * incoming;
}

}  // namespace

void AerodynamicEnvironment::Validate() const {
  if (!std::isfinite(air_density_kgpm3) || air_density_kgpm3 < 0.0 ||
      !wind_velocity_ned_mps.IsFinite() || !(rain_mm_h >= 0. && rain_mm_h <= 100.) ||
      !(snow_water_mm_h >= 0. && snow_water_mm_h <= 15.)) {
    throw std::invalid_argument("Invalid density, wind or precipitation.");
  }
}

AerodynamicEnvironment FlightWeather::AtHeight(double above_departure_m) const {
  if (!(temperature_c >= -45. && temperature_c <= 50.) ||
      !(pressure_hpa >= 650. && pressure_hpa <= 1080.) ||
      !(wind_north_mps * wind_north_mps + wind_east_mps * wind_east_mps <= 144.000000001) ||
      !std::isfinite(above_departure_m)) {
    throw std::invalid_argument("Station weather or relative altitude is out of range.");
  }
  const double kelvin = temperature_c + 273.15;
  const double height_m = std::clamp(above_departure_m, -2000., 11000.);
  const double density = 1.225 * (pressure_hpa / 1013.25) * (288.15 / kelvin) *
                         std::pow(1. - .0065 * height_m / kelvin, 4.25588);
  AerodynamicEnvironment atmosphere{
      .air_density_kgpm3 = density, .wind_velocity_ned_mps = {wind_north_mps, wind_east_mps, 0.},
      .rain_mm_h = rain_mm_h, .snow_water_mm_h = snow_water_mm_h};
  atmosphere.Validate();
  return atmosphere;
}

Wrench CalculateDragFaceWrench(const Vector3& average_linear_velocity_ned_mps,
                               const std::vector<DragFace>& drag_faces,
                               const Quaternion& orientation_body_to_ned,
                               const AerodynamicEnvironment& environment) {
  environment.Validate();
  if (!average_linear_velocity_ned_mps.IsFinite() || !orientation_body_to_ned.IsFinite()) {
    throw std::invalid_argument("Drag inputs must be finite.");
  }

  const Vector3 relative_velocity_ned =
      average_linear_velocity_ned_mps - environment.wind_velocity_ned_mps;
  const Vector3 relative_velocity_body =
      orientation_body_to_ned.Conjugate().Rotate(relative_velocity_ned);
  const Vector3 drag_direction_body = NormalizeOrZero(relative_velocity_body) * -1.0;

  const bool wet = environment.rain_mm_h > 0. || environment.snow_water_mm_h > 0.;
  const Vector3 down_body = wet ? orientation_body_to_ned.Conjugate().Rotate({0., 0., 1.})
                                : Vector3{};
  Vector3 force_body{};
  Vector3 impact_torque{};
  for (const DragFace& face : drag_faces) {
    ValidateDirection(face.outward_normal_body, "Drag face normal must be finite and non-zero.");
    if (!face.position_body_m.IsFinite() || !std::isfinite(face.area_m2) || face.area_m2 < 0.0 ||
        !std::isfinite(face.drag_factor) || face.drag_factor < 0.0) {
      throw std::invalid_argument("Drag face parameters must be finite and non-negative.");
    }

    const Vector3 normal = NormalizeOrZero(face.outward_normal_body);
    const double normal_speed = normal.Dot(relative_velocity_body);
    if (normal_speed > kMinimumAerodynamicSpeedMps) {
      const double magnitude =
          face.drag_factor * face.area_m2 * environment.air_density_kgpm3 *
          normal_speed * normal_speed;
      force_body = force_body + drag_direction_body * magnitude;
    }
    if (wet) {
      const double down = normal.Dot(down_body);
      const double pressure = ImpactPressure(environment.rain_mm_h, 6.5, normal_speed, down) +
                              ImpactPressure(environment.snow_water_mm_h, 1.2, normal_speed, down);
      const Vector3 impact = normal * (-pressure * face.area_m2);
      force_body = force_body + impact;
      impact_torque = impact_torque + face.position_body_m.Cross(impact);
    }
  }

  return {.force_ned_n = orientation_body_to_ned.Rotate(force_body),
          .torque_body_nm = impact_torque};
}

SurfaceFlow PrepareSurfaceFlow(const LiftingSurface& surface, const Quaternion& orientation_body_to_ned,
                               const Vector3& body_velocity_ned_mps, const AerodynamicEnvironment& environment) {
  environment.Validate();
  if (!body_velocity_ned_mps.IsFinite() || !orientation_body_to_ned.IsFinite()) {
    throw std::invalid_argument("Lift-drag inputs must be finite.");
  }

  const Vector3 relative_velocity_ned = body_velocity_ned_mps - environment.wind_velocity_ned_mps;
  if (relative_velocity_ned.Norm() <= kMinimumAerodynamicSpeedMps) return {};

  const LiftDragParameters& parameters = surface.parameters;
  ValidateDirection(parameters.forward_surface,
                    "Lifting-surface forward direction must be finite and non-zero.");
  ValidateDirection(parameters.upward_surface,
                    "Lifting-surface upward direction must be finite and non-zero.");
  if (!surface.origin_body_m.IsFinite() || !surface.orientation_surface_to_body.IsFinite() ||
      !parameters.center_of_pressure_surface_m.IsFinite() ||
      !std::isfinite(parameters.area_m2) || parameters.area_m2 < 0.0 ||
      !std::isfinite(parameters.alpha_stall_rad) || parameters.alpha_stall_rad < 0.0 ||
      !std::isfinite(surface.control_angle_rad)) {
    throw std::invalid_argument("Lifting-surface parameters must be finite and valid.");
  }

  const Quaternion orientation_surface_to_ned =
      (orientation_body_to_ned * surface.orientation_surface_to_body).Normalized();
  const Vector3 forward_ned =
      NormalizeOrZero(orientation_surface_to_ned.Rotate(parameters.forward_surface));
  if (forward_ned.Dot(relative_velocity_ned) <= 0.0) return {};

  const Vector3 upward_ned =
      NormalizeOrZero(orientation_surface_to_ned.Rotate(parameters.upward_surface));
  const Vector3 plane_normal_ned = NormalizeOrZero(forward_ned.Cross(upward_ned));
  if (plane_normal_ned.Norm() <= kDirectionTolerance) {
    throw std::invalid_argument("Lifting-surface forward and upward directions must not align.");
  }

  const Vector3 velocity_in_plane =
      relative_velocity_ned - plane_normal_ned * relative_velocity_ned.Dot(plane_normal_ned);
  const double speed_in_plane = velocity_in_plane.Norm();
  if (speed_in_plane <= kMinimumAerodynamicSpeedMps) return {};

  const Vector3 lift_direction_ned =
      NormalizeOrZero(plane_normal_ned.Cross(velocity_in_plane));
  const Vector3 drag_direction_ned = NormalizeOrZero(velocity_in_plane) * -1.0;
  const double cos_alpha = std::clamp(lift_direction_ned.Dot(upward_ned), -1.0, 1.0);
  double alpha = parameters.alpha_zero_rad +
                 (lift_direction_ned.Dot(forward_ned) >= 0.0 ? std::acos(cos_alpha)
                                                             : -std::acos(cos_alpha));
  while (std::abs(alpha) > 0.5 * std::numbers::pi) {
    alpha += alpha > 0.0 ? -std::numbers::pi : std::numbers::pi;
  }

  const auto coefficient = [&](double slope, double stall_slope) {
    return PiecewiseCoefficient(alpha, parameters.alpha_stall_rad, slope, stall_slope);
  };
  return {
      .lift_direction_ned = lift_direction_ned,
      .drag_direction_ned = drag_direction_ned,
      .plane_normal_ned = plane_normal_ned,
      .center_of_pressure_body = surface.origin_body_m +
          surface.orientation_surface_to_body.Rotate(parameters.center_of_pressure_surface_m),
      .ned_to_body = orientation_body_to_ned.Conjugate(),
      .dynamic_pressure = .5 * environment.air_density_kgpm3 * speed_in_plane * speed_in_plane,
      .area_m2 = parameters.area_m2,
      .lift = coefficient(parameters.lift_slope_per_rad, parameters.lift_stall_slope_per_rad),
      .drag = std::abs(coefficient(parameters.drag_slope_per_rad, parameters.drag_stall_slope_per_rad)),
      .moment = coefficient(parameters.moment_slope_per_rad, parameters.moment_stall_slope_per_rad),
      .control_lift_per_rad = parameters.control_lift_per_rad,
      .control_drag_per_rad = parameters.control_drag_per_rad,
      .control_moment_per_rad = parameters.control_moment_per_rad,
  };
}

SurfaceLoad SurfaceFlow::At(double angle_rad) const {
  if (!std::isfinite(angle_rad)) throw std::invalid_argument("Surface deflection must be finite.");
  if (dynamic_pressure == 0.) return {};
  const double lift_coefficient = lift + control_lift_per_rad * angle_rad;
  const double drag_coefficient = drag + std::abs(control_drag_per_rad * angle_rad);
  const double moment_coefficient = moment + control_moment_per_rad * angle_rad;
  const Vector3 lift_ned = lift_direction_ned * (lift_coefficient * dynamic_pressure * area_m2);
  const Vector3 drag_ned = drag_direction_ned * (drag_coefficient * dynamic_pressure * area_m2);
  const Vector3 total_force_ned = lift_ned + drag_ned;
  const Vector3 moment_ned = plane_normal_ned * (moment_coefficient * dynamic_pressure * area_m2);
  return {total_force_ned, center_of_pressure_body.Cross(ned_to_body.Rotate(total_force_ned)),
          ned_to_body.Rotate(moment_ned)};
}

Wrench CalculateLiftDragWrench(const std::vector<LiftingSurface>& surfaces,
                               const Quaternion& orientation_body_to_ned,
                               const Vector3& body_velocity_ned_mps,
                               const AerodynamicEnvironment& environment) {
  environment.Validate();
  if (!body_velocity_ned_mps.IsFinite() || !orientation_body_to_ned.IsFinite()) {
    throw std::invalid_argument("Lift-drag inputs must be finite.");
  }

  Wrench result{};
  const Vector3 relative_velocity_ned = body_velocity_ned_mps - environment.wind_velocity_ned_mps;
  if (relative_velocity_ned.Norm() <= kMinimumAerodynamicSpeedMps) return result;

  for (const auto& surface : surfaces) {
    PrepareSurfaceFlow(surface, orientation_body_to_ned, body_velocity_ned_mps, environment)
        .At(surface.control_angle_rad).AddTo(result);
  }

  if (!result.force_ned_n.IsFinite() || !result.torque_body_nm.IsFinite()) {
    throw std::runtime_error("Aerodynamic model produced a non-finite wrench.");
  }
  return result;
}

}  // namespace aerodt::digital_twin::simulation::aerodynamics
