#pragma once

// The model a design flies with, laid open for its designer: what the formulas say of wing and tail, beside it what a vortex
// lattice (AVL) has found for this shape, and what the surfaces and drives give. Nobody flies with what stands here; the
// flight reads the report of the design.
//
// SI units. Coefficients in body axes (forward, right, down), per radian, about the centre of gravity, rates as pb/2V, qc/2V
// and rb/2V. In the signs textbooks use: damping and a stable aircraft have a negative Cma, Clb, Clp, Cmq and Cnr.

#include <optional>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/electric_lab/design.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

struct ModelTerm {
  std::string_view name;  // "CLa"
  double formula{};
  std::optional<double> lattice{};
};

// The aircraft over its angles of attack with the elevator neutral.
struct ModelCurves {
  std::vector<int> alpha_deg{};
  std::vector<double> lift{};
  std::vector<double> drag{};
  std::vector<double> pitch{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Level flight at the speeds of AerodynamicModel::speed_mps.
struct LevelCurves {
  std::vector<double> drag_n{};
  std::vector<double> power_kw{};  // electric

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct AerodynamicModel {
  // None of the next four without a wing.
  std::vector<ModelTerm> terms{};
  std::vector<ModelTerm> surfaces{};  // "roll", "pitch", "yaw": the largest moment in Nm at the cruise speed of the design
  std::optional<ModelCurves> formula{};
  std::optional<ModelCurves> lattice{};
  // What follows from the terms: "stall_mps", "cruise_cl", "trim_alpha_deg", "glide" at the cruise speed and "best_glide",
  // "cruise_kw", "range_km", and the seconds in which a turning rate falls to 1/e by the damping of its own axis at the
  // cruise speed, "roll_s", "pitch_s", "yaw_s". Without a wing only "cruise_kw" and "range_km".
  std::vector<ModelTerm> figures{};
  std::vector<double> speed_mps{};  // from the stall (without a wing from hover) to a quarter above the cruise speed
  LevelCurves level_formula{};
  std::optional<LevelCurves> level_lattice{};
  double drive_thrust_n{};  // the most one lifting drive gives, standing in still air
  std::optional<double> trim_elevator_deg{};  // that holds the cruise in this air, down positive; the formulas know no elevator

  [[nodiscard]] foundation::records::Json ToRecord() const;
};
// AVL's side is there when the design brings its lattice solution.
[[nodiscard]] AerodynamicModel AerodynamicModelOf(const models::electric_lab::ElectricDesign& design, double rho_kgpm3);

}  // namespace aerodt::solutions::aam::aircraft_analysis
