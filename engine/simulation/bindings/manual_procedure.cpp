#include "hand_flying.hpp"  // first: the casters have to be known before anything uses them

#include "aerodt/engine/simulation/manual_procedure.hpp"

#include "aerodt/communication/python/binding.hpp"

namespace aerodt::engine::simulation {

AERODT_PYTHON_BINDING(manual_procedure, "hand_leg", "scenario_engine", "flight_schedule") {
  // What works on an aircraft whose leg may have another clock by now.
  const auto with = [](ReplaceableEngine& engine, const AircraftPtr& aircraft) -> ScenarioEngine& {
    engine.CheckThread();
    Refresh(aircraft);
    return engine;
  };
  module.def("fresh",
             [](const AircraftPtr& aircraft) {
               Refresh(aircraft);
               return manual_procedure::IsFresh(*aircraft);
             },
             py::arg("a").none(false), "Whether the last pose came less than 3 seconds ago.");
  module.def("pad_point",
             [](ReplaceableEngine& engine, const FlightPtr& flight, PadOperation kind) -> py::object {
               engine.CheckThread();
               const auto point = manual_procedure::PadPoint(engine, *flight, kind);
               if (!point) return py::none();
               return py::make_tuple(point->latitude_deg, point->longitude_deg, point->altitude_m);
             },
             py::arg("engine"), py::arg("flight").none(false), py::arg("kind"),
             "(latitude, longitude, height of the deck) of the pad of a 'departure' or an 'arrival'; None without one.");
  module.def("departure_stop_reason",
             [with](ReplaceableEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight) {
               return manual_procedure::DepartureStopReason(with(engine, aircraft), *aircraft, *flight);
             },
             py::arg("engine"), py::arg("a").none(false), py::arg("flight").none(false),
             "What is missing for the request to take off; '' when nothing is.");
  module.def("earliest_departure",
             [with](ReplaceableEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight) {
               return manual_procedure::EarliestDeparture(with(engine, aircraft), *aircraft, *flight);
             },
             py::arg("engine"), py::arg("a").none(false), py::arg("flight").none(false));
  module.def("ground_chart",
             [with](ReplaceableEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight) {
               return manual_procedure::GroundChart(with(engine, aircraft), aircraft, flight);
             },
             py::arg("engine"), py::arg("a").none(false), py::arg("flight").none(false),
             "The way over the deck that was assigned and who stands there. No permission.");
  module.def("guidance",
             [with](ReplaceableEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, double now) {
               return manual_procedure::Guidance(with(engine, aircraft), aircraft, flight, now);
             },
             py::arg("engine"), py::arg("a").none(false), py::arg("flight").none(false), py::arg("now"),
             "The card with the next step.");
}

}  // namespace aerodt::engine::simulation
