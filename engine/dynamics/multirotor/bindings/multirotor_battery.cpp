#include "aerodt/engine/dynamics/multirotor/multirotor_battery.hpp"

#include <optional>
#include <tuple>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/number_arrays.hpp"

using namespace aerodt::communication::python;
using aerodt::engine::dynamics::multirotor::Battery;
using aerodt::engine::dynamics::multirotor::BatteryState;

AERODT_PYTHON_BINDING(multirotor_battery) {
  using py::arg;
  const auto state = [](double BatteryState::* member) {
    return [member](const Battery& battery) { return battery.State().*member; };
  };
  py::class_<Battery>(module, "Battery", "The battery of a multirotor as one pack.")
      // The rest of the package's battery entry (its source, its nominal size) is no business of the model.
      .def(py::init([](double cells_series, double parallel_strings, double capacity_ah, double cell_resistance_ohm,
                       double cutoff_cell_v, const std::vector<double>& soc, const std::vector<double>& cell_ocv_v,
                       const py::kwargs&) {
             return Battery({.cells_series = cells_series,
                             .parallel_strings = parallel_strings,
                             .capacity_ah = capacity_ah,
                             .cell_resistance_ohm = cell_resistance_ohm,
                             .cutoff_cell_v = cutoff_cell_v,
                             .soc = soc,
                             .cell_ocv_v = cell_ocv_v});
           }),
           py::kw_only(), arg("cells_series"), arg("parallel_strings"), arg("capacity_ah"), arg("cell_resistance_ohm"),
           arg("cutoff_cell_v"), arg("soc"), arg("cell_ocv_v"))
      .def("reset", &Battery::Reset, arg("soc") = 1.0)
      .def("draw", &Battery::Draw, arg("power_w"), arg("dt"), "Give `power_w` at the terminals for `dt` seconds.")
      .def("copy", [](const Battery& battery) { return Battery(battery); })
      .def(
          "ocv",
          [](const Battery& battery, std::optional<double> soc) {
            return soc ? battery.OpenCircuitVoltage(*soc) : battery.OpenCircuitVoltage();
          },
          arg("soc") = py::none(), "Open-circuit voltage of the pack (V).")
      .def("nominal_kwh", &Battery::NominalEnergyKwh)
      .def_property_readonly("cell_v", &Battery::CellVoltage)
      .def_property_readonly("enabled", &Battery::Enabled)
      .def_property("soc", state(&BatteryState::soc), &Battery::SetStateOfCharge)
      .def_property_readonly("energy_wh", state(&BatteryState::energy_wh))
      .def_property_readonly("charge_ah", state(&BatteryState::charge_ah))
      .def_property_readonly("current_a", state(&BatteryState::current_a))
      .def_property_readonly("power_w", state(&BatteryState::power_w))
      .def_property_readonly("voltage_v", state(&BatteryState::voltage_v))
      .def_property_readonly("cells", [](const Battery& battery) { return static_cast<long long>(battery.CellsInSeries()); })
      .def_property_readonly("capacity_ah", &Battery::CapacityAh)
      .def_property_readonly("resistance", &Battery::ResistanceOhm)
      .def_property_readonly("cutoff_v", &Battery::CutoffCellVoltage)
      .def_property_readonly("table", [](const Battery& battery) {
        return std::tuple(NewArray(battery.SocNodes()), NewArray(battery.CellVoltages()));
      });
}
