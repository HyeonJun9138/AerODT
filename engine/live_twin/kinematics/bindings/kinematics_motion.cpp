#include "aerodt/engine/live_twin/kinematics_motion.hpp"

#include <tuple>

#include "aerodt/communication/python/binding.hpp"

namespace live_twin = aerodt::engine::live_twin;

namespace {

using Triple = std::tuple<double, double, double>;
Triple ToTriple(const live_twin::Ecef& vector) { return {vector[0], vector[1], vector[2]}; }

}  // namespace

AERODT_PYTHON_BINDING(kinematics_motion) {
  module.attr("TURN_SIGN") = live_twin::kTurnSign;
  module.attr("NEGLIGIBLE_RATE_RAD_S") = live_twin::kNegligibleRateRadS;
  module.def("up_at", [](double latitude_deg, double longitude_deg) {
    return ToTriple(live_twin::UpAt(latitude_deg, longitude_deg));
  }, py::arg("latitude_deg"), py::arg("longitude_deg"));
  // No gap is a gap of zero: there is nothing to measure over.
  module.def("turn_rate_between", [](std::optional<double> previous_heading_deg, std::optional<double> heading_deg,
                                     std::optional<double> gap_seconds, double limit_dps) {
    return live_twin::TurnRateBetween(previous_heading_deg, heading_deg, gap_seconds.value_or(0.0), limit_dps);
  }, py::arg("previous_heading_deg").none(true), py::arg("heading_deg").none(true), py::arg("gap_seconds").none(true),
     py::arg("limit_dps"));
  module.def("blend_turn_rate", &live_twin::BlendTurnRate, py::arg("previous_dps").none(true),
             py::arg("measured_dps").none(true), py::arg("gain"));
  module.def("advance_state", [](const live_twin::Ecef& position, const live_twin::Ecef& velocity, const live_twin::Ecef& up,
                                 std::optional<double> turn_rate_dps, std::optional<double> dt) {
    const auto next = live_twin::AdvanceState(position, velocity, up, turn_rate_dps, dt.value_or(0.0));
    return std::tuple(ToTriple(next.position_m), ToTriple(next.velocity_mps));
  }, py::arg("position"), py::arg("velocity"), py::arg("up"), py::arg("turn_rate_dps").none(true), py::arg("dt").none(true));
  module.def("heading_after", &live_twin::HeadingAfter, py::arg("heading_deg").none(true),
             py::arg("turn_rate_dps").none(true), py::arg("dt"));
}
