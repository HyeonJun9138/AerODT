#include "aerodt/engine/live_twin/uam/sensor_fusion.hpp"

#include <utility>

#include "filter_input.hpp"

namespace contracts = aerodt::engine::contracts;
namespace python = aerodt::communication::python;
namespace uam = aerodt::engine::live_twin::uam;
using python::Member;
using python::MemberIf;
using python::Read;

namespace {

// Of a record in a dictionary: the calibration example, a tool, a test. The live picture asks with the records themselves
// (platform/server/web_dashboard/domains/uam/input/bindings/physical_input.cpp).
std::optional<contracts::TwinEntity> Estimate(const uam::SensorFusion& fusion, py::handle record, const contracts::Number& target,
                                              py::handle previous, py::handle settings) {
  auto state = uam::StateFrom(fusion.Filter(), record, target, previous, settings);
  if (!state) return std::nullopt;
  const py::handle packet = Member<"packet">(record);
  uam::ReportedAircraft report;
  if (const py::handle vehicle = MemberIf<"vehicle">(python::SensorsOf(record))) {
    if (const py::handle values = MemberIf<"values">(vehicle)) report.vehicle = python::ShownOf(values);
  }
  report.deck = python::DeckOf(packet);
  report.ground_waiting = python::GroundWaitingOf(packet);
  report.ground_action = python::GroundActionOf(packet);
  Read(Member<"process_id">(packet), report.process_id);
  Read(Member<"mission_id">(packet), report.mission_id);
  Read(Member<"continuity">(record), report.continuity);
  Read(Member<"aircraft_id">(packet), report.aircraft_id);
  Read(Member<"received_time">(record), report.received_time);
  return uam::EntityFrom(std::move(*state), std::move(report), target);
}

contracts::UamPredictionIntent PredictionIntent(py::handle entity, py::handle record) {
  contracts::UamPredictionIntent intent = python::RouteOf(Member<"packet">(record));
  python::ReadAttribute(entity, "entity_id", intent.entity_id);
  python::ReadAttribute(entity, "state_time", intent.state_time);
  return intent;
}

}  // namespace

AERODT_PYTHON_BINDING(sensor_fusion, "sensor_alignment") {
  py::class_<uam::SensorFusion>(module, "SensorFusion")
      .def(py::init<uam::NavigationFilter>(), py::arg("filter"))
      .def("estimate", &Estimate, py::arg("record"), py::arg("target"), py::arg("previous") = py::none(),
           py::arg("settings") = py::none());
  module.def("prediction_intent", &PredictionIntent, py::arg("entity"), py::arg("record"));
}
