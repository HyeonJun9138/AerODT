#include "aerodt/engine/simulation/managed_traffic.hpp"

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/native_seat.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/route_paths.hpp"
#include "aerodt/communication/python/text_values.hpp"

namespace models = aerodt::models;
namespace simulation = aerodt::engine::simulation;
using aerodt::communication::python::AnyText;
using aerodt::communication::python::CallPython;
using aerodt::communication::python::FromJson;
using aerodt::communication::python::ToJson;
using aerodt::foundation::records::Json;

namespace {

// A seat written in Python: `decide(situation, context, refused)` answers {'rule', 'action', 'limit'?} or None.
class PythonTrafficSeat final : public simulation::TrafficSeat {
 public:
  explicit PythonTrafficSeat(py::handle seat) : seat_(seat) {}

  std::optional<simulation::TrafficAnswer> Decide(simulation::TrafficSituation situation,
                                                  const simulation::TrafficFigures& figures,
                                                  std::span<const std::string> refused) override {
    const py::gil_scoped_acquire lock;
    py::tuple rules(refused.size());
    for (std::size_t i = 0; i < refused.size(); ++i)
      rules[i] = refused[i].empty() ? py::object(py::none()) : py::object(py::str(refused[i]));
    const auto given =
        CallPython<py::object>("decide", seat_.attr("decide"), NameOf(situation), FromJson(figures.ToRecord()), rules);
    if (!py::bool_(given)) return std::nullopt;
    const Json answer = ToJson(given);
    const Json* const name = answer.Find("action");
    const auto action = name && name->IsText() ? simulation::TrafficActionNamed(name->AsText()) : std::nullopt;
    if (!action) return std::nullopt;
    return simulation::TrafficAnswer{answer.TextIf("rule"), *action, answer.RealIf("limit")};
  }

 private:
  py::handle seat_;
};

// None is asked like any other object: it has no `decide`, and that is the error Python code gets.
[[nodiscard]] std::shared_ptr<simulation::TrafficSeat> SeatFrom(const py::object& seat) {
  auto face = aerodt::communication::python::SeatOf<simulation::TrafficSeat, PythonTrafficSeat>(seat);
  return face ? face : std::make_shared<PythonTrafficSeat>(seat);
}

[[nodiscard]] simulation::TrafficRequest RequestFrom(const py::handle& request) {
  return {AnyText(request["id"]), AnyText(request["origin"]), AnyText(request["destination"]),
          request["requested_s"].cast<double>(), request["passengers"].cast<std::int64_t>()};
}

[[nodiscard]] simulation::TrafficOrder OrderFrom(const py::object& order) {
  if (!py::bool_(order)) return {};
  const auto key = order["key"].cast<std::string>();
  const auto named = simulation::TrafficOrderKeyNamed(key);
  if (!named) throw py::key_error(key);
  return {*named, order["window_s"].cast<double>()};
}

[[nodiscard]] models::PadUse UseNamed(const std::string& kind) {
  if (kind != "departure" && kind != "arrival") throw py::key_error(kind);
  return kind == "departure" ? models::PadUse::kTakeoff : models::PadUse::kLanding;
}

[[nodiscard]] py::tuple FreeTimeRecord(const simulation::FreeTime& free) {
  return py::make_tuple(free.at_s, free.blocker.empty() ? py::object(py::none()) : py::object(py::str(free.blocker)));
}

[[nodiscard]] py::dict Analyze(const Json& network, const Json& traffic, const py::object& seat, const py::object& order,
                               const py::object& requests) {
  const auto study = models::StudyNetwork::Validated(network);
  const auto profile = simulation::TrafficProfile::Validated(traffic);
  const auto face = SeatFrom(seat);
  const auto turns = OrderFrom(order);
  std::vector<py::object> given;
  std::vector<simulation::TrafficRequest> wanted;
  if (!requests.is_none())
    for (const py::handle request : requests) {
      given.push_back(py::reinterpret_borrow<py::object>(request));
      wanted.push_back(RequestFrom(request));
    }
  simulation::TrafficDayReport report;
  Json record;
  {
    const py::gil_scoped_release unlocked;
    report = simulation::AnalyzeTraffic(study, profile, *face, turns, requests.is_none() ? nullptr : &wanted);
    record = report.ToRecord();
  }
  const auto answer = FromJson(record).cast<py::dict>();
  if (!requests.is_none()) {
    // A flight keeps everything its request has, also what the day does not look at.
    const py::list flights = answer["replay"]["flights"];
    for (std::size_t i = 0; i < report.flights.size(); ++i) {
      py::object flight = given[report.flights[i].number].attr("copy")();
      flight.attr("update")(flights[i]);
      flights[i] = flight;
    }
  }
  return answer;
}

}  // namespace

AERODT_PYTHON_BINDING(managed_traffic) {
  aerodt::communication::python::TranslateRefusals();
  module.attr("MAX_FLIGHTS") = simulation::kMaxTrafficFlights;
  module.attr("MAX_EVENTS") = simulation::kMaxTrafficEvents;
  module.attr("DEFAULT_TRAFFIC") = simulation::TrafficProfile().ToRecord();
  module.def("describe", &simulation::TrafficOptions);
  module.def(
      "validate_traffic", [](const Json& raw) { return simulation::TrafficProfile::Validated(raw).ToRecord(); },
      py::arg("raw") = py::none());
  module.def(
      "demand",
      [](const py::object&, const Json& traffic, const py::dict& reachable) {
        simulation::ReachableVertiports ports;
        for (const auto& [origin, destinations] : reachable)
          ports.Set(AnyText(origin), destinations.cast<std::vector<std::string>>());
        Json::List records;
        for (const auto& request : simulation::DayRequests(simulation::TrafficProfile::Validated(traffic), ports))
          records.push_back(Json::Object({{"id", request.id},
                                          {"origin", request.origin},
                                          {"destination", request.destination},
                                          {"requested_s", request.requested_s},
                                          {"passengers", request.passengers}}));
        return Json(std::move(records));
      },
      py::arg("network"), py::arg("traffic"), py::arg("reachable"));
  module.def("analyze", &Analyze, py::arg("network"), py::arg("traffic"), py::arg("seat"), py::arg("order") = py::none(),
             py::kw_only(), py::arg("requests") = py::none());

  py::class_<simulation::TrafficSeat, std::shared_ptr<simulation::TrafficSeat>>(module, "TrafficSeat");
  py::class_<simulation::UseCalendar>(module, "UseCalendar")
      .def(
          "earliest",
          [](const simulation::UseCalendar& self, double at, double duration) {
            return FreeTimeRecord(self.Earliest(at, duration));
          },
          py::arg("at"), py::arg("duration"))
      .def("add", &simulation::UseCalendar::Add, py::arg("start"), py::arg("end"), py::arg("flight"));
  py::class_<simulation::FatoCalendar>(module, "FatoCalendar")
      .def(py::init([](const Json& traffic) {
             return simulation::FatoCalendar(simulation::TrafficProfile::Validated(traffic));
           }),
           py::arg("traffic"))
      .def(
          "earliest",
          [](const simulation::FatoCalendar& self, double at, const std::string& kind, double extra_s) {
            return FreeTimeRecord(self.Earliest(at, UseNamed(kind), extra_s));
          },
          py::arg("at"), py::arg("kind"), py::arg("extra_s") = 0.0)
      .def(
          "add",
          [](simulation::FatoCalendar& self, double at, const std::string& kind, const std::string& flight, double extra_s) {
            self.Add(at, UseNamed(kind), flight, extra_s);
          },
          py::arg("at"), py::arg("kind"), py::arg("flight"), py::arg("extra_s") = 0.0);

  // A day that is looked into while it is planned, for tests and studies.
  struct OpenDay {
    models::StudyNetwork network;
    std::shared_ptr<simulation::TrafficSeat> seat;
    simulation::TrafficDay day;
  };
  py::class_<OpenDay>(module, "TrafficDay")
      .def(py::init([](const Json& network, const Json& traffic, const py::object& seat, bool all_arrival_fatos) {
             auto study = models::StudyNetwork::FromRecord(network);
             auto face = SeatFrom(seat);
             simulation::TrafficDay day(study, simulation::TrafficProfile::Validated(traffic), *face, all_arrival_fatos);
             return std::unique_ptr<OpenDay>(new OpenDay{std::move(study), std::move(face), std::move(day)});
           }),
           py::arg("network"), py::arg("traffic"), py::arg("seat"), py::kw_only(), py::arg("all_arrival_fatos") = false,
           py::keep_alive<1, 4>())
      .def_property_readonly("speeds",
                             [](const OpenDay& self) {
                               py::dict speeds;
                               for (const models::RouteSegment segment : models::kRouteSegments)
                                 speeds[py::cast(models::NameOf(segment))] = self.day.Traffic().Speeds().Of(segment);
                               return speeds;
                             })
      .def_property_readonly("options",
                             [](const OpenDay& self) {
                               py::dict options;
                               for (const auto& [origin, destinations] : self.day.Reachable())
                                 for (const std::string& destination : destinations)
                                   options[py::make_tuple(origin, destination)] = aerodt::communication::python::PathRecords(
                                       self.day.Graph(), *self.day.RoutesBetween(origin, destination));
                               return options;
                             })
      .def_property_readonly("pads",
                             [](const py::object& self) {
                               auto& day = self.cast<OpenDay&>().day;
                               py::dict pads;
                               for (const models::RouteEnd& end : day.Graph().Ends())
                                 if (end.pad)
                                   pads[py::str(end.id)] =
                                       py::cast(&day.Fato(end.id), py::return_value_policy::reference_internal, self);
                               return pads;
                             })
      .def_property_readonly("stands",
                             [](const py::object& self) {
                               auto& open = self.cast<OpenDay&>();
                               py::dict stands;
                               for (const models::StudyVertiport& port : open.network.vertiports) {
                                 py::list pads;
                                 for (simulation::UseCalendar& stand : open.day.Stands(port.id))
                                   pads.append(py::cast(&stand, py::return_value_policy::reference_internal, self));
                                 stands[py::str(port.id)] = std::move(pads);
                               }
                               return stands;
                             })
      .def_property_readonly("flights",
                             [](const OpenDay& self) {
                               Json::List records;
                               for (const auto& flight : self.day.Flights()) records.push_back(flight.ToRecord());
                               return Json(std::move(records));
                             })
      .def_property_readonly("events",
                             [](const OpenDay& self) {
                               Json::List records;
                               for (const auto& event : self.day.Events())
                                 records.push_back(event.ToRecord(records.size() + 1));
                               return Json(std::move(records));
                             })
      .def("plan_flight", [](OpenDay& self, const py::dict& flight) { self.day.PlanFlight(RequestFrom(flight)); },
           py::arg("flight"));
}
