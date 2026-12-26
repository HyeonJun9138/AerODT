#include "aerodt/engine/dynamics/civil.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/record_casters.hpp"

using namespace aerodt::communication::python;
using aerodt::engine::dynamics::AamDynamics;
using aerodt::models::FlightModel;

AERODT_PYTHON_BINDING(civil, "vehicle_flight_models") {
  py::class_<AamDynamics>(module, "AamDynamics")
      .def(py::init([](const py::object& catalog) { return AamDynamics::FromCatalog(ToJson(catalog)); }), py::arg("catalog"))
      .def_readonly("step_s", &AamDynamics::step_s);
  module.def("check_observation", [](const py::object& actual, const FlightModel& expected, double step_s, bool first_tick) {
    // Only what the check reads: the record of a flight carries everything its actuators measured.
    aerodt::engine::dynamics::CheckObservation(py::isinstance<py::dict>(actual) ? ToJson(actual) : aerodt::foundation::records::Json(), expected,
                                               {.step_s = step_s}, first_tick);
  }, py::arg("actual"), py::arg("expected"), py::arg("step_s"), py::arg("first_tick") = false);
}
