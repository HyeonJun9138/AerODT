#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "flight_binding.hpp"

#include "aerodt/solutions/aam/flight_simulation/urban_observation_flight.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;

AERODT_PYTHON_BINDING(urban_observation_flight, "velocity_runtime") {
  using Held = PythonFlight<UrbanObservationFlight>;
  py::class_<Held> type(module, "UrbanObservationFlight",
                        "The same low pass along a street every time (urban_observation_flight.hpp).");
  type.def(py::init([](const py::object& runtime, const py::object& site, const py::object& profile, const py::object& scenario,
                       const std::string& mode, const py::object& logger) {
             const std::optional<PilotMode> known = PilotModeOf(mode);
             if (!known) throw std::invalid_argument("비행 모드를 선택하세요.");
             auto flight = std::make_unique<UrbanObservationFlight>(
                 VelocityRuntimeFrom(runtime), SiteFrom(site), ProfileFrom(profile), ScenarioFrom(scenario),
                 FlightOptions{.mode = *known, .log = FlightLogFrom(logger)});
             return HoldFlight(FlightObjects{runtime, site, profile, scenario, logger}, std::move(flight));
           }),
           py::arg("runtime"), py::arg("site"), py::arg("profile"), py::arg("scenario"), py::kw_only(),
           py::arg("mode") = "normal", py::arg("logger") = py::none());
  DefineFlight(type);
}
