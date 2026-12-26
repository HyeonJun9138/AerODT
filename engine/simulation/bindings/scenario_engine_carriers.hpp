#pragma once

// The methods of scenario_engine_carriers.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

// Who is in the way of a robot, one after the other: (key, route, radius, start, end).
class CarrierTrafficWalk {
 public:
  CarrierTrafficWalk(py::object engine, std::unique_ptr<CarrierTrafficSource> met) : engine_(std::move(engine)), met_(std::move(met)) {}

  [[nodiscard]] py::tuple Next() {
    engine_.cast<const ReplaceableEngine&>().CheckThread();
    const std::optional<CarrierTraffic> next = met_->Next();
    if (!next) throw py::stop_iteration();
    return py::make_tuple(next->key, std::const_pointer_cast<models::RouteGeometry>(next->route), next->radius_m, next->start_m,
                          next->end_m);
  }

 private:
  py::object engine_;  // it looks at the aircraft of this one
  std::unique_ptr<CarrierTrafficSource> met_;
};

template <typename EngineClass>
void DefineCarriersMethods(EngineClass& engine) {
  using communication::python::DefineMethod;
  py::class_<CarrierTrafficWalk>(engine, "_CarrierTraffic")
      .def("__iter__", [](const py::object& self) { return self; })
      .def("__next__", &CarrierTrafficWalk::Next);
  engine.def("_carrier_traffic", [](const py::object& self, const AircraftPtr& aircraft, const ObservationsPtr& observations) {
    auto& asked = self.cast<ReplaceableEngine&>();
    asked.CheckThread();
    return std::make_unique<CarrierTrafficWalk>(self, asked.CarrierTrafficOf(aircraft, observations));
  }, py::arg("aircraft").none(false), py::arg("observations"));
  DefineMethod(engine, "carrier_homes", &ScenarioEngine::CarrierHomesOf, py::arg("port"));
  DefineMethod(engine, "_dispatch_carriers", &ScenarioEngine::DispatchCarriers, py::arg("now"), py::arg("observations"));
  DefineMethod(engine, "carrier_status", &ScenarioEngine::CarrierStatus, py::arg("port"));
  DefineMethod(engine, "_service_skids", &ScenarioEngine::ServiceSkids, py::arg("aircraft").none(false), py::arg("now"),
               py::arg("step"), py::arg("observations"));
}

}  // namespace aerodt::engine::simulation
