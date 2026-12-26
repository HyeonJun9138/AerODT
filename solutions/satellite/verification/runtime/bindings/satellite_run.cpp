// A verification run for Python: the clock, the commands and what leaves it. What a run keeps is
// shown as plain dicts and lists, copies of what it has at that moment.
#include <cstddef>
#include <cstdint>
#include <initializer_list>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/sdc_seats.hpp"
#include "aerodt/communication/python/seat_slot.hpp"
#include "aerodt/solutions/satellite/verification/run.hpp"

namespace python = aerodt::communication::python;
namespace sdc = aerodt::engine::contracts::sdc;
namespace simulation = aerodt::solutions::satellite::mission_simulation;
namespace verification = aerodt::solutions::satellite::verification;
using aerodt::foundation::records::Json;
using verification::Delivery;
using verification::Run;

namespace {

// Whoever sits in the seats of a run, with the Python objects among them.
class Seats : public python::HoldsPython {
 public:
  Seats(const py::dict& models, const py::object& functions) {
    satellite_.Set(models["satellite"], python::SatelliteModelOf(models["satellite"]));
    communication_.Set(models["communication"], python::CommunicationModelOf(models["communication"]));
    observation_.Set(models["observation"], python::ObservationModelOf(models["observation"]));
    resource_.Set(models["resource"], python::ResourceModelOf(models["resource"]));
    mission_execution_.Set(models["mission_execution"], python::MissionExecutionModelOf(models["mission_execution"]));
    functions_.Set(functions, python::OperatingFunctionsOf(functions));
    if (!satellite_.Face() || !communication_.Face() || !observation_.Face() || !resource_.Face() ||
        !mission_execution_.Face() || !functions_.Face()) {
      throw py::type_error("a run asks five models and the operating functions");
    }
  }
  [[nodiscard]] sdc::SimulationModels Models() const {
    return {satellite_.Face(), communication_.Face(), observation_.Face(), resource_.Face(), mission_execution_.Face()};
  }
  [[nodiscard]] const std::shared_ptr<sdc::OperatingFunctions>& Functions() const { return functions_.Face(); }
  [[nodiscard]] py::object GivenFunctions() const { return functions_.Given(); }

  int VisitPython(visitproc visit, void* arg) const override {
    const std::initializer_list<const python::HoldsPython*> seats{&satellite_, &communication_,     &observation_,
                                                                  &resource_,  &mission_execution_, &functions_};
    for (const auto* const seat : seats) {
      if (const int stop = seat->VisitPython(visit, arg)) return stop;
    }
    return 0;
  }
  void ReleasePython() override {
    const std::initializer_list<python::HoldsPython*> seats{&satellite_, &communication_,     &observation_,
                                                            &resource_,  &mission_execution_, &functions_};
    for (auto* const seat : seats) seat->ReleasePython();
  }

 protected:
  ~Seats() = default;

 private:
  python::SeatSlot<sdc::SatelliteModel> satellite_;
  python::SeatSlot<sdc::CommunicationModel> communication_;
  python::SeatSlot<sdc::ObservationModel> observation_;
  python::SeatSlot<sdc::ResourceModel> resource_;
  python::SeatSlot<sdc::MissionExecutionModel> mission_execution_;
  python::SeatSlot<sdc::OperatingFunctions> functions_;
};

class SeatedRun final : public Seats, public Run {
 public:
  SeatedRun(const Json& document, double epoch_unix_s, std::string run_id, const py::dict& models, const py::object& functions,
            bool routes)
      : Seats(models, functions), Run(document, epoch_unix_s, std::move(run_id), Models(), Functions(), routes) {}
};

// A number a person gave: nothing for what is none, a bool included.
[[nodiscard]] std::optional<double> NumberOf(const py::handle& given) {
  if (py::isinstance<py::bool_>(given) || (!py::isinstance<py::int_>(given) && !py::isinstance<py::float_>(given)))
    return std::nullopt;
  const double number = PyFloat_AsDouble(given.ptr());
  if (!PyErr_Occurred()) return number;
  PyErr_Clear();  // a whole number no double can hold: too large for whatever it is
  return std::nullopt;
}

// Something that is no text names nobody.
[[nodiscard]] std::string NameOf(const py::handle& given) {
  return py::isinstance<py::str>(given) ? given.cast<std::string>() : std::string();
}

[[nodiscard]] Delivery DeliveryOf(const py::handle& commands, const py::handle& source) {
  return {python::CommandsOf(commands), sdc::Meaning<sdc::Source>(NameOf(source))};
}

[[nodiscard]] std::optional<std::string> OriginOf(const py::object& origin) {
  return origin.is_none() ? std::nullopt : std::optional(NameOf(origin));
}

[[nodiscard]] simulation::TargetFacts TargetsOf(const std::optional<Json>& targets) {
  return targets && targets->Truthy() ? simulation::TargetFacts::FromRecord(*targets) : simulation::TargetFacts();
}

template <typename Records>
[[nodiscard]] py::list ListOf(const Records& records) {
  py::list list;
  for (const auto& record : records) list.append(python::FromJson(record.ToRecord()));
  return list;
}

[[nodiscard]] py::dict ShownViews(const Run::Views& views) {
  py::dict shown;
  for (const auto& [name, view] : views) shown[py::str(name)] = python::FromJson(view.ToRecord());
  return shown;
}

[[nodiscard]] py::dict Step(SeatedRun& self, const py::iterable& external, const py::object& incoming) {
  std::set<std::string> outside;
  for (const py::handle name : external) outside.insert(name.cast<std::string>());
  std::map<std::string, std::vector<Delivery>> arrived;
  if (!incoming.is_none()) {
    for (const auto& [name, answers] : incoming.cast<py::dict>()) {
      std::vector<Delivery>& deliveries = arrived[name.cast<std::string>()];
      for (const py::handle answer : answers) {
        const auto pair = answer.cast<std::pair<py::object, py::object>>();
        deliveries.push_back(DeliveryOf(pair.first, pair.second));
      }
    }
  }
  Run::Views views;
  {
    const py::gil_scoped_release unlocked;
    views = self.Step(outside, arrived);
  }
  return ShownViews(views);
}

// One value of every satellite, by its id.
template <typename Value>
[[nodiscard]] auto OfEach(Value value) {
  return [value](const SeatedRun& self) {
    py::dict values;
    for (std::size_t index = 0; index < self.Order().size(); ++index) values[py::str(self.Order()[index])] = value(self, index);
    return values;
  };
}

[[nodiscard]] py::list HoldingsOf(const SeatedRun& self, std::size_t index) {
  py::list held;
  for (const verification::Datum* const datum : self.Satellites()[index].holdings) held.append(datum->id);
  return held;
}

[[nodiscard]] py::set PeersOf(const SeatedRun& self, std::size_t index) {
  py::set peers;
  for (const std::size_t other : self.Satellites()[index].peers) peers.add(self.Order()[other]);
  return peers;
}

[[nodiscard]] py::dict DataOf(const SeatedRun& self) {
  py::dict data;
  for (const auto& datum : self.Data()) data[py::str(datum->id)] = python::FromJson(datum->ToRecord());
  return data;
}

[[nodiscard]] py::dict AnalysesOf(const SeatedRun& self) {
  py::dict analyses;
  for (const Run::Analysis& job : self.Analyses()) {
    const Json record =
        Json::Object({{"data_id", job.datum->id}, {"verdict", job.command.ToRecord()}, {"remaining_s", job.remaining_s}});
    analyses[py::str(self.Order()[job.satellite])] = python::FromJson(record);
  }
  return analyses;
}

[[nodiscard]] py::dict OutcomesOf(const SeatedRun& self) {
  py::dict outcomes;
  for (const auto& [satellite, applied] : self.Outcomes()) outcomes[py::str(satellite)] = ListOf(applied);
  return outcomes;
}

[[nodiscard]] Json SamplesOf(const SeatedRun& self) {
  const verification::RunSamples& samples = self.Samples();
  return Json::Object({{"steps", samples.steps},
                       {"battery_min", samples.battery_min},
                       {"isl_up", samples.isl_up},
                       {"isl_total", samples.isl_total},
                       {"overflows", samples.overflows}});
}

[[nodiscard]] Json CountsOf(const SeatedRun& self) {
  Json::Record counts;
  for (const auto& [what, count] : self.Counts()) counts.Append(what, count);
  return Json(std::move(counts));
}

[[nodiscard]] Json RoutesOf(SeatedRun& self, const std::string& satellite) {
  Json::Record routes;
  for (const auto& [target, path] : self.RoutesOf(satellite)) routes.Append(target, Json(Json::List(path.begin(), path.end())));
  return Json(std::move(routes));
}

}  // namespace

AERODT_PYTHON_BINDING(satellite_run, "sdc") {
  module.attr("LOW_BATTERY") = Run::kLowBattery;
  module.attr("EVENT_LIMIT") = Run::kEventLimit;
  module.attr("ALERT_MB") = Run::kAlertMb;

  py::class_<Run, std::shared_ptr<Run>> run(module, "Run");  // what a mission is told on

  // The seats come before the run in a SeatedRun, so its Run lies further in: pybind11 has to be told to look for it there.
  py::class_<SeatedRun, Run, std::shared_ptr<SeatedRun>>(module, "SdcRun", python::CollectsCycles<SeatedRun>(),
                                                         py::multiple_inheritance())
      .def(py::init<const Json&, double, std::string, const py::dict&, const py::object&, bool>(), py::arg("config"),
           py::arg("epoch_unix_s"), py::arg("run_id"), py::arg("models"), py::arg("functions"), py::arg("routes") = false)
      // the clock and the step
      .def_property_readonly("run_id", &SeatedRun::Id)
      .def_property_readonly("time_s", &SeatedRun::TimeS)
      .def_property_readonly("step_s", &SeatedRun::StepS)
      .def_property("duration_s", &SeatedRun::DurationS, &SeatedRun::EndAt)
      .def_property_readonly("sequence", &SeatedRun::Sequence)
      .def_property_readonly("finished", &SeatedRun::Finished)
      .def(
          "utc", [](const SeatedRun& self, std::optional<double> time_s) { return self.Utc(time_s.value_or(self.TimeS())); },
          py::arg("time_s") = py::none())
      .def("step", &Step, py::arg("external") = py::tuple(), py::arg("incoming") = py::none())
      .def("advance", &SeatedRun::Advance, py::arg("steps"), py::call_guard<py::gil_scoped_release>())
      // who is in it
      .def_property_readonly("functions", &SeatedRun::GivenFunctions)
      .def_property_readonly("order", &SeatedRun::Order)
      .def_property_readonly("stations",
                             [](const SeatedRun& self) {
                               py::set stations;
                               for (const auto& station : self.Configured().stations) stations.add(station.id);
                               return stations;
                             })
      .def_property_readonly("place", OfEach([](const SeatedRun& self, std::size_t index) {
                               return py::make_tuple(self.Satellites()[index].plane, self.Satellites()[index].slot);
                             }))
      .def_property_readonly("peers", OfEach(&PeersOf))
      // its state
      .def_property_readonly(
          "soc", OfEach([](const SeatedRun& self, std::size_t index) { return self.Satellites()[index].battery_soc; }))
      .def_property_readonly("load",
                             OfEach([](const SeatedRun& self, std::size_t index) { return self.Satellites()[index].load_w; }))
      .def_property_readonly(
          "busy_share", OfEach([](const SeatedRun& self, std::size_t index) { return self.Satellites()[index].busy_share; }))
      .def_property_readonly("states", OfEach([](const SeatedRun& self, std::size_t index) {
                               return python::FromJson(self.States()[index].ToRecord());
                             }))
      .def_property_readonly("holdings", OfEach(&HoldingsOf))
      .def_property_readonly("links", [](const SeatedRun& self) { return ListOf(self.Links()); })
      .def_property_readonly("data", &DataOf)
      .def_property_readonly("analyses", &AnalysesOf)
      .def_property_readonly("transfers", [](const SeatedRun& self) { return ListOf(self.Transfers()); })
      .def_property_readonly("carried_mb",
                             [](const SeatedRun& self) {
                               return Json::Object({{"isl", self.CarriedMb(sdc::LinkKind::kInterSatellite)},
                                                    {"ground", self.CarriedMb(sdc::LinkKind::kGround)}});
                             })
      .def(
          "used_mb", [](const SeatedRun& self, const std::string& satellite) { return Json(self.UsedMb(satellite)); },
          py::arg("satellite"))
      // the record
      .def_property_readonly("events", [](const SeatedRun& self) { return ListOf(self.Events()); })
      .def_property_readonly("event_total", &SeatedRun::EventTotal)
      .def("counted", &CountsOf)
      .def_property_readonly("samples", &SamplesOf)
      // faults
      .def_property_readonly("faults", [](const SeatedRun& self) { return ListOf(self.Faults()); })
      .def("dead", &SeatedRun::Dead)
      .def(
          "inject_fault",
          [](SeatedRun& self, const py::object& kind, const py::object& target, const py::object& duration_s) {
            return self.InjectFault(NameOf(kind), NameOf(target), NumberOf(duration_s)).ToRecord();
          },
          py::arg("kind"), py::arg("target"), py::arg("duration_s"))
      .def(
          "clear_fault", [](SeatedRun& self, const py::object& fault_id) { return self.ClearFault(NameOf(fault_id)); },
          py::arg("fault_id"))
      .def(
          "restart",
          [](SeatedRun& self, const std::string& satellite, const py::object& recovered) {
            const bool recovers = py::bool_(recovered);
            self.Restart(satellite, recovers);
            return recovers;
          },
          py::arg("satellite"), py::arg("recovered"))
      // data and commands
      .def(
          "seed",
          [](SeatedRun& self, const py::iterable& holders, const py::object& size_mb, const std::string& target_id,
             const py::object& priority, const py::object& delivered, const py::object& origin) {
            std::vector<std::string> names;
            for (const py::handle holder : holders) names.push_back(NameOf(holder));
            return self.Seed(names, NumberOf(size_mb), target_id, NameOf(priority), py::bool_(delivered), OriginOf(origin));
          },
          py::arg("holders"), py::arg("size_mb"), py::arg("target_id") = "SEEDED", py::arg("priority") = "normal",
          py::arg("delivered") = false, py::arg("origin") = py::none())
      .def(
          "apply",
          [](SeatedRun& self, const std::string& satellite, const py::object& commands, const py::object& source) {
            return self.Apply(satellite, DeliveryOf(commands, source)).ToRecord();
          },
          py::arg("satellite"), py::arg("commands"), py::arg("source"))
      .def_property_readonly("outcomes", &OutcomesOf)
      .def(
          "datum_state",
          [](const SeatedRun& self, const Json& datum) {
            const std::string& id = datum.At("id").AsText();
            const verification::Datum* const found = self.FindDatum(id);
            if (!found) throw aerodt::foundation::records::MissingField(id);
            return std::string(self.StateOf(*found));
          },
          py::arg("datum"))
      // what leaves
      .def(
          "view", [](SeatedRun& self, const std::string& satellite) { return self.ViewOf(satellite).ToRecord(); },
          py::arg("satellite"))
      .def("routes", &RoutesOf, py::arg("satellite"))
      .def(
          "facts",
          [](const SeatedRun& self, const std::optional<Json>& targets) { return self.Facts(TargetsOf(targets)).ToRecord(); },
          py::arg("targets") = py::none())
      .def(
          "verify",
          [](const SeatedRun& self, const std::optional<Json>& targets) { return self.Verify(TargetsOf(targets)).ToRecord(); },
          py::arg("targets") = py::none())
      .def(
          "snapshot",
          [](const SeatedRun& self, const std::optional<std::map<std::string, std::string>>& sources, std::int64_t events,
             std::int64_t data) { return self.Snapshot(sources.value_or(std::map<std::string, std::string>()), events, data); },
          py::arg("sources") = py::none(), py::arg("events") = 60, py::arg("data") = 40);
}
