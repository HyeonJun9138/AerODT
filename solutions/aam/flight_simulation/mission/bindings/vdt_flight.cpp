#include "aerodt/solutions/aam/flight_simulation/vdt_flight.hpp"

#include <array>
#include <memory>
#include <string>
#include <utility>

#include "vdt_flight_binding.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;

namespace {

using Held = PythonFlight<VdtFlight>;

// The record of the mission as this aircraft flies it.
[[nodiscard]] py::object ResolvedScenario(const py::object& scenario, const py::object& profile) {
  static const Key kCourses("aircraft_routes"), kId("id");
  const py::object courses = FieldIf(scenario, kCourses);
  if (!courses) return scenario;
  return courses.attr("get")(Field(profile, kId), scenario);
}

[[nodiscard]] std::unique_ptr<Held> OpenFlight(const py::object& runtime, const py::object& site, const py::object& profile,
                                               const py::object& scenario, std::string mode, py::object logger,
                                               py::object dynamics, py::object wind_resolver, py::object initial_wind) {
  const VdtFlightWords words{std::move(mode), logger, std::move(dynamics), std::move(wind_resolver), std::move(initial_wind)};
  VdtFlightOptions options = words.Options();
  FlightProfile aircraft = ProfileFrom(profile);
  VdtMission mission = VdtMission::FromRecord(ToJson(scenario), aircraft.id);
  auto flight = std::make_unique<VdtFlight>(Kp2From(runtime), SiteFrom(site), std::move(aircraft), std::move(mission),
                                            std::move(options));
  return HoldFlight(FlightObjects{runtime, site, profile, ResolvedScenario(scenario, profile), std::move(logger)},
                    std::move(flight));
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_flight, "velocity_runtime", "flown_kp2", "places") {
  py::class_<Held> type(module, "VdtFlight", "A flight of a KP-2 by hand or through a test procedure (vdt_flight.hpp).");
  type.def(py::init(&OpenFlight), py::arg("runtime"), py::arg("site"), py::arg("profile"), py::arg("scenario"), py::kw_only(),
           py::arg("mode") = "normal", py::arg("logger") = py::none(), py::arg("dynamics") = py::none(),
           py::arg("wind_resolver") = py::none(), py::arg("initial_wind") = py::none());
  DefineVdtFlight(type);

  // For the tests.
  module.def(
      "flare_velocity",
      [](double north_mps, double east_mps, const std::array<double, 3>& wind_mps, double height_m, const py::object& trim) {
        const LevelVelocity wanted{.north_mps = north_mps, .east_mps = east_mps};
        const auto velocity = FlareVelocity(wanted, wind_mps, height_m, FlareTrim::FromRecord(ToJson(trim)));
        return std::pair(velocity.north_mps, velocity.east_mps);
      },
      py::arg("north"), py::arg("east"), py::arg("wind"), py::arg("height"), py::arg("trim"));
  module.def(
      "flare_yaw_rate",
      [](double yaw_deg_s, double wind_mps, double bearing_deg, double reference_deg, const py::object& trim) {
        return FlareYawRate(yaw_deg_s, wind_mps, bearing_deg, reference_deg,
                            FlareYawAssist::FromRecord(ToJson(trim).At("yaw_assist")));
      },
      py::arg("yaw"), py::arg("speed"), py::arg("bearing"), py::arg("reference"), py::arg("trim"));
}
