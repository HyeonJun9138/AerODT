#pragma once

// A corner of an outline on the map is the pair (longitude, latitude) in Python and a LonLat in C++.

#include <pybind11/pybind11.h>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/foundation/geodesy/lon_lat.hpp"

namespace pybind11::detail {

template <>
struct type_caster<aerodt::foundation::geodesy::LonLat> {
  PYBIND11_TYPE_CASTER(aerodt::foundation::geodesy::LonLat, const_name("tuple[float, float]"));

  // A tuple or, as JSON has it, a list of two numbers.
  bool load(handle source, bool) {
    if (!source || !(PyTuple_Check(source.ptr()) || PyList_Check(source.ptr()))) return false;
    const aerodt::communication::python::Items pair(source);
    if (pair.Size() != 2) return false;
    value = {.longitude_deg = PyFloat_AsDouble(pair[0].ptr()), .latitude_deg = PyFloat_AsDouble(pair[1].ptr())};
    if (!PyErr_Occurred()) return true;
    PyErr_Clear();
    return false;
  }
  static handle cast(const aerodt::foundation::geodesy::LonLat& corner, return_value_policy, handle) {
    return make_tuple(corner.longitude_deg, corner.latitude_deg).release();
  }
};

}  // namespace pybind11::detail
