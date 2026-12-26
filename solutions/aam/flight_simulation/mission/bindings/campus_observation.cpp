#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "campus_binding.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;
using aerodt::engine::simulation::CampusStreetTraffic;

namespace {

using Held = PythonFlight<CampusObservationFlight>;

// The same objects when there is nothing to move.
[[nodiscard]] py::tuple Clearance(const py::object& points, const py::object& chainage, const py::object& offsets) {
  if (!Truthy(offsets)) return py::make_tuple(points, chainage);
  std::vector<LateralOffset> profile;
  for (const PlanPoint& pair : PlanPointsFrom(offsets)) profile.push_back({pair.north_m, pair.east_m});
  const auto [moved, along] = ClearanceCourse(PlanPointsFrom(points), Reals(chainage), profile);
  py::tuple line(moved.size());
  for (std::size_t i = 0; i < moved.size(); ++i) line[i] = py::make_tuple(moved[i].north_m, moved[i].east_m);
  return py::make_tuple(line, py::tuple(py::cast(along)));
}

void CheckLayout(const py::object& layout, const py::object& site, const py::object& launch) {
  static const Key kPads("pads"), kSymbol("symbol"), kNorth("north_m"), kEast("east_m"), kSide("side_m"), kHeading("heading_deg");
  static const Key kPaved("paved"), kPoints("points");
  std::vector<LandingMark> marks;
  const Items pads(Field(layout, kPads));
  for (std::size_t i = 0; i < pads.Size(); ++i) {
    marks.push_back({std::string(Text(Field(pads[i], kSymbol))),
                     {Real(Field(pads[i], kNorth)), Real(Field(pads[i], kEast))},
                     Real(Field(pads[i], kSide)),
                     Real(Field(pads[i], kHeading))});
  }
  std::vector<std::vector<PlanPoint>> paved;
  const Items areas(Field(site, kPaved));
  for (std::size_t i = 0; i < areas.Size(); ++i) paved.push_back(PlanPointsFrom(Field(areas[i], kPoints)));
  ValidateLandingLayout(LandingSiteFrom(layout), marks, paved, PlanPointFrom(launch));
}

// The bounds of each building with its record in the site.
[[nodiscard]] py::list BuildingBounds(const Held& self) {
  static const Key kBuildings("buildings");
  py::list rows;
  const auto& roofs = self.flight->Field().Roofs();
  if (roofs.empty()) return rows;
  const Items buildings(Field(self.given.site, kBuildings));
  for (const FlyingField::Roof& roof : roofs) {
    const auto& bounds = roof.bounds;
    rows.append(py::make_tuple(buildings[roof.building], bounds.south_m, bounds.north_m, bounds.west_m, bounds.east_m));
  }
  return rows;
}

}  // namespace

AERODT_PYTHON_BINDING(campus_observation, "velocity_runtime", "campus_street_traffic") {
  module.def("clearance_course", &Clearance, py::arg("points"), py::arg("chainage"), py::arg("offsets"));
  module.def("validate_landing_layout", &CheckLayout, py::arg("layout"), py::arg("site"), py::arg("launch"));

  py::class_<Held> type(module, "CampusObservationFlight",
                        "A flight along a mapped street of the campus (campus_observation_flight.hpp).");
  type.def(py::init([](const py::object& runtime, const py::object& site, const py::object& profile, const py::object& scenario,
                       const py::object& course, std::shared_ptr<CampusStreetTraffic> traffic, const py::object& wind_ned_mps,
                       const py::object& response, const std::string& mode, const py::object& logger) {
             CampusFlightOptions options = CampusOptionsFrom(mode, logger, course, wind_ned_mps, response);
             options.traffic = std::move(traffic);
             auto flight = std::make_unique<ShownInPython<CampusObservationFlight>>(
                 CameraDroneRuntimeFrom(runtime), SiteFrom(site), ProfileFrom(profile), ScenarioFrom(scenario), std::move(options));
             return HoldFlight<CampusObservationFlight>({runtime, site, profile, scenario, logger, course}, std::move(flight));
           }),
           py::arg("runtime"), py::arg("site"), py::arg("profile"), py::arg("scenario"), py::kw_only(), py::arg("course"),
           py::arg("traffic") = py::none(), py::arg("wind_ned_mps") = py::make_tuple(0.0, 0.0, 0.0),
           py::arg("response") = py::none(), py::arg("mode") = "normal", py::arg("logger") = py::none());
  DefineFlight(type);
  type.def("start_airborne", [](Held& self) { self.flight->StartAirborne(); })
      .def_property_readonly("course", [](const Held& self) { return self.given.course; })
      .def_property_readonly("segment", [](const Held& self) { return self.flight->Segment(); })
      .def_property_readonly("travel_m", [](const Held& self) { return self.flight->TravelM(); })
      .def_property(
          "forecasting", [](const Held& self) { return self.flight->Forecasting(); },
          [](Held& self, bool forecasting) { self.flight->SetForecasting(forecasting); })
      // For the tests of the forecast.
      .def("_obstacle_at",
           [](const Held& self, double north, double east, double altitude) {
             return self.flight->Field().ObstacleAt(north, east, altitude, self.flight->Reach());
           })
      .def_property_readonly("building_bounds", &BuildingBounds);
}
