#include <memory>
#include <tuple>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/number_arrays.hpp"
#include "aerodt/engine/contracts/landing_assist.hpp"

namespace contracts = aerodt::engine::contracts;
using aerodt::communication::python::Locked;
using contracts::PadGeometry;
using contracts::SensorSweep;

namespace {

template <typename Number>
using Array = py::array_t<Number, py::array::c_style | py::array::forcecast>;

[[nodiscard]] std::unique_ptr<SensorSweep> MakeSweep(std::string sensor_id, double measured_s, double delivered_s,
                                                     std::tuple<double, double, double> origin, const Array<float>& points,
                                                     const std::optional<Array<std::int32_t>>& truth_ids) {
  if (points.ndim() != 2 || points.shape(1) != 3) throw std::invalid_argument("points need the shape (n, 3)");
  auto sweep = std::make_unique<SensorSweep>();
  sweep->sensor_id = std::move(sensor_id);
  sweep->measured_s = measured_s;
  sweep->delivered_s = delivered_s;
  sweep->origin = {std::get<0>(origin), std::get<1>(origin), std::get<2>(origin)};
  const auto rows = points.unchecked<2>();
  sweep->points.reserve(static_cast<std::size_t>(rows.shape(0)));
  for (py::ssize_t i = 0; i < rows.shape(0); ++i) sweep->points.push_back({rows(i, 0), rows(i, 1), rows(i, 2)});
  if (truth_ids) sweep->truth_ids.emplace(truth_ids->data(), truth_ids->data() + truth_ids->size());
  return sweep;
}

}  // namespace

AERODT_PYTHON_BINDING(contracts_landing_assist) {
  py::class_<PadGeometry, std::shared_ptr<PadGeometry>>(
      module, "PadGeometry", "The pad and the deck round it, as the map (the vertiport's own twin) knows them.")
      .def(py::init([](double tlof_radius_m, double fato_radius_m, double safety_radius_m,
                       std::tuple<double, double, double, double> deck_bounds_m, double deck_height_m, double vehicle_d_m) {
             const auto [x_min, x_max, y_min, y_max] = deck_bounds_m;
             return PadGeometry{tlof_radius_m, fato_radius_m, safety_radius_m, {x_min, x_max, y_min, y_max},
                                deck_height_m, vehicle_d_m};
           }),
           py::arg("tlof_radius_m"), py::arg("fato_radius_m"), py::arg("safety_radius_m"), py::arg("deck_bounds_m"),
           py::arg("deck_height_m"), py::arg("vehicle_d_m"))
      .def_readonly("tlof_radius_m", &PadGeometry::tlof_radius_m)
      .def_readonly("fato_radius_m", &PadGeometry::fato_radius_m)
      .def_readonly("safety_radius_m", &PadGeometry::safety_radius_m)
      .def_property_readonly("deck_bounds_m",
                             [](const PadGeometry& pad) {
                               const auto& [x_min, x_max, y_min, y_max] = pad.deck_bounds_m;
                               return std::tuple(x_min, x_max, y_min, y_max);
                             })
      .def_readonly("deck_height_m", &PadGeometry::deck_height_m)
      .def_readonly("vehicle_d_m", &PadGeometry::vehicle_d_m);

  py::class_<SensorSweep, std::shared_ptr<SensorSweep>>(module, "SensorSweep", "One sensor's returns from one sample time.")
      .def(py::init(&MakeSweep), py::arg("sensor_id"), py::arg("measured_s"), py::arg("delivered_s"), py::arg("origin"),
           py::arg("points"), py::arg("truth_ids") = py::none())
      .def_readonly("sensor_id", &SensorSweep::sensor_id)
      .def_readonly("measured_s", &SensorSweep::measured_s)
      .def_readonly("delivered_s", &SensorSweep::delivered_s)
      .def_property_readonly(
          "origin", [](const SensorSweep& sweep) { return std::tuple(sweep.origin.x, sweep.origin.y, sweep.origin.z); })
      .def_property_readonly(
          "points",
          [](const py::object& self) {
            const auto& points = self.cast<const SensorSweep&>().points;
            const auto rows = static_cast<py::ssize_t>(points.size());
            return Locked(Array<float>({rows, py::ssize_t{3}}, reinterpret_cast<const float*>(points.data()), self));
          })
      .def_property_readonly("truth_ids", [](const py::object& self) -> std::optional<Array<std::int32_t>> {
        const auto& ids = self.cast<const SensorSweep&>().truth_ids;
        if (!ids) return std::nullopt;
        return Locked(Array<std::int32_t>(static_cast<py::ssize_t>(ids->size()), ids->data(), self));
      });
}
