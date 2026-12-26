#include "aerodt/communication/python/electric_design_casters.hpp"

#include <cmath>
#include <limits>
#include <string>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/models/electric_lab/library_layout.hpp"

namespace aerodt::communication::python {

namespace py = pybind11;
using models::electric_lab::DesignFamily;
using models::electric_lab::DesignNumber;
using models::electric_lab::DesignNumbers;
using models::electric_lab::DrawnDesign;
using models::electric_lab::ElectricDesign;
using models::electric_lab::NumberFor;

namespace {

struct Names {
  Key name{"name"}, airframe{"airframe"}, skin{"skin"}, accent{"accent"};
  Key shell{"shell"}, body_style{"body_style"}, blade_set{"blade_set"}, aerodynamics{"aerodynamics"};
  std::vector<Key> numbers;

  Names() {
    for (const DesignNumber& number : DesignNumbers()) numbers.emplace_back(std::string(number.name).c_str());
  }
};
const Names& Name() {
  static const Names names;
  return names;
}

std::string TextIf(py::handle record, const Key& key) {
  const py::object value = FieldIf(record, key);
  return value ? std::string(Text(value)) : std::string();
}

// `key in record`, with whatever stands there; a text of its own for something that is no text, so that it fits no table.
std::optional<std::string> Choice(py::handle record, const Key& key) {
  PyObject* value = PyDict_GetItemWithError(record.ptr(), key.ptr());
  if (!value) {
    if (PyErr_Occurred()) throw py::error_already_set();
    return std::nullopt;
  }
  return PyUnicode_Check(value) ? std::string(Text(value)) : std::string();
}

// `type(value) in (int, float)`: a bool is no number here, nor is one of numpy's.
double PlainNumber(PyObject* value) {
  if (value && PyFloat_CheckExact(value)) return PyFloat_AS_DOUBLE(value);
  if (!value || !PyLong_CheckExact(value)) return std::numeric_limits<double>::quiet_NaN();
  const double number = PyLong_AsDouble(value);
  if (number == -1. && PyErr_Occurred()) {  // more than a double holds
    PyErr_Clear();
    return std::numeric_limits<double>::infinity();
  }
  return number;
}

}  // namespace

const DesignFamily& DesignRules() {
  return py::module_::import("models.packages.electric_lab.design").attr("rules")().cast<const DesignFamily&>();
}

ElectricDesign ReadDesign(py::handle record, bool flown) {
  const Names& names = Name();
  ElectricDesign design{.name = TextIf(record, names.name),
                        .airframe = std::string(Text(Field(record, names.airframe))),
                        .skin = TextIf(record, names.skin),
                        .accent = TextIf(record, names.accent)};
  const auto numbers = DesignNumbers();
  const auto read = [&](std::size_t at) {
    const double value = Real(Field(record, names.numbers[at]));
    if (numbers[at].field) {
      design.*numbers[at].field = value;
    } else {
      design.seats = static_cast<int>(value);
    }
  };
  for (std::size_t at = 0; at < numbers.size(); ++at) {
    if (numbers[at].read_by == NumberFor::kEveryAircraft) read(at);
  }
  for (std::size_t at = 0; at < numbers.size(); ++at) {
    const NumberFor reader = numbers[at].read_by;
    if (reader == NumberFor::kEveryAircraft) continue;
    if ((reader == NumberFor::kWing ? design.area_m2 > 0 : flown) || FieldIf(record, names.numbers[at])) read(at);
  }
  if (const py::object shell = FieldIf(record, names.shell); Truthy(shell)) {
    design.shell = models::electric_lab::ShellNamed(Text(shell));
    if (!design.shell) {
      PyErr_SetObject(PyExc_KeyError, shell.ptr());
      throw py::error_already_set();
    }
  }
  design.body_style = TextIf(record, names.body_style);
  design.blade_set = TextIf(record, names.blade_set);
  design.drives = DesignRules().LayoutOf(design.airframe);
  if (const py::object found = FieldIf(record, names.aerodynamics); found && design.area_m2 > 0) {
    design.lattice = models::electric_lab::LatticeSolution::FromRecord(found.cast<foundation::records::Json>());
  }
  return design;
}

models::electric_lab::DesignReport ReadReport(const ElectricDesign& design, const foundation::records::Json& record) {
  auto report = models::electric_lab::DesignReport::FromRecord(record);
  report.derivatives = models::electric_lab::DerivativesOf(design, report.geometry);
  return report;
}

DrawnDesign ReadDrawnDesign(py::handle record) {
  const Names& names = Name();
  DrawnDesign drawn{.name = std::string(Text(Field(record, names.name))),
                    .airframe = std::string(Text(Field(record, names.airframe))),
                    .skin = std::string(Text(Field(record, names.skin))),
                    .accent = std::string(Text(Field(record, names.accent)))};
  drawn.numbers.reserve(names.numbers.size());
  for (const Key& key : names.numbers) {
    PyObject* value = PyDict_GetItemWithError(record.ptr(), key.ptr());
    if (!value && PyErr_Occurred()) throw py::error_already_set();
    drawn.numbers.push_back(PlainNumber(value));
  }
  drawn.shell = Choice(record, names.shell);
  drawn.body_style = Choice(record, names.body_style);
  drawn.blade_set = Choice(record, names.blade_set);
  return drawn;
}

}  // namespace aerodt::communication::python
