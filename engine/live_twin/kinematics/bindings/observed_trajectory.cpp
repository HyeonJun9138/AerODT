#include "aerodt/engine/live_twin/observed_trajectory.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"

namespace live_twin = aerodt::engine::live_twin;
using aerodt::engine::contracts::TwinEntity;

AERODT_PYTHON_BINDING(observed_trajectory) {
  module.attr("PREDICTION_STEP_SECONDS") = live_twin::kPredictionStepSeconds;
  module.attr("MAX_PREDICTION_POINTS") = live_twin::kMaxPredictionPoints;
  module.attr("PREDICTION_LEAD_SECONDS") = live_twin::kPredictionLeadSeconds;
  // `model` is the entry of the model library; only its name, its label and whether it turns matter here.
  module.def("aircraft_trajectory", [](py::handle entity, const py::dict& model, double seconds,
                                       std::optional<double> turn_rate_dps, std::optional<double> target) -> py::object {
    const auto state = aerodt::communication::python::ReadFields(
        entity, &TwinEntity::position_ecef_m, &TwinEntity::velocity_ecef_mps, &TwinEntity::latitude_deg,
        &TwinEntity::longitude_deg, &TwinEntity::heading_deg, &TwinEntity::state_time, &TwinEntity::observation_time,
        &TwinEntity::valid_until);
    const auto text = [&](const char* name) { return model.contains(name) ? model[name].cast<std::string>() : ""; };
    const live_twin::ProjectionModel projection{text("model_id"), text("label"),
                                                model.contains("turn") && py::bool_(model["turn"])};
    const auto path = live_twin::AircraftTrajectory(state, projection, seconds, turn_rate_dps, target);
    return path ? py::cast(path->ToRecord()) : py::none();
  }, py::arg("entity"), py::arg("model"), py::arg("seconds"), py::arg("turn_rate_dps") = py::none(),
     py::arg("target") = py::none());
  module.def("position_at", [](const std::vector<live_twin::TrajectoryPoint>& points, double moment) {
    return live_twin::PositionAt(points, moment);
  }, py::arg("points"), py::arg("moment"));
}
