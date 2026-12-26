#include "aerodt/models/sensor_calibration.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/dictionary.hpp"

namespace models = aerodt::models;
using aerodt::foundation::records::Json;

AERODT_PYTHON_BINDING(sensor_calibration) {
  py::class_<models::KnownBias>(module, "KnownBias")
      .def(py::init([](const Json& model) { return models::KnownBias::FromRecord(model); }), py::arg("model"))
      // Answers the value it was given. What is not text is no profile either.
      .def("validate_profile", [](const models::KnownBias& self, py::object value) {
        (void)models::SensorProfileNamed(aerodt::communication::python::TextIf(value).value_or(""), self);
        return value;
      }, py::arg("value"));
}
