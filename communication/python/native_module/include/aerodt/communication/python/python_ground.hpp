#pragma once

// What a survey of heights is handed to read a whole window of the terrain's posts with. One that fails knows nothing,
// because terrain never stops a day.

#include <pybind11/pybind11.h>

#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_terrain.hpp"
#include "aerodt/engine/contracts/terrain_source.hpp"
#include "aerodt/engine/simulation/route_clearance.hpp"

namespace aerodt::communication::python {

// A function that a survey asks for as long as it lives, on whichever thread that is.
[[nodiscard]] inline std::shared_ptr<const HeldObject> Keep(const pybind11::object& function) {
  return std::make_shared<const HeldObject>(function);
}

// The C++ source whose own `terrain_window` this is, so that it is asked without Python. Not one that asks objects of Python
// itself: what those raise is told apart below.
[[nodiscard]] inline std::shared_ptr<const engine::contracts::TerrainSource> WindowSourceOf(
    const pybind11::object& terrain_window) {
  PyObject* const method = terrain_window.ptr();
  if (!PyMethod_Check(method) || !PyCFunction_Check(PyMethod_GET_FUNCTION(method))) return nullptr;
  if (terrain_window.attr("__name__").cast<std::string>() != "terrain_window") return nullptr;
  const auto owner = pybind11::reinterpret_borrow<pybind11::object>(PyMethod_GET_SELF(method));
  if (!pybind11::isinstance<engine::contracts::TerrainSource>(owner)) return nullptr;
  auto source = TerrainFrom(owner);
  return source->IsPython() ? nullptr : source;
}

// One that is not installed, has no such method or cannot read its files is one that cannot be used.
[[nodiscard]] inline engine::simulation::TerrainWindow WindowFrom(const pybind11::object& terrain_window) {
  if (terrain_window.is_none()) return {};
  if (auto source = WindowSourceOf(terrain_window)) return engine::simulation::WindowOf(std::move(source));
  return [read = Keep(terrain_window)](
             const engine::contracts::PostWindow& window) -> std::optional<engine::contracts::TerrainPeak> {
    const pybind11::gil_scoped_acquire lock;
    try {
      const auto [height, missing] = read->Get()(window.south, window.north, window.west, window.east, window.posts_per_degree)
                                         .cast<std::pair<double, bool>>();
      return engine::contracts::TerrainPeak{height, missing};
    } catch (pybind11::error_already_set& problem) {
      for (PyObject* const kind : {PyExc_ImportError, PyExc_AttributeError, PyExc_OSError, PyExc_ValueError}) {
        if (problem.matches(kind)) return std::nullopt;
      }
      ThrowPythonError(std::move(problem));
    }
  };
}

}  // namespace aerodt::communication::python
