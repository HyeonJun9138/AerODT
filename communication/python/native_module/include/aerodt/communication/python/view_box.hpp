#pragma once

#include <pybind11/pybind11.h>

#include <optional>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/engine/live_twin/satellite/visibility.hpp"

namespace aerodt::engine::live_twin::satellite {

// The view a display reports: a mapping with lamin, lamax, lomin and lomax. KeyError for a side that is missing.
[[nodiscard]] inline ViewBox ReadViewBox(pybind11::handle view) {
  using communication::python::Key;
  static const Key kLatitudeMin("lamin");
  static const Key kLatitudeMax("lamax");
  static const Key kLongitudeMin("lomin");
  static const Key kLongitudeMax("lomax");
  const auto side = [view](const Key& name) { return communication::python::Real(communication::python::Field(view, name)); };
  ViewBox box;
  box.latitude_min_deg = side(kLatitudeMin);
  box.latitude_max_deg = side(kLatitudeMax);
  box.longitude_min_deg = side(kLongitudeMin);
  box.longitude_max_deg = side(kLongitudeMax);
  return box;
}

// None and an empty mapping are no view at all: everything is over it.
[[nodiscard]] inline std::optional<ViewBox> ReadView(pybind11::handle view) {
  if (!communication::python::Truthy(view)) return std::nullopt;
  return ReadViewBox(view);
}

}  // namespace aerodt::engine::live_twin::satellite
