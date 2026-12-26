#include "aerodt/models/models_uam_energy.hpp"

#include "charger_values.hpp"

using aerodt::foundation::records::Json;
using aerodt::models::EnergyTable;

AERODT_PYTHON_BINDING(models_uam_energy) {
  py::class_<EnergyTable, std::shared_ptr<EnergyTable>>(module, "EnergyTable", "The packs of the airframes by their seats.")
      .def(py::init<const Json&>(), py::arg("definition"))
      .def("profile", [](const EnergyTable& table, double seats) { return table.ForSeats(seats)->record; }, py::arg("seats"));

  module.def("charge_step", [](const py::object& profile, double soc, double seconds, std::optional<double> target) {
    const auto pack = aerodt::models::bindings::ChargerFrom(profile, target);
    const auto step = aerodt::models::ChargeStep(pack, soc, seconds, target);
    return std::tuple(step.soc_pct, step.grid_kwh);
  }, py::arg("profile"), py::arg("soc"), py::arg("seconds"), py::arg("target") = py::none());
}
