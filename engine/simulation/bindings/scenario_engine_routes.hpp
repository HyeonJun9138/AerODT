#pragma once

// The methods of scenario_engine_routes.cpp under their Python names.

#include "replaceable_engine.hpp"

#include <cmath>

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineRoutesMethods(EngineClass& engine) {
  using communication::python::DefineMethod;
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  // None as the fallback: nothing is known, and None comes back.
  communication::python::detail::RememberReplaceable(engine, "_ground_height");
  engine.def("_ground_height", [](const ReplaceableEngine& self, double latitude_deg, double longitude_deg,
                                  std::optional<double> fallback) {
    const ReplaceableEngine::Asked asked(self, ReplaceableEngine::kGroundHeightAt);
    const double height = self.GroundHeightAt(latitude_deg, longitude_deg, fallback.value_or(std::nan("")));
    return !fallback && std::isnan(height) ? std::nullopt : std::optional(height);
  }, py::arg("latitude"), py::arg("longitude"), py::arg("fallback").none(true));
  DefineMethod(engine, "_deck_height", &ScenarioEngine::DeckHeightOf, py::arg("vertiport_id"));
  DefineReplaceable(engine, methods, "_stand_place", &ScenarioEngine::StandPlaceOf, py::arg("vertiport_id"),
                    py::arg("stand_id"));
  DefineMethod(engine, "_corridor_bearings", &ScenarioEngine::CorridorBearings);
  DefineMethod(engine, "_configure_ground_routes", &ScenarioEngine::ConfigureGroundRoutes);
  DefineReplaceable(engine, methods, "route", &ScenarioEngine::RouteOf, py::arg("flight").none(false));
  DefineReplaceable(engine, methods, "_build_route", &ScenarioEngine::BuildRoute, py::arg("flight").none(false), py::arg("key"));
  DefineReplaceable(engine, methods, "_warm_entry_estimates", &ScenarioEngine::WarmEntryEstimates,
                    py::arg("on_prepare") = py::none());
  engine.def_property_readonly("_routes", [](const ReplaceableEngine& self) {  // the oldest first
    py::dict known;
    for (const RouteKey& key : self.route_order) known[py::cast(key)] = self.routes.at(key);
    return known;
  });
}

}  // namespace aerodt::engine::simulation
