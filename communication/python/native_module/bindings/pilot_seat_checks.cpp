// A C++ caller of the pilots, for tests/foundation/test_python_pilot_seat.py and the days that fly through it. Its methods have the
// names and arguments of ScenarioPilots, so that it can be put in their place: everything goes from Python to C++ and through the
// seat, without the interpreter lock, as the day engine will call it.
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <tuple>
#include <utility>
#include <variant>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_pilot_seat.hpp"
#include "aerodt/communication/python/seat_slot.hpp"

namespace contracts = aerodt::engine::contracts;

namespace {

using namespace aerodt::communication::python;
using aerodt::foundation::geodesy::Geodetic;
using contracts::PilotSeat;
using Heading = std::optional<double>;

// The steps handed over together, and what came of them.
struct Tick {
  std::int64_t steps{0};
  std::optional<std::vector<contracts::StepAnswer>> answers;
};

struct PilotCaller final : HoldsPython {
  int VisitPython(visitproc visit, void* arg) const override { return slot.VisitPython(visit, arg); }
  void ReleasePython() override { slot.ReleasePython(); }

  template <typename Ask>
  auto Without(const Ask& ask) {
    const std::shared_ptr<PilotSeat> seat = slot.Face();
    const py::gil_scoped_release unlocked;
    return ask(*seat);
  }

  SeatSlot<PilotSeat> slot;
  std::shared_ptr<Tick> tick{std::make_shared<Tick>()};
};

[[nodiscard]] std::shared_ptr<PilotCaller> CallerOf(const py::object& given) {
  auto caller = std::make_shared<PilotCaller>();
  caller->slot.Set(given, PilotSeatOf(given));
  return caller;
}

[[nodiscard]] py::dict AnswerOf(const contracts::StepAnswer& answer) {
  if (const auto* const problem = std::get_if<contracts::PilotProblem>(&answer)) {
    if (problem->kind == contracts::PilotProblemKind::kInvalid) throw std::invalid_argument(problem->text);
    throw std::runtime_error(problem->text);
  }
  return FromSample(std::get<contracts::PilotSample>(answer));
}

// One step of a tick. Whoever asks for the first answer waits for all of them, as the day engine does.
struct AwaitedStep {
  std::shared_ptr<PilotCaller> caller;
  std::shared_ptr<Tick> tick;
  std::size_t number;

  [[nodiscard]] py::dict Result() const {
    if (!tick->answers) {
      caller->tick = std::make_shared<Tick>();
      tick->answers = caller->Without([](PilotSeat& seat) { return seat.Collect(); });
    }
    return AnswerOf(tick->answers->at(number));
  }
};

[[nodiscard]] contracts::StepRequest RequestOf(const py::handle& request) {
  auto [aircraft_id, seconds, hold] = request.cast<std::tuple<std::string, double, std::optional<Geodetic>>>();
  return {.aircraft_id = std::move(aircraft_id), .seconds = seconds, .hold = hold};
}
[[nodiscard]] AwaitedStep HandOver(const std::shared_ptr<PilotCaller>& self, const contracts::StepRequest& request) {
  self->Without([&](PilotSeat& seat) { seat.HandOver(request); });
  return {.caller = self, .tick = self->tick, .number = static_cast<std::size_t>(self->tick->steps++)};
}

[[nodiscard]] contracts::EntryRequest EntryOf(const py::object& route, const Heading& heading) {
  return {.route = RouteOf(route), .heading_deg = heading};
}
template <typename Row, typename Read>
[[nodiscard]] std::vector<Row> RowsOf(const py::object& observations, const Read& read) {
  std::vector<Row> rows;
  for (const py::handle row : observations) rows.push_back(read(row));
  return rows;
}

[[nodiscard]] py::dict AbilitiesOf(PilotCaller& self) {
  const auto can = self.Without([](PilotSeat& seat) { return seat.Abilities(); });
  return py::dict(py::arg("submit") = can.steps_in_background, py::arg("submit_many") = can.steps_in_batches,
                  py::arg("departure_traffic") = can.departure_traffic, py::arg("separation_candidates") = can.separation,
                  py::arg("set_traffic") = can.traffic_intent, py::arg("traffic_commands") = can.traffic_commands,
                  py::arg("estimate_to_entry") = can.entry_estimates, py::arg("estimate_many") = can.warm_up_batch,
                  py::arg("cached_entry_estimate") = can.cached_entry_estimate,
                  py::arg("prepare_entry_estimate") = can.prepared_entry_estimate,
                  py::arg("remaining_route_estimate") = can.remaining_route_estimate,
                  py::arg("arrival_request_decision") = can.arrival_request, py::arg("set_landing_yaw") = can.landing_yaw,
                  py::arg("replace_arrival") = can.arrival_replacement);
}

[[nodiscard]] py::object PlanOf(PilotCaller& self, const std::string& aircraft_id) {
  const auto plan = self.Without([&](PilotSeat& seat) { return seat.PlanOf(aircraft_id); });
  if (!plan) return py::none();
  return py::dict(py::arg("legs") = ToPython(plan->legs), py::arg("policy") = py::cast(*plan->policy),
                  py::arg("max_speed_mps") = plan->max_speed_mps);
}

}  // namespace

AERODT_PYTHON_BINDING(pilot_seat_checks, "pilot_seat", "decision_policy", "mission_phases", "scenario_pilots") {
  using Text = std::string;

  py::class_<AwaitedStep>(module, "AwaitedStep")
      .def("done", [](const AwaitedStep& step) { return step.tick->answers.has_value(); })
      .def("result", [](const AwaitedStep& step, const py::object&) { return step.Result(); }, py::arg("timeout") = py::none());

  py::class_<PilotCaller, std::shared_ptr<PilotCaller>>(module, "PilotCaller", CollectsCycles<PilotCaller>())
      .def(py::init(&CallerOf))
      .def_property_readonly("given", [](const PilotCaller& self) { return self.slot.Given(); })
      .def_property_readonly("empty", [](const PilotCaller& self) { return self.slot.Face() == nullptr; })
      .def_property_readonly("is_python", [](PilotCaller& self) { return self.Without([](PilotSeat& seat) { return seat.IsPython(); }); })
      .def_property_readonly("mode", [](PilotCaller& self) { return self.Without([](PilotSeat& seat) { return Text(seat.Mode()); }); })
      .def("abilities", &AbilitiesOf)
      .def("start",
           [](PilotCaller& self, const Text& aircraft_id, const py::object& route, const Heading& heading) {
             const auto flown = RouteOf(route);
             self.Without([&](PilotSeat& seat) { seat.Start(aircraft_id, flown, heading); });
           },
           py::arg("aircraft_id"), py::arg("route"), py::arg("heading"))
      .def("finish", [](PilotCaller& self, const Text& aircraft_id) { self.Without([&](PilotSeat& seat) { seat.Finish(aircraft_id); }); },
           py::arg("aircraft_id"))
      .def("close", [](PilotCaller& self) { self.Without([](PilotSeat& seat) { seat.Close(); }); })
      .def("set_traffic",
           [](PilotCaller& self, const Text& aircraft_id, const py::object& command) {  // a dict or an Instruction
             static const Key kRight("right_m"), kFactor("speed_factor");
             const auto right = FieldIf(command, kRight), factor = FieldIf(command, kFactor);
             const double right_m = right ? Real(right) : 0.0, speed_factor = factor ? Real(factor) : 1.0;
             self.Without([&](PilotSeat& seat) { seat.SetTraffic(aircraft_id, right_m, speed_factor); });
           },
           py::arg("aircraft_id"), py::arg("command"))
      .def("set_landing_yaw",
           [](PilotCaller& self, const Text& aircraft_id, double degrees) {
             return self.Without([&](PilotSeat& seat) { return seat.SetLandingYaw(aircraft_id, degrees); });
           },
           py::arg("aircraft_id"), py::arg("degrees"))
      .def("can_replace_arrival",
           [](PilotCaller& self, const Text& aircraft_id) {
             return self.Without([&](PilotSeat& seat) { return seat.CanReplaceArrival(aircraft_id); });
           },
           py::arg("aircraft_id"))
      .def("replace_arrival",
           [](PilotCaller& self, const Text& aircraft_id, const py::object& route) {
             const auto flown = RouteOf(route);
             return self.Without([&](PilotSeat& seat) { return seat.ReplaceArrival(aircraft_id, flown); });
           },
           py::arg("aircraft_id"), py::arg("route"))
      .def("advance",
           [](PilotCaller& self, Text aircraft_id, double seconds, const std::optional<Geodetic>& hold) {
             const contracts::StepRequest request{.aircraft_id = std::move(aircraft_id), .seconds = seconds, .hold = hold};
             return AnswerOf(self.Without([&](PilotSeat& seat) { return seat.Advance(request); }));
           },
           py::arg("aircraft_id"), py::arg("seconds"), py::arg("hold") = py::none())
      .def("submit",
           [](const std::shared_ptr<PilotCaller>& self, Text aircraft_id, double seconds, const std::optional<Geodetic>& hold) {
             return HandOver(self, {.aircraft_id = std::move(aircraft_id), .seconds = seconds, .hold = hold});
           },
           py::arg("aircraft_id"), py::arg("seconds"), py::arg("hold") = py::none())
      .def("submit_many",
           [](const std::shared_ptr<PilotCaller>& self, const py::iterable& requests) {
             py::list answers;
             for (const py::handle request : requests) answers.append(HandOver(self, RequestOf(request)));
             return answers;
           },
           py::arg("requests"))
      .def("collect",
           [](PilotCaller& self) {
             self.tick = std::make_shared<Tick>();
             py::list answers;
             for (const auto& answer : self.Without([](PilotSeat& seat) { return seat.Collect(); })) {
               const auto* const problem = std::get_if<contracts::PilotProblem>(&answer);
               if (problem) {
                 answers.append(py::make_tuple(problem->kind == contracts::PilotProblemKind::kInvalid ? "invalid" : "runtime", problem->text));
               } else {
                 answers.append(AnswerOf(answer));
               }
             }
             return answers;
           },
           "All answers of a tick: samples, and (kind, text) for an aircraft that cannot fly on.")
      .def("traffic_commands",
           [](PilotCaller& self, const py::object& observations, const py::object& policy, double now_s) {
             const auto rows = RowsOf<contracts::TrafficRow>(observations, &TrafficRowOf);
             const auto rules = PilotPolicyOf(policy);
             py::dict told;
             for (const auto& [aircraft_id, instruction] :
                  self.Without([&](PilotSeat& seat) { return seat.CommandTraffic(rows, rules, now_s); })) {
               told[py::str(aircraft_id)] = FromJson(instruction.ToRecord());
             }
             return told;
           },
           py::arg("observations"), py::arg("policy"), py::arg("now_s"))
      .def("arrival_request_decision",
           [](PilotCaller& self, double remaining_s, std::int64_t phase_index, std::int64_t descent_index, bool near_entry) {
             const contracts::ArrivalRequestSituation situation{remaining_s, phase_index, descent_index, near_entry};
             return FromJson(self.Without([&](PilotSeat& seat) { return seat.DecideArrivalRequest(situation); }).ToRecord());
           },
           py::kw_only(), py::arg("remaining_s"), py::arg("phase_index"), py::arg("descent_index"), py::arg("near_entry") = false)
      .def("departure_traffic",
           [](PilotCaller& self, const Geodetic& start, const Geodetic& climb_end, const py::object& observations, const py::object& policy) {
             static const Key kAircraft("aircraft_id"), kFlight("flight_id"), kPosition("position"), kEnd("climb_end");
             const auto others = RowsOf<contracts::DepartingAircraft>(observations, [](const py::handle& row) {
               return contracts::DepartingAircraft{.aircraft_id = Field(row, kAircraft).cast<Text>(),
                                                   .flight_id = Field(row, kFlight).cast<Text>(),
                                                   .position = Field(row, kPosition).cast<Geodetic>(),
                                                   .climb_end = Field(row, kEnd).cast<Geodetic>()};
             });
             const auto rules = PilotPolicyOf(policy);
             py::list blockers;
             for (const auto& blocker :
                  self.Without([&](PilotSeat& seat) { return seat.DepartureTraffic(start, climb_end, others, rules); })) {
               blockers.append(FromJson(blocker.ToRecord()));
             }
             return blockers;
           },
           py::arg("start"), py::arg("climb_end"), py::arg("observations"), py::arg("policy"))
      .def("separation_candidates",
           [](PilotCaller& self, const py::object& own, const py::object& observations, const py::object& policy) {
             const auto pilot = SeparationRowOf(own);
             const auto rows = RowsOf<contracts::SeparationRow>(observations, &SeparationRowOf);
             const auto rules = PilotPolicyOf(policy);
             return self.Without([&](PilotSeat& seat) { return seat.SeparationCandidates(pilot, rows, rules); });
           },
           py::arg("own"), py::arg("observations"), py::arg("policy"))
      .def("separation_clear",
           [](PilotCaller& self, const py::object& own, const Geodetic& target, const py::object& observations, const py::object& policy) {
             const auto pilot = SeparationRowOf(own);
             const auto rows = RowsOf<contracts::SeparationRow>(observations, &SeparationRowOf);
             const auto rules = PilotPolicyOf(policy);
             return self.Without([&](PilotSeat& seat) { return seat.SeparationClear(pilot, target, rows, rules); });
           },
           py::arg("own"), py::arg("target"), py::arg("observations"), py::arg("policy"))
      .def("estimate_to_entry",
           [](PilotCaller& self, const py::object& route, const Heading& heading) {
             const auto request = EntryOf(route, heading);
             return self.Without([&](PilotSeat& seat) { return seat.EstimateToEntry(request); });
           },
           py::arg("route"), py::arg("heading"))
      .def("cached_entry_estimate",
           [](PilotCaller& self, const py::object& route, const Heading& heading) {
             const auto request = EntryOf(route, heading);
             return self.Without([&](PilotSeat& seat) { return seat.CachedEntryEstimate(request); });
           },
           py::arg("route"), py::arg("heading"))
      .def("prepare_entry_estimate",
           [](PilotCaller& self, const py::object& route, const Heading& heading) {
             const auto request = EntryOf(route, heading);
             return self.Without([&](PilotSeat& seat) { return seat.PrepareEntryEstimate(request); });
           },
           py::arg("route"), py::arg("heading"))
      .def("estimate_many",
           [](PilotCaller& self, const py::iterable& requests, const py::object& on_progress) {
             std::vector<contracts::EntryRequest> entries;
             for (const py::handle request : requests) {
               const auto [route, heading] = request.cast<std::tuple<py::object, Heading>>();
               entries.push_back(EntryOf(route, heading));
             }
             PilotSeat::Progress progress;
             if (!on_progress.is_none()) {
               progress = [&](int done, int total) {
                 const py::gil_scoped_acquire lock;
                 on_progress(done, total);
               };
             }
             self.Without([&](PilotSeat& seat) { seat.EstimateMany(entries, progress); });
           },
           py::arg("requests"), py::arg("on_progress") = py::none())
      .def("remaining_route_estimate",
           [](PilotCaller& self, const py::object& route, const py::object& policy, std::int64_t first_index, std::int64_t segment_index,
              const std::optional<Geodetic>& position, const std::optional<std::array<double, 3>>& velocity, const Heading& heading,
              const std::optional<double>& tilt_deg, const std::optional<std::int64_t>& end_index) {
             const auto flown = RouteOf(route);
             const auto rules = PilotPolicyOf(policy);
             const contracts::EtaObservation observed{.first_index = first_index,
                                                      .segment_index = segment_index,
                                                      .position = position,
                                                      .velocity_ned_mps = velocity,
                                                      .heading_deg = heading,
                                                      .tilt_deg = tilt_deg,
                                                      .end_index = end_index};
             return self.Without([&](PilotSeat& seat) { return seat.RemainingRouteEstimate(*flown, rules, observed); });
           },
           py::arg("route"), py::kw_only(), py::arg("policy"), py::arg("first_index") = 0, py::arg("segment_index") = 0,
           py::arg("position") = py::none(), py::arg("velocity") = py::none(), py::arg("heading") = py::none(),
           py::arg("tilt_deg") = py::none(), py::arg("end_index") = py::none())
      .def("set_departure_weather",
           [](PilotCaller& self, const py::object& sample, const std::vector<Text>& assets) {
             const auto weather = sample.is_none() ? std::nullopt : std::optional(contracts::FlightWeather::FromRecord(ToJson(sample)));
             self.Without([&](PilotSeat& seat) { seat.SetDepartureWeather(weather, assets); });
           },
           py::arg("sample"), py::arg("assets"))
      .def("plan_of", &PlanOf, py::arg("aircraft_id"));
}
