#include "aerodt/engine/dynamics/vdt/vdt_harness.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::numeric::MaxOf;

// One harness for all aircraft: the delivery has no file for it.
constexpr double kResistanceOhm = 0.0045;
constexpr double kResistanceGrowthPerK = 0.0039;
constexpr double kReferenceTemperatureC = 25.0;
constexpr double kInitialTemperatureC = 25.0;
constexpr double kAmbientC = 25.0;
constexpr double kHeatCapacityJPerK = 180.0;
constexpr double kConductanceWPerK = 1.0;
constexpr double kWarningTemperatureC = 90.0;
constexpr double kAvionicsVoltageV = 28.0;
constexpr double kAvionicsEfficiency = 0.94;

[[nodiscard]] double Usable(double value) { return std::isfinite(value) ? value : 0.0; }

}  // namespace

void Harness::Initialize() {
  readings_ = {.cable_temperature_c = kInitialTemperatureC};
  readings_.resistance_ohm = Resistance();
}

double Harness::Resistance() const {
  const double growth = 1.0 + kResistanceGrowthPerK * (readings_.cable_temperature_c - kReferenceTemperatureC);
  return MaxOf(0.0, kResistanceOhm * growth);
}

double Harness::VoltageBehind(double source_voltage_v) const {
  const double drop = MaxOf(0.0, readings_.current_a) * Resistance();
  return MaxOf(0.0, Usable(source_voltage_v) - drop);
}

void Harness::Run(double source_voltage_v, double motor_current_a, double aux_current_a) {
  HarnessReadings now;
  now.source_voltage_v = Usable(source_voltage_v);
  now.aux_current_a = MaxOf(0.0, Usable(aux_current_a));
  now.current_a = MaxOf(0.0, Usable(motor_current_a)) + now.aux_current_a;
  now.resistance_ohm = Resistance();
  now.voltage_drop_v = now.current_a * now.resistance_ohm;
  now.load_voltage_v = MaxOf(0.0, now.source_voltage_v - now.voltage_drop_v);
  now.loss_w = now.current_a * now.current_a * now.resistance_ohm;

  const double before = readings_.cable_temperature_c;
  const double cooling = kConductanceWPerK * (before - kAmbientC);
  now.cable_temperature_c = before + (now.loss_w - cooling) * time_step_s_ / kHeatCapacityJPerK;
  now.thermal_warning = now.cable_temperature_c >= kWarningTemperatureC;
  readings_ = now;
}

AvionicsSupplyReadings Harness::AvionicsSupply() const {
  return {
      .temperature_c = readings_.cable_temperature_c,
      .input_voltage_v = MaxOf(0.0, readings_.source_voltage_v),
      .output_voltage_v = kAvionicsVoltageV,
      .output_current_a = readings_.aux_current_a,
      .efficiency_pct = kAvionicsEfficiency * 100.0,
      .input_power_w = kAvionicsVoltageV * readings_.aux_current_a / kAvionicsEfficiency,
  };
}

}  // namespace aerodt::engine::dynamics::vdt
