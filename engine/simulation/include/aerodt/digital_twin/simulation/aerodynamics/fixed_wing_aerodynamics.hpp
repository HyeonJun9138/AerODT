#pragma once

#include "aerodt/digital_twin/contracts/vehicle_state.hpp"
#include "aerodt/digital_twin/simulation/aerodynamics/aerodynamic_model.hpp"

namespace aerodt::digital_twin::simulation::aerodynamics {

struct FixedWingParameters {
  double area_m2, span_m, incidence_rad, stall_rad, lift_slope_per_rad, zero_lift_drag;
  double span_efficiency, trim_alpha_rad;
  // Body FRD. Derivatives with respect to beta, alpha and beta respectively.
  foundation::math::Vector3 stability_per_rad;
  // Derivatives with respect to nondimensional roll, pitch and yaw rates.
  foundation::math::Vector3 rate_damping;
  foundation::math::Vector3 surface_moment_per_rad;
};

struct FixedWingAirflow {
  foundation::math::Vector3 velocity_body_mps;
  double speed_mps, dynamic_pressure_pa, alpha_rad, beta_rad;
};

class FixedWingAerodynamics final {
 public:
  explicit FixedWingAerodynamics(FixedWingParameters parameters);

  [[nodiscard]] FixedWingAirflow Measure(
      const contracts::VehicleState& state, const AerodynamicEnvironment& environment) const;
  [[nodiscard]] double MaximumLiftCoefficient() const noexcept;
  [[nodiscard]] double DragCoefficient(double alpha_rad) const;
  [[nodiscard]] double WeathercockCoefficient(double lateral_airflow_fraction) const;
  [[nodiscard]] contracts::Wrench CalculateWrench(
      const FixedWingAirflow& air, const contracts::VehicleState& state,
      const foundation::math::Vector3& deflection_rad) const;

 private:
  [[nodiscard]] double AttachedLiftCoefficient(double alpha_rad) const;

  FixedWingParameters parameters_;
  double mean_chord_m_;
  double induced_drag_factor_;
};

}  // namespace aerodt::digital_twin::simulation::aerodynamics
