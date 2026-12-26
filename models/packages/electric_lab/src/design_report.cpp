// What an aircraft can do by its numbers alone: lift, drag, power, range, and what stands against flying it.

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/electric_lab/design.hpp"

namespace aerodt::models::electric_lab {

using foundation::records::Json;
namespace numeric = foundation::numeric;
using numeric::kPi;
using numeric::Power;
using numeric::Radians;

namespace {

constexpr std::array<std::string_view, 9> kWarnings{"rotors", "body",  "loading", "seats", "hover",
                                                    "wing",   "stall", "trim",    "power"};

double NearestDrives(const std::vector<DesignMotor>& motors, int lift_count) {
  double nearest = std::numeric_limits<double>::infinity();
  for (int a = 0; a < lift_count; ++a) {
    for (int b = a + 1; b < lift_count; ++b) {
      nearest = numeric::MinOf(nearest, numeric::Hypot(motors[a].x_m - motors[b].x_m, motors[a].y_m - motors[b].y_m));
    }
  }
  return nearest;
}

}  // namespace

double AirDensity(double altitude_m, double temperature_c) {
  return kSeaLevelDensity * Power(1. - 2.25577e-5 * altitude_m, 5.25588) * 288.15 / (273.15 + temperature_c);
}

namespace {

// A lattice knows no friction. What its surfaces lose by it, and the share of the friction drag that grows with the lift.
constexpr double kSurfaceEffect = .8;
constexpr double kLiftFriction = .38;
constexpr double kAileronDeg = 20, kElevatorDeg = 25, kRudderDeg = 25;

// The lattice's drag, lift and margin in place of the formulas; friction and stall stay with them.
void Replace(DesignCoefficients& wing, const LatticeSolution& found) {
  wing.lift_slope = found.lift_slope;
  wing.lift_at_zero_alpha = found.lift - found.lift_slope * Radians(found.alpha_deg);
  wing.static_margin = -found.pitch_by_alpha / found.lift_slope;
  wing.induced_drag = 1 / (kPi * found.span_efficiency * wing.aspect_ratio) + kLiftFriction * wing.zero_lift_drag;
}

// From the axes along the flight to those of the body, which are turned by the angle of attack.
DesignDerivatives DerivativesOf(const LatticeSolution& found, double chord_m) {
  const double alpha = Radians(found.alpha_deg);
  const double c = std::cos(alpha), s = std::sin(alpha);
  const double lp = found.roll_by_roll, lr = found.roll_by_yaw, np = found.yaw_by_roll, nr = found.yaw_by_yaw;
  const double margin = -found.pitch_by_alpha / found.lift_slope;
  const double lift_at_zero_alpha = found.lift - found.lift_slope * alpha;
  return {.side_force = -found.side_by_slip,
          .roll_damping = -(lp * c * c - (lr + np) * s * c + nr * s * s),
          .dihedral_effect = -(found.roll_by_slip * c - found.yaw_by_slip * s),
          .roll_by_yaw = lr * c * c + (lp - nr) * s * c - np * s * s,
          // In balance at this angle with the elevator deflected. Taken back to neutral, and to where the wing carries nothing.
          .pitch_at_zero_lift = -found.pitch_by_alpha * alpha - found.pitch_by_elevator * found.elevator_deg +
                                margin * lift_at_zero_alpha,
          .pitch_damping = -found.pitch_by_pitch,
          .yaw_scale = 1,
          .yaw_stiffness = found.yaw_by_slip * c + found.roll_by_slip * s,
          .yaw_damping = -(nr * c * c + (lr + np) * s * c + lp * s * s),
          .yaw_by_roll = np * c * c + (lp - nr) * s * c - lr * s * s,
          .roll_control = kSurfaceEffect * std::fabs(found.roll_by_aileron) * kAileronDeg,
          .pitch_control_m = kSurfaceEffect * std::fabs(found.pitch_by_elevator) * kElevatorDeg * chord_m,
          .yaw_control = kSurfaceEffect * std::fabs(found.yaw_by_rudder) * kRudderDeg};
}

}  // namespace

DesignCoefficients CoefficientsOf(const ElectricDesign& design, const DesignGeometry& geometry) {
  if (!geometry.wing) return {};
  const double ar = Power(design.span_m, 2) / design.area_m2;
  const double co = std::cos(Radians(design.sweep_deg));
  const double slope = 2 * kPi * ar / (2 + std::sqrt(4 + Power(ar / co, 2)));
  DesignCoefficients wing{
      .aspect_ratio = ar,
      .lift_slope = slope,
      .zero_lift_drag = .018 + .008 * (design.fin_ratio + design.tail_ratio) +
                        .084 * design.width_m * geometry.height_m / design.area_m2 + .0015 * geometry.lift_count,
      .induced_drag = 1 / (kPi * .81 * ar),
      .static_margin = (.44 * design.tail_ratio * geometry.tail_arm_m - geometry.arm_m) / geometry.chord_m - .042,
      .max_lift = 1.47 * co,
      .lift_at_zero_alpha = slope * Radians(design.incidence_deg + 1.6)};
  if (design.lattice) Replace(wing, *design.lattice);
  return wing;
}

DesignDerivatives DerivativesOf(const ElectricDesign& design, const DesignGeometry& geometry) {
  if (!geometry.wing) return {};
  if (design.lattice) return DerivativesOf(*design.lattice, geometry.chord_m);
  return {.side_force = .30,
          .roll_damping = .26,
          .dihedral_effect = .012 * design.dihedral_deg,
          .pitch_at_zero_lift = -.018,
          .pitch_damping = 3.7,
          .yaw_scale = design.fin_ratio,
          .yaw_stiffness = .54,
          .yaw_damping = 1.1,
          .roll_control = .095,
          .pitch_control_m = 1.04 * design.tail_ratio * geometry.tail_arm_m,
          .yaw_control = .047};
}

PowerLimits PowerLimitsOf(const ElectricDesign& design, double rho_kgpm3) {
  const double area = kPi * Power(design.diameter_m, 2) / 4;
  const double figure = design.mtow_kg < 50 ? .67 : .74;
  const double efficiency = .915;
  const double watts = 1000 * design.motor_kw;
  return {.disk_area_m2 = area,
          .figure_of_merit = figure,
          .efficiency = efficiency,
          .thrust_n = Power(watts * efficiency * figure * std::sqrt(2 * rho_kgpm3 * area), 2. / 3.),
          .watts = watts};
}

LevelFlight LevelFlightOf(const ElectricDesign& design, const DesignReport& report, double speed_mps) {
  const bool wing = report.geometry.wing;
  const DesignCoefficients& c = report.coefficients;
  const double weight = design.mtow_kg * kGravityMps2;
  const double q = report.rho_kgpm3 * Power(speed_mps, 2) / 2;
  const double cl = wing ? weight / (q * design.area_m2) : 0.;
  const double drag =
      wing ? q * design.area_m2 * (c.zero_lift_drag + c.induced_drag * cl * cl) : q * report.drag_area_m2;
  return {.lift_coefficient = cl,
          .drag_n = drag,
          .power_kw = drag * speed_mps / (1000 * .79 * PowerLimitsOf(design, report.rho_kgpm3).efficiency) +
                      (wing ? 0 : report.hover_kw * .89)};
}

DesignReport ReportOf(const ElectricDesign& design, double rho_kgpm3) {
  const double rho = rho_kgpm3;
  DesignReport report{.geometry = GeometryOf(design), .rho_kgpm3 = rho};
  const DesignGeometry& g = report.geometry;
  const DesignCoefficients c = report.coefficients = CoefficientsOf(design, g);
  report.derivatives = DerivativesOf(design, g);
  const PowerLimits p = PowerLimitsOf(design, rho);
  const bool wing = g.wing;
  const double weight = design.mtow_kg * kGravityMps2;
  const int n = g.lift_count;
  const double loading = weight / (n * p.disk_area_m2);
  const double hover = weight * std::sqrt(loading / (2 * rho)) / (1000 * p.figure_of_merit * p.efficiency);
  const double ratio = n * p.thrust_n / weight;
  const double stall = wing ? std::sqrt(2 * weight / (rho * design.area_m2 * c.max_lift)) : 0.;

  report.mass_budget = {.battery_kg = design.battery_kwh / .245,
                        .occupants_kg = design.seats * 84,
                        .drives_kg = static_cast<double>(g.motors.size()) * design.motor_kw / 5.4,
                        .structure_kg = design.mtow_kg * (wing ? .30 : .255)};
  numeric::CompensatedSum estimates;
  estimates.Add(report.mass_budget.battery_kg);
  estimates.AddInteger(report.mass_budget.occupants_kg);
  estimates.Add(report.mass_budget.drives_kg);
  estimates.Add(report.mass_budget.structure_kg);
  const double headroom = design.mtow_kg - estimates.Value();

  const double reserve = design.battery_kwh * .85;
  report.hover_kw = hover;
  report.drag_area_m2 = design.width_m * g.height_m * .66 + .023 * Power(g.span_m, 2);
  const auto [cl, drag, forward] = LevelFlightOf(design, report, design.cruise_mps);
  const double space = NearestDrives(g.motors, n);

  const auto warn = [&](DesignWarning warning, bool bad) {
    if (bad) report.warnings.push_back(warning);
  };
  warn(DesignWarning::kRotors, design.diameter_m * 1.02 > space);
  warn(DesignWarning::kBody, design.width_m > .8 * design.length_m || (wing && design.span_m < design.width_m * 1.8));
  warn(DesignWarning::kLoading, headroom < 0);
  const int seat_rows = (design.seats + 1) / 2;
  warn(DesignWarning::kSeats, design.seats > 0 && (design.width_m < .72 || design.length_m < 1.45 + .74 * seat_rows));
  warn(DesignWarning::kHover, ratio < 1.12);
  warn(DesignWarning::kWing, wing && !(3 <= c.aspect_ratio && c.aspect_ratio <= 22));
  warn(DesignWarning::kStall, wing && design.cruise_mps < 1.15 * stall);
  warn(DesignWarning::kTrim, wing && !(.02 <= c.static_margin && c.static_margin <= .40));
  const int driving = g.tilt_count ? g.tilt_count : g.pusher ? 1 : n;
  warn(DesignWarning::kPower, forward > design.motor_kw * driving);

  report.hover_min = 60 * reserve / hover;
  report.thrust_weight = ratio;
  report.disk_loading_npm2 = loading;
  report.cruise_kw = forward;
  report.range_km = reserve / forward * design.cruise_mps * 3.6;
  if (wing) {
    report.wingborne = WingborneFlight{.stall_mps = stall,
                                       .lift_coefficient = cl,
                                       .glide_ratio = weight / drag,
                                       .trim_alpha_deg = (cl - c.lift_at_zero_alpha) / c.lift_slope * 180 / kPi};
  }
  report.headroom_kg = headroom;
  report.oei_ratio = ratio * (n - 1) / n;
  report.gap_m = space - design.diameter_m;
  report.ready = std::ranges::all_of(report.warnings, [](DesignWarning warning) { return warning == DesignWarning::kTrim; });
  return report;
}

std::string_view NameOf(DesignWarning warning) { return kWarnings[static_cast<std::size_t>(warning)]; }

DesignWarning DesignWarningNamed(std::string_view name) {
  const auto found = std::ranges::find(kWarnings, name);
  if (found == kWarnings.end()) throw std::invalid_argument("no warning of a design: " + std::string(name));
  return static_cast<DesignWarning>(found - kWarnings.begin());
}

LatticeSolution LatticeSolution::FromRecord(const Json& record) {
  // By the names AVL prints them with.
  const auto number = [&](const char* name) {
    const double value = record.At(name).AsReal();
    if (!std::isfinite(value)) throw std::invalid_argument(std::string("AVL: ") + name);
    return value;
  };
  LatticeSolution found{.alpha_deg = number("Alpha"),
                        .lift = number("CLtot"),
                        .elevator_deg = number("elevator"),
                        .lift_slope = number("CLa"),
                        .span_efficiency = number("e"),
                        .pitch_by_alpha = number("Cma"),
                        .side_by_slip = number("CYb"),
                        .roll_by_slip = number("Clb"),
                        .yaw_by_slip = number("Cnb"),
                        .roll_by_roll = number("Clp"),
                        .yaw_by_roll = number("Cnp"),
                        .pitch_by_pitch = number("Cmq"),
                        .roll_by_yaw = number("Clr"),
                        .yaw_by_yaw = number("Cnr"),
                        .roll_by_aileron = number("Cld_aileron"),
                        .pitch_by_elevator = number("Cmd_elevator"),
                        .yaw_by_rudder = number("Cnd_rudder")};
  if (!(found.lift_slope > .5 && found.span_efficiency > .2)) throw std::invalid_argument("AVL: CLa, e");
  return found;
}

DesignCoefficients DesignCoefficients::FromRecord(const Json& record) {
  return {.aspect_ratio = record.At("ar").AsReal(),
          .lift_slope = record.At("slope").AsReal(),
          .zero_lift_drag = record.At("cd0").AsReal(),
          .induced_drag = record.At("k").AsReal(),
          .static_margin = record.At("sm").AsReal(),
          .max_lift = record.At("cl_max").AsReal(),
          .lift_at_zero_alpha = record.At("cl0").AsReal()};
}

Json DesignCoefficients::ToRecord() const {
  return Json::Object({{"ar", aspect_ratio},
                       {"slope", lift_slope},
                       {"cd0", zero_lift_drag},
                       {"k", induced_drag},
                       {"sm", static_margin},
                       {"cl_max", max_lift},
                       {"cl0", lift_at_zero_alpha}});
}

PowerLimits PowerLimits::FromRecord(const Json& record) {
  return {.disk_area_m2 = record.At("area").AsReal(),
          .figure_of_merit = record.At("figure").AsReal(),
          .efficiency = record.At("efficiency").AsReal(),
          .thrust_n = record.At("thrust_n").AsReal(),
          .watts = record.At("watts").AsReal()};
}

Json PowerLimits::ToRecord() const {
  return Json::Object({{"area", disk_area_m2},
                       {"figure", figure_of_merit},
                       {"efficiency", efficiency},
                       {"thrust_n", thrust_n},
                       {"watts", watts}});
}

DesignReport DesignReport::FromRecord(const Json& record) {
  const Json& mass = record.At("mass_budget");
  DesignReport report{.geometry = DesignGeometry::FromRecord(record.At("geometry")),
                      .coefficients = DesignCoefficients::FromRecord(record.At("coefficients")),
                      .rho_kgpm3 = record.At("rho").AsReal(),
                      .hover_kw = record.At("hover_kw").AsReal(),
                      .hover_min = record.At("hover_min").AsReal(),
                      .thrust_weight = record.At("thrust_weight").AsReal(),
                      .disk_loading_npm2 = record.At("disk_loading").AsReal(),
                      .cruise_kw = record.At("cruise_kw").AsReal(),
                      .range_km = record.At("range_km").AsReal(),
                      .mass_budget = {.battery_kg = mass.At(std::size_t{0}).AsReal(),
                                      .occupants_kg = static_cast<int>(mass.At(std::size_t{1}).AsInteger()),
                                      .drives_kg = mass.At(std::size_t{2}).AsReal(),
                                      .structure_kg = mass.At(std::size_t{3}).AsReal()},
                      .headroom_kg = record.At("headroom_kg").AsReal(),
                      .oei_ratio = record.At("oei_ratio").AsReal(),
                      .drag_area_m2 = record.At("drag_area_m2").AsReal(),
                      .gap_m = record.At("gap_m").AsReal(),
                      .ready = record.At("ready").AsBool()};
  if (report.geometry.wing) {
    report.wingborne = WingborneFlight{.stall_mps = record.At("stall_mps").AsReal(),
                                       .lift_coefficient = record.At("cruise_cl").AsReal(),
                                       .glide_ratio = record.At("glide").AsReal(),
                                       .trim_alpha_deg = record.At("trim_alpha_deg").AsReal()};
  }
  for (const Json& warning : record.At("warnings").AsList()) report.warnings.push_back(DesignWarningNamed(warning.AsText()));
  return report;
}

Json DesignReport::ToRecord() const {
  const auto on_the_wing = [&](double WingborneFlight::* figure) { return wingborne ? Json((*wingborne).*figure) : Json(); };
  Json::List told;
  for (const DesignWarning warning : warnings) told.emplace_back(NameOf(warning));
  Json::Record record;
  record.Append("geometry", geometry.ToRecord());
  record.Append("coefficients", coefficients.ToRecord());
  record.Append("rho", rho_kgpm3);
  record.Append("hover_kw", hover_kw);
  record.Append("hover_min", hover_min);
  record.Append("thrust_weight", thrust_weight);
  record.Append("disk_loading", disk_loading_npm2);
  record.Append("cruise_kw", cruise_kw);
  record.Append("range_km", range_km);
  record.Append("stall_mps", on_the_wing(&WingborneFlight::stall_mps));
  record.Append("cruise_cl", on_the_wing(&WingborneFlight::lift_coefficient));
  record.Append("glide", on_the_wing(&WingborneFlight::glide_ratio));
  record.Append("trim_alpha_deg", on_the_wing(&WingborneFlight::trim_alpha_deg));
  record.Append("mass_budget", Json::Array({mass_budget.battery_kg, mass_budget.occupants_kg, mass_budget.drives_kg,
                                            mass_budget.structure_kg}));
  record.Append("headroom_kg", headroom_kg);
  record.Append("oei_ratio", oei_ratio);
  record.Append("drag_area_m2", drag_area_m2);
  record.Append("gap_m", gap_m);
  record.Append("warnings", std::move(told));
  record.Append("ready", ready);
  return record;
}

}  // namespace aerodt::models::electric_lab
