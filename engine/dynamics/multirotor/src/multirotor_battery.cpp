#include "aerodt/engine/dynamics/multirotor/multirotor_battery.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::multirotor {

using foundation::numeric::Interpolate;
using foundation::numeric::MaxOf;
using foundation::numeric::Quotient;
using foundation::numeric::Trapezoid;
using foundation::records::Json;

BatteryProperties BatteryProperties::FromRecord(const Json& entry) {
  const auto column = [&](const char* name) {
    std::vector<double> values;
    for (const Json& value : entry.At(name).AsList()) values.push_back(value.AsReal());
    return values;
  };
  BatteryProperties properties;
  properties.cells_series = entry.At("cells_series").AsReal();
  properties.parallel_strings = entry.At("parallel_strings").AsReal();
  properties.capacity_ah = entry.At("capacity_ah").AsReal();
  properties.cell_resistance_ohm = entry.At("cell_resistance_ohm").AsReal();
  properties.cutoff_cell_v = entry.At("cutoff_cell_v").AsReal();
  properties.soc = column("soc");
  properties.cell_ocv_v = column("cell_ocv_v");
  return properties;
}

Battery::Battery(const BatteryProperties& properties)
    : cells_(std::trunc(properties.cells_series)),
      capacity_ah_(properties.capacity_ah),
      resistance_ohm_(Quotient(properties.cell_resistance_ohm * properties.cells_series, properties.parallel_strings)),
      cutoff_cell_v_(properties.cutoff_cell_v),
      soc_(properties.soc),
      cell_ocv_v_(properties.cell_ocv_v) {
  Reset();
}

void Battery::Reset(double soc) {
  state_ = BatteryState{.soc = soc};
  state_.voltage_v = OpenCircuitVoltage();
}

double Battery::OpenCircuitVoltage(double soc) const { return Interpolate(soc, soc_, cell_ocv_v_) * cells_; }

double Battery::NominalEnergyKwh() const { return capacity_ah_ * cells_ * Trapezoid(cell_ocv_v_, soc_) / 1000.0; }

void Battery::Draw(double power_w, double seconds) {
  const double ocv = OpenCircuitVoltage();
  // Below zero the pack cannot give this power at all; it then gives the most it can, at half its voltage.
  const double discriminant = ocv * ocv - 4.0 * resistance_ohm_ * power_w;
  const double current = state_.soc > 0.0 ? Quotient(ocv - std::sqrt(MaxOf(discriminant, 0.0)), 2.0 * resistance_ohm_) : 0.0;
  state_.current_a = current;
  state_.power_w = power_w;
  state_.voltage_v = MaxOf(ocv - current * resistance_ohm_, 0.0);
  state_.charge_ah += current * seconds / 3600.0;
  state_.energy_wh += ocv * current * seconds / 3600.0;
  state_.soc = MaxOf(0.0, state_.soc - Quotient(current * seconds / 3600.0, capacity_ah_));
}

double Battery::CellVoltage() const { return Quotient(state_.voltage_v, cells_); }

bool Battery::Enabled() const { return state_.soc > 0.0 && CellVoltage() > cutoff_cell_v_; }

}  // namespace aerodt::engine::dynamics::multirotor
