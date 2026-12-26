#pragma once

#include <cmath>
#include <optional>
#include <vector>

#include "aerodt/engine/contracts/wrench.hpp"
#include "aerodt/foundation/math/quaternion.hpp"

namespace aerodt::engine::simulation::aerodynamics {

// Slower air leaves no load.
inline constexpr double kMinimumAerodynamicSpeedMps = 0.1;

// Numbers of this size give finite loads. The shortcuts of the controllers are for them only: larger ones are left to the
// general code, which checks everything in its order and names the first fault.
[[nodiscard]] inline bool Moderate(double value) noexcept { return std::abs(value) < 1e15; }
[[nodiscard]] inline bool Moderate(const foundation::math::Vector3& v) noexcept { return Moderate(v.x) && Moderate(v.y) && Moderate(v.z); }
[[nodiscard]] inline bool Moderate(const foundation::math::Quaternion& q) noexcept { return Moderate(q.w) && Moderate(q.x) && Moderate(q.y) && Moderate(q.z); }
// An attitude that turns every ordinary surface: moderate, and not of nearly no length.
[[nodiscard]] inline bool IsAttitude(const foundation::math::Quaternion& q) noexcept {
  return Moderate(q) && q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z > 1e-6;
}

struct AerodynamicEnvironment {
  double air_density_kgpm3{1.225};
  foundation::math::Vector3 wind_velocity_ned_mps{};
  double rain_mm_h{};
  double snow_water_mm_h{};

  [[nodiscard]] bool IsWet() const noexcept { return rain_mm_h > 0. || snow_water_mm_h > 0.; }
  [[nodiscard]] bool IsValid() const noexcept;
  [[nodiscard]] bool IsOrdinary() const noexcept { return IsValid() && Moderate(air_density_kgpm3) && Moderate(wind_velocity_ned_mps); }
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

// Whether nothing about a surface can be refused and all of its numbers are moderate: then it has a finite load
// at every moderate deflection in all moderate air.
[[nodiscard]] bool IsOrdinary(const LiftingSurface& surface) noexcept;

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

// The flow in the plane of a surface. A dynamic pressure of zero stands for no loads: too slow, or from behind.
struct PlaneFlow {
  foundation::math::Vector3 lift_direction_ned{}, drag_direction_ned{}, plane_normal_ned{};
  double dynamic_pressure{};
  double angle_rad{};
};

// The angle of attack of a surface at the angle of its flow, within a quarter turn to both sides.
[[nodiscard]] double AngleOfAttack(const LiftDragParameters& parameters, double flow_angle_rad) noexcept;

// Coefficients of a surface at an angle of attack, its control in the middle.
struct SectionCoefficients {
  double lift{}, drag{}, moment{};
};
[[nodiscard]] SectionCoefficients CoefficientsAt(const LiftDragParameters& parameters, double angle_of_attack_rad) noexcept;

// Whether two surfaces have orientation and directions in common, and with them the whole plane flow.
[[nodiscard]] bool InOnePlane(const LiftingSurface& a, const LiftingSurface& b) noexcept;

// Any finite, non-zero directions. Throws where forward and upward align.
[[nodiscard]] PlaneFlow MeetPlane(
    const LiftingSurface& surface,
    const foundation::math::Quaternion& orientation_body_to_ned,
    const foundation::math::Vector3& relative_velocity_ned_mps,
    double air_density_kgpm3);

// One surface at one attitude and relative velocity. The mixer evaluates the
// neutral, unit and allocated angles before discarding this local calculation.
struct SurfaceFlow {
  PlaneFlow plane{};
  foundation::math::Vector3 center_of_pressure_body{};
  foundation::math::UnitRotation ned_to_body{};
  double area_m2{};
  SectionCoefficients section{};
  double control_lift_per_rad{}, control_drag_per_rad{}, control_moment_per_rad{};

  [[nodiscard]] foundation::math::Vector3 ForceNed(double angle_rad) const;
  [[nodiscard]] SurfaceLoad At(double angle_rad) const;
};

// A surface checked once, for many attitudes, with its center of pressure in body axes.
struct CheckedSurface {
  explicit CheckedSurface(const LiftingSurface& surface);
  LiftingSurface surface;
  const char* refusal{};  // what is wrong with it, if anything is; said in moving air only
  // None if its orientation has no length, which is said only once the air has met the plane of the surface.
  std::optional<foundation::math::Vector3> center_of_pressure_body;
};

// The air at one attitude and velocity. Surfaces that follow each other in one plane share its flow.
class SurfaceAir {
 public:
  SurfaceAir(const foundation::math::Quaternion& orientation_body_to_ned,
             const foundation::math::Vector3& body_velocity_ned_mps,
             const AerodynamicEnvironment& environment);
  // False: too slow for any load.
  [[nodiscard]] bool Moving() const noexcept { return moving_; }
  // The surface has to stay in place until the next one is asked for.
  [[nodiscard]] SurfaceFlow Of(const CheckedSurface& checked);

 private:
  foundation::math::Quaternion orientation_body_to_ned_;
  foundation::math::Vector3 relative_velocity_ned_;
  double air_density_kgpm3_;
  bool moving_;
  std::optional<foundation::math::UnitRotation> ned_to_body_;  // once a surface feels a load
  const LiftingSurface* last_{};
  PlaneFlow plane_{};
};

[[nodiscard]] SurfaceFlow PrepareSurfaceFlow(
    const LiftingSurface& surface,
    const foundation::math::Quaternion& orientation_body_to_ned,
    const foundation::math::Vector3& body_velocity_ned_mps,
    const AerodynamicEnvironment& environment);

// Reproduces ProjectAirSim FastPhysics' six-face body-drag calculation. The faces are
// checked and their normals brought to unit length once, for many attitudes.
class DragBody {
 public:
  DragBody() = default;
  explicit DragBody(const std::vector<DragFace>& faces);
  [[nodiscard]] bool IsValid() const noexcept { return !refusal_; }
  // Throws what is wrong with the faces, if anything is.
  [[nodiscard]] contracts::Wrench Load(
      const foundation::math::Vector3& relative_velocity_ned_mps,
      const foundation::math::UnitRotation& body_to_ned,
      const AerodynamicEnvironment& environment) const;

  // The same in body axes. `down_body` counts in rain and snow only.
  struct BodyLoad {
    foundation::math::Vector3 force_n{}, torque_nm{};
  };
  [[nodiscard]] BodyLoad InBodyAxes(
      const foundation::math::Vector3& relative_velocity_mps,
      const foundation::math::Vector3& down_body,
      const AerodynamicEnvironment& environment) const;

 private:
  struct Face {
    foundation::math::Vector3 position_body_m, normal;
    double area_m2, drag_area_m2;
  };
  std::vector<Face> faces_;
  const char* refusal_{};
};

[[nodiscard]] contracts::Wrench CalculateDragFaceWrench(
    const foundation::math::Vector3& average_linear_velocity_ned_mps,
    const DragBody& drag_body,
    const foundation::math::Quaternion& orientation_body_to_ned,
    const AerodynamicEnvironment& environment);
[[nodiscard]] contracts::Wrench CalculateDragFaceWrench(
    const foundation::math::Vector3& average_linear_velocity_ned_mps,
    const std::vector<DragFace>& drag_faces,
    const foundation::math::Quaternion& orientation_body_to_ned,
    const AerodynamicEnvironment& environment);

// Reproduces ProjectAirSim FastPhysics' piecewise-linear wing lift/drag model.
[[nodiscard]] contracts::Wrench CalculateLiftDragWrench(
    const std::vector<CheckedSurface>& surfaces,
    const foundation::math::Quaternion& orientation_body_to_ned,
    const foundation::math::Vector3& body_velocity_ned_mps,
    const AerodynamicEnvironment& environment);
[[nodiscard]] contracts::Wrench CalculateLiftDragWrench(
    const std::vector<LiftingSurface>& surfaces,
    const foundation::math::Quaternion& orientation_body_to_ned,
    const foundation::math::Vector3& body_velocity_ned_mps,
    const AerodynamicEnvironment& environment);

}  // namespace aerodt::engine::simulation::aerodynamics
