#include "aerodt/engine/simulation/electric_loads.hpp"

#include <cmath>
#include <utility>

#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::math::Vector3;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::records::Json;
using models::electric_lab::DesignCoefficients;
using models::electric_lab::DesignReport;
using models::electric_lab::ElectricDesign;
using models::electric_lab::PowerLimits;

WingPolar PolarOf(const DesignCoefficients& wing, double alpha_rad) {
  const double linear = wing.lift_at_zero_alpha + wing.lift_slope * alpha_rad;
  const double limit = wing.max_lift;
  double lift = linear;
  if (!(std::fabs(linear) <= limit)) {
    // separated flow after the linear range
    const double excess = MinOf(1., (std::fabs(linear) - limit) / 2.);
    lift = std::copysign(limit * (1 - excess), linear) + excess * .75 * std::sin(2 * alpha_rad);
  }
  return {.lift = lift,
          .drag = wing.zero_lift_drag + wing.induced_drag * lift * lift +
                  1.08 * Power(std::sin(alpha_rad), 2) * MinOf(1., MaxOf(0., std::fabs(linear) - limit))};
}

AirLoads AirLoadsOf(const ElectricDesign& design, const DesignReport& report, const Vector3& relative_mps,
                    const Vector3& rates_radps, double brake) {
  const auto& [u, v, w] = relative_mps;
  const double density = report.rho_kgpm3;
  const double body = -.5 * density * report.drag_area_m2;
  const double alpha = std::atan2(w, MaxOf(.01, u));
  AirLoads loads{.force_n = {body * u * std::fabs(u), body * v * std::fabs(v), body * w * std::fabs(w)}, .alpha_rad = alpha};
  if (!report.geometry.wing || !(u > 0)) return loads;

  const WingPolar wing = PolarOf(report.coefficients, alpha);
  const double qs = .5 * density * (u * u + w * w) * design.area_m2;
  const double lift = loads.lift_n = wing.lift * qs;
  const double drag = loads.drag_n = (wing.drag + .18 * brake) * qs;
  const double ca = std::cos(alpha), sa = std::sin(alpha);
  loads.force_n.x = lift * sa - drag * ca;
  loads.force_n.z = -lift * ca - drag * sa;
  const models::electric_lab::DesignDerivatives& by = report.derivatives;
  // A vertical climb over a nearly stationary wing does not energise the fin. Use chordwise dynamic pressure for sideslip,
  // roll and yaw derivatives.
  const double q_forward = .5 * density * u * u * design.area_m2;
  loads.force_n.y -= by.side_force * q_forward * std::atan2(v, MaxOf(u, 1.));
  // Pitch stability derivative and yaw/roll damping from the wing and tail
  const double span = design.span_m, chord = report.geometry.chord_m;
  const double reduced = .5 / MaxOf(3., u);
  const double slip = std::atan2(v, u);
  loads.moment_nm = {
      -q_forward * span * (by.roll_damping * rates_radps.x * span * reduced + by.dihedral_effect * slip),
      qs * chord * (by.pitch_at_zero_lift - report.coefficients.static_margin * wing.lift -
                    by.pitch_damping * rates_radps.y * chord * reduced),
      q_forward * span * by.yaw_scale * (by.yaw_stiffness * slip - by.yaw_damping * rates_radps.z * span * reduced)};
  // The formulas know neither of these. Adding a zero would turn a negative zero into a positive one.
  if (by.roll_by_yaw != 0) loads.moment_nm.x += q_forward * span * by.roll_by_yaw * rates_radps.z * span * reduced;
  if (by.yaw_by_roll != 0) loads.moment_nm.z += q_forward * span * by.yaw_by_roll * rates_radps.x * span * reduced;
  return loads;
}

DrivePower PowerOf(const PowerLimits& drive, double rho_kgpm3, double thrust_n, double axial_mps) {
  // Positive axial speed reduces induced velocity, adds work against the freestream.
  const double induced =
      std::sqrt(thrust_n / (2 * rho_kgpm3 * drive.disk_area_m2) + .25 * (axial_mps * axial_mps)) - .5 * axial_mps;
  const double shaft = thrust_n * (induced / drive.figure_of_merit + axial_mps / .82);
  return {.electric_w = shaft / drive.efficiency, .induced_mps = induced};
}

double AvailableThrust(const PowerLimits& drive, double axial_mps, double rho_kgpm3) {
  // Newton corrections to the inverse actuator disk power relation.
  const double a = 1 / (2 * rho_kgpm3 * drive.disk_area_m2);
  double thrust = drive.thrust_n;
  for (int correction = 0; correction < 3; ++correction) {
    const double root = std::sqrt(a * thrust + .25 * axial_mps * axial_mps);
    const double v = (root - .5 * axial_mps) / drive.figure_of_merit + axial_mps / .82;
    thrust -= (v * thrust - drive.watts * drive.efficiency) / (v + .5 * thrust * a / (root * drive.figure_of_merit));
  }
  return foundation::numeric::LargerOf(0., thrust);
}

LoadSweep SweepOf(const ElectricDesign& design, const DesignReport& report, double speed_mps, double alpha_deg) {
  const double area = design.area_m2, span = design.span_m;
  const bool wing = area != 0;
  const double pressure = .5 * report.rho_kgpm3 * Power(speed_mps, 2);
  const auto at = [&](double degrees) -> LoadSweep::Section {
    const WingPolar polar = wing ? PolarOf(report.coefficients, degrees * kPi / 180) : WingPolar{};
    return {.lift_coefficient = polar.lift,
            .drag_coefficient = polar.drag,
            .lift_n = pressure * area * polar.lift,
            .drag_n = pressure * (wing ? area * polar.drag : report.drag_area_m2)};
  };
  LoadSweep sweep{.speed_mps = speed_mps,
                  .dynamic_pressure_pa = pressure,
                  .alpha_deg = alpha_deg,
                  .section = at(alpha_deg),
                  .induced_mps = std::sqrt(report.disk_loading_npm2 / (2 * report.rho_kgpm3))};
  for (int degrees = -12; degrees < 23; ++degrees) sweep.polar.push_back({degrees, at(degrees)});
  if (wing) {
    // Elliptic spanload normalized by the integral of sqrt(1-x²) on [-1,1].
    for (int i = -20; i < 21; ++i) {
      sweep.span_load.push_back({span * i / 40, 4 * sweep.section.lift_n / (kPi * span) * std::sqrt(1 - Power(i / 20., 2))});
    }
  }
  return sweep;
}

Json LoadSweep::ToRecord() const {
  const auto add = [](Json::Record& record, const Section& section) {
    record.Append("cl", section.lift_coefficient);
    record.Append("cd", section.drag_coefficient);
    record.Append("lift_n", section.lift_n);
    record.Append("drag_n", section.drag_n);
  };
  Json::List rows, stations;
  for (const PolarRow& row : polar) {
    Json::Record entry{{"alpha", row.alpha_deg}};
    add(entry, row.section);
    rows.emplace_back(std::move(entry));
  }
  for (const SpanStation& station : span_load) {
    stations.push_back(Json::Object({{"y", station.y_m}, {"newton_m", station.lift_npm}}));
  }
  Json::Record record{{"speed", speed_mps}, {"dynamic_pa", dynamic_pressure_pa}, {"alpha", alpha_deg}};
  add(record, section);
  record.Append("polar", std::move(rows));
  record.Append("spanload", std::move(stations));
  record.Append("induced_mps", induced_mps);
  return record;
}

}  // namespace aerodt::engine::simulation
