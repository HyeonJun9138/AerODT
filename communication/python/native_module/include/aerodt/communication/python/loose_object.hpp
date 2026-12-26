#pragma once

// The tests put a types.SimpleNamespace in the place of an aircraft, a permit, a route or an answer. Where the calculation has
// a C++ type, the stand-in becomes a new object of that type:
//
//   AcceptLoose(clearance_class);       // once, after the properties are bound; the type needs a constructor without arguments
//
// `aircraft.clearance = SimpleNamespace(sequence=2, approach_started_s=None)` and a replaced method that answers with
// `SimpleNamespace(granted=False, reason='...')` then work as they are. The names it does not have keep the value they start
// with. It is a copy: what is changed on the stand-in afterwards is not seen. With a name that the type does not have it is
// refused (TypeError).

#include <pybind11/pybind11.h>

#include <memory>
#include <type_traits>
#include <utility>

namespace aerodt::communication::python {

struct LooseObject {
  pybind11::object given;
};

}  // namespace aerodt::communication::python

namespace pybind11::detail {
template <>
struct type_caster<aerodt::communication::python::LooseObject> {
  PYBIND11_TYPE_CASTER(aerodt::communication::python::LooseObject, const_name("types.SimpleNamespace"));
  bool load(handle source, bool) {
    if (!source || !type::handle_of(source).is(module_::import("types").attr("SimpleNamespace"))) return false;
    value.given = reinterpret_borrow<object>(source);
    return true;
  }
  static handle cast(const aerodt::communication::python::LooseObject& loose, return_value_policy, handle) {
    return loose.given.inc_ref();
  }
};
}  // namespace pybind11::detail

namespace aerodt::communication::python {

template <typename Type, typename... Options>
void AcceptLoose(pybind11::class_<Type, Options...>& type) {
  static_assert(std::is_default_constructible_v<Type>);
  type.def(pybind11::init([](const LooseObject& loose) {
    auto made = std::make_shared<Type>();
    const pybind11::object face = pybind11::cast(made);
    for (auto item : pybind11::dict(loose.given.attr("__dict__"))) pybind11::setattr(face, item.first, item.second);
    return made;
  }));
  pybind11::implicitly_convertible<LooseObject, Type>();
}

}  // namespace aerodt::communication::python
