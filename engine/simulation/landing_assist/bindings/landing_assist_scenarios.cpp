#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/simulation/landing_assist/scenarios.hpp"

using namespace aerodt::engine::simulation::landing_assist;
using aerodt::foundation::records::Json;

AERODT_PYTHON_BINDING(landing_assist_scenarios, "scene", "approach") {
  module.def(
      "build",
      [](const std::vector<Json>& hazards, double course_deg, double wind_mps, std::uint64_t seed,
         std::shared_ptr<DeckSite> site) {
        ScenarioFlight flight{{}, course_deg, wind_mps, seed};
        for (const Json& hazard : hazards) flight.hazards.push_back(Hazard::FromRecord(hazard));
        BuiltScenario built = BuildScenario(flight, std::move(site));
        return std::pair(std::make_shared<DeckScene>(std::move(built.scene)),
                         std::make_shared<ApproachProfile>(built.approach));
      },
      py::arg("hazards"), py::arg("course_deg"), py::arg("wind_mps"), py::arg("seed"), py::arg("site"),
      "The scene on the deck and the approach of one scenario.");
}
