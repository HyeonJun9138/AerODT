#include "aerodt/models/uam_alignment.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/dictionary.hpp"

namespace models = aerodt::models;
using aerodt::foundation::records::Json;

AERODT_PYTHON_BINDING(uam_alignment) {
  py::class_<models::AlignmentModel>(module, "AlignmentModel")
      .def(py::init([](const Json& model) { return models::AlignmentModel::FromRecord(model); }), py::arg("model"))
      .def("validate", [](const models::AlignmentModel& self, py::handle value) {
        return self.defaults.With(aerodt::communication::python::GivenSettings(value)).ToRecord();
      }, py::arg("value"));
  py::dict bounds;
  for (const auto& [name, setting, low, high] : models::BoundsOfAlignment()) {
    bounds[py::str(std::string(name))] = py::make_tuple(Json(low), Json(high));
  }
  module.attr("BOUNDS") = bounds;
}
