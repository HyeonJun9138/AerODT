// The calendar of a pad for Python: its slots are a list of (start, end, flight, 'arrival').
#include "aerodt/engine/simulation/pad_timeline.hpp"

#include <memory>
#include <optional>
#include <string>
#include <tuple>
#include <utility>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/list_view.hpp"
#include "psu_casters.hpp"

namespace contracts = aerodt::engine::contracts;
namespace python = aerodt::communication::python;
using aerodt::engine::simulation::ObservedOperation;
using aerodt::engine::simulation::PadOperation;
using aerodt::engine::simulation::PadSlot;
using aerodt::engine::simulation::PadTimeline;
using aerodt::engine::simulation::Tuning;

namespace pybind11::detail {

template <>
struct type_caster<PadSlot> {
  PYBIND11_TYPE_CASTER(PadSlot, const_name("tuple[float, float, str, str]"));

  bool load(handle source, bool) {
    auto [start_s, end_s, flight_id, operation] = source.cast<std::tuple<double, double, std::string, PadOperation>>();
    value = {start_s, end_s, std::move(flight_id), operation};
    return true;
  }
  static handle cast(const PadSlot& slot, return_value_policy, handle) {
    return pybind11::make_tuple(slot.start_s, slot.end_s, slot.flight_id, slot.operation).release();
  }
};

template <>
struct type_caster<ObservedOperation> {
  PYBIND11_TYPE_CASTER(ObservedOperation, const_name("tuple[float, str, str]"));

  bool load(handle source, bool) {
    auto [start_s, flight_id, operation] = source.cast<std::tuple<double, std::string, PadOperation>>();
    value = {start_s, std::move(flight_id), operation};
    return true;
  }
  static handle cast(const ObservedOperation& begun, return_value_policy, handle) {
    return pybind11::make_tuple(begun.start_s, begun.flight_id, begun.operation).release();
  }
};

}  // namespace pybind11::detail

namespace {

[[nodiscard]] contracts::ArrivalSequencePolicy PolicyOf(const py::handle& name) {
  return contracts::ArrivalSequencePolicyOf(py::str(name).cast<std::string>());
}

// The names of the operator's policy. Others are passed over: the policy holds more than these.
[[nodiscard]] std::shared_ptr<Tuning> TuningFrom(const py::kwargs& given) {
  auto tuning = std::make_shared<Tuning>();
  const auto number = [&given](const char* name, double& value) {
    if (given.contains(name)) value = py::float_(py::object(given[name])).cast<double>();
  };
  number("fato_landing_separation_s", tuning->landing_separation_s);
  number("fato_departure_separation_s", tuning->departure_separation_s);
  number("fato_mixed_separation_s", tuning->mixed_separation_s);
  number("minimum_hold_s", tuning->minimum_hold_s);
  number("maximum_hold_s", tuning->maximum_hold_s);
  number("stand_wait_s", tuning->stand_wait_s);
  number("eat_revision_s", tuning->eat_revision_s);
  if (given.contains("reassign_stand")) tuning->reassign_stand = python::Truthy(given["reassign_stand"]);
  if (given.contains("manual_arrival_priority")) {
    tuning->manual_arrival_priority = python::Truthy(given["manual_arrival_priority"]);
  }
  if (given.contains("arrival_sequence_policy")) tuning->arrival_sequence_policy = PolicyOf(given["arrival_sequence_policy"]);
  return tuning;
}

}  // namespace

AERODT_PYTHON_BINDING(pad_timeline) {
  using python::DefineAttribute;
  py::class_<Tuning, std::shared_ptr<Tuning>> tuning(module, "Tuning");
  tuning.def(py::init(&TuningFrom))
      .def_property("arrival_sequence_policy",
                    [](const Tuning& self) { return contracts::NameOf(self.arrival_sequence_policy); },
                    [](Tuning& self, const py::object& name) { self.arrival_sequence_policy = PolicyOf(name); });
  DefineAttribute(tuning, "landing_separation_s", &Tuning::landing_separation_s);
  DefineAttribute(tuning, "departure_separation_s", &Tuning::departure_separation_s);
  DefineAttribute(tuning, "mixed_separation_s", &Tuning::mixed_separation_s);
  DefineAttribute(tuning, "minimum_hold_s", &Tuning::minimum_hold_s);
  DefineAttribute(tuning, "maximum_hold_s", &Tuning::maximum_hold_s);
  DefineAttribute(tuning, "stand_wait_s", &Tuning::stand_wait_s);
  DefineAttribute(tuning, "reassign_stand", &Tuning::reassign_stand);
  DefineAttribute(tuning, "manual_arrival_priority", &Tuning::manual_arrival_priority);
  DefineAttribute(tuning, "eat_revision_s", &Tuning::eat_revision_s);

  python::BindList<PadSlot>(module, "PadSlots");
  python::BindList<ObservedOperation>(module, "ObservedOperations");
  py::class_<PadTimeline, std::shared_ptr<PadTimeline>>(module, "PadTimeline")
      .def(py::init([](std::string identifier, std::shared_ptr<Tuning> tuning) {
             if (!tuning) tuning = std::make_shared<Tuning>();
             return std::make_shared<PadTimeline>(std::move(tuning), std::move(identifier));
           }),
           py::arg("identifier"), py::arg("tuning") = py::none())
      .def_readwrite("id", &PadTimeline::id)
      .def_property_readonly("tuning", [](const PadTimeline& self) {
        return std::const_pointer_cast<Tuning>(self.SharedTuning());
      })
      .def_property("observed", python::ReadList(&PadTimeline::observed), python::WriteList(&PadTimeline::observed))
      .def_property("slots", python::ReadList(&PadTimeline::slots), python::WriteList(&PadTimeline::slots))
      .def("earliest", [](const PadTimeline& self, double wanted, PadOperation kind, double duration,
                          const std::optional<std::string>& exclude) {
        return self.Earliest(wanted, kind, duration, exclude);
      }, py::arg("wanted"), py::arg("kind"), py::arg("duration"), py::arg("exclude") = py::none())
      .def("hold", &PadTimeline::Hold, py::arg("start"), py::arg("duration"), py::arg("flight_id"), py::arg("kind"))
      .def("release", [](PadTimeline& self, const std::string& flight_id) { self.Release(flight_id); }, py::arg("flight_id"));
}
