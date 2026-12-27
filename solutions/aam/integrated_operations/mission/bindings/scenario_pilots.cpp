// The pilots of a scenario as the Python around the engine, the tests and the tools know them. The day engine calls PilotFleet
// itself.
#include "aerodt/solutions/aam/mission/scenario_pilots.hpp"

#include <tuple>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/library_casters.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"
#include "aerodt/communication/python/python_flight_library.hpp"
#include "aerodt/communication/python/shared_face.hpp"

namespace mission = aerodt::solutions::aam::mission;
using namespace aerodt::communication::python;
using aerodt::engine::contracts::EntryRequest;
using aerodt::engine::contracts::PilotProblem;
using aerodt::engine::contracts::PilotProblemKind;
using aerodt::engine::contracts::PilotSample;
using aerodt::engine::contracts::Telemetry;
using aerodt::models::FlightModelCatalog;
using mission::FlightWeather;
using mission::Geodetic;
using mission::PilotFleet;
using mission::PilotPolicy;
using mission::RouteFlight;
using mission::StepRequest;

namespace {

using Heading = std::optional<double>;

// Whatever flies or waits does it without the lock of Python: another thread may need it to go on.
template <typename Call>
auto WithoutLock(const Call& call) -> decltype(call()) {
  if (!PyGILState_Check()) return call();
  const py::gil_scoped_release release;
  return call();
}

[[nodiscard]] py::dict CopyOf(const py::object& mapping) {
  py::dict copy;
  copy.attr("update")(mapping);
  return copy;
}
// The rules of a pilot. Whoever gave them as a dict finds the keys of that dict in `prediction_policy`, and no others.
[[nodiscard]] std::shared_ptr<const PilotPolicy> PolicyOf(const py::object& rules) {
  const py::dict given = rules.is_none() ? py::dict() : CopyOf(rules);
  PilotPolicy read = PilotPolicyOf(given);
  read.climb_rate_given = given.contains("climb_rate_mps");
  read.hold_speed_given = given.contains("hold_speed_mps");
  const auto policy = std::make_shared<const PilotPolicy>(std::move(read));
  static_cast<void>(SharedFace(policy, [&] { return given; }));
  return policy;
}
// What a prediction flies by: these rules, and the speed of this flight. A flight of the day engine has all of them.
[[nodiscard]] py::dict PredictionPolicyOf(const RouteFlight& flight) {
  const auto& policy = flight.Policy();
  py::dict rules = CopyOf(SharedFace(policy, [&] { return CopyOf(py::cast(*policy, py::return_value_policy::copy)); }));
  rules["max_speed_mps"] = flight.SpeedLimit();
  return rules;
}

[[nodiscard]] std::optional<FlightWeather> WeatherOf(const py::object& sample) {
  return sample.is_none() ? std::nullopt : std::optional(FlightWeather::FromRecord(ToJson(sample)));
}
[[nodiscard]] std::vector<double> NumbersOf(const py::object& tuning) {
  return tuning.is_none() ? std::vector<double>() : tuning.cast<std::vector<double>>();
}
[[nodiscard]] StepRequest RequestOf(const py::handle& request) {
  auto [aircraft_id, seconds, hold] = request.cast<std::tuple<std::string, double, std::optional<Geodetic>>>();
  return {.aircraft_id = std::move(aircraft_id), .seconds = seconds, .hold = hold};
}
[[nodiscard]] EntryRequest EntryRequestOf(const py::object& route, const Heading& heading) { return {.route = RouteOf(route), .heading_deg = heading}; }

// What is known after a step that went well, or the exception of one that did not. The record is the one the engine hangs on
// the aircraft: `aircraft.telemetry = pilots.advance(...)` copies nothing.
[[nodiscard]] std::shared_ptr<Telemetry> AnswerOf(const mission::StepAnswer& answer) {
  if (const auto* problem = std::get_if<PilotProblem>(&answer)) {
    if (problem->kind == PilotProblemKind::kInvalid) throw std::invalid_argument(problem->text);
    throw std::runtime_error(problem->text);
  }
  return std::make_shared<Telemetry>(std::get<PilotSample>(answer));
}

// The answer of one aircraft, for whoever fetches it later. The first question makes the record, every other one gets the same.
class LaterAnswer {
 public:
  explicit LaterAnswer(std::shared_ptr<PilotFleet::Step> step) : step_(std::move(step)) {}

  [[nodiscard]] bool Done() const { return step_->Done(); }
  [[nodiscard]] std::shared_ptr<Telemetry> Result(const std::optional<double>& timeout_s) {
    if (answer_) return answer_;
    if (timeout_s && !WithoutLock([&] { return step_->WaitFor(*timeout_s); })) {
      py::set_error(PyExc_TimeoutError, "the aircraft is still flying");
      throw py::error_already_set();
    }
    try {
      const auto& answer = WithoutLock([&]() -> const mission::StepAnswer& { return step_->Answer(); });
      if (!answer_) answer_ = AnswerOf(answer);  // somebody else may have waited too, and was here first
    } catch (const py::error_already_set& defect) {
      // The step keeps the one exception, and pybind11 can hand it to Python only once: everybody who asks gets it anew.
      PyErr_SetObject(defect.type().ptr(), defect.value().ptr());
      throw py::error_already_set();
    }
    return answer_;
  }

 private:
  std::shared_ptr<PilotFleet::Step> step_;
  std::shared_ptr<Telemetry> answer_;
};

[[nodiscard]] LaterAnswer Submit(PilotFleet& fleet, StepRequest request) {
  return LaterAnswer(WithoutLock([&] { return fleet.Submit(std::move(request)); }));
}

// {aircraft: ([(seconds into the step, state), ...], the legs of its flight, where it waits)}
[[nodiscard]] py::dict TakeSamples(PilotFleet& fleet) {
  py::dict taken;
  for (const auto& [aircraft_id, track] : fleet.TakeSamples()) {
    py::list samples;
    for (const auto& [elapsed_s, sample] : track.samples) samples.append(py::make_tuple(elapsed_s, FromSample(sample)));
    taken[py::str(aircraft_id)] = py::make_tuple(samples, SharedFace(track.legs, [&] { return ToPython(*track.legs); }), track.hold);
  }
  return taken;
}

[[nodiscard]] py::dict TrafficCommands(const py::object& awareness, const py::object& observations, const py::object& policy, double now_s) {
  py::dict commands = awareness.attr("commands")(observations, policy, now_s);
  for (const py::handle row : observations) {
    if (!py::bool_(row.attr("get")("psu_forecast"))) continue;
    const auto readback = mission::ArrivalReadbackOf(TrafficRowWithoutPlaceOf(row), now_s);
    if (!readback) continue;
    const py::object aircraft_id = row["aircraft_id"];
    py::dict command = commands.contains(aircraft_id) ? py::dict(commands[aircraft_id].attr("copy")()) : py::dict();
    command["arrival_readback"] = FromJson(readback->ToRecord());
    commands[aircraft_id] = command;
  }
  return commands;
}

[[nodiscard]] py::list DepartureTraffic(const Geodetic& start, const Geodetic& climb_end, const py::object& observations,
                                        const py::object& policy, const FlightModelCatalog& models) {
  std::vector<aerodt::engine::contracts::TrafficInSight> others;
  for (const py::handle other : observations) others.push_back(TrafficInSightOf(other));
  py::list blockers;
  for (const auto& blocker : mission::DepartureTrafficOf(start, climb_end, others, PilotPolicyOf(policy), models))
    blockers.append(FromJson(blocker.ToRecord()));
  return blockers;
}

}  // namespace

AERODT_PYTHON_BINDING(scenario_pilots, "pilot_seat", "pilot_vehicle", "decision_policy", "mission_phases", "vehicle_flight_models",
                      "traffic_awareness", "native_pilot", "vehicle_execution") {
  TranslateLibraryProblems();

  module.attr("MODE") = PilotFleet::kMode;
  py::tuple heavy(mission::kHeavyVariants.size());
  for (std::size_t i = 0; i < heavy.size(); ++i) heavy[i] = py::str(std::string(mission::kHeavyVariants[i]));
  module.attr("HEAVY_VARIANTS") = heavy;
  module.def("is_heavy", [](const FlightModelCatalog& models, const std::optional<std::string>& model) { return mission::IsHeavy(models, model); },
             py::arg("models"), py::arg("model").none(true));
  module.def("fast_cpu_sets", [](const std::vector<ProcessorUnit>& performance, int fast_workers) {
    return py::tuple(py::cast(mission::FastCpuSets(performance, fast_workers)));
  }, py::arg("performance"), py::arg("fast_workers"));

  py::class_<RouteFlight, std::shared_ptr<RouteFlight>>(module, "FlightPilot")
      .def(py::init([](const py::object& library, const py::object& route, const Heading& heading, const py::object& policy,
                       const py::object& tuning, const py::object& flight_weather) {
             const auto libraries = FlightLibrariesOf(library);
             const auto flown = RouteOf(route);
             const auto rules = PolicyOf(policy);
             const auto numbers = NumbersOf(tuning);
             const auto weather = WeatherOf(flight_weather);
             return WithoutLock([&] { return std::make_shared<RouteFlight>(*libraries, *flown, heading, rules, numbers, weather); });
           }),
           py::arg("library"), py::arg("route"), py::arg("heading").none(true), py::arg("policy") = py::none(),
           py::arg("tuning") = py::none(), py::kw_only(), py::arg("flight_weather") = py::none())
      .def(
          "advance",
          [](RouteFlight& flight, double seconds, const std::optional<Geodetic>& hold) {
            return FromSample(WithoutLock([&] { return flight.Advance(seconds, hold); }));
          },
          py::arg("seconds"), py::arg("hold") = py::none(),
          "Flies on along the route, or to `hold` and waits there. What the aircraft measures then.")
      .def(
          "replace_arrival",
          [](RouteFlight& flight, const py::object& route) {
            const auto flown = RouteOf(route);
            return WithoutLock([&] { return flight.ReplaceArrival(*flown); });
          },
          py::arg("route"), "Flies the end of this route from now on. False: refused, the old one goes on.")
      .def("continue_from", &RouteFlight::ContinueFrom, py::arg("phase_index"), py::arg("segment_index"),
           py::call_guard<py::gil_scoped_release>(),
           "While it waits beside its route: goes on with this leg of it. False: refused.")
      .def("close", [](RouteFlight& flight) { WithoutLock([&] { flight.Close(); }); })
      .def(
          "ned",
          [](const RouteFlight& flight, const Geodetic& point) {
            const auto place = flight.Origin().ToNed(point);
            return py::make_tuple(place[0], place[1], place[2]);
          },
          py::arg("point"))
      .def_property_readonly("native", [](const RouteFlight& flight) { return FromFlightPhysics(flight.Physics()); })
      .def_property_readonly("flight_model", &RouteFlight::Model)
      .def_property_readonly("origin", [](const RouteFlight& flight) { return flight.Origin().Place(); })
      .def_property_readonly("waypoints",
                             [](const RouteFlight& flight) {
                               const auto& waypoints = flight.Profile().waypoints;
                               py::tuple rows(waypoints.size());
                               for (std::size_t i = 0; i < waypoints.size(); ++i) {
                                 const auto& to = waypoints[i];
                                 rows[i] =
                                     py::make_tuple(to.north_m, to.east_m, to.down_m, to.speed_mps, to.on_wing, to.capture_m);
                               }
                               return rows;
                             })
      .def_property_readonly("indices", [](const RouteFlight& flight) { return flight.Profile().phases; })
      .def_property_readonly("prediction_points",
                             [](const RouteFlight& flight) {
                               const auto legs = flight.Profile().legs;
                               return SharedFace(legs, [&] { return ToPython(*legs); });
                             })
      .def_property_readonly("prediction_policy", &PredictionPolicyOf)
      .def_property_readonly("timeout", &RouteFlight::Timeout)
      .def_property_readonly("floor", &RouteFlight::Floor)
      .def_property_readonly("hold_s", &RouteFlight::HoldTime)
      .def_property_readonly("last_index", &RouteFlight::PhaseIndex)
      .def_property_readonly("phase_started", &RouteFlight::PhaseStart);

  py::class_<LaterAnswer>(module, "LaterAnswer")
      .def("done", &LaterAnswer::Done)
      .def("result", &LaterAnswer::Result, py::arg("timeout") = py::none(),
           "What the aircraft measures after its step, or the exception that ended its flight.");

  py::class_<PilotFleet, aerodt::engine::contracts::PilotSeat, std::shared_ptr<PilotFleet>>(module, "PilotFleet")
      .def(py::init([](const py::object& library, const std::shared_ptr<FlightModelCatalog>& models, const py::object& policy,
                       const py::object& tuning, int workers, int fast_workers, std::vector<std::uint32_t> fast_cpu_sets) {
             PilotFleet::Setup setup{.policy = PolicyOf(policy),
                                     .tuning = NumbersOf(tuning),
                                     .crew = mission::PilotCrew::Of(workers, fast_workers, std::move(fast_cpu_sets))};
             return std::shared_ptr<PilotFleet>(new PilotFleet(FlightLibrariesOf(library), models, std::move(setup)),
                                                [](PilotFleet* fleet) { WithoutLock([&] { delete fleet; }); });
           }),
           py::arg("library"), py::arg("models"), py::arg("policy"), py::arg("tuning"), py::arg("workers"),
           py::arg("fast_workers") = 0, py::arg("fast_cpu_sets") = std::vector<std::uint32_t>())
      .def_property_readonly("library", [](const PilotFleet& fleet) { return FromFlightLibraries(fleet.Libraries()); })
      .def_property_readonly(
          "flight_weather",
          [](const PilotFleet& fleet) { return fleet.Weather() ? FromJson(fleet.Weather()->ToRecord()) : py::none(); })
      .def_property_readonly("workers", [](const PilotFleet& fleet) { return fleet.Crew().workers; })
      .def_property_readonly("fast_workers", [](const PilotFleet& fleet) { return fleet.Crew().fast_workers; })
      .def_property_readonly("awareness", &PilotFleet::Awareness, py::return_value_policy::reference_internal)
      .def(
          "threads",
          [](const PilotFleet& fleet) {
            py::list threads;
            for (const auto& thread : fleet.Threads())
              threads.append(py::make_tuple(thread.thread_id, thread.fast, thread.pinned));
            return threads;
          },
          "(number, takes the heavy aircraft first, stays on its processors) of every thread that flies for it.")
      .def(
          "set_policy", [](PilotFleet& fleet, const py::object& policy) { fleet.SetPolicy(PolicyOf(policy)); }, py::arg("policy"))
      .def(
          "set_departure_weather",
          [](PilotFleet& fleet, const py::object& sample, const std::vector<std::string>& assets) {
            fleet.RequireOnGround();
            const auto weather = WeatherOf(sample);
            WithoutLock([&] { fleet.SetDepartureWeather(weather, assets); });
          },
          py::arg("sample").none(true), py::arg("assets"))

      .def(
          "start",
          [](PilotFleet& fleet, const std::string& aircraft_id, const py::object& route, const Heading& heading) {
            const auto flown = RouteOf(route);
            WithoutLock([&] { fleet.Start(aircraft_id, flown, heading); });
          },
          py::arg("aircraft_id"), py::arg("route"), py::arg("heading").none(true))
      .def(
          "finish", [](PilotFleet& fleet, const std::string& aircraft_id) { WithoutLock([&] { fleet.Finish(aircraft_id); }); },
          py::arg("aircraft_id"))
      .def("close", [](PilotFleet& fleet) { WithoutLock([&] { fleet.Close(); }); })
      .def("flight", &PilotFleet::Find, py::arg("aircraft_id"), "The flight of an aircraft, None without one.")
      .def("aircraft", &PilotFleet::AircraftInFlight)

      .def(
          "advance",
          [](PilotFleet& fleet, std::string aircraft_id, double seconds, const std::optional<Geodetic>& hold) {
            const StepRequest request{.aircraft_id = std::move(aircraft_id), .seconds = seconds, .hold = hold};
            return AnswerOf(WithoutLock([&] { return fleet.Advance(request); }));
          },
          py::arg("aircraft_id"), py::arg("seconds"), py::arg("hold") = py::none())
      .def(
          "submit",
          [](PilotFleet& fleet, std::string aircraft_id, double seconds, const std::optional<Geodetic>& hold) {
            return Submit(fleet, {.aircraft_id = std::move(aircraft_id), .seconds = seconds, .hold = hold});
          },
          py::arg("aircraft_id"), py::arg("seconds"), py::arg("hold") = py::none())
      .def(
          "submit_many",
          [](PilotFleet& fleet, const py::iterable& requests) {
            std::vector<StepRequest> steps;
            for (const py::handle request : requests) steps.push_back(RequestOf(request));
            py::list answers;
            for (StepRequest& step : steps) answers.append(Submit(fleet, std::move(step)));
            return answers;
          },
          py::arg("requests"))
      .def("set_sample_cadence", &PilotFleet::SetSampleCadence, py::arg("seconds").none(true))
      .def("take_samples", &TakeSamples)

      .def("set_traffic", &PilotFleet::SetTraffic, py::arg("aircraft_id"), py::arg("right_m"), py::arg("speed_factor"),
           py::call_guard<py::gil_scoped_release>())
      .def("set_landing_yaw", &PilotFleet::SetLandingYaw, py::arg("aircraft_id"), py::arg("degrees"),
           py::call_guard<py::gil_scoped_release>())
      .def("can_replace_arrival", &PilotFleet::CanReplaceArrival, py::arg("aircraft_id"),
           py::call_guard<py::gil_scoped_release>())
      .def(
          "replace_arrival",
          [](PilotFleet& fleet, const std::string& aircraft_id, const py::object& route) {
            const auto flown = RouteOf(route);
            return WithoutLock([&] { return fleet.ReplaceArrival(aircraft_id, flown); });
          },
          py::arg("aircraft_id"), py::arg("route"))
      .def("continue_from", &PilotFleet::ContinueFrom, py::arg("aircraft_id"), py::arg("phase_index"), py::arg("segment_index"),
           py::call_guard<py::gil_scoped_release>())
      .def(
          "slowest_on_wing",
          [](const PilotFleet& fleet, const py::object& route, const py::object& policy) {
            return fleet.SlowestOnWing(*RouteOf(route), PilotPolicyOf(policy));
          },
          py::arg("route"), py::arg("policy"), "The speed below which its wing no longer carries it round a bend, m/s.")

      .def(
          "estimate_to_entry",
          [](PilotFleet& fleet, const py::object& route, const Heading& heading) {
            return fleet.EstimateToEntry(EntryRequestOf(route, heading));
          },
          py::arg("route"), py::arg("heading").none(true))
      .def(
          "cached_entry_estimate",
          [](PilotFleet& fleet, const py::object& route, const Heading& heading) {
            return fleet.CachedEntryEstimate(EntryRequestOf(route, heading));
          },
          py::arg("route"), py::arg("heading").none(true))
      .def(
          "estimate_many",
          [](PilotFleet& fleet, const py::iterable& requests, const py::object& on_progress) {
            std::vector<EntryRequest> entries;
            for (const py::handle request : requests) {
              const auto [route, heading] = request.cast<std::tuple<py::object, Heading>>();
              entries.push_back(EntryRequestOf(route, heading));
            }
            PilotFleet::Progress progress;
            if (!on_progress.is_none()) {
              progress = [&](int done, int total) {
                const py::gil_scoped_acquire lock;
                on_progress(done, total);
              };
            }
            return WithoutLock([&] { return fleet.EstimateAll(entries, progress); });
          },
          py::arg("requests"), py::arg("on_progress") = py::none());

  // ---- decisions of a pilot, for a seat that has no fleet ----
  module.def("arrival_request_decision", [](double lead_s, double remaining_s, std::int64_t phase_index, std::int64_t descent_index, bool near_entry) {
    return FromJson(mission::ArrivalRequestDecisionOf({remaining_s, phase_index, descent_index, near_entry}, lead_s).ToRecord());
  }, py::arg("lead_s"), py::arg("remaining_s"), py::arg("phase_index"), py::arg("descent_index"), py::arg("near_entry"));
  module.def("departure_traffic", &DepartureTraffic, py::arg("start"), py::arg("climb_end"), py::arg("observations"),
             py::arg("policy"), py::arg("models"));
  module.def("traffic_commands", &TrafficCommands, py::arg("awareness"), py::arg("observations"), py::arg("policy"), py::arg("now_s"));
}
