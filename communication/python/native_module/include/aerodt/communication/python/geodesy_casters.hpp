#pragma once

// A place on the earth is the tuple (latitude, longitude, altitude) in Python and a Geodetic in C++.

#include <pybind11/pybind11.h>

#include "aerodt/foundation/geodesy/geodesy.hpp"

namespace pybind11::detail {

template <>
struct type_caster<aerodt::foundation::geodesy::Geodetic> {
  PYBIND11_TYPE_CASTER(aerodt::foundation::geodesy::Geodetic, const_name("tuple[float, float, float]"));

  // Any sequence of three numbers, as the paths come from tuples and from JSON lists.
  bool load(handle source, bool) {
    if (!source || !PySequence_Check(source.ptr()) || PyUnicode_Check(source.ptr()) || PySequence_Size(source.ptr()) != 3) {
      PyErr_Clear();
      return false;
    }
    double* const parts[] = {&value.latitude_deg, &value.longitude_deg, &value.altitude_m};
    for (Py_ssize_t at = 0; at < 3; ++at) {
      const auto item = reinterpret_steal<object>(PySequence_GetItem(source.ptr(), at));
      if (!item) throw error_already_set();
      *parts[at] = PyFloat_AsDouble(item.ptr());
      if (PyErr_Occurred()) {
        PyErr_Clear();
        return false;
      }
    }
    return true;
  }
  static handle cast(const aerodt::foundation::geodesy::Geodetic& place, return_value_policy, handle) {
    return make_tuple(place.latitude_deg, place.longitude_deg, place.altitude_m).release();
  }
};

}  // namespace pybind11::detail
