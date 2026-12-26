#include "aerodt/engine/live_twin/uam_trajectory.hpp"

#include <optional>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"

namespace live_twin = aerodt::engine::live_twin;
using aerodt::engine::contracts::TwinEntity;
using aerodt::engine::contracts::UamPredictionIntent;

namespace {

py::object UamTrajectory(py::handle entity, double seconds, const std::optional<UamPredictionIntent>& intent) {
  const auto state = aerodt::communication::python::ReadFields(
      entity, &TwinEntity::entity_id, &TwinEntity::position_ecef_m, &TwinEntity::velocity_ecef_mps, &TwinEntity::latitude_deg,
      &TwinEntity::longitude_deg, &TwinEntity::altitude_m, &TwinEntity::heading_deg, &TwinEntity::state_time,
      &TwinEntity::observation_time, &TwinEntity::valid_until, &TwinEntity::flight_phase);
  const auto path = live_twin::UamTrajectory(state, seconds, intent ? &*intent : nullptr);
  return path ? py::cast(path->ToRecord()) : py::none();
}

}  // namespace

AERODT_PYTHON_BINDING(uam_trajectory) {
  module.attr("MAX_SECONDS") = live_twin::kUamMaxSeconds;
  module.attr("LEAD_SECONDS") = live_twin::kUamLeadSeconds;
  module.attr("MAX_POINTS") = live_twin::kUamMaxPoints;
  module.attr("STEP_SECONDS") = live_twin::kUamStepSeconds;
  module.def("uam_trajectory", &UamTrajectory, py::arg("entity"), py::arg("seconds"), py::arg("intent") = py::none());
}
