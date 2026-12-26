#pragma once

// Terrain that a binding is handed: a source written in C++ as it is, or a Python object made into one.
//
//   module.def("survey", [](const py::object& terrain) { return Survey(TerrainFrom(terrain)); });
//
// The binding names "terrain_source" among the submodules it needs. None stays "no terrain", a null pointer.
// A C++ source is shared with Python, not copied, and it is asked without Python.

#include <pybind11/numpy.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <memory>
#include <span>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/engine/contracts/terrain_source.hpp"

namespace aerodt::communication::python {

// A Python object that answers instead of a C++ source.
class PythonAnswers : public engine::contracts::TerrainSource {
 public:
  explicit PythonAnswers(pybind11::object source) : source_(std::move(source)) {}

  [[nodiscard]] bool IsPython() const final { return true; }

 protected:
  HeldObject source_;
};

// An object with `sample(longitude, latitude)` and, when it has one, `sample_many(longitudes, latitudes)`: the
// stand-ins of tests and readers of other formats. What goes wrong in it is passed on.
class PythonTerrain final : public PythonAnswers {
 public:
  using PythonAnswers::PythonAnswers;

  [[nodiscard]] engine::contracts::TerrainSample Sample(double longitude_deg, double latitude_deg) const override {
    const pybind11::gil_scoped_acquire lock;
    const auto [height, coverage] = source_.Get().attr("sample")(longitude_deg, latitude_deg).cast<std::pair<double, double>>();
    return {height, coverage};
  }

  void SampleMany(std::span<const double> longitude_deg, std::span<const double> latitude_deg, std::span<double> height_m,
                  std::span<double> coverage) const override {
    const pybind11::gil_scoped_acquire lock;
    if (!pybind11::hasattr(source_.Get(), "sample_many")) {
      TerrainSource::SampleMany(longitude_deg, latitude_deg, height_m, coverage);
      return;
    }
    using Values = pybind11::array_t<double, pybind11::array::c_style | pybind11::array::forcecast>;
    const auto count = static_cast<pybind11::ssize_t>(longitude_deg.size());
    const auto [heights, coverages] =
        source_.Get().attr("sample_many")(Values(count, longitude_deg.data()), Values(count, latitude_deg.data()))
            .cast<std::pair<Values, Values>>();
    if (heights.size() != count || coverages.size() != count) {
      throw std::invalid_argument("sample_many answered another number of places");
    }
    std::copy_n(heights.data(), height_m.size(), height_m.begin());
    std::copy_n(coverages.data(), coverage.size(), coverage.begin());
  }
};

// A function `elevation(longitude, latitude)` that answers a height or a pair of height and coverage. Anything else
// it does, an error included, means that nothing is known there: terrain is optional and never stops a day.
class PythonElevation final : public PythonAnswers {
 public:
  using PythonAnswers::PythonAnswers;

  [[nodiscard]] engine::contracts::TerrainSample Sample(double longitude_deg, double latitude_deg) const override {
    const pybind11::gil_scoped_acquire lock;
    try {
      pybind11::object answer = source_.Get()(longitude_deg, latitude_deg);
      double coverage = 1.0;
      if (pybind11::isinstance<pybind11::tuple>(answer) || pybind11::isinstance<pybind11::list>(answer)) {
        const auto pair = pybind11::reinterpret_borrow<pybind11::sequence>(answer);
        if (pair.size() < 2) return {};
        coverage = pybind11::float_(pybind11::object(pair[1]));
        answer = pair[0];
      }
      const double height = pybind11::float_(answer);
      if (coverage == 0 || !std::isfinite(height)) return {};
      return {height, coverage};
    } catch (const pybind11::error_already_set& problem) {
      if (!problem.matches(PyExc_Exception)) throw;  // somebody wants the program to stop
      return {};
    }
  }
};

// What a calculation that reads terrain packages takes: an object with `sample`.
[[nodiscard]] inline std::shared_ptr<const engine::contracts::TerrainSource> TerrainFrom(const pybind11::object& source) {
  if (source.is_none()) return nullptr;
  if (pybind11::isinstance<engine::contracts::TerrainSource>(source)) {
    return source.cast<std::shared_ptr<engine::contracts::TerrainSource>>();
  }
  return std::make_shared<PythonTerrain>(source);
}

// What the day engine takes as its `elevation`: a function of longitude and latitude. A C++ source is one, and so is
// `sample` of one. A C++ source that asks an object of Python itself is called like any other function: what that object
// raises must not stop a day either.
[[nodiscard]] inline std::shared_ptr<const engine::contracts::TerrainSource> ElevationFrom(const pybind11::object& elevation) {
  if (elevation.is_none()) return nullptr;
  pybind11::object owner = elevation;
  if (PyMethod_Check(elevation.ptr()) && PyCFunction_Check(PyMethod_GET_FUNCTION(elevation.ptr())) &&
      elevation.attr("__name__").cast<std::string>() == "sample") {
    owner = pybind11::reinterpret_borrow<pybind11::object>(PyMethod_GET_SELF(elevation.ptr()));
  }
  if (pybind11::isinstance<engine::contracts::TerrainSource>(owner)) {
    auto source = TerrainFrom(owner);
    if (!source->IsPython()) return source;
  }
  return std::make_shared<PythonElevation>(elevation);
}

}  // namespace aerodt::communication::python
