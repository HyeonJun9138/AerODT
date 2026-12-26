#pragma once

// The dicts of a radio study as records for ReadRadioPlan, ReadRadioGrid and ReadRadioSites.
//
// Only the members a study asks for are taken over: an area also carries the outlines of thousands of buildings. A value that
// no record can hold (an array, a set, an object where a number belongs) becomes an empty object. No check accepts one, so it
// is refused in the words the page shows instead of a TypeError.

#include <pybind11/pybind11.h>

#include <cstddef>
#include <cstdint>
#include <limits>
#include <string>
#include <string_view>
#include <utility>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::simulation::radio_records {

using communication::python::Key;
using foundation::records::Json;

// Texts keep a lone surrogate, which a Python text can hold, in its three-byte form.
[[nodiscard]] inline std::string Utf8(pybind11::handle text) {
  const auto bytes =
      pybind11::reinterpret_steal<pybind11::object>(PyUnicode_AsEncodedString(text.ptr(), "utf-8", "surrogatepass"));
  if (!bytes) throw pybind11::error_already_set();
  return {PyBytes_AS_STRING(bytes.ptr()), static_cast<std::size_t>(PyBytes_GET_SIZE(bytes.ptr()))};
}
[[nodiscard]] inline pybind11::object Text(std::string_view text) {
  PyObject* const made = PyUnicode_DecodeUTF8(text.data(), static_cast<Py_ssize_t>(text.size()), "surrogatepass");
  if (!made) throw pybind11::error_already_set();
  return pybind11::reinterpret_steal<pybind11::object>(made);
}

// A number as a check compares it. Beyond 64 bits a whole number is beyond every limit as well.
[[nodiscard]] inline Json WholeNumber(PyObject* number) {
  int overflow = 0;
  const long long value = PyLong_AsLongLongAndOverflow(number, &overflow);
  if (overflow != 0) return Json(overflow * std::numeric_limits<double>::infinity());
  return Json(static_cast<std::int64_t>(value));
}

[[nodiscard]] inline Json Plain(pybind11::handle value, int depth = 0) {
  communication::python::CheckDepth(depth);
  PyObject* const object = value.ptr();
  if (object == Py_None) return Json();
  if (PyBool_Check(object)) return Json(object == Py_True);
  if (PyFloat_Check(object)) return Json(PyFloat_AS_DOUBLE(object));
  if (PyLong_Check(object)) return WholeNumber(object);
  if (PyUnicode_Check(object)) return Json(Utf8(value));
  if (PyList_Check(object) || PyTuple_Check(object)) {
    Json::List list;
    const Py_ssize_t size = PySequence_Fast_GET_SIZE(object);
    list.reserve(static_cast<std::size_t>(size));
    for (Py_ssize_t i = 0; i < size; ++i) list.push_back(Plain(PySequence_Fast_GET_ITEM(object, i), depth + 1));
    return Json(std::move(list));
  }
  return Json(Json::Record());
}

struct Wanted {
  const char* name;
  Key key;

  explicit Wanted(const char* text) : name(text), key(text) {}
};

// These members of a dict, as far as it has them; null for anything but a dict.
template <std::size_t count>
[[nodiscard]] Json Members(pybind11::handle source, const Wanted (&wanted)[count]) {
  if (!PyDict_Check(source.ptr())) return Json();
  Json::Record record;
  for (const auto& [name, key] : wanted) {
    PyObject* const value = PyDict_GetItemWithError(source.ptr(), key.ptr());
    if (value) {
      record.Append(name, Plain(value));
    } else if (PyErr_Occurred()) {
      throw pybind11::error_already_set();
    }
  }
  return Json(std::move(record));
}

[[nodiscard]] inline Json Area(pybind11::handle area) {
  static const Wanted kWanted[] = {Wanted("bounds"), Wanted("rows"), Wanted("cols"), Wanted("terrain_m"), Wanted("building_m")};
  return Members(area, kWanted);
}

[[nodiscard]] inline Json Site(pybind11::handle site) {
  static const Wanted kWanted[] = {Wanted("id"),        Wanted("service"),     Wanted("preset"),        Wanted("lon"),
                                   Wanted("lat"),       Wanted("height_m"),    Wanted("frequency_mhz"), Wanted("bandwidth_mhz"),
                                   Wanted("eirp_dbm"),  Wanted("azimuth_deg"), Wanted("tilt_deg"),      Wanted("h_beam_deg"),
                                   Wanted("v_beam_deg")};
  return Members(site, kWanted);
}

[[nodiscard]] inline Json Sites(pybind11::handle sites) {
  if (!PyList_Check(sites.ptr()) && !PyTuple_Check(sites.ptr())) return Json();
  Json::List list;
  const Py_ssize_t size = PySequence_Fast_GET_SIZE(sites.ptr());
  for (Py_ssize_t i = 0; i < size; ++i) list.push_back(Site(PySequence_Fast_GET_ITEM(sites.ptr(), i)));
  return Json(std::move(list));
}

[[nodiscard]] inline Json Settings(pybind11::handle settings) {
  static const Wanted kWanted[] = {
      Wanted("service"),         Wanted("altitude_m"),        Wanted("sensitivity_dbm"), Wanted("min_sinr_db"),
      Wanted("noise_figure_db"), Wanted("aircraft_eirp_dbm"), Wanted("probe"),           Wanted("route")};
  return Members(settings, kWanted);
}

}  // namespace aerodt::engine::simulation::radio_records
