#include "aerodt/engine/live_twin/aircraft/model_setup.hpp"

#include <string>

#include "aerodt/communication/python/binding.hpp"

namespace aircraft = aerodt::engine::live_twin::aircraft;
using aerodt::foundation::records::Json;

AERODT_PYTHON_BINDING(model_setup) {
  module.attr("DEFAULT_ESTIMATION") = aerodt::communication::python::FromJson(aircraft::DefaultEstimation());
  module.def("select_model", [](const std::string& kind, const Json& definitions) {
    return aircraft::SelectModel(kind, definitions);
  }, py::arg("kind"), py::arg("definitions"));
  module.def("aircraft_models", &aircraft::AircraftModels, py::arg("definitions"));
  module.def("aircraft_model", &aircraft::AircraftModelRecord, py::arg("definitions"), py::arg("model_id") = py::none());
  module.def("estimation_policy", &aircraft::EstimationPolicy, py::arg("given"));
}
