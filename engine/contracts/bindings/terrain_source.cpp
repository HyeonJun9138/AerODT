#include "aerodt/engine/contracts/terrain_source.hpp"

#include <pybind11/numpy.h>

#include <algorithm>
#include <cstdint>
#include <memory>
#include <span>
#include <stdexcept>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_terrain.hpp"

using aerodt::engine::contracts::TerrainSource;

namespace {

using Values = py::array_t<double, py::array::c_style | py::array::forcecast>;
using Answers = std::tuple<Values, Values>;  // heights and coverages

// Fewer places than this are answered before another thread could make use of the interpreter.
constexpr py::ssize_t kWorthTheLock = 1000;

// Two new arrays of this shape, filled by `ask(heights, coverages)`.
template <typename Ask>
[[nodiscard]] Answers Answer(const std::vector<py::ssize_t>& shape, Ask ask) {
  Values heights(shape);
  Values coverages(shape);
  const std::span<double> height(heights.mutable_data(), static_cast<std::size_t>(heights.size()));
  const std::span<double> coverage(coverages.mutable_data(), height.size());
  if (heights.size() < kWorthTheLock) {
    ask(height, coverage);
  } else {
    const py::gil_scoped_release unlocked;
    ask(height, coverage);
  }
  return {std::move(heights), std::move(coverages)};
}

[[nodiscard]] std::span<const double> SpanOf(const Values& values) {
  return {values.data(), static_cast<std::size_t>(values.size())};
}

[[nodiscard]] Answers SampleMany(const TerrainSource& source, const py::object& longitudes, const py::object& latitudes) {
  const Values lon(longitudes);
  const Values lat(latitudes);
  if (lon.ndim() == 0 || lat.ndim() == 0) throw py::type_error("sample_many takes lists of places; sample takes one");
  const std::vector<py::ssize_t> shape(lon.shape(), lon.shape() + lon.ndim());
  if (!std::equal(shape.begin(), shape.end(), lat.shape(), lat.shape() + lat.ndim())) {
    throw std::invalid_argument("longitudes and latitudes differ in shape");
  }
  return Answer(shape, [&source, x = SpanOf(lon), y = SpanOf(lat)](std::span<double> heights, std::span<double> coverages) {
    source.SampleMany(x, y, heights, coverages);
  });
}

[[nodiscard]] Answers SampleGrid(const TerrainSource& source, const py::object& longitudes, const py::object& latitudes) {
  const Values lon(longitudes);
  const Values lat(latitudes);
  if (lon.ndim() != 1 || lat.ndim() != 1) {
    throw std::invalid_argument("sample_grid takes a list of meridians and one of parallels");
  }
  const std::vector<py::ssize_t> shape{lat.size(), lon.size()};
  return Answer(shape, [&source, x = SpanOf(lon), y = SpanOf(lat)](std::span<double> heights, std::span<double> coverages) {
    source.SampleGrid(x, y, heights, coverages);
  });
}

}  // namespace

// What Python can ask of every source, whichever class it is.
AERODT_PYTHON_BINDING(terrain_source) {
  py::class_<TerrainSource, std::shared_ptr<TerrainSource>>(module, "TerrainSource")
      .def("sample", [](const TerrainSource& source, double lon, double lat) {
        const auto [height, coverage] = source.Sample(lon, lat);
        return std::tuple(height, coverage);
      }, py::arg("lon"), py::arg("lat"), "Return (ellipsoidal metres, coverage weight); missing is (0, 0).")
      .def("sample_many", &SampleMany, py::arg("lons"), py::arg("lats"),
           "(heights, weights) as float64 arrays for the given points; sample() per point.")
      .def("sample_grid", &SampleGrid, py::arg("lons"), py::arg("lats"),
           "sample_many() for every crossing of these meridians and parallels: arrays of len(lats) rows and len(lons) columns.")
      .def("terrain_window", [](const TerrainSource& source, std::int64_t south, std::int64_t north, std::int64_t west,
                                std::int64_t east, double scale) {
        const auto [height, missing] = source.PeakIn({south, north, west, east, scale});
        return std::tuple(height, missing);
      }, py::arg("south"), py::arg("north"), py::arg("west"), py::arg("east"), py::arg("scale"),
           "Return the maximum and any missing coverage over inclusive grid indices.")
      .def_property_readonly("is_python", &TerrainSource::IsPython);
  module.def("elevation_source", [](const py::object& elevation) {
    return std::const_pointer_cast<TerrainSource>(aerodt::communication::python::ElevationFrom(elevation));
  }, py::arg("elevation"), "The source behind what the day engine takes as its `elevation`, or None.");
}
