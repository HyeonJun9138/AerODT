#pragma once

// The battery: open-circuit voltage against state of charge and an internal resistance, as one pack.
//
// The packs of the aircraft (nine swappable packs on the VoloCity) are taken together: the cells in series give the
// bus voltage, the parallel strings the capacity and a lower resistance. Drawing a power at the terminals takes the
// current that gives it there (V_oc I - R I^2 = P); the charge it takes lowers the state of charge, and the energy
// that leaves the cells (V_oc I, the internal loss included) is what the flight has used.

#include <vector>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::dynamics::multirotor {

struct BatteryProperties {
  double cells_series{};
  double parallel_strings{};
  double capacity_ah{};
  double cell_resistance_ohm{};
  double cutoff_cell_v{};
  // The open-circuit voltage of a cell (`cell_ocv_v`) at each state of charge in `soc`, which ascends from 0 to 1.
  std::vector<double> soc;
  std::vector<double> cell_ocv_v;

  // From the "battery" entry of an airframe document. Throws MissingField.
  [[nodiscard]] static BatteryProperties FromRecord(const foundation::records::Json& entry);
};

// What a flight changes about a battery, all of it since the last Reset.
struct BatteryState {
  double soc{1.0};
  double energy_wh{};
  double charge_ah{};
  double current_a{};  // now
  double power_w{};    // at the terminals, now
  double voltage_v{};  // at the terminals, now
};

class Battery {
 public:
  explicit Battery(const BatteryProperties& properties);

  void Reset(double soc = 1.0);
  // Gives `power_w` at the terminals for `seconds`.
  void Draw(double power_w, double seconds);
  // Another state of charge, everything else as it is.
  void SetStateOfCharge(double soc) { state_.soc = soc; }

  [[nodiscard]] const BatteryState& State() const { return state_; }
  // Open-circuit voltage of the pack (V), at the present state of charge or another one.
  [[nodiscard]] double OpenCircuitVoltage() const { return OpenCircuitVoltage(state_.soc); }
  [[nodiscard]] double OpenCircuitVoltage(double soc) const;
  [[nodiscard]] double CellVoltage() const;
  // Whether it still gives power: not empty, and its cells above their cut-off voltage.
  [[nodiscard]] bool Enabled() const;

  [[nodiscard]] double NominalEnergyKwh() const;
  [[nodiscard]] double CellsInSeries() const { return cells_; }
  [[nodiscard]] double CapacityAh() const { return capacity_ah_; }
  [[nodiscard]] double ResistanceOhm() const { return resistance_ohm_; }
  [[nodiscard]] double CutoffCellVoltage() const { return cutoff_cell_v_; }
  [[nodiscard]] const std::vector<double>& SocNodes() const { return soc_; }
  [[nodiscard]] const std::vector<double>& CellVoltages() const { return cell_ocv_v_; }

 private:
  double cells_{};  // a whole number
  double capacity_ah_{};
  double resistance_ohm_{};  // of the whole pack
  double cutoff_cell_v_{};
  std::vector<double> soc_;
  std::vector<double> cell_ocv_v_;
  BatteryState state_;
};

}  // namespace aerodt::engine::dynamics::multirotor
