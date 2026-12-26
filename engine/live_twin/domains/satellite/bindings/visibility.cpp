#include "aerodt/engine/live_twin/satellite/visibility.hpp"

#include <cmath>
#include <limits>
#include <optional>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/view_box.hpp"

namespace satellite = aerodt::engine::live_twin::satellite;

namespace {

constexpr double kUnknown = std::numeric_limits<double>::quiet_NaN();

// A place that is not finite is the farthest from any view, so then the sides of the view are not looked at.
[[nodiscard]] satellite::ViewBox SidesFor(const py::object& view, double latitude_deg, double longitude_deg) {
  return std::isfinite(latitude_deg) && std::isfinite(longitude_deg) ? satellite::ReadViewBox(view) : satellite::ViewBox{};
}

}  // namespace

AERODT_PYTHON_BINDING(visibility) {
  module.def("horizon_angle_deg", [](std::optional<double> altitude_m) {
    return satellite::HorizonAngleDeg(altitude_m.value_or(kUnknown));
  }, py::arg("altitude_m").none(true));
  module.def("separation_deg", [](const py::object& view, double latitude_deg, double longitude_deg) {
    return satellite::SeparationDeg(SidesFor(view, latitude_deg, longitude_deg), latitude_deg, longitude_deg);
  }, py::arg("view").none(true), py::arg("latitude_deg"), py::arg("longitude_deg"));
  module.def("over_view", [](const py::object& view, double latitude_deg, double longitude_deg,
                             std::optional<double> altitude_m, double margin_deg) {
    if (!py::bool_(view)) return true;
    return satellite::OverView(SidesFor(view, latitude_deg, longitude_deg), latitude_deg, longitude_deg,
                               altitude_m.value_or(kUnknown), margin_deg);
  }, py::arg("view").none(true), py::arg("latitude_deg"), py::arg("longitude_deg"), py::arg("altitude_m").none(true),
     py::arg("margin_deg") = 0.0);
}
