#include "aerodt/solutions/aam/mission/vehicle_execution.hpp"

#include <array>

#include "aerodt/communication/python/native_model_artifacts.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using communication::python::NativePilot;
using communication::python::PilotWaypoint;
using foundation::records::Json;

// Flies the file itself for one tick, on a flight that is thrown away: no clock of the program moves.
void Check(const std::shared_ptr<const PilotLibrary>& library, const models::FlightModel& expected,
           const engine::dynamics::AamDynamics& dynamics) {
  constexpr std::array<PilotWaypoint, 1> kUp{{{0, 0, -10, 2, 0, 3}}};
  NativePilot flight(library, kUp, 0.0, 0.0);
  flight.Advance(dynamics.step_s, std::nullopt);
  const auto observation = flight.ActuatorObservation();
  engine::dynamics::CheckObservation(observation ? Json::Parse(*observation) : Json(), expected, dynamics, true);
}

}  // namespace

std::shared_ptr<const PilotLibrary> VehiclePilotLibraries::Load(const std::optional<std::string>& model) {
  const std::shared_ptr<const models::FlightModel> expected = models_->Model(model);
  const std::scoped_lock lock(mutex_);
  if (const auto found = libraries_.find(expected->id); found != libraries_.end()) return found->second;
  const auto file = communication::python::ArtifactPath("pilot", expected->native_variant, root_);
  auto library = std::make_shared<const PilotLibrary>(file);
  Check(library, *expected, dynamics_);
  libraries_.emplace(expected->id, library);
  return library;
}

}  // namespace aerodt::solutions::aam::mission
