#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "flight_binding.hpp"

#include "aerodt/solutions/aam/flight_simulation/drone_flight.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;

namespace {

using Held = PythonFlight<DroneFlight>;

[[nodiscard]] std::unique_ptr<Held> OpenFlight(const py::object& runtime, const py::object& site, const py::object& profile,
                                               const py::object& scenario, const std::string& mode, const py::object& logger,
                                               bool fixed_area, const std::shared_ptr<FlightSurroundings>& surroundings) {
  const std::optional<PilotMode> known = PilotModeOf(mode);
  if (!known) throw std::invalid_argument("비행 모드를 선택하세요.");
  FlightOptions options{.mode = *known, .log = FlightLogFrom(logger), .fixed_area = fixed_area, .surroundings = surroundings};
  auto flight = std::make_unique<DroneFlight>(VelocityRuntimeFrom(runtime), SiteFrom(site), ProfileFrom(profile),
                                              ScenarioFrom(scenario), std::move(options));
  return HoldFlight(FlightObjects{runtime, site, profile, scenario, logger}, std::move(flight));
}

// The level of each roof over the pad, by the identity of the building's record in the site.
[[nodiscard]] py::dict RoofTops(const Held& self) {
  static const Key kBuildings("buildings");
  py::dict tops;
  const auto& roofs = self.flight->Field().Roofs();
  if (roofs.empty()) return tops;
  const Items buildings(Field(self.given.site, kBuildings));
  for (const FlyingField::Roof& roof : roofs) {
    tops[py::int_(reinterpret_cast<std::uintptr_t>(buildings[roof.building].ptr()))] = roof.top_m;
  }
  return tops;
}

}  // namespace

AERODT_PYTHON_BINDING(mission_flight, "velocity_runtime", "places") {
  module.attr("GROUND_RIDE_M") = kGroundRideM;
  module.attr("RETURN_MARGIN_M") = kReturnMarginM;
  py::class_<Held> type(module, "DroneFlight", "A flight of an aircraft that hovers (drone_flight.hpp).");
  type.def(py::init(&OpenFlight), py::arg("runtime"), py::arg("site"), py::arg("profile"), py::arg("scenario"), py::kw_only(),
           py::arg("mode") = "normal", py::arg("logger") = py::none(), py::arg("fixed_area") = false,
           py::arg("surroundings") = py::none());
  DefineFlight(type);
  type.def_property_readonly("return_altitude_m", [](const Held& self) { return self.flight->ReturnAltitudeM(); })
      .def_property_readonly("roof_clearance_m", [](const Held& self) { return self.flight->RoofClearanceM(); })
      .def_property_readonly("ceiling_m", [](const Held& self) { return self.flight->CeilingM(); });

  // For the tests of the field under a flight.
  type.def("_ground_rise",
           [](const Held& self, double north, double east) { return self.flight->Field().GroundRise(north, east); })
      .def("_obstacle_at",
           [](const Held& self, double north, double east, double altitude) {
             return self.flight->Field().ObstacleAt(north, east, altitude, self.flight->Reach());
           })
      .def("_clear_way_home",
           [](const Held& self, const py::object& state) {
             static const Key kNorth("north_m"), kEast("east_m");
             return self.flight->ClearWayHome(Real(Field(state, kNorth)), Real(Field(state, kEast)));
           })
      .def_property_readonly("roof_tops", &RoofTops)
      .def_property_readonly("terrain",
                             [](const Held& self) {
                               return self.flight->Field().Site().terrain ? py::object(py::bool_(true))
                                                                          : py::object(py::none());
                             })
      // Whether a long register is searched by squares: anything but None. None makes it go through all of them.
      .def_property(
          "building_cells",
          [](const Held& self) {
            return self.flight->Field().SearchesBySquares() ? py::object(py::bool_(true)) : py::object(py::none());
          },
          [](Held& self, const py::none&) { self.flight->Field().SearchOneByOne(); });
}
