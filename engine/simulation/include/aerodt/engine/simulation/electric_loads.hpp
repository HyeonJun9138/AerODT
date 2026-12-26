#pragma once

// What the air does to a drawn electric aircraft, and what its drives take: a low order force model for comparisons before a
// flight. Not a rotor wake CFD solver.
//
// SI units, radians unless a name says degrees. Body axes: forward, right, down.

#include <vector>

#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/electric_lab/design.hpp"

namespace aerodt::engine::simulation {

struct WingPolar {
  double lift{};  // coefficients
  double drag{};
};
// The wing at one angle of attack, stalled ones included.
[[nodiscard]] WingPolar PolarOf(const models::electric_lab::DesignCoefficients& wing, double alpha_rad);

struct AirLoads {
  foundation::math::Vector3 force_n{};
  foundation::math::Vector3 moment_nm{};
  double lift_n{};  // of the wing, as the next one: zero without a wing and while it flies backwards
  double drag_n{};
  double alpha_rad{};
};
// `relative_mps` is the velocity of the body through the air, `brake` the share from 0 to 1 the air brake is out.
[[nodiscard]] AirLoads AirLoadsOf(const models::electric_lab::ElectricDesign& design,
                                  const models::electric_lab::DesignReport& report,
                                  const foundation::math::Vector3& relative_mps, const foundation::math::Vector3& rates_radps,
                                  double brake);

// One drive at work. `axial_mps` is the speed of the air through its disk without the drive, never below zero.
struct DrivePower {
  double electric_w{};
  double induced_mps{};
};
[[nodiscard]] DrivePower PowerOf(const models::electric_lab::PowerLimits& drive, double rho_kgpm3, double thrust_n,
                                 double axial_mps);
// The most thrust its motor gives at that speed.
[[nodiscard]] double AvailableThrust(const models::electric_lab::PowerLimits& drive, double axial_mps, double rho_kgpm3);

// Steady level air on the whole aircraft, for the diagrams of the analysis screen.
struct LoadSweep {
  struct Section {
    double lift_coefficient{};
    double drag_coefficient{};
    double lift_n{};
    double drag_n{};
  };
  struct PolarRow {
    int alpha_deg{};
    Section section{};
  };
  struct SpanStation {
    double y_m{};
    double lift_npm{};  // newton per metre of span
  };

  double speed_mps{};
  double dynamic_pressure_pa{};
  double alpha_deg{};
  Section section{};                     // at that angle
  std::vector<PolarRow> polar{};         // from -12 to 22 degrees
  std::vector<SpanStation> span_load{};  // none without a wing
  double induced_mps{};                  // of the rotors in hover

  [[nodiscard]] foundation::records::Json ToRecord() const;
};
[[nodiscard]] LoadSweep SweepOf(const models::electric_lab::ElectricDesign& design,
                                const models::electric_lab::DesignReport& report, double speed_mps, double alpha_deg);

}  // namespace aerodt::engine::simulation
