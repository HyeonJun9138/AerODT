#pragma once

// What the bindings about a day of flights read out of Python's dicts alike.

#include <cstdint>
#include <memory>
#include <string>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/fleet_values.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/communication/python/text_values.hpp"
#include "aerodt/models/aam_fleet.hpp"

namespace aerodt::models::bindings {

using communication::python::AnyText;
using communication::python::CatalogFrom;
using communication::python::TextOrEmpty;
using communication::python::TranslateRefusals;
using communication::python::Whole;

// `float(value)`: a number, also one that is written as a text. python::Real refuses the text.
[[nodiscard]] inline double Number(py::handle value) {
  if (PyFloat_CheckExact(value.ptr())) return PyFloat_AS_DOUBLE(value.ptr());
  const auto number = py::reinterpret_steal<py::object>(PyNumber_Float(value.ptr()));
  if (!number) throw py::error_already_set();
  return PyFloat_AS_DOUBLE(number.ptr());
}

// `dict(record)`: always a new one, where py::dict(record) is the same dict again.
[[nodiscard]] inline py::dict NewDict(py::handle record) {
  auto copy = py::reinterpret_steal<py::dict>(PyObject_CallOneArg(reinterpret_cast<PyObject*>(&PyDict_Type), record.ptr()));
  if (!copy) throw py::error_already_set();
  return copy;
}

// The markings of a deck in its layout. A marking the layout names without a size limits nothing.
[[nodiscard]] inline DeckMarkings MarkingsFrom(py::handle layout) {
  namespace python = communication::python;
  static const python::Key kDimensions("dimensions"), kDesign("vehicle_d_m"), kGates("gates"), kFatos("fatos"), kId("id"),
      kRadius("radius_m"), kTlof("tlof_radius_m");
  DeckMarkings deck;
  if (!python::Truthy(layout)) return deck;
  const auto limit = [](py::handle record, const python::Key& name) {
    const py::object value = python::FieldIf(record, name);
    return value ? Number(value) : DeckMarkings::kUnlimitedM;
  };
  const py::object dimensions = python::FieldIf(layout, kDimensions);
  py::object design = python::Truthy(dimensions) ? python::FieldIf(dimensions, kDesign) : py::object();
  if (!python::Truthy(design)) design = python::FieldIf(layout, kDesign);
  if (python::Truthy(design)) deck.design_d_m = Number(design);
  if (const py::object gates = python::FieldIf(layout, kGates)) {
    const python::Items items(gates);
    for (std::size_t i = 0; i < items.Size(); ++i)
      deck.gates.push_back({TextOrEmpty(python::FieldIf(items[i], kId)), limit(items[i], kRadius)});
  }
  if (const py::object fatos = python::FieldIf(layout, kFatos)) {
    const python::Items items(fatos);
    for (std::size_t i = 0; i < items.Size(); ++i)
      deck.fatos.push_back({TextOrEmpty(python::FieldIf(items[i], kId)), limit(items[i], kRadius), limit(items[i], kTlof)});
  }
  return deck;
}

}  // namespace aerodt::models::bindings
