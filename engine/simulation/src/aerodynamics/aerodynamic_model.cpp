#include "aerodt/engine/simulation/aerodynamics/aerodynamic_model.hpp"

#include <algorithm>
#include <cmath>
#include <initializer_list>
#include <numbers>
#include <stdexcept>

namespace aerodt::engine::simulation::aerodynamics {
namespace {

using contracts::Wrench;
using foundation::math::Finite;
using foundation::math::Quaternion;
using foundation::math::SameBits;
using foundation::math::UnitRotation;
using foundation::math::Vector3;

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

bool IsDirection(const Vector3& value) noexcept {
  return value.IsFinite() && !(value.Norm() <= kDirectionTolerance);
}

// Incoming face-normal momentum flux. For liquid-water equivalent mm/h,
// dividing by 3600 gives kg/(s m^2), then by fall speed gives kg/m^3.
double ImpactPressure(double water_mm_h, double fall_mps, double air_normal_mps,
                      double normal_down) noexcept {
  const double incoming = std::max(0., air_normal_mps - fall_mps * normal_down);
  return (water_mm_h / (3600. * fall_mps)) * incoming * incoming;
}

}  // namespace

bool AerodynamicEnvironment::IsValid() const noexcept {
  return Finite(air_density_kgpm3) && air_density_kgpm3 >= 0.0 && wind_velocity_ned_mps.IsFinite() &&
         rain_mm_h >= 0. && rain_mm_h <= 100. && snow_water_mm_h >= 0. && snow_water_mm_h <= 15.;
}

void AerodynamicEnvironment::Validate() const {
  if (!IsValid()) throw std::invalid_argument("Invalid density, wind or precipitation.");
}

AerodynamicEnvironment FlightWeather::AtHeight(double above_departure_m) const {
  if (!(temperature_c >= -45. && temperature_c <= 50.) ||
      !(pressure_hpa >= 650. && pressure_hpa <= 1080.) ||
      !(wind_north_mps * wind_north_mps + wind_east_mps * wind_east_mps <= 144.000000001) ||
      !Finite(above_departure_m)) {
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

bool IsOrdinary(const LiftingSurface& surface) noexcept {
  const LiftDragParameters& p = surface.parameters;
  const Quaternion& q = surface.orientation_surface_to_body;
  const auto moderate = [](std::initializer_list<double> values) {
    return std::all_of(values.begin(), values.end(), [](double value) { return Moderate(value); });
  };
  return Moderate(surface.origin_body_m) && Moderate(p.center_of_pressure_surface_m) && Moderate(q) &&
         Moderate(p.forward_surface) && Moderate(p.upward_surface) &&
         moderate({p.alpha_zero_rad, p.lift_slope_per_rad, p.lift_stall_slope_per_rad, p.drag_slope_per_rad, p.drag_stall_slope_per_rad,
                   p.moment_slope_per_rad, p.moment_stall_slope_per_rad, p.control_lift_per_rad, p.control_drag_per_rad,
                   p.control_moment_per_rad, p.area_m2, p.alpha_stall_rad, surface.control_angle_rad}) &&
         std::abs(p.alpha_zero_rad) <= 10.0 && p.area_m2 >= 0.0 && p.alpha_stall_rad >= 0.0 &&
         q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z > 1e-20 && p.forward_surface.Norm() > 1e-9 && p.upward_surface.Norm() > 1e-9 &&
         (p.forward_surface / p.forward_surface.Norm()).Cross(p.upward_surface / p.upward_surface.Norm()).Norm() > 1e-6;
}

DragBody::DragBody(const std::vector<DragFace>& faces) {
  faces_.reserve(faces.size());
  for (const DragFace& face : faces) {
    if (!IsDirection(face.outward_normal_body)) {
      refusal_ = "Drag face normal must be finite and non-zero.";
      return;
    }
    if (!face.position_body_m.IsFinite() || !Finite(face.area_m2) || face.area_m2 < 0.0 ||
        !Finite(face.drag_factor) || face.drag_factor < 0.0) {
      refusal_ = "Drag face parameters must be finite and non-negative.";
      return;
    }
    faces_.push_back({.position_body_m = face.position_body_m,
                      .normal = NormalizeOrZero(face.outward_normal_body),
                      .area_m2 = face.area_m2,
                      .drag_area_m2 = face.drag_factor * face.area_m2});
  }
}

Wrench DragBody::Load(const Vector3& relative_velocity_ned, const UnitRotation& body_to_ned,
                      const AerodynamicEnvironment& environment) const {
  if (refusal_) throw std::invalid_argument(refusal_);
  const UnitRotation ned_to_body = body_to_ned.Inverse();
  const BodyLoad load = InBodyAxes(ned_to_body.Of(relative_velocity_ned),
      environment.IsWet() ? ned_to_body.Of({0., 0., 1.}) : Vector3{}, environment);
  return {.force_ned_n = body_to_ned.Of(load.force_n), .torque_body_nm = load.torque_nm};
}

DragBody::BodyLoad DragBody::InBodyAxes(const Vector3& relative_velocity_body, const Vector3& down_body,
                                        const AerodynamicEnvironment& environment) const {
  const bool wet = environment.IsWet();
  const Vector3 drag_direction_body = NormalizeOrZero(relative_velocity_body) * -1.0;
  Vector3 force_body{};
  Vector3 impact_torque{};
  for (const Face& face : faces_) {
    const double normal_speed = face.normal.Dot(relative_velocity_body);
    if (normal_speed > kMinimumAerodynamicSpeedMps) {
      const double magnitude =
          face.drag_area_m2 * environment.air_density_kgpm3 * normal_speed * normal_speed;
      force_body = force_body + drag_direction_body * magnitude;
    }
    if (wet) {
      const double down = face.normal.Dot(down_body);
      const double pressure = ImpactPressure(environment.rain_mm_h, 6.5, normal_speed, down) +
                              ImpactPressure(environment.snow_water_mm_h, 1.2, normal_speed, down);
      const Vector3 impact = face.normal * (-pressure * face.area_m2);
      force_body = force_body + impact;
      impact_torque = impact_torque + face.position_body_m.Cross(impact);
    }
  }

  return {.force_n = force_body, .torque_nm = impact_torque};
}

Wrench CalculateDragFaceWrench(const Vector3& average_linear_velocity_ned_mps,
                               const std::vector<DragFace>& drag_faces,
                               const Quaternion& orientation_body_to_ned,
                               const AerodynamicEnvironment& environment) {
  return CalculateDragFaceWrench(average_linear_velocity_ned_mps, DragBody(drag_faces), orientation_body_to_ned, environment);
}

Wrench CalculateDragFaceWrench(const Vector3& average_linear_velocity_ned_mps, const DragBody& drag_body,
                               const Quaternion& orientation_body_to_ned,
                               const AerodynamicEnvironment& environment) {
  environment.Validate();
  if (!average_linear_velocity_ned_mps.IsFinite() || !orientation_body_to_ned.IsFinite()) {
    throw std::invalid_argument("Drag inputs must be finite.");
  }
  return drag_body.Load(average_linear_velocity_ned_mps - environment.wind_velocity_ned_mps,
                        UnitRotation(orientation_body_to_ned), environment);
}

double AngleOfAttack(const LiftDragParameters& parameters, double flow_angle_rad) noexcept {
  double alpha = parameters.alpha_zero_rad + flow_angle_rad;
  while (std::abs(alpha) > 0.5 * std::numbers::pi) {
    alpha += alpha > 0.0 ? -std::numbers::pi : std::numbers::pi;
  }
  return alpha;
}

SectionCoefficients CoefficientsAt(const LiftDragParameters& parameters, double alpha) noexcept {
  const auto coefficient = [&](double slope, double stall_slope) {
    return PiecewiseCoefficient(alpha, parameters.alpha_stall_rad, slope, stall_slope);
  };
  return {.lift = coefficient(parameters.lift_slope_per_rad, parameters.lift_stall_slope_per_rad),
          .drag = std::abs(coefficient(parameters.drag_slope_per_rad, parameters.drag_stall_slope_per_rad)),
          .moment = coefficient(parameters.moment_slope_per_rad, parameters.moment_stall_slope_per_rad)};
}

bool InOnePlane(const LiftingSurface& a, const LiftingSurface& b) noexcept {
  const auto same = [](const Vector3& u, const Vector3& v) { return SameBits(u.x, v.x) && SameBits(u.y, v.y) && SameBits(u.z, v.z); };
  return SameBits(a.orientation_surface_to_body, b.orientation_surface_to_body) &&
         same(a.parameters.forward_surface, b.parameters.forward_surface) &&
         same(a.parameters.upward_surface, b.parameters.upward_surface);
}

PlaneFlow MeetPlane(const LiftingSurface& surface, const Quaternion& orientation_body_to_ned,
                    const Vector3& relative_velocity_ned, double air_density_kgpm3) {
  const UnitRotation orientation_surface_to_ned(
      (orientation_body_to_ned * surface.orientation_surface_to_body).Normalized());
  const Vector3 forward_ned =
      NormalizeOrZero(orientation_surface_to_ned.Of(surface.parameters.forward_surface));
  if (forward_ned.Dot(relative_velocity_ned) <= 0.0) return {};

  const Vector3 upward_ned =
      NormalizeOrZero(orientation_surface_to_ned.Of(surface.parameters.upward_surface));
  const Vector3 plane_normal_ned = NormalizeOrZero(forward_ned.Cross(upward_ned));
  if (plane_normal_ned.Norm() <= kDirectionTolerance) {
    throw std::invalid_argument("Lifting-surface forward and upward directions must not align.");
  }

  const Vector3 velocity_in_plane =
      relative_velocity_ned - plane_normal_ned * relative_velocity_ned.Dot(plane_normal_ned);
  const double speed_in_plane = velocity_in_plane.Norm();
  if (speed_in_plane <= kMinimumAerodynamicSpeedMps) return {};

  const Vector3 lift_direction_ned = NormalizeOrZero(plane_normal_ned.Cross(velocity_in_plane));
  const double angle = std::acos(std::clamp(lift_direction_ned.Dot(upward_ned), -1.0, 1.0));
  return {.lift_direction_ned = lift_direction_ned,
          .drag_direction_ned = velocity_in_plane / speed_in_plane * -1.0,
          .plane_normal_ned = plane_normal_ned,
          .dynamic_pressure = .5 * air_density_kgpm3 * speed_in_plane * speed_in_plane,
          .angle_rad = lift_direction_ned.Dot(forward_ned) >= 0.0 ? angle : -angle};
}

SurfaceAir::SurfaceAir(const Quaternion& orientation_body_to_ned, const Vector3& body_velocity_ned_mps,
                       const AerodynamicEnvironment& environment)
    : orientation_body_to_ned_(orientation_body_to_ned),
      relative_velocity_ned_(body_velocity_ned_mps - environment.wind_velocity_ned_mps),
      air_density_kgpm3_(environment.air_density_kgpm3) {
  environment.Validate();
  if (!body_velocity_ned_mps.IsFinite() || !orientation_body_to_ned.IsFinite()) {
    throw std::invalid_argument("Lift-drag inputs must be finite.");
  }
  moving_ = !(relative_velocity_ned_.Norm() <= kMinimumAerodynamicSpeedMps);
}

CheckedSurface::CheckedSurface(const LiftingSurface& given) : surface(given) {
  const LiftDragParameters& parameters = surface.parameters;
  if (!IsDirection(parameters.forward_surface)) {
    refusal = "Lifting-surface forward direction must be finite and non-zero.";
  } else if (!IsDirection(parameters.upward_surface)) {
    refusal = "Lifting-surface upward direction must be finite and non-zero.";
  } else if (!surface.origin_body_m.IsFinite() || !surface.orientation_surface_to_body.IsFinite() ||
             !parameters.center_of_pressure_surface_m.IsFinite() ||
             !Finite(parameters.area_m2) || parameters.area_m2 < 0.0 ||
             !Finite(parameters.alpha_stall_rad) || parameters.alpha_stall_rad < 0.0) {
    refusal = "Lifting-surface parameters must be finite and valid.";
  } else if (const Quaternion& q = surface.orientation_surface_to_body;
             !(std::sqrt(q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z) <= 1e-15)) {
    center_of_pressure_body = surface.origin_body_m + q.Rotate(parameters.center_of_pressure_surface_m);
  }
}

SurfaceFlow SurfaceAir::Of(const CheckedSurface& checked) {
  if (!moving_) return {};
  const LiftingSurface& surface = checked.surface;
  if (checked.refusal) throw std::invalid_argument(checked.refusal);
  if (!Finite(surface.control_angle_rad)) throw std::invalid_argument("Lifting-surface parameters must be finite and valid.");
  if (!last_ || !InOnePlane(*last_, surface)) {
    plane_ = MeetPlane(surface, orientation_body_to_ned_, relative_velocity_ned_, air_density_kgpm3_);
    last_ = &surface;
  }
  // A plane that was met has a normal, also in air without density.
  if (!checked.center_of_pressure_body && plane_.plane_normal_ned.NormSquared() > 0.) throw std::invalid_argument("Quaternion norm must be non-zero.");
  if (plane_.dynamic_pressure == 0.) return {};
  if (!ned_to_body_) ned_to_body_ = UnitRotation(orientation_body_to_ned_).Inverse();
  const LiftDragParameters& parameters = surface.parameters;
  return {
      .plane = plane_,
      .center_of_pressure_body = *checked.center_of_pressure_body,
      .ned_to_body = *ned_to_body_,
      .area_m2 = parameters.area_m2,
      .section = CoefficientsAt(parameters, AngleOfAttack(parameters, plane_.angle_rad)),
      .control_lift_per_rad = parameters.control_lift_per_rad,
      .control_drag_per_rad = parameters.control_drag_per_rad,
      .control_moment_per_rad = parameters.control_moment_per_rad,
  };
}

SurfaceFlow PrepareSurfaceFlow(const LiftingSurface& surface, const Quaternion& orientation_body_to_ned,
                               const Vector3& body_velocity_ned_mps, const AerodynamicEnvironment& environment) {
  const CheckedSurface checked(surface);
  return SurfaceAir(orientation_body_to_ned, body_velocity_ned_mps, environment).Of(checked);
}

Vector3 SurfaceFlow::ForceNed(double angle_rad) const {
  const double lift_coefficient = section.lift + control_lift_per_rad * angle_rad;
  const double drag_coefficient = section.drag + std::abs(control_drag_per_rad * angle_rad);
  return plane.lift_direction_ned * (lift_coefficient * plane.dynamic_pressure * area_m2) +
         plane.drag_direction_ned * (drag_coefficient * plane.dynamic_pressure * area_m2);
}

SurfaceLoad SurfaceFlow::At(double angle_rad) const {
  if (!Finite(angle_rad)) throw std::invalid_argument("Surface deflection must be finite.");
  if (plane.dynamic_pressure == 0.) return {};
  const Vector3 force_ned = ForceNed(angle_rad);
  const double moment_coefficient = section.moment + control_moment_per_rad * angle_rad;
  const Vector3 moment_ned =
      plane.plane_normal_ned * (moment_coefficient * plane.dynamic_pressure * area_m2);
  return {force_ned, center_of_pressure_body.Cross(ned_to_body.Of(force_ned)),
          ned_to_body.Of(moment_ned)};
}

Wrench CalculateLiftDragWrench(const std::vector<LiftingSurface>& surfaces,
                               const Quaternion& orientation_body_to_ned,
                               const Vector3& body_velocity_ned_mps,
                               const AerodynamicEnvironment& environment) {
  return CalculateLiftDragWrench(std::vector<CheckedSurface>(surfaces.begin(), surfaces.end()),
                                 orientation_body_to_ned, body_velocity_ned_mps, environment);
}

Wrench CalculateLiftDragWrench(const std::vector<CheckedSurface>& surfaces,
                               const Quaternion& orientation_body_to_ned,
                               const Vector3& body_velocity_ned_mps,
                               const AerodynamicEnvironment& environment) {
  SurfaceAir air(orientation_body_to_ned, body_velocity_ned_mps, environment);
  Wrench result{};
  if (!air.Moving()) return result;
  for (const auto& checked : surfaces) air.Of(checked).At(checked.surface.control_angle_rad).AddTo(result);
  if (!result.force_ned_n.IsFinite() || !result.torque_body_nm.IsFinite()) {
    throw std::runtime_error("Aerodynamic model produced a non-finite wrench.");
  }
  return result;
}

}  // namespace aerodt::engine::simulation::aerodynamics
