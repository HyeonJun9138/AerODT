#pragma once

// Attributes of a C++ class that Python reads and writes all the time (`aircraft.speed_mps`, `engine.time_s`).
//
//   py::class_<Aircraft, std::shared_ptr<Aircraft>> type(module, "Aircraft");
//   DefineAttribute(type, "speed_mps", &Aircraft::speed_mps);
//   DefineAttribute(type, "hold", &Aircraft::hold);                          // std::shared_ptr<Hold>: None while null
//   DefineAttribute(type, "telemetry", &Aircraft::telemetry, Access::kNeverNone);  // the calculations never ask for null
//   DefineAttribute(type, "distance_m", &Route::distance_m, Access::kRead);
//   DefineAnswer(type, "airborne", &Aircraft::IsAirborne);                   // a question that reads like an attribute
//   DefineCopy(type, "seat_ids", &Aircraft::seat_ids);                       // a list that Python never changes in place
//
// Used in the place of `def_readwrite`, for four reasons:
// - pybind11 looks up, checks and calls a function at every read, which takes 30 to 100 times as long as a slot of a Python
//   class. As long as methods of the engine are Python, a tick reads such attributes tens of thousands of times. Here a
//   descriptor of Python's own goes to the member.
// - A value of the wrong kind is a TypeError that names the attribute.
// - `def_readwrite` hands out a pointer into a record, a table or a vector of records held by value, and what Python keeps is
//   emptied or overwritten later. That does not compile here: such a part is a std::shared_ptr member.
// - A vector, a map or a set arrives in Python as a copy, and `profile.warned.add(level)` is lost without a word. That does not
//   compile either: a list that Python changes in place is bound with DefineList (list_view.hpp), a map of records is a Table,
//   anything else moves to C++ together with the code that changes it. DefineCopy says that nobody does.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <map>
#include <memory>
#include <optional>
#include <set>
#include <type_traits>
#include <typeinfo>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#include "aerodt/communication/python/python_object.hpp"

namespace aerodt::communication::python {

enum class Access { kReadWrite, kRead, kNeverNone };

// True for what becomes a list, a dict or a set of its own on the way to Python.
template <typename Value>
inline constexpr bool kArrivesAsCopy = std::is_same_v<Value, foundation::records::Json>;
template <typename Value>
inline constexpr bool kArrivesAsCopy<std::optional<Value>> = kArrivesAsCopy<Value>;
template <typename... Of>
inline constexpr bool kArrivesAsCopy<std::vector<Of...>> = true;
template <typename... Of>
inline constexpr bool kArrivesAsCopy<std::set<Of...>> = true;
template <typename... Of>
inline constexpr bool kArrivesAsCopy<std::unordered_set<Of...>> = true;
template <typename... Of>
inline constexpr bool kArrivesAsCopy<std::map<Of...>> = true;
template <typename... Of>
inline constexpr bool kArrivesAsCopy<std::unordered_map<Of...>> = true;
template <typename... Of>
inline constexpr bool kArrivesAsCopy<foundation::records::OrderedMap<Of...>> = true;

namespace detail {

template <typename Class, typename Owner, typename Value>
struct Attribute {
  const char* name;
  Value Owner::* member;
  const PyTypeObject* bound;
  bool never_none;

  static PyObject* Read(PyObject* self, void* attribute) {
    const auto& here = *static_cast<const Attribute*>(attribute);
    return Guarded<PyObject*>(nullptr, [&] {
      const Class& object = ObjectIn<Class>(self, here.bound);
      CheckThread(object);
      return Give(object.*here.member).release().ptr();
    });
  }
  static int Write(PyObject* self, PyObject* given, void* attribute) {
    const auto& here = *static_cast<const Attribute*>(attribute);
    return Guarded(-1, [&] {
      if (!given) throw pybind11::attribute_error(std::string("cannot delete '") + here.name + "'");
      if (here.never_none && given == Py_None) throw pybind11::type_error(std::string("'") + here.name + "' cannot be None");
      const pybind11::detail::loader_life_support temporaries;  // a dict on its way to a record
      auto value = MemberFrom<Value>(here.name, pybind11::reinterpret_borrow<pybind11::object>(given));
      Class& object = ObjectIn<Class>(self, here.bound);
      CheckThread(object);
      object.*here.member = std::move(value);
      return 0;
    });
  }
};

template <typename Class, typename Owner, typename Value>
struct Answer {
  Value (Owner::*question)() const;
  const PyTypeObject* bound;

  static PyObject* Read(PyObject* self, void* answer) {
    const auto& here = *static_cast<const Answer*>(answer);
    return Guarded<PyObject*>(nullptr, [&] {
      const Class& object = ObjectIn<Class>(self, here.bound);
      CheckThread(object);
      return Give((object.*here.question)()).release().ptr();
    });
  }
};

// Python keeps the pointer to the definition: it stays as long as the class does, and that is as long as the program.
inline void PutDescriptor(const pybind11::handle& type, const char* name, getter read, setter write, void* here) {
  auto* const definition = new PyGetSetDef{name, read, write, nullptr, here};
  auto descriptor =
      pybind11::reinterpret_steal<pybind11::object>(PyDescr_NewGetSet(reinterpret_cast<PyTypeObject*>(type.ptr()), definition));
  if (!descriptor) throw pybind11::error_already_set();
  type.attr(name) = descriptor;
}

template <typename Class, typename... Options, typename Owner, typename Value>
void PutAttribute(pybind11::class_<Class, Options...>& type, const char* name, Value Owner::* member, Access access) {
  static_assert(std::is_base_of_v<Owner, Class>);
  static_assert(!kPointsInside<std::remove_const_t<Value>>,
                "Python would point into this object: make the part a std::shared_ptr member");
  using Here = detail::Attribute<Class, Owner, Value>;
  auto* const attribute =
      new Here{name, member, reinterpret_cast<PyTypeObject*>(type.ptr()), access == Access::kNeverNone};
  setter write = nullptr;
  if constexpr (!std::is_const_v<Value>)
    if (access != Access::kRead) write = &Here::Write;
  PutDescriptor(type, name, &Here::Read, write, attribute);
}

}  // namespace detail

// `name` is a text that stays: a literal.
template <typename Class, typename... Options, typename Owner, typename Value>
void DefineAttribute(pybind11::class_<Class, Options...>& type, const char* name, Value Owner::* member,
                     Access access = Access::kReadWrite) {
  static_assert(!kArrivesAsCopy<std::remove_const_t<Value>>,
                "Python would get a copy and a change made to it would be lost: DefineList, a Table, or DefineCopy if nobody "
                "changes it in place");
  detail::PutAttribute(type, name, member, access);
}
// `question` is a const method without arguments: `aircraft.airborne`.
template <typename Class, typename... Options, typename Owner, typename Value>
void DefineAnswer(pybind11::class_<Class, Options...>& type, const char* name, Value (Owner::*question)() const) {
  static_assert(std::is_base_of_v<Owner, Class>);
  using Here = detail::Answer<Class, Owner, Value>;
  detail::PutDescriptor(type, name, &Here::Read, nullptr, new Here{question, reinterpret_cast<PyTypeObject*>(type.ptr())});
}
template <typename Class, typename... Options, typename Owner, typename Value>
void DefineCopy(pybind11::class_<Class, Options...>& type, const char* name, Value Owner::* member,
                Access access = Access::kReadWrite) {
  detail::PutAttribute(type, name, member, access);
}

}  // namespace aerodt::communication::python
