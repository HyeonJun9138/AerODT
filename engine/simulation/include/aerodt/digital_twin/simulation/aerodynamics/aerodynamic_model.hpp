#pragma once

#include <vector>

#include "aerodt/digital_twin/contracts/wrench.hpp"
#include "aerodt/foundation/math/quaternion.hpp"

namespace aerodt::digital_twin::simulation::aerodynamics {

struct AerodynamicEnvironment {
  double air_density_kgpm3{1.225};
  foundation::math::Vector3 wind_velocity_ned_mps{};
  double rain_mm_h{};
  double snow_water_mm_h{};

  void Validate() const;
};

// Station values at the departure height. Absent weather retains the package
// environment. Positive wind components point towards north/east in NED.
struct FlightWeather {
  double temperature_c{15.0};
  double pressure_hpa{1013.25};
  double wind_north_mps{};
  double wind_east_mps{};
  double rain_mm_h{};
  double snow_water_mm_h{};

  [[nodiscard]] AerodynamicEnvironment AtHeight(double above_departure_m) const;
};

// One outward-facing side of the vehicle's equivalent drag body.
struct DragFace {
  foundation::math::Vector3 position_body_m{};
  foundation::math::Vector3 outward_normal_body{};
  double area_m2{};
  // ProjectAirSim convention: drag_factor = 0.5 * drag coefficient.
  double drag_factor{};
};

struct LiftDragParameters {
  double alpha_zero_rad{};
  double alpha_stall_rad{};
  double lift_slope_per_rad{};
  double lift_stall_slope_per_rad{};
  double drag_slope_per_rad{};
  double drag_stall_slope_per_rad{};
  double moment_slope_per_rad{};
  double moment_stall_slope_per_rad{};
  double area_m2{};
  double control_lift_per_rad{};
  double control_drag_per_rad{};
  double control_moment_per_rad{};
  foundation::math::Vector3 center_of_pressure_surface_m{};
  foundation::math::Vector3 forward_surface{1.0, 0.0, 0.0};
  foundation::math::Vector3 upward_surface{0.0, 0.0, -1.0};
};

struct LiftingSurface {
  foundation::math::Vector3 origin_body_m{};
  foundation::math::Quaternion orientation_surface_to_body{};
  LiftDragParameters parameters{};
  double control_angle_rad{};
};

// Keep the moment of the force separate from the intrinsic moment. Adding
// them in the same order as the flight model preserves the trim residual.
struct SurfaceLoad {
  foundation::math::Vector3 force_ned_n{};
  foundation::math::Vector3 arm_moment_body_nm{};
  foundation::math::Vector3 moment_body_nm{};

  void AddTo(contracts::Wrench& total) const {
    total.force_ned_n = total.force_ned_n + force_ned_n;
    total.torque_body_nm = total.torque_body_nm + arm_moment_body_nm + moment_body_nm;
  }
};

// One surface at one attitude and relative velocity. The mixer evaluates the
// neutral, unit and allocated angles before discarding this local calculation.
struct SurfaceFlow {
  foundation::math::Vector3 lift_direction_ned{}, drag_direction_ned{}, plane_normal_ned{};
  foundation::math::Vector3 center_of_pressure_body{};
  foundation::math::Quaternion ned_to_body{};
  double dynamic_pressure{}, area_m2{};
  double lift{}, drag{}, moment{};
  double control_lift_per_rad{}, control_drag_per_rad{}, control_moment_per_rad{};

  [[nodiscard]] SurfaceLoad At(double angle_rad) const;
};

[[nodiscard]] SurfaceFlow PrepareSurfaceFlow(
    const LiftingSurface& surface,
    const foundation::math::Quaternion& orientation_body_to_ned,
    const foundation::math::Vector3& body_velocity_ned_mps,
    const AerodynamicEnvironment& environment);

// Reproduces ProjectAirSim FastPhysics' six-face body-drag calculation.
[[nodiscard]] contracts::Wrench CalculateDragFaceWrench(
    const foundation::math::Vector3& average_linear_velocity_ned_mps,
    const std::vector<DragFace>& drag_faces,
    const foundation::math::Quaternion& orientation_body_to_ned,
    const AerodynamicEnvironment& environment);

// Reproduces ProjectAirSim FastPhysics' piecewise-linear wing lift/drag model.
[[nodiscard]] contracts::Wrench CalculateLiftDragWrench(
    const std::vector<LiftingSurface>& surfaces,
    const foundation::math::Quaternion& orientation_body_to_ned,
    const foundation::math::Vector3& body_velocity_ned_mps,
    const AerodynamicEnvironment& environment);

}  // namespace aerodt::digital_twin::simulation::aerodynamics
