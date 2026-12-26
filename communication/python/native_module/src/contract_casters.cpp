#include "aerodt/communication/python/contract_casters.hpp"

#include <pybind11/gil_safe_call_once.h>

#include <cmath>
#include <cstddef>

namespace aerodt::communication::python {
namespace {

namespace contracts = engine::contracts;
namespace py = pybind11;

// Where the dataclass of a contract is.
template <typename Contract>
inline constexpr const char* kPythonClass[2] = {nullptr, nullptr};
template <>
inline constexpr const char* kPythonClass<contracts::SurfaceReference>[2] = {"engine.contracts.live", "SurfaceReference"};
template <>
inline constexpr const char* kPythonClass<contracts::DisplayObservation>[2] = {"engine.contracts.live", "DisplayObservation"};
template <>
inline constexpr const char* kPythonClass<contracts::ChargingConnection>[2] = {"engine.contracts.live", "ChargingConnection"};
template <>
inline constexpr const char* kPythonClass<contracts::SkidCarrierPose>[2] = {"engine.contracts.live", "SkidCarrierPose"};
template <>
inline constexpr const char* kPythonClass<contracts::TwinEntity>[2] = {"engine.contracts.live", "TwinEntity"};
template <>
inline constexpr const char* kPythonClass<contracts::SourceStatus>[2] = {"engine.contracts.live", "SourceStatus"};
template <>
inline constexpr const char* kPythonClass<contracts::Snapshot>[2] = {"engine.contracts.live", "Snapshot"};
template <>
inline constexpr const char* kPythonClass<contracts::RotorObservation>[2] = {"engine.contracts.actuator_observation",
                                                                             "RotorObservation"};
template <>
inline constexpr const char* kPythonClass<contracts::TiltObservation>[2] = {"engine.contracts.actuator_observation",
                                                                            "TiltObservation"};
template <>
inline constexpr const char* kPythonClass<contracts::SurfaceObservation>[2] = {"engine.contracts.actuator_observation",
                                                                               "SurfaceObservation"};
template <>
inline constexpr const char* kPythonClass<contracts::ActuatorObservation>[2] = {"engine.contracts.actuator_observation",
                                                                                "ActuatorObservation"};
template <>
inline constexpr const char* kPythonClass<contracts::SensorPosterior>[2] = {"engine.contracts.sensor_estimation",
                                                                            "SensorPosterior"};
template <>
inline constexpr const char* kPythonClass<contracts::SensorEstimation>[2] = {"engine.contracts.sensor_estimation",
                                                                             "SensorEstimation"};
template <>
inline constexpr const char* kPythonClass<contracts::PredictionWaypoint>[2] = {"engine.contracts.prediction",
                                                                               "PredictionWaypoint"};
template <>
inline constexpr const char* kPythonClass<contracts::UamPredictionIntent>[2] = {"engine.contracts.prediction",
                                                                                "UamPredictionIntent"};

template <typename Contract>
PyTypeObject* ClassOf() {
  PYBIND11_CONSTINIT static py::gil_safe_call_once_and_store<py::object> found;
  const auto& [module, name] = kPythonClass<Contract>;
  return reinterpret_cast<PyTypeObject*>(found.call_once_and_store_result([&]() -> py::object {
    return py::module_::import(module).attr(name);
  }).get_stored().ptr());
}

// The field names as Python keeps its attribute names, made once.
template <typename Contract>
const std::vector<PyObject*>& NamesOf() {
  static const std::vector<PyObject*> names = [] {
    std::vector<PyObject*> made;
    contracts::ForEachField<Contract>([&](const auto& field) {
      made.push_back(PyUnicode_InternFromString(std::string(field.name).c_str()));
    });
    return made;
  }();
  return names;
}

[[noreturn]] void Refuse(const char* expected, py::handle found) {
  throw py::type_error(std::string("expected ") + expected + ", got " + Py_TYPE(found.ptr())->tp_name);
}

}  // namespace

void Read(py::handle source, bool& value) {
  if (!PyBool_Check(source.ptr())) Refuse("True or False", source);
  value = source.ptr() == Py_True;
}

void Read(py::handle source, std::int64_t& value) {
  if (!PyIndex_Check(source.ptr())) Refuse("a whole number", source);
  const auto whole = py::reinterpret_steal<py::object>(PyNumber_Index(source.ptr()));
  if (!whole) throw py::error_already_set();
  const long long read = PyLong_AsLongLong(whole.ptr());
  if (read == -1 && PyErr_Occurred()) throw py::error_already_set();
  value = read;
}

void Read(py::handle source, double& value) {
  value = PyFloat_AsDouble(source.ptr());
  if (value == -1.0 && PyErr_Occurred()) {
    if (!PyErr_ExceptionMatches(PyExc_TypeError)) throw py::error_already_set();
    PyErr_Clear();
    Refuse("a number", source);
  }
}

void Read(py::handle source, Number& value) {
  PyObject* const object = source.ptr();
  if (!PyFloat_Check(object) && PyIndex_Check(object) && !PyBool_Check(object)) {
    std::int64_t whole = 0;
    Read(source, whole);
    if (std::abs(static_cast<double>(whole)) > 9007199254740992.0) {
      throw py::value_error("whole number " + std::to_string(whole) + " is too large for a measured value");
    }
    value = whole;
    return;
  }
  if (PyBool_Check(object)) Refuse("a number", source);
  double real = 0.0;
  Read(source, real);
  value = real;
}

void Read(py::handle source, std::string& value) {
  if (!PyUnicode_Check(source.ptr())) Refuse("text", source);
  Py_ssize_t size = 0;
  if (const char* const text = PyUnicode_AsUTF8AndSize(source.ptr(), &size)) {
    value.assign(text, static_cast<std::size_t>(size));
    return;
  }
  // Half of a UTF-16 pair on its own: kept as it is, like everywhere else in the records.
  PyErr_Clear();
  const auto bytes = py::reinterpret_steal<py::object>(PyUnicode_AsEncodedString(source.ptr(), "utf-8", "surrogatepass"));
  if (!bytes) throw py::error_already_set();
  value.assign(PyBytes_AS_STRING(bytes.ptr()), static_cast<std::size_t>(PyBytes_GET_SIZE(bytes.ptr())));
}

void Read(py::handle source, std::vector<std::pair<std::string, foundation::records::Json>>& value) {
  const py::object items = CheckedItems(source);
  const Py_ssize_t count = PySequence_Fast_GET_SIZE(items.ptr());
  value.clear();
  value.reserve(static_cast<std::size_t>(count));
  for (Py_ssize_t i = 0; i < count; ++i) {
    const py::object pair = CheckedItems(PySequence_Fast_GET_ITEM(items.ptr(), i), 2);
    auto& [name, setting] = value.emplace_back();
    Read(PySequence_Fast_GET_ITEM(pair.ptr(), 0), name);
    setting = ToJson(PySequence_Fast_GET_ITEM(pair.ptr(), 1));
  }
}

py::object CheckedItems(py::handle source, std::ptrdiff_t count) {
  if (PyUnicode_Check(source.ptr()) || !PySequence_Check(source.ptr())) Refuse("a list of values", source);
  auto items = py::reinterpret_steal<py::object>(PySequence_Fast(source.ptr(), "expected a list of values"));
  if (!items) throw py::error_already_set();
  if (const Py_ssize_t found = PySequence_Fast_GET_SIZE(items.ptr()); count >= 0 && found != count) {
    throw py::value_error("expected " + std::to_string(count) + " values, got " + std::to_string(found));
  }
  return items;
}

template <ListsFields Contract>
void Read(py::handle source, Contract& contract) {
  std::size_t at = 0;
  const auto& names = NamesOf<Contract>();
  contracts::ForEachField<Contract>([&](const auto& field) {
    const auto value = py::reinterpret_steal<py::object>(PyObject_GetAttr(source.ptr(), names[at++]));
    if (!value) throw py::error_already_set();
    const auto place = [&] { return std::string(kPythonClass<Contract>[1]) + "." + std::string(field.name) + ": "; };
    try {
      Read(value, contract.*(field.member));
    } catch (const py::type_error& problem) {
      throw py::type_error(place() + problem.what());
    } catch (const py::value_error& problem) {
      throw py::value_error(place() + problem.what());
    }
  });
}

py::object ToPython(bool value) { return py::bool_(value); }
py::object ToPython(std::int64_t value) { return py::int_(value); }
py::object ToPython(double value) { return py::float_(value); }
py::object ToPython(const Number& value) { return value.IsWhole() ? ToPython(value.Whole()) : ToPython(value.Real()); }

py::object ToPython(const std::string& value) {
  PyObject* const text = PyUnicode_DecodeUTF8(value.data(), static_cast<Py_ssize_t>(value.size()), "surrogatepass");
  if (!text) throw py::error_already_set();
  return py::reinterpret_steal<py::object>(text);
}

py::object ToPython(const std::vector<std::pair<std::string, foundation::records::Json>>& value) {
  py::tuple result(value.size());
  for (std::size_t i = 0; i < value.size(); ++i) {
    result[i] = py::make_tuple(ToPython(value[i].first), FromJson(value[i].second));
  }
  return std::move(result);
}

template <ListsFields Contract>
py::object ToPython(const Contract& contract) {
  // What the frozen dataclass does in its own __init__: object.__new__ and object.__setattr__ for each field.
  PyTypeObject* const type = ClassOf<Contract>();
  auto made = py::reinterpret_steal<py::object>(PyBaseObject_Type.tp_new(type, py::tuple().ptr(), nullptr));
  if (!made) throw py::error_already_set();
  std::size_t at = 0;
  const auto& names = NamesOf<Contract>();
  contracts::ForEachField<Contract>([&](const auto& field) {
    const py::object value = ToPython(contract.*(field.member));
    if (PyObject_GenericSetAttr(made.ptr(), names[at++], value.ptr()) != 0) throw py::error_already_set();
  });
  return made;
}

#define AERODT_CONTRACT(type)                                        \
  template void Read<contracts::type>(py::handle, contracts::type&); \
  template py::object ToPython<contracts::type>(const contracts::type&)

AERODT_CONTRACT(SurfaceReference);
AERODT_CONTRACT(DisplayObservation);
AERODT_CONTRACT(ChargingConnection);
AERODT_CONTRACT(SkidCarrierPose);
AERODT_CONTRACT(TwinEntity);
AERODT_CONTRACT(SourceStatus);
AERODT_CONTRACT(Snapshot);
AERODT_CONTRACT(RotorObservation);
AERODT_CONTRACT(TiltObservation);
AERODT_CONTRACT(SurfaceObservation);
AERODT_CONTRACT(ActuatorObservation);
AERODT_CONTRACT(SensorPosterior);
AERODT_CONTRACT(SensorEstimation);
AERODT_CONTRACT(PredictionWaypoint);
AERODT_CONTRACT(UamPredictionIntent);
#undef AERODT_CONTRACT

}  // namespace aerodt::communication::python
