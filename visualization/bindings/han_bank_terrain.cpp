#include "aerodt/visualization/han_bank_terrain.hpp"

#include <pybind11/numpy.h>

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <initializer_list>
#include <memory>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_terrain.hpp"

using aerodt::visualization::HanBankTerrain;
using aerodt::visualization::HanShore;

namespace {

using Values = py::array_t<double, py::array::c_style | py::array::forcecast>;
using Marks = py::array_t<bool, py::array::c_style | py::array::forcecast>;

template <typename Array>
[[nodiscard]] auto SpanOf(const Array& values) {
  return std::span(values.data(), static_cast<std::size_t>(values.size()));
}

void RequireShape(const py::array& like, std::initializer_list<const py::array*> others) {
  for (const py::array* other : others) {
    if (!std::equal(like.shape(), like.shape() + like.ndim(), other->shape(), other->shape() + other->ndim())) {
      throw std::invalid_argument("heights, marks and distances differ in shape");
    }
  }
}

// `raw` itself where nothing is to be levelled.
[[nodiscard]] py::object BankProfile(const py::object& raw, const Marks& valid, const Values& distance) {
  static_assert(sizeof(bool) == sizeof(std::uint8_t));
  const Values heights(raw);
  if (heights.ndim() != 2) throw std::invalid_argument("bank_profile takes rows and columns of heights");
  RequireShape(heights, {&valid, &distance});
  const std::span known(reinterpret_cast<const std::uint8_t*>(valid.data()), static_cast<std::size_t>(valid.size()));
  const auto levelled = aerodt::visualization::BankProfile({static_cast<std::size_t>(heights.shape(0)),
                                                            static_cast<std::size_t>(heights.shape(1)), SpanOf(heights), known,
                                                            SpanOf(distance)});
  if (!levelled) return raw;
  Values result({heights.shape(0), heights.shape(1)});
  std::ranges::copy(*levelled, result.mutable_data());
  return std::move(result);
}

// A text or a pathlib.Path.
[[nodiscard]] std::filesystem::path PathOf(const py::object& path) {
  const auto text = py::reinterpret_steal<py::object>(PyOS_FSPath(path.ptr()));
  if (!text) throw py::error_already_set();
  const auto utf8 = text.cast<std::string>();
  return {std::u8string(utf8.begin(), utf8.end())};
}

[[nodiscard]] std::shared_ptr<HanBankTerrain> Load(const py::object& source, const py::object& path) {
  std::optional<HanShore> shore = HanShore::Read(PathOf(path));
  if (!shore) return nullptr;
  return std::make_shared<HanBankTerrain>(aerodt::communication::python::TerrainFrom(source), std::move(*shore));
}

void Apply(const HanBankTerrain& banks, const Values& longitudes, const Values& latitudes,
           py::array_t<double, py::array::c_style> heights, const Values& coverages) {
  RequireShape(heights, {&longitudes, &latitudes, &coverages});
  const std::span<double> moved(heights.mutable_data(), static_cast<std::size_t>(heights.size()));
  const py::gil_scoped_release unlocked;
  banks.Apply(SpanOf(longitudes), SpanOf(latitudes), moved, SpanOf(coverages));
}

}  // namespace

AERODT_PYTHON_BINDING(han_bank_terrain, "terrain_source") {
  py::class_<HanBankTerrain, std::shared_ptr<HanBankTerrain>>(module, "HanBankTerrain")
      .def_static("load", &Load, py::arg("dem"), py::arg("path"),
                  "The banks for the heights of `dem`, or None when the picture of the shore line is missing or damaged.")
      .def_property_readonly("version", &HanBankTerrain::Version)
      .def("apply", &Apply, py::arg("lons"), py::arg("lats"), py::arg("heights").noconvert(), py::arg("weights"),
           "Levels `heights`, a float64 array, in place.");
  module.def("bank_profile", &BankProfile, py::arg("raw"), py::arg("valid"), py::arg("distance"),
             "The heights of a grid with both sides of the shore line levelled.");
}
