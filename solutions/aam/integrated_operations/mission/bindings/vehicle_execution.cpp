// The flight models of the air taxis, for the server, the tests and the tools. The day engine asks for them in C++.
#include "aerodt/solutions/aam/mission/vehicle_execution.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/library_casters.hpp"
#include "aerodt/communication/python/path_casters.hpp"

using namespace aerodt::communication::python;
using aerodt::engine::dynamics::AamDynamics;
using aerodt::models::FlightModelCatalog;
using aerodt::solutions::aam::mission::FlightLibraries;
using aerodt::solutions::aam::mission::VehiclePilotLibraries;

AERODT_PYTHON_BINDING(vehicle_execution, "vehicle_flight_models", "civil", "native_pilot") {
  using WithoutLock = py::call_guard<py::gil_scoped_release>;
  TranslateLibraryProblems();

  py::class_<FlightLibraries, std::shared_ptr<FlightLibraries>>(module, "FlightLibraries");
  py::class_<VehiclePilotLibraries, FlightLibraries, std::shared_ptr<VehiclePilotLibraries>> libraries(module, "VehiclePilotLibraries");
  libraries
      .def(py::init([](const std::filesystem::path& root, const std::shared_ptr<FlightModelCatalog>& models, const AamDynamics& dynamics) {
             return std::make_shared<VehiclePilotLibraries>(root, models, dynamics);
           }),
           py::arg("root"), py::arg("models"), py::arg("dynamics"))
      .def_property_readonly("root", &VehiclePilotLibraries::Root)
      .def("for_model", [](VehiclePilotLibraries& self, const std::optional<std::string>& identifier) {
        return std::const_pointer_cast<PilotLibrary>(self.Load(identifier));
      }, py::arg("identifier").none(true), WithoutLock(),
         "The library that flies this aircraft model. The first time it is loaded and flown for one tick, to see whether it is this aircraft.");
  libraries.attr("tunable") = true;
}
