#include "aerodt/engine/simulation/vdt_electric.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/drive_telemetry.hpp"

namespace simulation = aerodt::engine::simulation;
namespace models = aerodt::models;
using aerodt::communication::python::ToRecord;
using aerodt::foundation::math::Vector3;
using simulation::Battery;
using simulation::DriveDefinition;
using simulation::ElectricDrive;

namespace {

using Triple = std::array<double, 3>;

[[nodiscard]] Vector3 ToVector(const Triple& values) { return {values[0], values[1], values[2]}; }

}  // namespace

AERODT_PYTHON_BINDING(vdt_electric, "models_vdt_kp2") {
  module.attr("W_PER_FTLB_S") = simulation::kWattsPerFootPoundPerSecond;
  module.def("rotor_axial_speed", [](const Triple& air, const Triple& rates, const Triple& arm, double forward, double up) {
    return simulation::RotorAxialSpeed(ToVector(air), ToVector(rates), ToVector(arm), forward, up);
  }, py::arg("air"), py::arg("rates"), py::arg("arm"), py::arg("forward"), py::arg("up"));
  module.def("discharge_current_a", [](double cell_ocv, double cell_r, double parallel, double max_a, double cutoff, double reserve_v) {
    return simulation::DischargeCurrentA({.open_circuit_v = cell_ocv, .resistance_ohm = cell_r, .parallel = parallel}, max_a, cutoff,
                                         reserve_v);
  }, py::arg("cell_ocv"), py::arg("cell_r"), py::arg("parallel"), py::arg("max_a"), py::arg("cutoff"), py::arg("reserve_v"));
  module.def("terminal_limit_w", [](double cell_ocv, double cell_r, double series, double parallel, double current) {
    return simulation::TerminalLimitW({cell_ocv, cell_r, series, parallel}, current);
  }, py::arg("cell_ocv"), py::arg("cell_r"), py::arg("series"), py::arg("parallel"), py::arg("current"));

  py::class_<Battery, std::shared_ptr<Battery>>(module, "Battery")
      .def(py::init([](double cell_series, double module_series, double pack_number, double cell_parallel, double module_parallel,
                       std::shared_ptr<models::CoefficientTable> ocv, double capacity, double crate_max, double cutoff_voltage,
                       double resistance, double heat_capacity, double heat_transfer, double soc) {
             return Battery({.cells_in_series = cell_series, .modules_in_series = module_series, .packs = pack_number,
                             .cells_in_parallel = cell_parallel, .modules_in_parallel = module_parallel, .open_circuit_v = std::move(ocv),
                             .cell_capacity_ah = capacity, .cell_rate_limit = crate_max, .cell_cutoff_v = cutoff_voltage,
                             .cell_resistance_ohm = resistance, .cell_heat_capacity_jpk = heat_capacity,
                             .cell_heat_transfer_wpk = heat_transfer, .charge = soc});
           }), py::kw_only(), py::arg("cell_series"), py::arg("module_series"), py::arg("pack_number"), py::arg("cell_parallel"),
           py::arg("module_parallel"), py::arg("ocv").none(false), py::arg("capacity"), py::arg("crate_max"), py::arg("cutoff_voltage"),
           py::arg("resistance"), py::arg("heat_capacity"), py::arg("heat_transfer"), py::arg("soc"))
      .def("advance", &Battery::Advance, py::arg("current"), py::arg("dt"), py::arg("ambient"))
      .def("discharge_budget", &Battery::DischargeBudgetA, py::arg("reserve_v"))
      .def("discharge_limit_w", &Battery::DischargeLimitW, py::arg("reserve_v"))
      .def("telemetry", [](const Battery& battery) { return ToRecord(battery.Telemetry()); })
      .def_property("soc", &Battery::Charge, &Battery::SetCharge)
      .def_property("enabled", &Battery::Enabled, &Battery::SetEnabled)
      .def_property_readonly("voltage", &Battery::VoltageV)
      .def_property_readonly("cell_v", [](const Battery& battery) { return battery.Telemetry().cell_v; })
      .def_property_readonly("cutoff", [](const Battery& battery) { return battery.Telemetry().cutoff_v; })
      .def_property_readonly("power_w", [](const Battery& battery) { return battery.Telemetry().power_w; });

  py::class_<DriveDefinition>(module, "DriveDefinition")
      .def(py::init([](double resistance, double inductance, double kv, double kt, double inverter_resistance, double current_peak,
                       double inverter_current_max, double inverter_voltage_max, std::optional<double> voltage_max,
                       std::optional<double> torque_peak, double gear_efficiency, double friction, double current_idle, double power,
                       std::optional<double> power_peak, double min_pwm, double max_pwm, double inertia) {
             return DriveDefinition{.resistance_ohm = resistance, .inductance_h = inductance, .speed_constant_rpmpv = kv,
                                    .torque_constant_nmpa = kt, .motor_current_limit_a = current_peak,
                                    .motor_voltage_limit_v = voltage_max, .torque_limit_nm = torque_peak,
                                    .gear_efficiency = gear_efficiency, .friction_nms = friction, .idle_current_a = current_idle,
                                    .power_w = power, .power_limit_w = power_peak, .motor_inertia_kgm2 = inertia,
                                    .inverter_resistance_ohm = inverter_resistance, .inverter_current_limit_a = inverter_current_max,
                                    .inverter_voltage_limit_v = inverter_voltage_max, .shortest_pulse_us = min_pwm,
                                    .longest_pulse_us = max_pwm};
           }), py::kw_only(), py::arg("resistance"), py::arg("inductance"), py::arg("kv"), py::arg("kt"), py::arg("inverter_resistance"),
           py::arg("current_peak"), py::arg("inverter_current_max"), py::arg("inverter_voltage_max"), py::arg("voltage_max"),
           py::arg("torque_peak"), py::arg("gear_efficiency"), py::arg("friction"), py::arg("current_idle"), py::arg("power"),
           py::arg("power_peak"), py::arg("min_pwm"), py::arg("max_pwm"), py::arg("inertia"));

  py::class_<ElectricDrive, std::shared_ptr<ElectricDrive>>(module, "ElectricDrive")
      .def(py::init([](std::shared_ptr<models::Kp2AircraftModel> model, const DriveDefinition& definition) {
             return std::make_shared<ElectricDrive>(std::move(model), definition);
           }), py::arg("model").none(false), py::arg("definition"))
      .def("available_rps", [](const ElectricDrive& drive, double axial_mps, double density, double blade, double bus_v, double duty_limit) {
        return drive.AvailableRps({axial_mps, density, blade}, bus_v, duty_limit);
      }, py::arg("axial_mps"), py::arg("density"), py::arg("blade"), py::arg("bus_v"), py::arg("duty_limit") = 1.0)
      .def("demand", [](ElectricDrive& drive, double thrust, double axial_mps, double density, double blade) {
        drive.Demand(thrust, {axial_mps, density, blade});
      }, py::arg("thrust"), py::arg("axial_mps"), py::arg("density"), py::arg("blade"))
      .def("advance", &ElectricDrive::Advance, py::arg("rpm"), py::arg("load_w"), py::arg("bus_v"), py::arg("dt"))
      .def("telemetry", [](const ElectricDrive& drive) { return ToRecord(drive.Telemetry()); })
      .def_property("bus_budget_a", &ElectricDrive::BusBudgetA, &ElectricDrive::SetBusBudgetA)
      .def_property("duty_limit", &ElectricDrive::DutyLimit, &ElectricDrive::SetDutyLimit)
      .def_property_readonly("bus_a", &ElectricDrive::BusCurrentA)
      .def_property_readonly("imax", &ElectricDrive::CurrentLimitA);
}
