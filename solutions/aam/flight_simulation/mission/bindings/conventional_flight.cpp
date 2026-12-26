#include <memory>
#include <utility>

#include "flight_binding.hpp"

#include "aerodt/solutions/aam/flight_simulation/conventional_flight.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;

AERODT_PYTHON_BINDING(conventional_flight, "velocity_runtime") {
  module.attr("HARD_LANDING_SINK_MPS") = kHardLandingSinkMps;
  module.attr("WING_STRIKE_ROLL_DEG") = kWingStrikeRollDeg;
  module.attr("NOSE_STRIKE_PITCH_DEG") = kNoseStrikePitchDeg;
  module.attr("LIFTED_HEIGHT_M") = kLiftedHeightM;

  using Held = PythonFlight<ConventionalFlight>;
  py::class_<Held> type(module, "ConventionalFlight", "A flight of a runway aircraft (conventional_flight.hpp).");
  type.def(py::init([](const py::object& runtime, const py::object& site, const py::object& profile, const py::object& scenario,
                       const py::object& logger) {
             auto flight = std::make_unique<ConventionalFlight>(StickRuntimeFrom(runtime), SiteFrom(site), ProfileFrom(profile),
                                                                ScenarioFrom(scenario), FlightLogFrom(logger));
             return HoldFlight(FlightObjects{runtime, site, profile, scenario, logger}, std::move(flight));
           }),
           py::arg("runtime"), py::arg("site"), py::arg("profile"), py::arg("scenario"), py::kw_only(),
           py::arg("logger") = py::none());
  DefineFlight(type);
  type.def_property_readonly("departure_assist", [](const Held& self) { return self.flight->DepartureAssist(); });

  // For the tests of what stands on the field.
  type.def_property_readonly("poles", [](const Held& self) {
        py::list poles;
        for (const ConventionalFlight::Pole& pole : self.flight->Poles()) {
          poles.append(py::dict(py::arg("label") = pole.label, py::arg("north_m") = pole.north_m,
                                py::arg("east_m") = pole.east_m, py::arg("height_m") = pole.height_m));
        }
        return poles;
      })
      .def("_standing_in_the_way", [](const Held& self, const py::dict& state, const py::dict& previous) {
        return self.flight->StandingInTheWay(StickStateFrom(state), StickStateFrom(previous));
      });
}
