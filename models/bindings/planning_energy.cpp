#include "aerodt/models/planning_energy.hpp"

#include "charger_values.hpp"

namespace models = aerodt::models;

AERODT_PYTHON_BINDING(planning_energy, "models_uam_energy") {
  module.attr("CALIBRATION_ID") = models::kPlanningEnergyCalibration;
  module.def("estimate_kwh", [](const models::EnergyTable& packs, double seats, double airborne_reference_s) {
    return models::EstimateFlightKwh(*packs.ForSeats(seats), airborne_reference_s);
  }, py::arg("packs"), py::arg("seats"), py::arg("airborne_reference_s"));
  module.def("charge_wait_s", [](const py::dict& profile, double soc, double required) {
    return models::ChargeWaitSeconds(models::bindings::ChargerFrom(profile), soc, required);
  }, py::arg("profile"), py::arg("soc"), py::arg("required"));
}
