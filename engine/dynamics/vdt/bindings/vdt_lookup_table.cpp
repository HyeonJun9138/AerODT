#include "aerodt/engine/dynamics/vdt/vdt_lookup_table.hpp"

#include "aerodt/communication/python/binding.hpp"

namespace vdt = aerodt::engine::dynamics::vdt;
using vdt::LookupTable;

AERODT_PYTHON_BINDING(vdt_lookup_table) {
  module.def("interpolate", [](const std::vector<double>& nodes, const std::vector<double>& values, double x) {
    return vdt::Interpolate(nodes, values, x);
  }, py::arg("nodes"), py::arg("values"), py::arg("x"));

  py::class_<LookupTable>(module, "LookupTable")
      .def(py::init<>())
      .def_static("curve", &LookupTable::Curve, py::arg("x"), py::arg("values"))
      .def_static("surface", &LookupTable::Surface, py::arg("x"), py::arg("y"), py::arg("values"))
      .def_static("from_csv", &LookupTable::FromCsv, py::arg("text"))
      .def("at", &LookupTable::At, py::arg("x"), py::arg("y") = 0.0)
      .def_property_readonly("answers", &LookupTable::Answers)
      .def_property_readonly("x_axis", &LookupTable::XAxis)
      .def_property_readonly("y_axis", &LookupTable::YAxis)
      .def_property_readonly("values", &LookupTable::Values);
}
