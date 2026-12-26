#include "aerodt/engine/live_twin/uam/sensor_alignment.hpp"

#include <utility>

#include "filter_input.hpp"

namespace models = aerodt::models;
namespace uam = aerodt::engine::live_twin::uam;
using aerodt::communication::python::ToPython;

namespace {

py::object AlignedState(const uam::NavigationFilter& filter, py::handle record, double target, py::handle previous,
                        py::handle settings) {
  const auto state = uam::StateFrom(filter, record, target, previous, settings);
  if (!state) return py::none();
  py::dict answer;
  answer["position"] = ToPython(state->position_ecef_m);
  answer["velocity"] = ToPython(state->velocity_ecef_mps);
  answer["geodetic"] = py::make_tuple(state->geodetic.latitude_deg, state->geodetic.longitude_deg, state->geodetic.altitude_m);
  answer["attitude"] = ToPython(state->attitude_deg);
  answer["observed"] = state->observation_time;
  answer["valid_until"] = state->valid_until;
  answer["quality"] = state->stale ? "stale" : "valid";
  answer["diagnostics"] = ToPython(state->diagnostics);
  answer["posterior"] = ToPython(state->posterior);
  answer["discontinuity"] = state->discontinuity;
  return std::move(answer);
}

}  // namespace

AERODT_PYTHON_BINDING(sensor_alignment, "uam_alignment", "sensor_calibration") {
  py::class_<uam::NavigationFilter>(module, "NavigationFilter")
      .def(py::init<models::AlignmentModel, models::KnownBias>(), py::arg("model"), py::arg("known_bias"))
      // `previous` is the aircraft's entity in the last snapshot, or anything with its three fields that count.
      .def("aligned_state", &AlignedState, py::arg("record"), py::arg("target"), py::arg("previous") = py::none(),
           py::arg("settings") = py::none());
}
