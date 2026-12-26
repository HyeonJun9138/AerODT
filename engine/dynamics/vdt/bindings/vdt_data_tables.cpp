#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"

#include "aerodt/communication/python/binding.hpp"

using aerodt::engine::dynamics::vdt::DataTable;
using aerodt::engine::dynamics::vdt::ParameterTable;

AERODT_PYTHON_BINDING(vdt_data_tables) {
  py::class_<ParameterTable>(module, "ParameterTable")
      .def_static("from_csv", &ParameterTable::FromCsv, py::arg("text"))
      .def("all", [](const ParameterTable& table) {
        py::dict rows;
        for (const auto& [name, value] : table.All()) rows[py::str(name)] = value;
        return rows;
      })
      .def("number", &ParameterTable::Number, py::arg("name"))
      .def("number_or", &ParameterTable::NumberOr, py::arg("name"), py::arg("fallback"))
      .def("finite_or", &ParameterTable::FiniteOr, py::arg("name"), py::arg("fallback"))
      .def("positive", &ParameterTable::Positive, py::arg("name"))
      .def("text", &ParameterTable::Text, py::arg("name"));

  py::class_<DataTable>(module, "DataTable")
      .def_static("from_csv", &DataTable::FromCsv, py::arg("text"))
      .def_property_readonly("names", &DataTable::Names)
      .def_property_readonly("row_count", &DataTable::RowCount)
      .def("cell", &DataTable::Cell, py::arg("row"), py::arg("name"))
      .def("numbers", &DataTable::Numbers, py::arg("name"));
}
