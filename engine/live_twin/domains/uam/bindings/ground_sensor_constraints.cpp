#include "aerodt/engine/live_twin/uam/ground_sensor_constraints.hpp"

#include <optional>
#include <utility>

#include "aerodt/communication/python/received_sensors.hpp"

namespace contracts = aerodt::engine::contracts;
namespace models = aerodt::models;
namespace uam = aerodt::engine::live_twin::uam;

AERODT_PYTHON_BINDING(ground_sensor_constraints, "uam_alignment") {
  module.def("constrain", [](const models::AlignmentModel& model, contracts::SensorPosterior state,
                             const std::optional<contracts::SensorPosterior>& old, py::handle record, double target,
                             bool enabled) {
    auto [constrained, stationary, surface] =
        uam::Constrain(std::move(state), old ? &*old : nullptr, aerodt::communication::python::ReceivedFrom(record), target, enabled, model);
    return py::make_tuple(std::move(constrained), stationary, surface);
  }, py::arg("model"), py::arg("state"), py::arg("old").none(true), py::arg("record"), py::arg("target"), py::arg("enabled"));
}
