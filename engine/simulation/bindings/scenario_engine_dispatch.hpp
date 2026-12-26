#pragma once

// The methods of scenario_engine_dispatch.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineDispatchMethods(EngineClass& engine) {
  using communication::python::DefineMethod;
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  // Who is due in the pass that runs, or None: the fleet counts then.
  engine.def_property(
      "_due",
      [](const ReplaceableEngine& self) {
        self.CheckThread();
        return self.dispatch ? std::optional(self.dispatch->due) : std::nullopt;
      },
      [](ReplaceableEngine& self, std::optional<std::vector<AircraftPtr>> due) {
        self.CheckThread();
        self.dispatch.reset();
        if (due) self.dispatch.emplace().due = std::move(*due);
      });
  // For a rule in Python that changes what a departure depends on: who is ready is worked out again.
  engine.def("_dispatch_revised", [](ReplaceableEngine& self, const py::object& /*aircraft*/) {
    self.CheckThread();
    self.ForgetReadyDepartures();
  }, py::arg("aircraft"));
  DefineMethod(engine, "_departure_arrival_window", &ScenarioEngine::DepartureArrivalWindow, Given("flight"),
               Given("route"), Given("arrival"));
  DefineReplaceable(engine, methods, "_departure_blockers", &ScenarioEngine::DepartureBlockers, Given("flight"),
                    Given("route"));
  DefineReplaceable(engine, methods, "_select_fatos", &ScenarioEngine::SelectFatos, Given("flight"), py::arg("now"));
  DefineMethod(engine, "_ground_review_stamp", &ScenarioEngine::GroundReviewStampOf, py::arg("port"));
  DefineReplaceable(engine, methods, "_departure_options", &ScenarioEngine::OptionsOf, Given("flight"),
                    py::arg("dynamic_ground"));
  DefineMethod(engine, "_ready_departure", &ScenarioEngine::ReadyDeparture, Given("aircraft"), py::arg("now"));
  DefineMethod(engine, "_maybe_depart", &ScenarioEngine::MaybeDepart, Given("aircraft"), py::arg("now"));
  DefineMethod(engine, "_parking_admission_facts", &ScenarioEngine::ParkingAdmissionFacts, py::arg("now"));
  DefineReplaceable(engine, methods, "_prepare_departure", &ScenarioEngine::PrepareDeparture, Given("aircraft"),
                    py::arg("now"));
  DefineMethod(engine, "_commit_departure", &ScenarioEngine::CommitDeparture, Given("prepared"), py::arg("now"));
}

}  // namespace aerodt::engine::simulation
