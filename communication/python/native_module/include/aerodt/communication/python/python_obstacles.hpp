#pragma once

// Buildings that a binding is handed: a source written in C++ as it is, or a Python object made into one.
//
//   module.def("clearance", [](const py::object& obstacles) { return RouteClearance(ObstaclesFrom(obstacles)); });
//
// The binding names "obstacle_source" among the submodules it needs. None stays "no buildings", a null pointer. A C++
// source is shared with Python, not copied, and it is asked without Python.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <memory>
#include <optional>
#include <utility>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/engine/contracts/obstacle_source.hpp"

namespace aerodt::communication::python {

// Whether a gap in what this object knows matters. One that does not say so has none that does.
[[nodiscard]] inline bool RequiresCoverage(const pybind11::object& source) {
  return Truthy(pybind11::getattr(source, "require_coverage", pybind11::bool_(false)));
}

// An object with `top_agl(latitude, longitude, radius_m)` that answers a number or None: the stand-ins of the tests. What
// goes wrong in it is passed on (python_object.hpp says how).
class PythonObstacles final : public engine::contracts::ObstacleSource {
 public:
  explicit PythonObstacles(pybind11::object source)
      : source_(std::move(source)), require_coverage_(RequiresCoverage(source_.Get())) {}

  [[nodiscard]] std::optional<double> TopAgl(double latitude_deg, double longitude_deg, double radius_m) const override {
    const pybind11::gil_scoped_acquire lock;
    return CallPython<std::optional<double>>("top_agl", source_.Get().attr("top_agl"), latitude_deg, longitude_deg, radius_m);
  }
  [[nodiscard]] bool RequireCoverage() const override { return require_coverage_; }
  [[nodiscard]] bool IsPython() const override { return true; }

 private:
  HeldObject source_;
  bool require_coverage_{};
};

[[nodiscard]] inline std::shared_ptr<const engine::contracts::ObstacleSource> ObstaclesFrom(const pybind11::object& source) {
  using engine::contracts::ObstacleSource;
  if (source.is_none()) return nullptr;
  if (pybind11::isinstance<ObstacleSource>(source)) {
    // A class or a test that put something of its own in the place of the C++ function or value wants that asked.
    const auto native = source.cast<std::shared_ptr<ObstacleSource>>();
    const pybind11::object question = source.attr("top_agl");
    if (PyMethod_Check(question.ptr()) && PyCFunction_Check(PyMethod_GET_FUNCTION(question.ptr())) &&
        RequiresCoverage(source) == native->RequireCoverage()) {
      return native;
    }
  }
  return std::make_shared<PythonObstacles>(source);
}

}  // namespace aerodt::communication::python
