#pragma once

// The methods of scenario_engine_ground.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineGroundMethods(EngineClass& engine) {
  using communication::python::DefineMethod;
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  DefineMethod(engine, "_ground_radius", &ScenarioEngine::GroundRadius, py::arg("aircraft"));
  DefineReplaceable(engine, methods, "_ground_xy", &ScenarioEngine::GroundXy, py::arg("vertiport"), py::arg("point"));
  // A place on the ground is also told without its height, and as a pose with what follows the height.
  engine.def("_ground_xy", [](const ReplaceableEngine& self, const std::string& vertiport, const py::sequence& point) {
    self.CheckThread();
    const communication::python::Replacements::Original original(self.methods, ReplaceableEngine::kGroundXy);
    return self.GroundXy(vertiport, Geodetic{point[0].cast<double>(), point[1].cast<double>(), 0.0});
  }, py::arg("vertiport"), py::arg("point"));
  DefineMethod(engine, "_phase_ground_geometry", &ScenarioEngine::PhaseGroundGeometry, py::arg("vertiport"),
               py::arg("phase").none(false));
  DefineMethod(engine, "_ground_observations", &ScenarioEngine::GroundObservations);
  DefineReplaceable(engine, methods, "_ground_observations_now", &ScenarioEngine::GroundObservationsNow);
  DefineReplaceable(engine, methods, "_pushback_fits", &ScenarioEngine::PushbackFits, py::arg("aircraft").none(false), py::arg("path"),
                    py::arg("port"));
  engine.def("_pushback_fits", [](ReplaceableEngine& self, const AircraftPtr& aircraft,
                                  const std::vector<std::pair<double, double>>& path, const std::string& port) {
    self.CheckThread();
    std::vector<Geodetic> places;
    for (const auto& [latitude_deg, longitude_deg] : path) places.push_back({latitude_deg, longitude_deg, 0.0});
    const communication::python::Replacements::Original original(self.methods, ReplaceableEngine::kPushbackFits);
    return self.PushbackFits(aircraft, places, port);
  }, py::arg("aircraft").none(false), py::arg("path"), py::arg("port"));
  DefineMethod(engine, "_start_ground", &ScenarioEngine::StartGround, py::arg("aircraft").none(false), py::arg("now"));
  DefineMethod(engine, "_replace_ground_phase", &ScenarioEngine::ReplaceGroundPhase, py::arg("aircraft").none(false),
               py::arg("phase").none(false));
  DefineMethod(engine, "_ground_permissions", &ScenarioEngine::GroundPermissions, py::arg("now"),
               py::arg("observations") = py::none());
  DefineMethod(engine, "_fly_ground", &ScenarioEngine::FlyGround, py::arg("aircraft").none(false), py::arg("now"),
               py::arg("step"), py::arg("ground_observations") = py::none());
  DefineMethod(engine, "_departure_merge_clear", &ScenarioEngine::DepartureMergeClear, py::arg("aircraft").none(false),
               py::arg("now"));
  DefineMethod(engine, "_observe_ground_departure", &ScenarioEngine::ObserveGroundDeparture, py::arg("aircraft").none(false),
               py::arg("now"));
}

}  // namespace aerodt::engine::simulation
