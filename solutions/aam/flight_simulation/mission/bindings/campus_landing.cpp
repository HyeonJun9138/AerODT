#include <memory>
#include <string>
#include <utility>

#include "campus_binding.hpp"

#include "aerodt/solutions/aam/flight_simulation/campus_landing_flight.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;
using aerodt::engine::simulation::CampusLandingTraffic;

AERODT_PYTHON_BINDING(campus_landing, "velocity_runtime", "campus_street_traffic") {
  using Held = PythonFlight<CampusLandingFlight>;
  py::class_<Held> type(module, "CampusLandingFlight",
                        "A flight over the campus that lands on a mark its own camera has found (campus_landing_flight.hpp).");
  type.def(py::init([](const py::object& runtime, const py::object& site, const py::object& profile, const py::object& scenario,
                       const py::object& course, std::shared_ptr<CampusLandingTraffic> traffic, const py::object& wind_ned_mps,
                       const py::object& response, const std::string& mode, const py::object& logger) {
             auto flight = std::make_unique<ShownInPython<CampusLandingFlight>>(
                 CameraDroneRuntimeFrom(runtime), SiteFrom(site), ProfileFrom(profile), ScenarioFrom(scenario),
                 CampusOptionsFrom(mode, logger, course, wind_ned_mps, response), std::move(traffic));
             return HoldFlight<CampusLandingFlight>({runtime, site, profile, scenario, logger, course}, std::move(flight));
           }),
           py::arg("runtime"), py::arg("site"), py::arg("profile"), py::arg("scenario"), py::kw_only(), py::arg("course"),
           py::arg("traffic").none(false), py::arg("wind_ned_mps") = py::make_tuple(0.0, 0.0, 0.0),
           py::arg("response") = py::none(), py::arg("mode") = "normal", py::arg("logger") = py::none());
  DefineFlight(type);
  type.def_property_readonly("course", [](const Held& self) { return self.given.course; });
}
