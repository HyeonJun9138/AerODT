#pragma once

// A route key is a text or a nested tuple of texts, numbers and None in Python, the walk to or from an aircraft a dict.

#include <pybind11/pybind11.h>

#include <memory>

#include "aerodt/engine/simulation/mission_phases.hpp"
#include "aerodt/engine/simulation/route_key.hpp"

namespace aerodt::communication::python {

[[nodiscard]] engine::simulation::RouteKey ToRouteKey(pybind11::handle source);  // TypeError for anything else
[[nodiscard]] pybind11::object FromRouteKey(const engine::simulation::RouteKey& key);

// The walk as the plan drew it, the same dict at every look. None for null.
[[nodiscard]] std::shared_ptr<const engine::simulation::PassengerWalk> ToWalk(pybind11::handle source);
[[nodiscard]] pybind11::object FromWalk(const std::shared_ptr<const engine::simulation::PassengerWalk>& walk);

}  // namespace aerodt::communication::python

namespace pybind11::detail {

template <>
struct type_caster<aerodt::engine::simulation::RouteKey> {
  PYBIND11_TYPE_CASTER(aerodt::engine::simulation::RouteKey, const_name("tuple"));

  bool load(handle source, bool) {
    value = aerodt::communication::python::ToRouteKey(source);
    return true;
  }
  static handle cast(const aerodt::engine::simulation::RouteKey& key, return_value_policy, handle) {
    return aerodt::communication::python::FromRouteKey(key).release();
  }
};

}  // namespace pybind11::detail
