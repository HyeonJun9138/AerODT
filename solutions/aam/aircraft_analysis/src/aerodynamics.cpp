#include "aerodt/solutions/aam/aircraft_analysis/aerodynamics.hpp"

#include <array>
#include <cmath>
#include <cstddef>
#include <utility>

#include "aerodt/engine/simulation/electric_loads.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using foundation::records::Json;
using foundation::records::ListOf;
using foundation::records::OrNull;
using models::electric_lab::DesignCoefficients;
using models::electric_lab::DesignDerivatives;
using models::electric_lab::DesignReport;
using models::electric_lab::ElectricDesign;

namespace {

constexpr int kFirstAngleDeg = -12, kLastAngleDeg = 22;
constexpr int kSpeedSteps = 40;
constexpr double kFastest = 1.25;  // of the cruise speed

using NamedNumber = std::pair<std::string_view, double>;

struct Aerodynamics {
  DesignCoefficients wing{};
  DesignDerivatives by{};
};

// A difference with zero has no negative zero, which a screen would write with its sign.
std::array<NamedNumber, 16> TermsOf(const Aerodynamics& air) {
  const auto& [wing, by] = air;
  return {{{"CLa", wing.lift_slope},
           {"CL0", wing.lift_at_zero_alpha},
           {"CLmax", wing.max_lift},
           {"CD0", wing.zero_lift_drag},
           {"k", wing.induced_drag},
           {"margin", wing.static_margin},
           {"Cma", 0. - wing.static_margin * wing.lift_slope},
           {"CYb", 0. - by.side_force},
           {"Clb", 0. - by.dihedral_effect},
           {"Cnb", by.yaw_scale * by.yaw_stiffness},
           {"Clp", 0. - by.roll_damping},
           {"Cmq", 0. - by.pitch_damping},
           {"Cnr", 0. - by.yaw_scale * by.yaw_damping},
           {"Clr", by.roll_by_yaw},
           {"Cnp", by.yaw_by_roll},
           {"Cm0", by.pitch_at_zero_lift - wing.static_margin * wing.lift_at_zero_alpha}}};
}

// As the controller of a design counts with them (engine/simulation/control/simple_flight/src/electric_design.cpp).
std::array<NamedNumber, 3> SurfacesOf(const ElectricDesign& design, const DesignDerivatives& by, double rho_kgpm3) {
  const double force_n = .5 * rho_kgpm3 * design.cruise_mps * design.cruise_mps * design.area_m2;
  return {{{"roll", force_n * by.roll_control * design.span_m},
           {"pitch", force_n * by.pitch_control_m},
           {"yaw", force_n * by.yaw_control * design.span_m}}};
}

std::vector<NamedNumber> FiguresOf(const ElectricDesign& design, const DesignReport& report) {
  std::vector<NamedNumber> figures;
  if (report.wingborne) {
    const auto& [stall, lift, glide, alpha] = *report.wingborne;
    const auto& air = report.coefficients;
    const auto& by = report.derivatives;
    const auto& inertia = report.geometry.inertia_kgm2;
    // One radian per second is span / (2 V) in the units of the damping terms.
    const double rate_nms = .25 * report.rho_kgpm3 * design.cruise_mps * design.area_m2;
    const double across = rate_nms * design.span_m * design.span_m;
    const double along = rate_nms * report.geometry.chord_m * report.geometry.chord_m;
    figures = {{"stall_mps", stall},
               {"cruise_cl", lift},
               {"trim_alpha_deg", alpha},
               {"glide", glide},
               {"best_glide", .5 / std::sqrt(air.zero_lift_drag * air.induced_drag)},
               {"roll_s", inertia.x / (across * by.roll_damping)},
               {"pitch_s", inertia.y / (along * by.pitch_damping)},
               {"yaw_s", inertia.z / (across * by.yaw_scale * by.yaw_damping)}};
  }
  figures.emplace_back("cruise_kw", report.cruise_kw);
  figures.emplace_back("range_km", report.range_km);
  return figures;
}

template <typename Numbers>
std::vector<ModelTerm> SideBySide(const Numbers& formula, const std::optional<Numbers>& lattice) {
  std::vector<ModelTerm> terms;
  for (std::size_t i = 0; i < formula.size(); ++i) {
    terms.push_back({.name = formula[i].first, .formula = formula[i].second});
    if (lattice) terms.back().lattice = (*lattice)[i].second;
  }
  return terms;
}

ModelCurves CurvesOf(const Aerodynamics& air) {
  ModelCurves curves;
  for (int degrees = kFirstAngleDeg; degrees <= kLastAngleDeg; ++degrees) {
    const auto [lift, drag] = engine::simulation::PolarOf(air.wing, degrees * foundation::numeric::kPi / 180);
    curves.alpha_deg.push_back(degrees);
    curves.lift.push_back(lift);
    curves.drag.push_back(drag);
    curves.pitch.push_back(air.by.pitch_at_zero_lift - air.wing.static_margin * lift);
  }
  return curves;
}

std::vector<double> SpeedsOf(const ElectricDesign& design, const DesignReport& report) {
  const double slowest = report.wingborne ? report.wingborne->stall_mps : 0.;
  std::vector<double> speed_mps;
  for (int step = 0; step <= kSpeedSteps; ++step) {
    speed_mps.push_back(slowest + (kFastest * design.cruise_mps - slowest) * step / kSpeedSteps);
  }
  return speed_mps;
}

LevelCurves LevelOf(const ElectricDesign& design, const DesignReport& report, const std::vector<double>& speeds_mps) {
  LevelCurves curves;
  for (const double speed_mps : speeds_mps) {
    const auto flight = models::electric_lab::LevelFlightOf(design, report, speed_mps);
    curves.drag_n.push_back(flight.drag_n);
    curves.power_kw.push_back(flight.power_kw);
  }
  return curves;
}

Json RecordOf(const std::vector<ModelTerm>& terms) {
  Json::List rows;
  for (const ModelTerm& term : terms) {
    rows.push_back(Json::Object({{"key", term.name}, {"formula", term.formula}, {"avl", OrNull(term.lattice)}}));
  }
  return rows;
}

template <typename Curves>
Json RecordOf(const std::optional<Curves>& curves) {
  return curves ? curves->ToRecord() : Json();
}

}  // namespace

AerodynamicModel AerodynamicModelOf(const ElectricDesign& design, double rho_kgpm3) {
  ElectricDesign plain = design;
  plain.lattice.reset();
  const DesignReport by_formula = models::electric_lab::ReportOf(plain, rho_kgpm3);
  std::optional<DesignReport> by_lattice;
  if (design.lattice) by_lattice = models::electric_lab::ReportOf(design, rho_kgpm3);

  AerodynamicModel model{
      .figures = SideBySide(FiguresOf(plain, by_formula),
                            by_lattice ? std::optional(FiguresOf(design, *by_lattice)) : std::nullopt),
      .speed_mps = SpeedsOf(plain, by_formula),
      .drive_thrust_n = models::electric_lab::PowerLimitsOf(design, rho_kgpm3).thrust_n};
  model.level_formula = LevelOf(plain, by_formula, model.speed_mps);
  if (by_lattice) model.level_lattice = LevelOf(design, *by_lattice, model.speed_mps);
  if (by_lattice && by_lattice->wingborne) {
    const double at_neutral = by_lattice->derivatives.pitch_at_zero_lift -
                              by_lattice->coefficients.static_margin * by_lattice->wingborne->lift_coefficient;
    model.trim_elevator_deg = -at_neutral / design.lattice->pitch_by_elevator;
  }
  if (!by_formula.geometry.wing) return model;

  const Aerodynamics formula{by_formula.coefficients, by_formula.derivatives};
  std::optional<Aerodynamics> lattice;
  if (by_lattice) lattice = Aerodynamics{by_lattice->coefficients, by_lattice->derivatives};

  model.terms = SideBySide(TermsOf(formula), lattice ? std::optional(TermsOf(*lattice)) : std::nullopt);
  model.surfaces = SideBySide(SurfacesOf(design, formula.by, rho_kgpm3),
                              lattice ? std::optional(SurfacesOf(design, lattice->by, rho_kgpm3)) : std::nullopt);
  model.formula = CurvesOf(formula);
  if (lattice) model.lattice = CurvesOf(*lattice);
  return model;
}

Json ModelCurves::ToRecord() const {
  return Json::Object({{"alpha_deg", ListOf(alpha_deg)}, {"cl", ListOf(lift)}, {"cd", ListOf(drag)}, {"cm", ListOf(pitch)}});
}

Json LevelCurves::ToRecord() const {
  return Json::Object({{"drag_n", ListOf(drag_n)}, {"power_kw", ListOf(power_kw)}});
}

Json AerodynamicModel::ToRecord() const {
  return Json::Object({{"derivatives", RecordOf(terms)},
                       {"surfaces", RecordOf(surfaces)},
                       {"curves", Json::Object({{"formula", RecordOf(formula)}, {"avl", RecordOf(lattice)}})},
                       {"figures", RecordOf(figures)},
                       {"level", Json::Object({{"speed_mps", ListOf(speed_mps)},
                                               {"formula", level_formula.ToRecord()},
                                               {"avl", RecordOf(level_lattice)}})},
                       {"drive_thrust_n", drive_thrust_n},
                       {"trim_elevator_deg", OrNull(trim_elevator_deg)}});
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
