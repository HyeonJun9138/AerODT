#pragma once

// The functions of scenario_energy.hpp for engine/simulation/scenario_energy.py, which gives them their names.

#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

inline void DefineScenarioEnergy(py::module_& module) {
  namespace energy = scenario_energy;
  using Engine = ReplaceableEngine;
  module.def("record_energy", [](Engine& engine, const AircraftPtr& aircraft, double now_s, const std::string& kind) {
    energy::Record(engine, aircraft, now_s, kind);
  }, py::arg("engine"), py::arg("aircraft").none(false), py::arg("now"), py::arg("kind"));
  module.def("energy_depart", [](Engine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, double now_s) {
    energy::Depart(engine, aircraft, *flight, now_s);
  }, py::arg("engine"), py::arg("aircraft").none(false), py::arg("flight").none(false), py::arg("now"));
  module.def("energy_arrive", [](Engine& engine, const AircraftPtr& aircraft, double now_s) {
    energy::Arrive(engine, aircraft, now_s);
  }, py::arg("engine"), py::arg("aircraft").none(false), py::arg("now"));
  module.def("energy_advance", [](Engine& engine, const AircraftPtr& aircraft, double now_s, double seconds) {
    energy::Advance(engine, aircraft, now_s, seconds);
  }, py::arg("engine"), py::arg("aircraft").none(false), py::arg("now"), py::arg("seconds"));

  module.def("usable_charger", [](const Engine& engine, const std::string& vertiport, const std::string& stand,
                                  const AircraftPtr& aircraft, std::optional<double> now_s) -> py::object {
    const auto charger = energy::UsableCharger(engine, vertiport, stand, *aircraft, now_s);
    if (!charger) return py::none();
    return py::dict(py::arg("id") = charger->id, py::arg("gate") = charger->gate);
  }, py::arg("engine"), py::arg("vertiport"), py::arg("stand"), py::arg("aircraft").none(false), py::arg("now_s") = py::none());
  module.def("charging_connection", [](Engine& engine, const AircraftPtr& aircraft) -> py::object {
    const auto connection = energy::Connect(engine, *aircraft);
    return connection ? communication::python::FromJson(connection->ToRecord()) : py::none();
  }, py::arg("engine"), py::arg("aircraft").none(false));

  module.def(
      "arrival_observation",
      [](Engine& engine, const AircraftPtr& aircraft, double remaining_s, const RoutePtr& route) {
        const contracts::ArrivalObservation seen = energy::Observe(engine, aircraft, remaining_s, route);
        return py::dict(py::arg("gate_cost_pct") = seen.gate_cost_pct,
                        py::arg("unimpeded_touchdown_soc_pct") = seen.unimpeded_touchdown_soc_pct,
                        py::arg("hold_soc_pct_per_s") = seen.hold_soc_pct_per_s,
                        py::arg("final_descent_s") = seen.final_descent_s, py::arg("pad_vacate_s") = seen.pad_vacate_s,
                        py::arg("unimpeded_duration_s") = seen.unimpeded_duration_s,
                        py::arg("reserve_soc_pct") = seen.reserve_soc_pct, py::arg("critical_soc_pct") = seen.critical_soc_pct);
      },
      py::arg("engine"), py::arg("aircraft").none(false), py::arg("remaining_s"), py::kw_only(), py::arg("route") = py::none());
  module.def("pad_vacate_s", [](const std::vector<std::pair<double, double>>& points, double speed_mps, double radius_m,
                                bool early_release) {
    std::vector<Geodetic> path;
    for (const auto& [latitude_deg, longitude_deg] : points) path.push_back({latitude_deg, longitude_deg, 0.0});
    return energy::PadVacateSeconds(path, speed_mps, radius_m, early_release);
  }, py::arg("points"), py::arg("speed"), py::arg("radius"), py::arg("early_release"));
  module.def(
      "terminal_times",
      [](const AircraftPtr& aircraft, const PilotPolicy& pilot, const PhasePtr& landing, const PhasePtr& ground, double height_m,
         double rate_mps, double route_s, const RoutePtr& route) {
        return energy::TerminalSeconds(*aircraft, route ? *route : *aircraft->route, pilot, *landing, ground.get(), height_m,
                                       rate_mps, route_s);
      },
      py::arg("aircraft").none(false), py::arg("pilot"), py::arg("landing").none(false), py::arg("ground"), py::arg("height"),
      py::arg("rate"), py::arg("route_s"), py::kw_only(), py::arg("route") = py::none());
}

}  // namespace aerodt::engine::simulation
