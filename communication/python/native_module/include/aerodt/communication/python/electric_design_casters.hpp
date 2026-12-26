#pragma once

// An electric design is a plain dict in Python: a request body, a row of the designer's shelf, the answer of
// models.packages.electric_lab.design.design(). In C++ it is an ElectricDesign.
//
// A binding that takes one names the submodule `design` after its own: AERODT_PYTHON_BINDING(electric_lab_motion, "design").
//
// The server may add `aerodynamics`, what AVL has found for this very shape (solutions/aam/aircraft_analysis/aerodynamics.py).
// It is never a part of a saved design, and no answer gives it back.

#include <pybind11/pybind11.h>

#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/models/electric_lab/design.hpp"

namespace aerodt::communication::python {

// The rules of family.json, as models/packages/electric_lab/design.py has read them.
[[nodiscard]] const models::electric_lab::DesignFamily& DesignRules();

// A design that has been checked before. KeyError for a number that is not there, unless nobody reads it: without a wing
// those of the wing, and those of the controller unless `flown`.
[[nodiscard]] models::electric_lab::ElectricDesign ReadDesign(pybind11::handle record, bool flown = true);

// The report of a design out of its record, with what the record leaves out.
[[nodiscard]] models::electric_lab::DesignReport ReadReport(const models::electric_lab::ElectricDesign& design,
                                                            const foundation::records::Json& record);

// A design as somebody handed it in, for DesignFamily::Checked. Only the wording of name, airframe and colours is known to
// be right.
[[nodiscard]] models::electric_lab::DrawnDesign ReadDrawnDesign(pybind11::handle record);

}  // namespace aerodt::communication::python

namespace pybind11::detail {

template <>
struct type_caster<aerodt::models::electric_lab::ElectricDesign> {
  PYBIND11_TYPE_CASTER(aerodt::models::electric_lab::ElectricDesign, const_name("dict"));

  bool load(handle source, bool) {
    if (!source || !PyDict_Check(source.ptr())) return false;
    value = aerodt::communication::python::ReadDesign(source);
    return true;
  }
  static handle cast(const aerodt::models::electric_lab::ElectricDesign& design, return_value_policy policy, handle parent) {
    return make_caster<aerodt::foundation::records::Json>::cast(design.ToRecord(), policy, parent);
  }
};

}  // namespace pybind11::detail
