#include "aerodt/solutions/aam/mission/traffic_awareness.hpp"

#include <array>
#include <cstddef>
#include <optional>
#include <string>
#include <tuple>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"

namespace mission = aerodt::solutions::aam::mission;
using aerodt::communication::python::Items;
using aerodt::communication::python::MotionOf;
using aerodt::communication::python::PilotPolicyOf;
using aerodt::communication::python::PlaceOf;
using aerodt::communication::python::TrafficRowOf;
using aerodt::communication::python::TrafficRowWithoutPlaceOf;
using aerodt::foundation::records::Json;

namespace {

using Records = aerodt::foundation::records::OrderedMap<std::string, Json>;

[[nodiscard]] Records ToRecords(const mission::TrafficAwareness::Commands& commands) {
  Records records;
  for (const auto& [identifier, command] : commands) records.Set(identifier, command.ToRecord());
  return records;
}

[[nodiscard]] std::tuple<double, double, double> Tuple(const std::array<double, 3>& values) {
  return {values[0], values[1], values[2]};
}

}  // namespace

AERODT_PYTHON_BINDING(traffic_awareness) {
  module.def("relative", [](const py::handle& a, const py::handle& b) {
    return Tuple(mission::RelativePosition(PlaceOf(a), PlaceOf(b)));
  });
  module.def("velocity", [](const py::handle& a) { return Tuple(mission::ObservedVelocity(MotionOf(a))); });
  module.def("closest", [](const py::handle& a, const py::handle& b, double horizon,
                           const std::optional<std::array<double, 3>>& own_velocity) {
    const auto offset = mission::RelativePosition(PlaceOf(a), PlaceOf(b));
    const auto own = own_velocity ? *own_velocity : mission::ObservedVelocity(MotionOf(a));
    const auto nearest = mission::Closest(offset, own, mission::ObservedVelocity(MotionOf(b)), horizon);
    return std::tuple(nearest.time_s, nearest.horizontal_m, nearest.vertical_m);
  }, py::arg("a"), py::arg("b"), py::arg("horizon"), py::arg("own_velocity") = py::none());
  module.def("arriving", [](const py::handle& row) { return mission::Arriving(TrafficRowWithoutPlaceOf(row)); });
  module.def("arrival_priority",
             [](const py::handle& row) { return mission::PriorityOfArrival(TrafficRowWithoutPlaceOf(row)); });
  module.def(
      "merge_priorities",
      [](const py::handle& given) {
        std::vector<mission::TrafficRow> rows;
        for (const py::handle row : given) rows.push_back(TrafficRowWithoutPlaceOf(row));
        return mission::MergePriorities(rows);
      },
      py::arg("rows"));
  module.def("resumed_approach", [](const py::handle& row, const py::handle& policy, double horizon)
      -> std::optional<std::tuple<std::tuple<double, double, double>, double>> {
    const auto observed = TrafficRowOf(row);
    const auto resume = mission::ResumeOfApproach(observed.position, observed.resume_target, PilotPolicyOf(policy), horizon);
    if (!resume) return std::nullopt;
    return std::tuple(Tuple(resume->velocity), resume->duration_s);
  });

  py::class_<mission::TrafficAwareness>(module, "TrafficAwareness")
      .def(py::init<>())
      .def("commands", [](mission::TrafficAwareness& self, const py::handle& observations, const py::handle& policy,
                          double now_s) {
        const mission::PilotPolicy rules = PilotPolicyOf(policy);
        const Items given(observations);
        const bool looks_around = rules.traffic_avoidance && given.Size() > 1;
        std::vector<mission::TrafficRow> rows;
        rows.reserve(given.Size());
        for (std::size_t at = 0; at < given.Size(); ++at)
          rows.push_back(looks_around ? TrafficRowOf(given[at]) : TrafficRowWithoutPlaceOf(given[at]));
        return ToRecords(self.Decide(rows, rules, now_s));
      }, py::arg("observations"), py::arg("policy"), py::arg("now_s"))
      .def_property("previous",
                    [](const mission::TrafficAwareness& self) { return ToRecords(self.previous); },
                    [](mission::TrafficAwareness& self, const Records& records) {
                      self.previous.Clear();
                      for (const auto& [identifier, record] : records)
                        self.previous.Set(identifier, mission::TrafficCommand::FromRecord(record));
                    });
}
