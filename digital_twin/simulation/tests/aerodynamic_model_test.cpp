#include <cmath>
#include <iostream>
#include <stdexcept>
#include <vector>

#include "aerodt/digital_twin/simulation/aerodynamics/aerodynamic_model.hpp"

namespace {

using aerodt::digital_twin::simulation::aerodynamics::AerodynamicEnvironment;
using aerodt::digital_twin::simulation::aerodynamics::CalculateDragFaceWrench;
using aerodt::digital_twin::simulation::aerodynamics::CalculateLiftDragWrench;
using aerodt::digital_twin::simulation::aerodynamics::DragFace;
using aerodt::digital_twin::simulation::aerodynamics::LiftingSurface;
using aerodt::foundation::math::Quaternion;
using aerodt::foundation::math::Vector3;

void Near(double actual, double expected, double tolerance, const char* label) {
  if (std::abs(actual - expected) > tolerance) {
    std::cerr << label << ": expected " << expected << ", got " << actual << '\n';
    throw std::runtime_error("Aerodynamic parity assertion failed.");
  }
}

std::vector<DragFace> ProjectAirSimDragFixture() {
  return {
      {.outward_normal_body = {0.0, 0.0, 1.0}, .area_m2 = 2.0, .drag_factor = 0.5},
      {.outward_normal_body = {0.0, 0.0, -1.0}, .area_m2 = 3.0, .drag_factor = 0.5},
  };
}

void TestDragMatchesProjectAirSimBaseline() {
  const auto faces = ProjectAirSimDragFixture();
  const AerodynamicEnvironment environment{.air_density_kgpm3 = 1.0};

  auto wrench = CalculateDragFaceWrench({0.0, 0.0, 2.0}, faces, {}, environment);
  Near(wrench.force_ned_n.z, -4.0, 1e-12, "positive-z drag");
  Near(wrench.torque_body_nm.Norm(), 0.0, 1e-12, "drag torque");

  wrench = CalculateDragFaceWrench({0.0, 0.0, -2.0}, faces, {}, environment);
  Near(wrench.force_ned_n.z, 6.0, 1e-12, "negative-z drag");

  wrench = CalculateDragFaceWrench({1.0, 1.0, 0.0}, faces, {}, environment);
  Near(wrench.force_ned_n.Norm(), 0.0, 1e-12, "perpendicular drag");

  constexpr double kHalfPi = 1.57079632679489661923;
  const Quaternion pitch_90 = Quaternion::FromAxisAngle({0.0, 1.0, 0.0}, kHalfPi);
  wrench = CalculateDragFaceWrench({0.0, 0.0, 1.0}, faces, pitch_90, environment);
  Near(wrench.force_ned_n.Norm(), 0.0, 1e-12, "rotated face drag");
}

void TestWindUsesRelativeAirspeed() {
  const auto faces = ProjectAirSimDragFixture();
  const AerodynamicEnvironment environment{
      .air_density_kgpm3 = 1.0,
      .wind_velocity_ned_mps = {0.0, 0.0, 3.0},
  };
  const auto wrench = CalculateDragFaceWrench({0.0, 0.0, 1.0}, faces, {}, environment);
  Near(wrench.force_ned_n.z, 6.0, 1e-12, "headwind drag");
}

LiftingSurface AirTaxiLeftWing() {
  LiftingSurface wing;
  wing.origin_body_m = {0.0, -1.0, 0.0};
  wing.parameters.alpha_zero_rad = 0.06;
  wing.parameters.alpha_stall_rad = 0.64;
  wing.parameters.lift_slope_per_rad = 0.5;
  wing.parameters.lift_stall_slope_per_rad = -0.8;
  wing.parameters.drag_slope_per_rad = 0.6;
  wing.parameters.drag_stall_slope_per_rad = -0.9;
  wing.parameters.area_m2 = 5.0;
  wing.parameters.control_lift_per_rad = -0.5;
  wing.parameters.control_moment_per_rad = -0.1;
  return wing;
}

void TestAirTaxiWingAtZeroGeometricAngle() {
  const LiftingSurface wing = AirTaxiLeftWing();
  const AerodynamicEnvironment environment{.air_density_kgpm3 = 1.0};
  const auto wrench = CalculateLiftDragWrench({wing}, {}, {10.0, 0.0, 0.0}, environment);

  // q = 50 Pa, alpha = 0.06 rad, Cl = 0.03, Cd = 0.036, area = 5 m^2.
  Near(wrench.force_ned_n.x, -9.0, 1e-10, "wing drag x");
  Near(wrench.force_ned_n.z, -7.5, 1e-10, "wing lift z");
  Near(wrench.torque_body_nm.x, 7.5, 1e-10, "wing roll moment");
}

void TestControlSurfaceChangesLiftAndPitchMoment() {
  LiftingSurface wing = AirTaxiLeftWing();
  wing.control_angle_rad = 0.1;
  const AerodynamicEnvironment environment{.air_density_kgpm3 = 1.0};
  const auto wrench = CalculateLiftDragWrench({wing}, {}, {10.0, 0.0, 0.0}, environment);

  // Cl becomes -0.02 and Cm becomes -0.01 at the package's configured gains.
  Near(wrench.force_ned_n.z, 5.0, 1e-10, "controlled wing lift z");
  Near(wrench.torque_body_nm.y, -2.5, 1e-10, "controlled wing pitch moment");
}

void TestInvalidSurfaceIsRejected() {
  LiftingSurface invalid = AirTaxiLeftWing();
  invalid.parameters.area_m2 = -1.0;
  bool rejected = false;
  try {
    static_cast<void>(CalculateLiftDragWrench({invalid}, {}, {10.0, 0.0, 0.0}, {}));
  } catch (const std::invalid_argument&) {
    rejected = true;
  }
  if (!rejected) throw std::runtime_error("Negative lifting-surface area was accepted.");
}

void TestSurfaceFlowForAllocation() {
  const AerodynamicEnvironment air{.air_density_kgpm3 = 1.13, .wind_velocity_ned_mps = {-4., 2., -.5}};
  const Quaternion attitude = Quaternion::FromRollPitchYaw(.32, -.03, .7);
  auto wing = AirTaxiLeftWing();
  wing.parameters.control_drag_per_rad = -.13;
  auto tail = wing;
  tail.origin_body_m = {-3.2, .12, -.2};
  tail.orientation_surface_to_body = Quaternion::FromRollPitchYaw(1.57, .03, 0.);
  for (auto v : {air.wind_velocity_ned_mps, Vector3{-21., -6., 0.}, Vector3{53., 4., 15.}, Vector3{48., 36., -2.}}) {
    const auto wing_flow = PrepareSurfaceFlow(wing, attitude, v, air);
    const auto tail_flow = PrepareSurfaceFlow(tail, attitude, v, air);
    for (double deflection : {-.4, 0., .31}) {
      wing.control_angle_rad = deflection;
      tail.control_angle_rad = -.6 * deflection;
      const auto full = CalculateLiftDragWrench({wing, tail}, attitude, v, air);
      aerodt::digital_twin::contracts::Wrench predicted{};
      wing_flow.At(wing.control_angle_rad).AddTo(predicted);
      tail_flow.At(tail.control_angle_rad).AddTo(predicted);
      Near((predicted.force_ned_n - full.force_ned_n).Norm(), 0, 0, "prepared surface force");
      Near((predicted.torque_body_nm - full.torque_body_nm).Norm(), 0, 0, "prepared torque order");
    }
  }
}

void TestStationWeatherAndAltitude() {
  using aerodt::digital_twin::simulation::aerodynamics::FlightWeather;
  FlightWeather station;
  Near(station.AtHeight(0).air_density_kgpm3, 1.225, 1e-12, "standard station");
  Near(station.AtHeight(1000).air_density_kgpm3, 1.112, .001, "1000 m troposphere");
  station.temperature_c = 35;
  station.pressure_hpa = 980;
  station.wind_north_mps = 4;
  Near(station.AtHeight(0).air_density_kgpm3, 1.225 * (980 / 1013.25) * (288.15 / 308.15),
       1e-12, "warm low-pressure launch");
  Near(station.AtHeight(800).wind_velocity_ned_mps.x, 4, 1e-12, "north wind component");
  station.rain_mm_h = -1;
  try { (void)station.AtHeight(0); } catch (const std::invalid_argument&) { return; }
  throw std::runtime_error("Negative precipitation accepted.");
}

void TestMomentumOnExposedFaces() {
  using aerodt::digital_twin::simulation::aerodynamics::FlightWeather;
  // 36 mm/h = .01 kg/(m2 s), 3 m2, downward speed 6.5 m/s.
  auto faces = ProjectAirSimDragFixture();
  faces[1].position_body_m = {2,0,0};
  const auto rain = FlightWeather{.rain_mm_h = 36}.AtHeight(0);
  auto wet = CalculateDragFaceWrench({}, faces, {}, rain);
  Near(wet.force_ned_n.z, .195, 1e-12, "rainfall at rest");
  Near(wet.torque_body_nm.y, -.39, 1e-12, "offset roof impact");
  const auto snow = FlightWeather{.snow_water_mm_h = 3.6}.AtHeight(0);
  Near(CalculateDragFaceWrench({}, faces, {}, snow).force_ned_n.z,
       .0036, 1e-12, "snow water equivalent");
  auto dry = AerodynamicEnvironment{};
  const Vector3 falling{0,0,6.5};
  wet = CalculateDragFaceWrench(falling, faces, {}, rain);
  Near(wet.force_ned_n.z, CalculateDragFaceWrench(falling, faces, {}, dry).force_ned_n.z,
       1e-12, "no impact at matched fall speed");
  const Quaternion pitch = Quaternion::FromAxisAngle({0,1,0}, std::acos(-1.) / 2);
  Near(CalculateDragFaceWrench({}, faces, pitch, rain).force_ned_n.Norm(),
       0., 1e-12, "vertical roof with no horizontal motion");
  faces = {{.outward_normal_body={1,0,0}, .area_m2=2}};
  const auto windy = FlightWeather{.wind_north_mps=7, .rain_mm_h=36}.AtHeight(0);
  Near(CalculateDragFaceWrench({20,0,0}, faces, {}, windy).force_ned_n.x,
       -2 * 13 * 13 * .01 / 6.5, 1e-12, "relative forward impact");
}

}  // namespace

int main() {
  TestStationWeatherAndAltitude();
  TestMomentumOnExposedFaces();
  TestDragMatchesProjectAirSimBaseline();
  TestWindUsesRelativeAirspeed();
  TestAirTaxiWingAtZeroGeometricAngle();
  TestControlSurfaceChangesLiftAndPitchMoment();
  TestInvalidSurfaceIsRejected();
  TestSurfaceFlowForAllocation();
  std::cout << "AERODT_AERODYNAMICS_PARITY=PASS\n";
  return 0;
}
