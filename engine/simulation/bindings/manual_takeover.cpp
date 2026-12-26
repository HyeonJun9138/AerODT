#include "hand_flying.hpp"  // first: the casters have to be known before anything uses them

#include "aerodt/engine/simulation/manual_takeover.hpp"

#include <array>
#include <cmath>
#include <limits>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/pilot_pose.hpp"
#include "aerodt/communication/python/shared_face.hpp"

namespace python = aerodt::communication::python;

namespace aerodt::engine::simulation {

namespace {

using Now = std::optional<double>;

using python::FiniteOrNothing;

bool Place(ReplaceableEngine& engine, const std::string& aircraft_id, const py::object& latitude, const py::object& longitude,
           const py::object& altitude, Now heading, Now step, const py::object& airborne, Now speed_mps,
           const py::object& telemetry, const py::object& contact_heights) {
  Refresh(engine, aircraft_id);
  return manual_takeover::Place(engine, aircraft_id, python::PoseOf(latitude, longitude, altitude, heading, step, airborne,
                                                                    speed_mps, telemetry, contact_heights));
}

// A name out of the message of a page. What is no text names nothing here and is said back as it was written.
[[nodiscard]] std::string NameFrom(const py::object& given) { return py::str(given).cast<std::string>(); }
[[nodiscard]] std::optional<std::string> NameIfAny(const py::object& given) {
  return python::Truthy(given) ? std::optional(NameFrom(given)) : std::nullopt;
}

[[nodiscard]] manual_takeover::RequestDetail DetailOfRequest(const py::kwargs& named) {
  const auto given = [&named](const char* name) -> py::object {
    return named.contains(name) ? py::object(named[name]) : py::object(py::none());
  };
  const auto text = [](const py::object& value) { return python::Truthy(value) ? py::str(value).cast<std::string>() : std::string(); };
  manual_takeover::RequestDetail detail;
  const py::object message_id = given("message_id");
  detail.message_id = text(message_id);
  detail.message_id_is_name = detail.message_id.empty() || !(py::isinstance<py::list>(message_id) || py::isinstance<py::dict>(message_id));
  detail.sequence = python::ToJson(given("sequence"));
  detail.eta_s = python::ToJson(given("eta_s"));
  if (const py::object reference = given("reference_message_id"); !reference.is_none()) detail.reference_message_id = NameFrom(reference);
  detail.reason = text(given("reason"));
  return detail;
}

// ---- what the pilot did without a permission ----

// One dict for each, whoever has it: the session keeps the last answer of `advisory` for the cockpit, and the time in it goes on
// with every look of `check` until the next answer is there.
[[nodiscard]] py::object FaceOf(const std::shared_ptr<ManualViolation>& violation) {
  const py::object face = python::SharedFace(violation, [&] { return python::FromJson(violation->ToRecord()); });
  face["time_s"] = violation->time_s;
  return face;
}
[[nodiscard]] py::list FacesOf(const std::vector<std::shared_ptr<ManualViolation>>& violations) {
  py::list faces;
  for (const auto& violation : violations) faces.append(FaceOf(violation));
  return faces;
}
// `answer` with those dicts in it.
[[nodiscard]] py::object WithFaces(const Json& answer, const ScenarioEngine& engine, const std::string& aircraft_id) {
  py::object told = python::FromJson(answer);
  const AircraftPtr* const aircraft = engine.fleet->Find(aircraft_id);
  if (told.is_none() || !aircraft || !(*aircraft)->external) return told;
  if (const auto& violations = LegOf(**aircraft)->violations) told["violations"] = FacesOf(*violations);
  return told;
}

// ---- the functions -----------------------------------------------------------------------------

// A page sends what stands in its list of choices, "4" as text: int() of Python reads it.
[[nodiscard]] std::int64_t WholeOf(const py::object& given) {
  int beyond = 0;
  const long long whole = PyLong_AsLongLongAndOverflow(py::int_(given).ptr(), &beyond);
  return beyond ? std::numeric_limits<std::int64_t>::max() : whole;  // more seats than any aircraft has
}

void DefineOffers(py::module_& module) {
  module.def("_flight_of",
             [](ReplaceableEngine& engine, const AircraftPtr& aircraft) { return manual_takeover::FlightOf(engine, *aircraft); },
             py::arg("engine"), py::arg("aircraft").none(false), "The flight that is flown or comes next.");
  module.def("next_flight",
             [](ReplaceableEngine& engine, const AircraftPtr& aircraft, Now now) {
               return manual_takeover::NextFlight(engine, *aircraft, now);
             },
             py::arg("engine"), py::arg("aircraft").none(false), py::kw_only(), py::arg("now") = py::none(),
             "What this airframe flies after the one reported at the gate.");
  module.def("candidates",
             [](ReplaceableEngine& engine, const py::object& asset_id, const py::object& vertiport, const py::object& seats,
                double within_s, Now now) {
               engine.CheckThread();
               manual_takeover::OfferQuestion question{NameIfAny(asset_id), NameIfAny(vertiport), std::nullopt, within_s};
               Json::List rows;
               if (python::Truthy(seats)) {
                 // Whoever asks for a number of seats that is none hears of it when there is an aircraft to compare it with.
                 constexpr double kAnyTime = std::numeric_limits<double>::infinity();
                 if (manual_takeover::Candidates(engine, {question.asset_id, std::nullopt, std::nullopt, kAnyTime}, now).empty()) {
                   return Json(std::move(rows));
                 }
                 question.seats = WholeOf(seats);
               }
               for (const auto& offer : manual_takeover::Candidates(engine, question, now)) rows.push_back(offer.ToRecord());
               return Json(std::move(rows));
             },
             py::arg("engine"), py::kw_only(), py::arg("asset_id") = py::none(), py::arg("vertiport") = py::none(),
             py::arg("seats") = py::none(), py::arg("within_s") = manual_takeover::kOfferWindowS, py::arg("now") = py::none(),
             "The flights a person can take over, by their off-block time.");
  module.def("models",
             [](ReplaceableEngine& engine, std::optional<std::string> vertiport, double within_s, Now now) {
               engine.CheckThread();
               return manual_takeover::Models(engine, {.vertiport = vertiport, .within_s = within_s}, now);
             },
             py::arg("engine"), py::kw_only(), py::arg("vertiport") = py::none(),
             py::arg("within_s") = manual_takeover::kOfferWindowS, py::arg("now") = py::none(),
             "The airframes among them, those with most flights first.");
}

void DefineTakingOver(py::module_& module) {
  module.def("hand_over",
             [](ReplaceableEngine& engine, const py::object& given, Now now) {
               engine.CheckThread();
               const std::string aircraft_id = NameFrom(given);
               const Json answer = manual_takeover::HandOver(engine, aircraft_id, now);
               Refresh(engine, aircraft_id);
               return WithFaces(answer, engine, aircraft_id);
             },
             py::arg("engine"), py::arg("aircraft_id"), py::kw_only(), py::arg("now") = py::none(),
             "A person flies this aircraft from now on. ValueError with the text for the user when it is not possible.");
  module.def("continue_flight",
             [](ReplaceableEngine& engine, const std::string& aircraft_id, const py::object& battery_pct, Now now) {
               Refresh(engine, aircraft_id);
               return WithFaces(manual_takeover::ContinueFlight(engine, aircraft_id, FiniteOrNothing(battery_pct), now), engine, aircraft_id);
             },
             py::arg("engine"), py::arg("aircraft_id"), py::kw_only(), py::arg("battery_pct") = py::none(),
             py::arg("now") = py::none(), "The next flight of the same aircraft with the same pilot.");
  module.def("release",
             [](ReplaceableEngine& engine, const py::object& aircraft_id) {  // from a page: a number is the name of no aircraft
               engine.CheckThread();
               return py::isinstance<py::str>(aircraft_id) && manual_takeover::Release(engine, aircraft_id.cast<std::string>());
             },
             py::arg("engine"), py::arg("aircraft_id"), "Hand it back. What the person did to it stays.");
  module.def("assignment",
             [](ReplaceableEngine& engine, const std::string& aircraft_id) {
               engine.CheckThread();
               return WithFaces(manual_takeover::AssignmentOf(engine, aircraft_id), engine, aircraft_id);
             },
             py::arg("engine"), py::arg("aircraft_id"));
  module.def("prepare_initial_departure",
             [](ReplaceableEngine& engine, const AircraftPtr& aircraft, double now) {
               engine.CheckThread();
               manual_takeover::PrepareInitialDeparture(engine, aircraft, now);
             },
             py::arg("engine"), py::arg("aircraft").none(false), py::arg("now"));
  module.def("initial_departure_owner",
             [](ReplaceableEngine& engine, const std::string& origin, double now, const std::optional<std::string>& destination,
                const std::optional<std::string>& arrival_fato, const py::object& fleet) {
               engine.CheckThread();
               if (fleet.is_none())
                 return manual_takeover::InitialDepartureOwner(engine, origin, now, destination, arrival_fato);
               std::vector<AircraftPtr> those;
               for (const py::handle aircraft : fleet) those.push_back(aircraft.cast<AircraftPtr>());
               return manual_takeover::InitialDepartureOwner(engine, origin, now, destination, arrival_fato, &those);
             },
             py::arg("engine"), py::arg("origin"), py::arg("now"), py::kw_only(), py::arg("destination") = py::none(),
             py::arg("arrival_fato") = py::none(), py::arg("fleet") = py::none(),
             "Who may start before a parked aircraft that wants to leave there.");
}

void DefineRequests(py::module_& module) {
  module.def("request_departure",
             [](ReplaceableEngine& engine, const std::string& aircraft_id, Now now) {
               Refresh(engine, aircraft_id);
               return Json(manual_takeover::RequestDeparture(engine, aircraft_id, now));
             },
             py::arg("engine"), py::arg("aircraft_id"), py::kw_only(), py::arg("now") = py::none());
  module.def("advance_request",
             [](ReplaceableEngine& engine, const AircraftPtr& aircraft, double now) {
               engine.CheckThread();
               Refresh(aircraft);
               manual_takeover::AdvanceRequest(engine, aircraft, now);
             },
             py::arg("engine"), py::arg("aircraft").none(false), py::arg("now"),
             "Looks again at a request that waits. The tick calls it before anything is decided.");
  module.def("request_arrival",
             [](ReplaceableEngine& engine, const std::string& aircraft_id, Now eta_s, Now now) {
               Refresh(engine, aircraft_id);
               return Json(manual_takeover::RequestArrival(engine, aircraft_id, eta_s, now));
             },
             py::arg("engine"), py::arg("aircraft_id"), py::kw_only(), py::arg("eta_s") = py::none(),
             py::arg("now") = py::none());
  module.def("request_hold",
             [](ReplaceableEngine& engine, const std::string& aircraft_id, Now now) {
               Refresh(engine, aircraft_id);
               return Json(manual_takeover::RequestHold(engine, aircraft_id, now));
             },
             py::arg("engine"), py::arg("aircraft_id"), py::kw_only(), py::arg("now") = py::none());
  module.def("request",
             [](ReplaceableEngine& engine, const std::string& aircraft_id, const std::string& kind, const py::kwargs& detail) {
               Refresh(engine, aircraft_id);
               return Json(manual_takeover::Request(engine, aircraft_id, kind, DetailOfRequest(detail)));
             },
             py::arg("engine"), py::arg("aircraft_id"), py::arg("kind"),
             "One message of the pilot: message_id, sequence, eta_s, reference_message_id, reason.");
}

void DefineWatching(py::module_& module) {
  module.def("place", &Place, py::arg("engine"), py::arg("aircraft_id"), py::kw_only(), py::arg("latitude"),
             py::arg("longitude"), py::arg("altitude"), py::arg("heading") = py::none(), py::arg("step") = py::none(),
             py::arg("airborne") = py::none(), py::arg("speed_mps") = py::none(), py::arg("telemetry") = py::none(),
             py::arg("contact_heights") = py::none(), "Where the pilot has put it, which is where everybody sees it from now on.");
  module.def("advisory",
             [](ReplaceableEngine& engine, const std::string& aircraft_id, Now now) {
               Refresh(engine, aircraft_id);
               return WithFaces(manual_takeover::Advisory(engine, aircraft_id, now), engine, aircraft_id);
             },
             py::arg("engine"), py::arg("aircraft_id"), py::kw_only(), py::arg("now") = py::none(),
             "Everything the service says to this pilot at present.");
  module.def("check",
             [](ReplaceableEngine& engine, const std::string& aircraft_id, Now now) {
               Refresh(engine, aircraft_id);
               return FacesOf(manual_takeover::Check(engine, aircraft_id, now));
             },
             py::arg("engine"), py::arg("aircraft_id"), py::kw_only(), py::arg("now") = py::none(),
             "Writes down what the pilot does without a permission.");
}

}  // namespace

AERODT_PYTHON_BINDING(manual_takeover, "manual_procedure", "hand_leg", "scenario_engine", "flight_schedule") {
  module.attr("PHASE_MANUAL") = manual_takeover::kPhaseInAir;
  module.attr("PHASE_MANUAL_GROUND") = manual_takeover::kPhaseOnGround;
  module.attr("OFFER_WINDOW_S") = manual_takeover::kOfferWindowS;
  module.attr("INITIAL_DEPARTURE_PRIORITY_S") = manual_takeover::kInitialDeparturePriorityS;
  DefineOffers(module);
  DefineTakingOver(module);
  DefineRequests(module);
  DefineWatching(module);
}

}  // namespace aerodt::engine::simulation
