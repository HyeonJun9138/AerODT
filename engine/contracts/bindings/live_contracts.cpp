// The contracts as Python sees them. The program itself uses the dataclasses and the casters; this module lets a test
// hold the two lists of fields next to each other and send every record there and back.
#include <string>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/prediction.hpp"

namespace contracts = aerodt::engine::contracts;

namespace {

template <typename Contract>
void Describe(py::module_& module, py::dict& fields, const char* name) {
  py::list names;
  contracts::ForEachField<Contract>([&](const auto& field) { names.append(py::str(std::string(field.name))); });
  fields[name] = names;
  module.def((std::string("empty_") + name).c_str(), [] { return Contract{}; });
  module.def((std::string("copy_") + name).c_str(), [](const Contract& value) { return value; });
  module.def((std::string("equal_") + name).c_str(), [](const Contract& a, const Contract& b) { return a == b; });
}

}  // namespace

AERODT_PYTHON_BINDING(live_contracts) {
  py::dict fields;
  Describe<contracts::SurfaceReference>(module, fields, "SurfaceReference");
  Describe<contracts::DisplayObservation>(module, fields, "DisplayObservation");
  Describe<contracts::ChargingConnection>(module, fields, "ChargingConnection");
  Describe<contracts::SkidCarrierPose>(module, fields, "SkidCarrierPose");
  Describe<contracts::TwinEntity>(module, fields, "TwinEntity");
  Describe<contracts::SourceStatus>(module, fields, "SourceStatus");
  Describe<contracts::Snapshot>(module, fields, "Snapshot");
  Describe<contracts::RotorObservation>(module, fields, "RotorObservation");
  Describe<contracts::TiltObservation>(module, fields, "TiltObservation");
  Describe<contracts::SurfaceObservation>(module, fields, "SurfaceObservation");
  Describe<contracts::ActuatorObservation>(module, fields, "ActuatorObservation");
  Describe<contracts::SensorPosterior>(module, fields, "SensorPosterior");
  Describe<contracts::SensorEstimation>(module, fields, "SensorEstimation");
  Describe<contracts::PredictionWaypoint>(module, fields, "PredictionWaypoint");
  Describe<contracts::UamPredictionIntent>(module, fields, "UamPredictionIntent");
  module.attr("FIELDS") = fields;

  py::dict capabilities;
  contracts::ForEachField<contracts::Capabilities>(
      [&](const auto& field) { capabilities[std::string(field.name).c_str()] = contracts::Capabilities{}.*(field.member); });
  module.attr("CAPABILITIES") = capabilities;

  module.def("actuator_observation", &contracts::ActuatorObservation::FromRecord, py::arg("message"));
}
