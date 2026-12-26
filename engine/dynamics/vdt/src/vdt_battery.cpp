#include "aerodt/engine/dynamics/vdt/vdt_battery.hpp"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <initializer_list>
#include <limits>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;

constexpr double kCoolantFlowMps = 0.1;

[[nodiscard]] std::int64_t WholeNumberIn(std::string_view text) {
  std::string_view digits = foundation::text::Stripped(text);
  if (digits.starts_with('+') && !digits.starts_with("+-")) digits.remove_prefix(1);
  std::int64_t value = 0;
  const auto [end, code] = std::from_chars(digits.data(), digits.data() + digits.size(), value);
  if (code != std::errc{} || end != digits.data() + digits.size() || digits.empty()) {
    throw std::invalid_argument("invalid literal for int() with base 10: '" + std::string(text) + "'");
  }
  return value;
}

struct CellLayout {
  std::int64_t in_series{};
  std::int64_t in_parallel{};
};

// "14S3P": the number before the S, and the one behind it up to the P.
[[nodiscard]] CellLayout LayoutIn(std::string_view text) {
  const std::size_t series_end = text.find('S');
  const std::int64_t in_series = WholeNumberIn(text.substr(0, series_end));  // refuses a text without an S as well
  const std::string_view behind = text.substr(series_end + 1);
  return {in_series, WholeNumberIn(behind.substr(0, behind.find_first_of("SP")))};
}

// A polynomial with its highest power first, in the order `numpy.polyval` takes.
[[nodiscard]] double Polynomial(std::initializer_list<double> coefficients, double x) {
  double value = 0.0;
  for (const double coefficient : coefficients) value = value * x + coefficient;
  return value;
}

// The reference takes roots of numbers below zero as well: a Python number becomes complex there and its real part is
// what the battery goes on with, a numpy number is no longer a number.
[[nodiscard]] double RealPartOfPower(double x, double y) {
  return x < 0.0 && std::isfinite(x) ? Power(-x, y) * std::cos(kPi * y) : Power(x, y);
}
[[nodiscard]] double FourthRoot(double x) {
  return x < 0.0 && std::isfinite(x) ? std::numeric_limits<double>::quiet_NaN() : Power(x, 0.25);
}

}  // namespace

CellCurves CellCurves::FromCsv(std::string_view voltage, std::string_view temperature, std::string_view circuit) {
  const DataTable cells = DataTable::FromCsv(circuit);
  const std::vector<double> charge = cells.Numbers("soc");
  return {
      .open_circuit_voltage_v = LookupTable::Curve(charge, DataTable::FromCsv(voltage).Numbers("ocv")),
      .voltage_per_kelvin = LookupTable::Curve(charge, DataTable::FromCsv(temperature).Numbers("VocTb")),
      .ohmic_resistance_ohm = LookupTable::Curve(charge, cells.Numbers("R0")),
      .transient_resistance_ohm = LookupTable::Curve(charge, cells.Numbers("RTh")),
      .transient_capacitance_f = LookupTable::Curve(charge, cells.Numbers("CTh")),
  };
}

BatteryDatabase BatteryDatabase::Read(const std::filesystem::path& folder) {
  const std::filesystem::path parts = folder / "prop";
  BatteryDatabase database;
  database.parameters = ParameterTable::FromCsv(ReadDataFile(folder, "3_propulsion_battery.csv"));
  database.cells = CellCurves::FromCsv(ReadDataFile(parts, "table_ocv.csv"), ReadDataFile(parts, "table_VocTb.csv"),
                                       ReadDataFile(parts, "table_" + database.parameters.Text("cell_type") + ".csv"));
  return database;
}

BatteryParameters BatteryParameters::FromTable(const ParameterTable& table) {
  const std::int64_t packs = std::max<std::int64_t>(1, foundation::numeric::FloorToInteger(table.NumberOr("pack_number", 1.0)));
  const CellLayout module = LayoutIn(table.Text("module_config"));
  const CellLayout pack = LayoutIn(table.Text("pack_config"));
  const std::int64_t in_parallel = module.in_parallel * pack.in_parallel * packs;
  const double cell_capacity = table.Number("capacity");
  return {
      .cells_in_series = module.in_series * pack.in_series,
      .cells_in_parallel = in_parallel,
      .cell_capacity_ah = cell_capacity,
      .capacity_ah = cell_capacity * static_cast<double>(in_parallel),
      .cell_resistance_ohm = table.Positive("resistance"),
      .initial_charge = table.FiniteOr("soc", 1.0),
      .initial_temperature_c = table.Number("temperature"),
      .initial_health_pct = MaxOf(0.0, MinOf(100.0, table.FiniteOr("soh_initial", 100.0))),
      .calibration_alpha = table.NumberOr("cal_alpha", 0.0),
      .calibration_beta = table.NumberOr("cal_beta", 0.0),
      .calibration_gamma = table.NumberOr("cal_gamma", 0.5),
      .calibration_delta = table.NumberOr("cal_delta", 5.0),
      .aging_pct_per_ah = MaxOf(0.0, table.FiniteOr("aging_rate_pct_per_ah_cell", 0.00002)),
      .hottest_cell_k_per_c_rate = table.FiniteOr("temp_cell_gradient_per_c_rate", 0.4),
      .hottest_cell_k_per_a = table.FiniteOr("temp_cell_current_gradient", 0.002),
      .spread_v = MaxOf(0.0, table.FiniteOr("cell_spread_base", 0.012)),
      .spread_v_per_discharge = table.FiniteOr("cell_spread_soc_gain", 0.018),
      .spread_v_per_c_rate = table.FiniteOr("cell_spread_c_rate_gain", 0.004),
      .spread_v_per_a = table.FiniteOr("cell_spread_current_gain", 0.0002),
      .overheat_c = table.FiniteOr("overheat_warning_temp", 60.0),
      .imbalance_v = table.FiniteOr("cell_imbalance_warning_v", 0.08),
      .sag_v = table.FiniteOr("voltage_sag_warning_cell_v", 3.2),
      .cell_radius_m = table.Number("cell_radius"),
      .cell_height_m = table.Number("cell_height"),
      .heat_capacity_j_per_kg_k = table.Number("heat_capacity"),
      .heat_transfer_w_per_m_k = table.Number("heat_transfer"),
  };
}

Battery::CellBundle Battery::CellBundle::Of(const BatteryParameters& pack) {
  const double radius = pack.cell_radius_m;
  const double diameter = radius * 2;
  const double spacing = 1.25 * radius;  // across the flow and along it
  // The gap between neighbours is negative at this spacing, and so is the air speed that follows. The delivery goes on
  // with it, see RealPartOfPower.
  const double gap = spacing - diameter;
  const double narrowing = Quotient(spacing, 2 * spacing < spacing + diameter ? 2 * gap : gap);
  return {
      .diameter_m = diameter,
      .spacing_m = spacing,
      .spacing_ratio = spacing / (spacing * std::sqrt(3.0) / 2),
      .surface_m2 = 2 * kPi * radius * (radius + pack.cell_height_m),
      .air_speed_mps = narrowing * kCoolantFlowMps,
      .air_warming = std::exp(-kPi * diameter * static_cast<double>(pack.cells_in_parallel) *
                              static_cast<double>(pack.cells_in_series) * pack.heat_transfer_w_per_m_k),
  };
}

Battery::Battery(const BatteryDatabase& database)
    : parameters_(BatteryParameters::FromTable(database.parameters)),
      curves_(database.cells),
      bundle_(CellBundle::Of(parameters_)) {
  readings_.cells_in_series = parameters_.cells_in_series;
  readings_.cells_in_parallel = parameters_.cells_in_parallel;
  readings_.capacity_ah = parameters_.capacity_ah;
  Initialize();
}

void Battery::Initialize(std::optional<double> charge) {
  const double start = charge.value_or(parameters_.initial_charge);
  charge_ = MaxOf(0.0, MinOf(1.0, std::isfinite(start) ? start : 1.0));
  transient_voltage_v_ = 0.0;
  temperature_c_ = parameters_.initial_temperature_c;
  health_pct_ = parameters_.initial_health_pct;

  const double cell_voltage = curves_.open_circuit_voltage_v.At(charge_);
  readings_.current_a = 0.0;
  readings_.heat_w = 0.0;
  readings_.power_w = 0.0;
  readings_.efficiency = 1.0;
  Publish(cell_voltage, 0.0, 0.0);
}

void Battery::Run(double current_a, double ambient_c, const CoolingAir& air) {
  const BatteryParameters& pack = parameters_;
  const auto usable = [](double value, double fallback) { return std::isfinite(value) && value > 0.0 ? value : fallback; };
  const double pack_current = std::isfinite(current_a) ? current_a : 0.0;
  const double cell_current = Quotient(pack_current, static_cast<double>(pack.cells_in_parallel));
  const double c_rate = Quotient(cell_current, pack.cell_capacity_ah);
  const double cell_voltage = AdvanceCircuit(cell_current, c_rate);

  const double drain_ah = cell_current * time_step_s_ / 3600;
  charge_ = MaxOf(0.0, MinOf(1.0, charge_ - drain_ah / pack.cell_capacity_ah));
  const double throughput_ah = std::fabs(cell_current) * time_step_s_ / 3600.0;
  health_pct_ = MaxOf(0.0, MinOf(100.0, health_pct_ - pack.aging_pct_per_ah * throughput_ah));

  readings_.air.density_kg_m3 = usable(air.density_kg_m3, CoolingAir::kDensity);
  readings_.air.kinematic_viscosity_m2_s = usable(air.kinematic_viscosity_m2_s, CoolingAir::kKinematicViscosity);
  readings_.heat_w = AdvanceTemperature(cell_current, cell_voltage, ambient_c);

  const double cell_power = cell_voltage * cell_current;
  const double cell_total = cell_power + readings_.heat_w;
  readings_.efficiency = cell_total == 0 || cell_power == 0 ? 0.0 : cell_power / cell_total;
  readings_.current_a = pack_current;
  Publish(cell_voltage, cell_current, c_rate);
  readings_.power_w = readings_.voltage_v * pack_current;
}

double Battery::AdvanceCircuit(double cell_current_a, double c_rate) {
  const BatteryParameters& pack = parameters_;
  double ohmic = pack.cell_resistance_ohm ? *pack.cell_resistance_ohm : curves_.ohmic_resistance_ohm.At(charge_);
  double resistance = curves_.transient_resistance_ohm.At(charge_);
  double capacitance = curves_.transient_capacitance_f.At(charge_);
  if (c_rate > 0.1) {
    ohmic = ohmic * (1 - pack.calibration_alpha * std::exp(c_rate * pack.calibration_beta));
    resistance = resistance * (pack.calibration_gamma / c_rate);
    capacitance = capacitance * (pack.calibration_delta * c_rate);
  }
  const double change = Quotient(cell_current_a, capacitance) - Quotient(transient_voltage_v_, resistance * capacitance);
  transient_voltage_v_ = transient_voltage_v_ + change * time_step_s_;
  return curves_.open_circuit_voltage_v.At(charge_) - transient_voltage_v_ - cell_current_a * ohmic;
}

double Battery::AdvanceTemperature(double cell_current_a, double cell_voltage_v, double ambient_c) {
  constexpr double kAirHeatCapacity = 1004;
  constexpr double kAirPrandtl = 0.730;
  const BatteryParameters& pack = parameters_;
  const double in_parallel = static_cast<double>(pack.cells_in_parallel);
  const double cells = static_cast<double>(pack.cells_in_parallel * pack.cells_in_series);

  const double resistive_heat = cell_current_a * (curves_.open_circuit_voltage_v.At(charge_) - cell_voltage_v);
  const double reversible_heat = -cell_current_a * temperature_c_ * curves_.voltage_per_kelvin.At(charge_);
  const double heat = resistive_heat + reversible_heat;
  const double convection = pack.heat_transfer_w_per_m_k * bundle_.surface_m2 * (temperature_c_ - ambient_c);

  // Heat transfer of a bundle of tubes in a cross flow.
  const double reynolds = bundle_.air_speed_mps * bundle_.diameter_m / readings_.air.kinematic_viscosity_m2_s;
  const bool turbulent = reynolds > 1000;
  const double factor = turbulent ? 0.35 * Power(bundle_.spacing_ratio, 0.2) : 0.51;
  const double exponent = turbulent ? 0.6 : 0.5;
  const double cell_prandtl = Polynomial({1.1014279687e-13, -6.491057176096544e-11, 1.469966294072144e-08, -9.314074046864e-07,
                                          -2.513459077933e-04, 7.3622455143984e-01},
                                         temperature_c_);
  const double nusselt =
      factor * RealPartOfPower(reynolds, exponent) * Power(kAirPrandtl, 0.36) * FourthRoot(kAirPrandtl / cell_prandtl);
  const double air_conductivity =
      Polynomial({-4.29041116848e-17, 1.932927981431e-14, -2.846895245698e-12, 1.327631509222e-10, -2.224066045322805e-08,
                  7.535622782765373e-05, 2.363760504847368e-02},
                 ambient_c);
  const double transfer = nusselt * air_conductivity / bundle_.diameter_m;

  // The logarithmic mean of the temperature difference. In a large pack the exponential is zero, the logarithm minus
  // infinity and the cooling none.
  const double warming = bundle_.air_warming /
                         (readings_.air.density_kg_m3 * kCoolantFlowMps * in_parallel * bundle_.spacing_m * kAirHeatCapacity);
  const double inlet = 2 * temperature_c_ - ambient_c;
  const double mean_difference = (ambient_c - inlet) / std::log(warming);
  const double cooling = cells * transfer * bundle_.surface_m2 * mean_difference;

  // Where the mass of a cell would stand the delivery has the exponent from above.
  temperature_c_ += Quotient((heat - cooling - convection) * time_step_s_, exponent * pack.heat_capacity_j_per_kg_k);
  return heat;
}

void Battery::Publish(double cell_voltage_v, double cell_current_a, double c_rate) {
  const BatteryParameters& pack = parameters_;
  BatteryReadings& now = readings_;
  now.cell_current_a = cell_current_a;
  now.c_rate = c_rate;
  now.cell_voltage_v = cell_voltage_v;
  now.voltage_v = cell_voltage_v * static_cast<double>(pack.cells_in_series);
  now.charge = charge_;
  now.health_pct = health_pct_;
  now.temperature_c = temperature_c_;
  now.hottest_cell_c = temperature_c_ + std::fabs(c_rate) * pack.hottest_cell_k_per_c_rate +
                       std::fabs(cell_current_a) * pack.hottest_cell_k_per_a;

  const double spread = pack.spread_v + MaxOf(0.0, 1.0 - charge_) * pack.spread_v_per_discharge +
                        std::fabs(c_rate) * pack.spread_v_per_c_rate + std::fabs(cell_current_a) * pack.spread_v_per_a;
  const double half_spread = 0.5 * spread;
  now.cell_voltage_min_v = MaxOf(0.0, cell_voltage_v - half_spread);
  now.cell_voltage_max_v = MaxOf(now.cell_voltage_min_v, cell_voltage_v + half_spread);
  now.cell_spread_v = MaxOf(0.0, now.cell_voltage_max_v - now.cell_voltage_min_v);
  now.overheat_warning = now.hottest_cell_c >= pack.overheat_c;
  now.imbalance_warning = now.cell_spread_v >= pack.imbalance_v;
  now.sag_warning = cell_voltage_v <= pack.sag_v;
}

}  // namespace aerodt::engine::dynamics::vdt
