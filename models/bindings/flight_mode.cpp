#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/models/flight_mode.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
using models::FlightMode;
using models::FlightStage;

namespace {

[[nodiscard]] FlightStage AskedStage(const py::handle& stage) {
  return PyUnicode_Check(stage.ptr()) ? models::StageOf(python::Text(stage)) : FlightStage::kOther;
}

// A share that is no number counts as the end of the stage.
[[nodiscard]] double AskedShare(const py::handle& share) { return python::RealFrom(share).value_or(1.0); }

[[nodiscard]] std::optional<double> MeasuredTilt(const py::handle& tilt_deg) {
  if (!PyFloat_Check(tilt_deg.ptr()) && !PyLong_Check(tilt_deg.ptr())) return std::nullopt;
  return tilt_deg.cast<double>();
}

template <typename Names>
[[nodiscard]] py::tuple NamesOf(const Names& values) {
  py::list names;
  for (const auto value : values) names.append(models::NameOf(value));
  return py::tuple(names);
}

}  // namespace

AERODT_PYTHON_BINDING(flight_mode) {
  const std::vector modes{FlightMode::kGround, FlightMode::kMultirotor, FlightMode::kTransition, FlightMode::kFixedWing};
  module.attr("MODES") = NamesOf(modes);
  py::dict labels;
  for (const FlightMode mode : modes) labels[py::str(models::NameOf(mode))] = models::LabelOf(mode);
  module.attr("LABELS") = labels;
  module.attr("ROTOR_TILT_DEG") = models::kRotorTiltDeg;
  module.attr("WING_TILT_DEG") = models::kWingTiltDeg;
  module.attr("GROUND_STAGES") = NamesOf(std::vector{FlightStage::kParked, FlightStage::kGateOut, FlightStage::kGateIn,
                                                     FlightStage::kCharge, FlightStage::kBoarding, FlightStage::kAlighting});
  py::dict tilts;
  for (const FlightStage stage :
       {FlightStage::kTakeoff, FlightStage::kClimb, FlightStage::kCruise, FlightStage::kDescent, FlightStage::kHoldExit,
        FlightStage::kHold, FlightStage::kHoldReturn, FlightStage::kLanding}) {
    const auto [start, end] = models::TiltOf(stage);
    tilts[py::str(models::NameOf(stage))] = py::make_tuple(start, end);
  }
  module.attr("STAGE_TILT") = tilts;

  module.def("tilt_for", [](const py::object& stage, const py::object& share) {
    return models::TiltFor(AskedStage(stage), AskedShare(share));
  }, py::arg("stage"), py::arg("share") = 1.0);
  module.def("mode_of", [](const py::object& stage, const py::object& tilt_deg, const py::object& share) {
    if (stage.is_none()) return models::NameOf(FlightMode::kGround);
    return models::NameOf(models::ModeOf(AskedStage(stage), MeasuredTilt(tilt_deg), AskedShare(share)));
  }, py::arg("stage"), py::arg("tilt_deg") = py::none(), py::arg("share") = 1.0);
  module.def("label", [labels](const py::object& mode) -> py::object {
    if (labels.contains(mode)) return labels[mode];
    return aerodt::communication::python::Truthy(mode) ? mode : py::str("정보 없음");
  }, py::arg("mode"));
}
