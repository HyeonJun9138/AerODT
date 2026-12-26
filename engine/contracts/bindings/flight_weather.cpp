#include "aerodt/engine/contracts/flight_weather.hpp"

#include <cstdint>
#include <limits>
#include <stdexcept>

#include "aerodt/communication/python/binding.hpp"

namespace {

using aerodt::engine::contracts::FlightWeather;
using aerodt::foundation::records::Json;

// Only a plain whole or decimal number counts, not True and not a number of another library: anything else becomes nothing,
// which the reader refuses. A whole number beyond 64 bits is as far out of bounds as an infinite one.
Json NumberFrom(py::handle value) {
  if (PyFloat_CheckExact(value.ptr())) return PyFloat_AS_DOUBLE(value.ptr());
  if (!PyLong_CheckExact(value.ptr())) return {};
  int overflow = 0;
  const long long number = PyLong_AsLongLongAndOverflow(value.ptr(), &overflow);
  if (overflow) return overflow * std::numeric_limits<double>::infinity();
  return static_cast<std::int64_t>(number);
}

Json RecordFrom(py::handle sample) {
  if (!PyDict_Check(sample.ptr())) return {};
  Json::Record record;
  for (const auto& [name, value] : py::reinterpret_borrow<py::dict>(sample)) {
    const char* text = PyUnicode_Check(name.ptr()) ? PyUnicode_AsUTF8(name.ptr()) : nullptr;
    PyErr_Clear();
    record.Append(text ? text : "", NumberFrom(value));  // a name that is no text is none of ours
  }
  return record;
}

py::object Normalize(py::handle sample) {
  if (sample.is_none()) return py::none();
  return aerodt::communication::python::FromJson(FlightWeather::FromRecord(RecordFrom(sample)).ToRecord());
}

}  // namespace

AERODT_PYTHON_BINDING(flight_weather) {
  module.def("normalize", &Normalize, py::arg("value"),
             "Copy the complete station sample. Absent keeps the package atmosphere.");
  module.def("fields", [](py::handle sample) {
    py::dict fields;
    if (!sample.is_none()) fields["flight_weather"] = Normalize(sample);
    return fields;
  }, py::arg("value"), "Preserve older records and cache keys when no weather was supplied.");
  module.def("wire_values", [](py::handle sample) {
    if (sample.is_none()) throw std::invalid_argument("flight_weather: 기상 입력이 필요합니다.");
    return py::tuple(py::cast(FlightWeather::FromRecord(RecordFrom(sample)).Values()));
  }, py::arg("value"), "The six numbers in the order the flight libraries take them.");
}
