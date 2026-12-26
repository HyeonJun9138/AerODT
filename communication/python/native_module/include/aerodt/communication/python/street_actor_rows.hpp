#pragma once

// The road users of the campus (engine/simulation/campus_street_traffic.hpp) as Python knows them: a dict for each of them.
// Only for bindings that have that header.

#include <pybind11/pybind11.h>

#include <cstddef>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/engine/simulation/campus_street_traffic.hpp"

namespace aerodt::communication::python {

[[nodiscard]] inline pybind11::list StreetActorRows(const std::vector<engine::simulation::StreetActor>& actors) {
  struct ValueFace {
    pybind11::object operator()(std::string_view text) const { return pybind11::str(text.data(), text.size()); }
    pybind11::object operator()(int whole) const { return pybind11::int_(whole); }
    pybind11::object operator()(double real) const { return pybind11::float_(real); }
  };
  static const std::vector<Key> names = [] {
    std::vector<Key> keys;
    for (const std::string_view name : engine::simulation::kStreetActorFields) keys.emplace_back(name.data());
    return keys;
  }();
  pybind11::list rows(actors.size());
  for (std::size_t i = 0; i < actors.size(); ++i) {
    pybind11::dict row;
    ForEachField(actors[i], [&row](engine::simulation::StreetActorField field, const auto& value) {
      if (PyDict_SetItem(row.ptr(), names[static_cast<std::size_t>(field)].ptr(), ValueFace{}(value).ptr()) != 0) {
        throw pybind11::error_already_set();
      }
    });
    rows[i] = std::move(row);
  }
  return rows;
}

}  // namespace aerodt::communication::python
