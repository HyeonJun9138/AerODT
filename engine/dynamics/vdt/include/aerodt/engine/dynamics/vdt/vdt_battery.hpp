#pragma once

// The battery pack of the VDT delivery (vendor/dynamic/physic/propulsion/battery.py): every cell the same, one Thevenin
// circuit for all of them, and an estimate of their temperature.
//
// Only charge and circuit decide the voltage. Temperature, health and the spread between the cells are readings.
// Faults, which the delivery can inject by hand, are left out: their readings say that there is none.

#include <cstdint>
#include <filesystem>
#include <optional>
#include <string_view>

#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_lookup_table.hpp"

namespace aerodt::engine::dynamics::vdt {

// How a cell behaves over its charge, from 0 to 1.
struct CellCurves {
  LookupTable open_circuit_voltage_v;
  LookupTable voltage_per_kelvin;
  LookupTable ohmic_resistance_ohm;
  LookupTable transient_resistance_ohm;
  LookupTable transient_capacitance_f;

  // The three files of a cell. Each has a charge axis of its own and the delivery keeps the last one it reads, so that of
  // the circuit holds for all five curves.
  [[nodiscard]] static CellCurves FromCsv(std::string_view voltage, std::string_view temperature, std::string_view circuit);
};

// The files of the battery in an aircraft's database.
struct BatteryDatabase {
  ParameterTable parameters;
  CellCurves cells;

  // 3_propulsion_battery.csv, and in the folder `prop` the curves table_ocv.csv, table_VocTb.csv and that of the cell type.
  [[nodiscard]] static BatteryDatabase Read(const std::filesystem::path& folder);
};

struct BatteryParameters {
  std::int64_t cells_in_series{};
  std::int64_t cells_in_parallel{};  // of all packs together
  double cell_capacity_ah{};
  double capacity_ah{};
  std::optional<double> cell_resistance_ohm;  // wins over the curve
  double initial_charge{};
  double initial_temperature_c{};
  double initial_health_pct{};
  // Above a tenth of the cell's capacity per hour the circuit is corrected with these.
  double calibration_alpha{};
  double calibration_beta{};
  double calibration_gamma{};
  double calibration_delta{};
  double aging_pct_per_ah{};
  // How much warmer the hottest cell is than the mean one.
  double hottest_cell_k_per_c_rate{};
  double hottest_cell_k_per_a{};
  // How far the best and the worst cell lie apart.
  double spread_v{};
  double spread_v_per_discharge{};
  double spread_v_per_c_rate{};
  double spread_v_per_a{};
  double overheat_c{};
  double imbalance_v{};
  double sag_v{};
  double cell_radius_m{};
  double cell_height_m{};
  double heat_capacity_j_per_kg_k{};
  double heat_transfer_w_per_m_k{};

  // `module_config` and `pack_config` give the layout as in 14S3P: 14 in series, 3 in parallel. Throws MissingField or
  // std::invalid_argument for what the model needs and the table does not give.
  [[nodiscard]] static BatteryParameters FromTable(const ParameterTable& table);
};

// The air that flows past the cells. A value that is not positive counts as the default one.
struct CoolingAir {
  static constexpr double kDensity = 1.225;
  static constexpr double kKinematicViscosity = 1.516e-5;

  double density_kg_m3{kDensity};
  double kinematic_viscosity_m2_s{kKinematicViscosity};
};

struct BatteryReadings {
  double current_a{};
  double cell_current_a{};
  double voltage_v{};
  double cell_voltage_v{};
  double charge{};  // 0 to 1
  double health_pct{};
  double temperature_c{};
  double hottest_cell_c{};
  double c_rate{};
  double heat_w{};
  double power_w{};
  double efficiency{};
  double cell_voltage_min_v{};
  double cell_voltage_max_v{};
  double cell_spread_v{};
  std::int64_t cells_in_series{};
  std::int64_t cells_in_parallel{};
  double capacity_ah{};
  bool overheat_warning{};
  bool imbalance_warning{};
  bool sag_warning{};
  CoolingAir air;

  template <typename Take>
  void ForEach(Take&& take) const {
    take("current", current_a);
    take("propulsion_current", current_a);
    take("fault_current", 0.0);
    take("fault_heat_w", 0.0);
    take("current_cell", cell_current_a);
    take("voltage", voltage_v);
    take("voltage_cell", cell_voltage_v);
    take("soc", charge);
    take("soh", health_pct);
    take("temperature", temperature_c);
    take("temp_max", hottest_cell_c);
    take("c_rate", c_rate);
    take("q_heat", heat_w);
    take("power_elec", power_w);
    take("efficiency", efficiency);
    take("cell_volt_min", cell_voltage_min_v);
    take("cell_volt_max", cell_voltage_max_v);
    take("cell_spread", cell_spread_v);
    take("total_cell_series", cells_in_series);
    take("effective_total_cell_parallel", cells_in_parallel);
    take("effective_capacity_ah", capacity_ah);
    take("fault_active", false);
    take("fault_mode", std::string_view("OFF"));
    take("fault_severity_pct", 0.0);
    take("fault_elapsed_s", 0.0);
    take("bms_status", std::string_view(overheat_warning || imbalance_warning || sag_warning ? "WARNING" : "OK"));
    take("overheat_warning", overheat_warning);
    take("cell_imbalance_warning", imbalance_warning);
    take("voltage_sag_warning", sag_warning);
    take("air_density_kg_m3", air.density_kg_m3);
    take("kinematic_viscosity_m2s", air.kinematic_viscosity_m2_s);
  }
};

class Battery {
 public:
  // Throws like BatteryParameters::FromTable, and ZeroDivision for cells without a radius.
  explicit Battery(const BatteryDatabase& database);

  void SetTimeStep(double seconds) { time_step_s_ = seconds; }
  // Without a charge that of the file is taken, or a full pack. One that is not finite counts as full.
  void Initialize(std::optional<double> charge = std::nullopt);
  // One step at a current of the whole pack. A current that is not finite counts as none. Throws ZeroDivision for a pack
  // without capacity or without cells in parallel, for a circuit without capacitance or transient resistance, and for
  // cells without heat capacity.
  void Run(double current_a, double ambient_c = 20.0, const CoolingAir& air = {});

  // The charge as it is now, which a charger may set. The readings follow with the next step.
  [[nodiscard]] double Charge() const { return charge_; }
  void SetCharge(double charge) { charge_ = charge; }

  [[nodiscard]] const BatteryParameters& Parameters() const { return parameters_; }
  [[nodiscard]] const BatteryReadings& Readings() const { return readings_; }

 private:
  // What of the cooling depends on the cells alone.
  struct CellBundle {
    double diameter_m{};
    double spacing_m{};
    double spacing_ratio{};
    double surface_m2{};
    double air_speed_mps{};
    double air_warming{};  // the exponential in the mean temperature difference

    [[nodiscard]] static CellBundle Of(const BatteryParameters& parameters);
  };

  // Both advance the state and answer the cell voltage, or the heat a cell gives off.
  [[nodiscard]] double AdvanceCircuit(double cell_current_a, double c_rate);
  [[nodiscard]] double AdvanceTemperature(double cell_current_a, double cell_voltage_v, double ambient_c);
  // The readings that follow from the state and from the step just taken.
  void Publish(double cell_voltage_v, double cell_current_a, double c_rate);

  BatteryParameters parameters_;
  CellCurves curves_;
  CellBundle bundle_;
  double time_step_s_{0.001};
  double charge_{1.0};
  double transient_voltage_v_{};
  double temperature_c_{};
  double health_pct_{100.0};
  BatteryReadings readings_;
};

}  // namespace aerodt::engine::dynamics::vdt
