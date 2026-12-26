#include "aerodt/models/sebitseom.hpp"

#include <tuple>
#include <utility>

#include "aerodt/communication/python/binding.hpp"

using aerodt::models::FloatingIsland;

namespace {

using Profile = std::vector<std::pair<double, double>>;  // height, fraction of the platform's radius

[[nodiscard]] FloatingIsland IslandFrom(std::string name, double north, double east, double height, double heading, double a, double b,
                                        const Profile& profile) {
  std::vector<FloatingIsland::Ring> rings;
  for (const auto& [level, fraction] : profile) rings.push_back({level, fraction});
  return FloatingIsland(std::move(name), north, east, height, heading, a, b, std::move(rings));
}

[[nodiscard]] py::tuple ProfileOf(const FloatingIsland& island) {
  py::list rings;
  for (const auto& ring : island.Profile()) rings.append(py::make_tuple(ring.height_m, ring.fraction));
  return py::tuple(rings);
}

}  // namespace

AERODT_PYTHON_BINDING(sebitseom) {
  py::class_<FloatingIsland>(module, "Island")
      .def(py::init(&IslandFrom), py::arg("NAME"), py::arg("NORTH"), py::arg("EAST"), py::arg("HEIGHT"), py::arg("heading"), py::arg("a"),
           py::arg("b"), py::arg("profile"))
      .def_property_readonly("NAME", &FloatingIsland::Name)
      .def_property_readonly("NORTH", &FloatingIsland::NorthM)
      .def_property_readonly("EAST", &FloatingIsland::EastM)
      .def_property_readonly("HEIGHT", &FloatingIsland::HeightM)
      .def_property_readonly("heading", &FloatingIsland::HeadingDeg)
      .def_property_readonly("a", &FloatingIsland::HalfLengthM)
      .def_property_readonly("b", &FloatingIsland::HalfWidthM)
      .def_property_readonly("profile", &ProfileOf)
      .def("plan_bounds", [](const FloatingIsland& self) {
        const auto bounds = *self.Bounds();
        return std::tuple(bounds.south_m, bounds.north_m, bounds.west_m, bounds.east_m);
      })
      .def("scale", &FloatingIsland::Scale, py::arg("theta"))
      .def("touches", &FloatingIsland::Touches, py::arg("north"), py::arg("east"), py::arg("bottom"), py::arg("top"), py::arg("radius"));
  py::list islands;
  for (const FloatingIsland& island : aerodt::models::SebitseomIslands()) islands.append(py::cast(island));
  module.attr("ISLANDS") = py::tuple(islands);
}
