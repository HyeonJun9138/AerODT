#pragma once

// The records of engine/contracts between Python and C++, field by field from each record's own list.
//
//   module.def("trajectory", [](const contracts::TwinEntity& entity, std::optional<contracts::UamPredictionIntent> intent) {
//     ...
//
// C++ takes any object that has the fields: the dataclass, or the simple stand-in of a test. Python gets the dataclass
// itself, so `dataclasses.replace`, `==`, pickling and the web routes work on it. A number keeps its kind where
// the record keeps it (Number), a tuple stays a tuple. A value of the wrong kind is a TypeError that names the field.
//
// A calculation that needs five fields of an entity does not have to convert all forty: `ReadFields`.

#include <pybind11/pybind11.h>

#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/prediction.hpp"

namespace aerodt::communication::python {

using engine::contracts::ListsFields;
using engine::contracts::SharedPart;
using foundation::records::Number;
using foundation::records::Numbers;

// Python -> C++. What is not of the expected kind raises TypeError, a wrong count of numbers ValueError.
void Read(pybind11::handle source, bool& value);
void Read(pybind11::handle source, std::int64_t& value);
void Read(pybind11::handle source, double& value);
void Read(pybind11::handle source, Number& value);
void Read(pybind11::handle source, std::string& value);
void Read(pybind11::handle source, std::vector<std::pair<std::string, foundation::records::Json>>& value);
template <ListsFields Contract>
void Read(pybind11::handle source, Contract& contract);  // defined in contract_casters.cpp for every contract
template <typename Value>
void Read(pybind11::handle source, std::optional<Value>& value);
template <typename Value>
void Read(pybind11::handle source, SharedPart<Value>& value);
template <typename Value, std::size_t kCount>
void Read(pybind11::handle source, std::array<Value, kCount>& value);
template <std::size_t kCount>
void Read(pybind11::handle source, Numbers<kCount>& value);
template <typename Value>
void Read(pybind11::handle source, std::vector<Value>& value);

// One attribute of a Python object. A missing attribute is Python's own AttributeError, a value of the wrong kind names
// the attribute.
template <typename Value>
void ReadAttribute(pybind11::handle source, const char* name, Value& value) {
  const pybind11::object found = pybind11::getattr(source, name);
  try {
    Read(found, value);
  } catch (const pybind11::type_error& problem) {
    throw pybind11::type_error(std::string(name) + ": " + problem.what());
  } catch (const pybind11::value_error& problem) {
    throw pybind11::value_error(std::string(name) + ": " + problem.what());
  }
}

// Only these fields of a record; the others stay as a new record has them. For a calculation that needs a few of many:
//
//   const auto entity = ReadFields(object, &TwinEntity::state_time, &TwinEntity::position_ecef_m);
template <ListsFields Contract, typename... Values>
[[nodiscard]] Contract ReadFields(pybind11::handle source, Values Contract::*... members) {
  Contract contract;
  engine::contracts::ForEachField<Contract>([&](const auto& field) {
    const auto read = [&](auto member) {
      if constexpr (std::is_same_v<decltype(member), std::remove_cvref_t<decltype(field.member)>>) {
        if (member == field.member) ReadAttribute(source, std::string(field.name).c_str(), contract.*member);
      }
    };
    (read(members), ...);
  });
  return contract;
}

// C++ -> Python.
[[nodiscard]] pybind11::object ToPython(bool value);
[[nodiscard]] pybind11::object ToPython(std::int64_t value);
[[nodiscard]] pybind11::object ToPython(double value);
[[nodiscard]] pybind11::object ToPython(const Number& value);
[[nodiscard]] pybind11::object ToPython(const std::string& value);
[[nodiscard]] pybind11::object ToPython(const std::vector<std::pair<std::string, foundation::records::Json>>& value);
template <ListsFields Contract>
[[nodiscard]] pybind11::object ToPython(const Contract& contract);
template <typename Value>
[[nodiscard]] pybind11::object ToPython(const std::optional<Value>& value);
template <typename Value>
[[nodiscard]] pybind11::object ToPython(const SharedPart<Value>& value);
template <typename Value, std::size_t kCount>
[[nodiscard]] pybind11::object ToPython(const std::array<Value, kCount>& value);
template <std::size_t kCount>
[[nodiscard]] pybind11::object ToPython(const Numbers<kCount>& value);
template <typename Value>
[[nodiscard]] pybind11::object ToPython(const std::vector<Value>& value);

// ---- the templates ----

// A list or tuple as PySequence_Fast gives it. Anything else is refused, and so is another number of items than `count` when
// that is not negative.
[[nodiscard]] pybind11::object CheckedItems(pybind11::handle source, std::ptrdiff_t count = -1);

template <typename Value>
void Read(pybind11::handle source, std::optional<Value>& value) {
  if (source.is_none()) {
    value.reset();
  } else {
    Read(source, value.emplace());
  }
}

template <typename Value>
void Read(pybind11::handle source, SharedPart<Value>& value) {
  if (source.is_none()) {
    value = std::nullopt;
    return;
  }
  Value part;
  Read(source, part);
  value = std::move(part);
}

template <typename Value, std::size_t kCount>
void Read(pybind11::handle source, std::array<Value, kCount>& value) {
  const pybind11::object items = CheckedItems(source, static_cast<std::ptrdiff_t>(kCount));
  for (std::size_t i = 0; i < kCount; ++i) Read(PySequence_Fast_GET_ITEM(items.ptr(), static_cast<Py_ssize_t>(i)), value[i]);
}

template <std::size_t kCount>
void Read(pybind11::handle source, Numbers<kCount>& value) {
  const pybind11::object items = CheckedItems(source, static_cast<std::ptrdiff_t>(kCount));
  for (std::size_t i = 0; i < kCount; ++i) Read(PySequence_Fast_GET_ITEM(items.ptr(), static_cast<Py_ssize_t>(i)), value[i]);
}

template <typename Value>
void Read(pybind11::handle source, std::vector<Value>& value) {
  const pybind11::object items = CheckedItems(source);
  const Py_ssize_t count = PySequence_Fast_GET_SIZE(items.ptr());
  value.clear();
  value.reserve(static_cast<std::size_t>(count));
  for (Py_ssize_t i = 0; i < count; ++i) Read(PySequence_Fast_GET_ITEM(items.ptr(), i), value.emplace_back());
}

template <typename Value>
[[nodiscard]] pybind11::object ToPython(const std::optional<Value>& value) {
  return value ? ToPython(*value) : pybind11::none();
}

template <typename Value>
[[nodiscard]] pybind11::object ToPython(const SharedPart<Value>& value) {
  return value ? ToPython(*value) : pybind11::none();
}

template <typename Values>
[[nodiscard]] pybind11::object ToTuple(const Values& values) {
  pybind11::tuple result(values.size());
  std::size_t at = 0;
  for (const auto& value : values) {
    PyTuple_SET_ITEM(result.ptr(), static_cast<Py_ssize_t>(at++), ToPython(value).release().ptr());
  }
  return std::move(result);
}
template <typename Value, std::size_t kCount>
[[nodiscard]] pybind11::object ToPython(const std::array<Value, kCount>& value) {
  return ToTuple(value);
}
template <std::size_t kCount>
[[nodiscard]] pybind11::object ToPython(const Numbers<kCount>& value) {
  return ToTuple(value);
}
template <typename Value>
[[nodiscard]] pybind11::object ToPython(const std::vector<Value>& value) {
  return ToTuple(value);
}

}  // namespace aerodt::communication::python

namespace pybind11::detail {

template <typename Contract>
struct type_caster<Contract, std::enable_if_t<aerodt::engine::contracts::ListsFields<Contract>>> {
  PYBIND11_TYPE_CASTER(Contract, const_name("object"));

  bool load(handle source, bool) {
    if (source.is_none()) return false;
    aerodt::communication::python::Read(source, value);
    return true;
  }
  static handle cast(const Contract& source, return_value_policy, handle) {
    return aerodt::communication::python::ToPython(source).release();
  }
};

template <>
struct type_caster<aerodt::foundation::records::Number> {
  PYBIND11_TYPE_CASTER(aerodt::foundation::records::Number, const_name("float"));

  bool load(handle source, bool) {
    if (source.is_none()) return false;
    aerodt::communication::python::Read(source, value);
    return true;
  }
  static handle cast(const aerodt::foundation::records::Number& source, return_value_policy, handle) {
    return aerodt::communication::python::ToPython(source).release();
  }
};

}  // namespace pybind11::detail
