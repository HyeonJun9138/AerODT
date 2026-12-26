// Layouts, networks and requests are plain dicts in Python. They are read where they are: a call wants a few of the some
// thousand values of a layout.

#include <cstddef>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/communication/python/route_network_face.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/boarding_records.hpp"
#include "aerodt/models/flight_plan.hpp"
#include "aerodt/models/layout_records.hpp"
#include "aerodt/models/route_network.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace boarding_records = aerodt::models::boarding_records;
namespace geodesy = aerodt::foundation::geodesy;
namespace layout_records = aerodt::models::layout_records;
namespace models = aerodt::models;
namespace python = aerodt::communication::python;
using aerodt::foundation::geodesy::Geodetic;
using aerodt::foundation::records::Json;
using python::PythonRecord;

namespace {

// A place is (latitude, longitude); what follows them is not looked at.
[[nodiscard]] Geodetic PlaceFrom(py::handle place) {
  const python::Items parts(place);
  if (parts.Size() < 2) throw py::index_error("tuple index out of range");
  return {python::Real(parts[0]), python::Real(parts[1])};
}

[[nodiscard]] py::tuple PairOf(const Geodetic& place) { return py::make_tuple(place.latitude_deg, place.longitude_deg); }

[[nodiscard]] py::list PairsOf(const std::vector<Geodetic>& places) {
  py::list pairs(places.size());
  for (std::size_t i = 0; i < places.size(); ++i) pairs[i] = PairOf(places[i]);
  return pairs;
}

// Metres along a way of one point are a whole 0: nothing was added up.
[[nodiscard]] py::object LengthOf(const models::TaxiRoute& route) {
  return route.points.size() > 1 ? py::object(py::float_(route.distance_m)) : py::object(py::int_(0));
}

// None and anything else that is not a text is the name of no node.
[[nodiscard]] std::optional<std::string_view> NameFrom(py::handle name) {
  return PyUnicode_Check(name.ptr()) ? std::optional(python::Text(name)) : std::nullopt;
}

[[nodiscard]] py::object TaxiPath(py::handle layout, py::handle start, py::handle goal) {
  const models::TaxiwayGraph taxiways = layout_records::TaxiwaysOf(PythonRecord(layout));
  const auto from = NameFrom(start);
  const auto to = NameFrom(goal);
  const auto route = from && to ? taxiways.Between(*from, *to) : std::nullopt;
  if (!route) return py::none();
  py::dict record;
  record["nodes"] = route->nodes;
  record["points"] = PairsOf(route->points);
  record["distance_m"] = LengthOf(*route);
  return record;
}

[[nodiscard]] py::dict TaxiPathFromPosition(py::handle layout, py::handle position, py::handle goal, double max_join_m) {
  const models::TaxiwayGraph taxiways = layout_records::TaxiwaysOf(PythonRecord(layout));
  const models::TaxiRoute route = taxiways.From(PlaceFrom(position), NameFrom(goal).value_or(std::string_view()), max_join_m);
  py::list points = PairsOf(route.points);
  points[0] = py::tuple(py::reinterpret_borrow<py::object>(position));  // the caller's own numbers
  py::dict record;
  record["points"] = points;
  record["nodes"] = route.nodes;
  record["distance_m"] = LengthOf(route);
  return record;
}

// (the nodes by id, the ways out of each node with their metres)
[[nodiscard]] py::tuple DeckGraph(py::handle layout) {
  const PythonRecord record(layout);
  const models::TaxiwayGraph taxiways = layout_records::TaxiwaysOf(record);
  py::dict nodes;
  if (const auto list = layout_records::Filled(record, "nodes")) {
    for (std::size_t i = 0; i < list->Size(); ++i) nodes[list->At(i).At("id").Value()] = list->At(i).Value();
  }
  py::dict edges;
  for (const std::size_t origin : taxiways.Origins()) {
    py::list ways;
    for (const auto& way : taxiways.Nodes()[origin].ways) ways.append(py::make_tuple(taxiways.Nodes()[way.to].id, way.cost));
    edges[py::str(taxiways.Nodes()[origin].id)] = ways;
  }
  return py::make_tuple(nodes, edges);
}

// ------------------------------------------------------------------------------------------------ through the air

[[nodiscard]] models::PadUse UseFrom(std::string_view role) {
  return role == "takeoff" ? models::PadUse::kTakeoff : models::PadUse::kLanding;
}

// {nodes, points, links, ground, distance_m}, or None when the network does not join the two. The links are the network's own.
[[nodiscard]] py::object AirPath(py::handle network, py::handle start, py::handle goal) {
  const auto drawn = python::NetworkOf(network);
  const auto from = NameFrom(start);
  const auto to = NameFrom(goal);
  const auto path = from && to ? drawn->AirPath(*from, *to) : std::nullopt;
  if (!path) return py::none();
  const python::WayFace way(path->waypoints);
  py::list links(path->links.size());
  for (std::size_t i = 0; i < path->links.size(); ++i) {
    const models::AirPathLink& flown = path->links[i];
    py::object link = PythonRecord(network).At("links").At(*flown.drawn).Share();
    if (flown.backwards) {
      link = link.attr("copy")();
      link["from"] = way.nodes[i];
      link["to"] = way.nodes[i + 1];
    }
    links[i] = link;
  }
  py::dict record;
  record["nodes"] = way.nodes;
  record["points"] = way.points;
  record["links"] = links;
  record["ground"] = way.ground;
  record["distance_m"] = links.empty() ? py::object(py::int_(0)) : py::object(py::float_(path->distance_m));
  return record;
}

[[nodiscard]] std::set<std::string> LinkedFatos(py::handle network, const std::string& vertiport, std::string_view role) {
  if (!python::Truthy(network)) return {};
  return python::NetworkOf(network)->LinkedPads(vertiport, UseFrom(role));
}

[[nodiscard]] std::optional<std::string> FatoFor(py::handle layout, std::string_view role, py::handle wanted,
                                                 py::handle connected) {
  models::VertiportLayout deck;
  deck.fatos =
      layout_records::ItemsOf<models::LayoutFato>(PythonRecord(layout), "fatos", &layout_records::FatoOf<PythonRecord>);
  const auto joined = connected.is_none() ? std::set<std::string>() : py::cast<std::set<std::string>>(connected);
  const models::LayoutFato* const fato = deck.FatoFor(UseFrom(role), NameFrom(wanted).value_or(std::string_view()), &joined);
  return fato ? std::optional(fato->id) : std::nullopt;
}

// ------------------------------------------------------------------------------------------------------ the plan

[[nodiscard]] std::optional<std::string> TextIf(const PythonRecord& record, std::string_view name) {
  const auto found = layout_records::Filled(record, name);
  return found ? std::optional(std::string(found->AsText())) : std::nullopt;
}

// A number that BuildPlan's caller left out stays what a new request has; see MissNumbers.
[[nodiscard]] models::PlanRequest RequestFrom(const PythonRecord& record) {
  models::PlanRequest request;
  request.from_vertiport = std::string(record.At("from_vertiport").AsText());
  request.to_vertiport = std::string(record.At("to_vertiport").AsText());
  request.from_gate = TextIf(record, "from_gate");
  request.to_gate = TextIf(record, "to_gate");
  request.from_fato = TextIf(record, "from_fato");
  request.to_fato = TextIf(record, "to_fato");
  if (const auto passengers = record.Find("passengers")) request.passengers = static_cast<int>(passengers->AsInteger());
  if (const auto seats = record.Find("seat_capacity")) request.seat_capacity = static_cast<int>(seats->AsInteger());
  // Python's float(): a text will do.
  if (const auto start = record.Find("battery_start_pct")) request.battery_start_pct = py::float_(start->Share());
  if (const auto target = record.Find("charge_target_pct")) request.charge_target_pct = py::float_(target->Share());
  return request;
}

// A plan needs these. They are missed (KeyError) only when nothing else stops the flight: a refusal that tells the user what
// to change comes first.
void MissNumbers(const PythonRecord& request, py::handle departure_taxi) {
  for (const char* const name : {"passengers", "battery_start_pct", "charge_target_pct"}) static_cast<void>(request.At(name));
  if (python::Truthy(departure_taxi)) static_cast<void>(PythonRecord(departure_taxi).At("distance_m"));
}

// The last of several with one id. Of its lounges only those that people of `gate` walk by.
[[nodiscard]] std::optional<models::VertiportRecord> VertiportFrom(const python::Items& vertiports, const std::string& id,
                                                                   const std::optional<std::string>& gate) {
  std::optional<PythonRecord> stored;
  for (std::size_t i = 0; i < vertiports.Size(); ++i) {
    const PythonRecord record(vertiports[i]);
    if (const auto name = record.Find("id"); name && name->IsText() && name->AsText() == id) stored = record;
  }
  if (!stored || id.empty()) return std::nullopt;
  models::VertiportRecord vertiport = layout_records::DefinitionOf(*stored);
  if (const auto layout = layout_records::Filled(*stored, "layout")) {
    layout_records::ReadDeck(vertiport.layout, *layout);
    if (const std::string* const stand = vertiport.layout.GateFor(gate)) {
      if (auto deck = boarding_records::DeckAround(*layout, *stand)) vertiport.layout.boarding = *std::move(deck);
    }
  }
  return vertiport;
}

// A way over the deck as ground control proposes it.
[[nodiscard]] models::TaxiRoute TaxiRouteFrom(const PythonRecord& record) {
  models::TaxiRoute route;
  if (const auto nodes = layout_records::Filled(record, "nodes"))
    route.nodes = boarding_records::ListOf<std::string>(*nodes, &boarding_records::TextOf<PythonRecord>);
  if (const auto points = layout_records::Filled(record, "points")) {
    route.points =
        boarding_records::ListOf<Geodetic>(*points, [](const PythonRecord& point) { return PlaceFrom(point.Value()); });
  }
  route.distance_m = layout_records::RealOrZero(record, "distance_m");
  const auto given = [&](std::string_view name) {
    const auto found = record.Find(name);
    return found && !found->IsNull() ? found : std::nullopt;
  };
  if (const auto id = given("route_id")) route.route_id = std::string(id->AsText());
  if (const auto rank = given("rank")) route.rank = static_cast<int>(rank->AsInteger());
  if (const auto clear = given("clear_distance_m")) route.clear_distance_m = clear->AsReal();
  if (const auto blocked = given("blocked_by"))
    route.blocked_by = boarding_records::ListOf<std::string>(*blocked, &boarding_records::TextOf<PythonRecord>);
  return route;
}

[[nodiscard]] models::AircraftChoice ChoiceFrom(const PythonRecord& record) {
  models::AircraftChoice choice;
  choice.asset_id = std::string(record.At("asset_id").AsText());
  choice.name = std::string(record.At("name").AsText());
  choice.flight_model_label = std::string(record.At("flight_model_label").AsText());
  choice.flight_model = python::ToJson(record.At("flight_model").Value());
  if (const auto design = layout_records::Filled(record, "design")) {
    choice.design = {python::ToJson(design->At("visual").Value()), design->At("hover_kw").AsReal(),
                     design->At("cruise_kw").AsReal(), design->At("battery_kwh").AsReal(), design->At("cruise_mps").AsReal()};
  }
  return choice;
}

// None when the network does not join the two pads.
[[nodiscard]] py::object BuildPlan(py::handle request, py::handle vertiports, py::handle network, py::handle air_taxi,
                                   py::handle aircraft, py::handle door, py::handle profile, py::handle supplied_air_path,
                                   py::handle departure_taxi) {
  const models::PlanRequest asked = RequestFrom(PythonRecord(request));
  const python::Items records(vertiports.is_none() ? py::handle(py::tuple()) : vertiports);
  const auto from = VertiportFrom(records, asked.from_vertiport, asked.from_gate);
  const auto to = VertiportFrom(records, asked.to_vertiport, asked.to_gate);
  const auto drawn = network.is_none() ? std::make_shared<const models::RouteNetwork>() : python::NetworkOf(network);
  const auto supplied =
      supplied_air_path.is_none() ? std::nullopt : std::optional(python::AirPathFrom(PythonRecord(supplied_air_path)));
  const auto proposed =
      python::Truthy(departure_taxi) ? std::optional(TaxiRouteFrom(PythonRecord(departure_taxi))) : std::nullopt;
  const models::PlannedAircraft representative = models::PlannedAircraft::FromRecord(python::ToJson(air_taxi));
  const models::AircraftChoice choice = ChoiceFrom(PythonRecord(aircraft));
  const models::AircraftDoor hatch = boarding_records::DoorOf(PythonRecord(door));
  const models::PlanSources sources{.departure = from ? &*from : nullptr,
                                    .arrival = to ? &*to : nullptr,
                                    .network = *drawn,
                                    .air_taxi = representative,
                                    .aircraft = choice,
                                    .door = hatch,
                                    .profile = models::OperatingProfile::FromRecord(python::ToJson(profile)),
                                    .supplied = supplied ? &*supplied : nullptr,
                                    .departure_taxi = proposed ? &*proposed : nullptr};
  Json record;
  try {
    const py::gil_scoped_release unlocked;
    record = models::BuildPlan(asked, sources).ToRecord(Json());
  } catch (const models::UnconnectedAirRoute&) {
    if (network.is_none()) python::RefuseMissingNetwork(network);
    return py::none();
  }
  MissNumbers(PythonRecord(request), departure_taxi);
  py::object plan = python::FromJson(record);
  plan["request"] = request.attr("copy")();
  return plan;
}

[[nodiscard]] py::object GroundLeg(std::string_view stage, const std::string& name, py::handle taxi, std::string_view datum,
                                   py::handle aircraft, std::optional<double> speed_mps) {
  const double speed = speed_mps && *speed_mps != 0 ? *speed_mps : PythonRecord(aircraft).At("taxi_speed_mps").AsReal();
  py::object leg = python::FromJson(models::GroundLeg(models::StageOf(stage), name, TaxiRouteFrom(PythonRecord(taxi)),
                                                      models::HeightDatum::FromText(datum), speed)
                                        .ToRecord());
  // By itself it has no place in a flight: when it begins, and what the battery holds then, is not known.
  for (const char* const field : {"start_s", "end_s", "energy_kwh", "battery_start_pct", "battery_end_pct"})
    leg.attr("pop")(field);
  return leg;
}

// (the vertiports a flight can be planned between, {the id of each: the ids that the links reach from it})
[[nodiscard]] py::tuple PlanChoices(py::handle vertiports, py::handle network) {
  py::dict index;  // by id: a later record takes the place of an earlier one
  if (!vertiports.is_none()) {
    for (const py::handle record : vertiports) {
      if (const auto id = layout_records::Filled(PythonRecord(record), "id")) index[id->Value()] = record;
    }
  }
  std::vector<models::VertiportRecord> records;
  records.reserve(index.size());
  for (const auto& [id, stored] : index) {
    models::VertiportRecord& record = records.emplace_back();
    record.id = std::string(python::Text(id));
    if (const auto layout = layout_records::Filled(PythonRecord(stored), "layout")) {
      record.layout.gates = layout_records::ItemsOf<std::string>(*layout, "gates", &layout_records::IdOf<PythonRecord>);
      record.layout.fatos =
          layout_records::ItemsOf<models::LayoutFato>(*layout, "fatos", &layout_records::FatoOf<PythonRecord>);
    }
  }
  py::list places;
  py::dict reachable;
  for (const models::PlanChoice& choice : models::PlanChoices(records, *python::NetworkOf(network))) {
    const py::object stored = index[py::str(choice.id)];
    py::dict place;
    place["id"] = choice.id;
    place["name"] = stored.attr("get")("name", choice.id);
    place["gates"] = choice.gates;
    place["takeoff_fato"] = choice.takeoff_fato;
    place["landing_fato"] = choice.landing_fato;
    place["latitude"] = stored.attr("get")("latitude");
    place["longitude"] = stored.attr("get")("longitude");
    places.append(place);
    if (choice.reachable) reachable[py::str(choice.id)] = *choice.reachable;
  }
  return py::make_tuple(places, reachable);
}

}  // namespace

AERODT_PYTHON_BINDING(flight_plan) {
  module.attr("HOVER_CAPTURE_M") = models::kHoverCaptureM;
  module.attr("ROUTE_CAPTURE_M") = models::kRouteCaptureM;

  module.def("waypoint_capture_m", &models::WaypointCapture, py::arg("vertical"), py::arg("rise_m"),
             py::arg("hover_m") = models::kHoverCaptureM, py::arg("route_m") = models::kRouteCaptureM);
  // Metres between two places along the sphere.
  module.def(
      "haversine_m",
      [](py::handle a, py::handle b) {
        const Geodetic from = PlaceFrom(a);
        const Geodetic to = PlaceFrom(b);
        return geodesy::GreatCircleDistance(from.latitude_deg, from.longitude_deg, to.latitude_deg, to.longitude_deg);
      },
      py::arg("a"), py::arg("b"));
  // A place of a layout, metres east and north of its frame, as (latitude, longitude).
  module.def(
      "local_to_global",
      [](py::handle frame, double east, double north) {
        static const python::Key kLatitude("latitude"), kLongitude("longitude");
        models::LayoutFrame origin;
        origin.latitude_deg = python::Real(python::Field(frame, kLatitude));
        origin.longitude_deg = python::Real(python::Field(frame, kLongitude));
        return PairOf(models::LocalToGlobal(origin, east, north));
      },
      py::arg("frame"), py::arg("east"), py::arg("north"));

  // The way over a deck from one of its nodes to another, {nodes, points, distance_m}, or None.
  module.def("taxi_path", &TaxiPath, py::arg("layout"), py::arg("start_id"), py::arg("goal_id"));
  // The way on from where an aircraft stands. ValueError when no taxiway passes near enough.
  module.def("taxi_path_from_position", &TaxiPathFromPosition, py::arg("layout"), py::arg("position"), py::arg("goal_id"),
             py::arg("max_join_m") = models::TaxiwayGraph::kMaxJoinM);
  module.def("deck_graph", &DeckGraph, py::arg("layout"));

  module.def("air_path", &AirPath, py::arg("network"), py::arg("start_id"), py::arg("goal_id"));
  // The pads of one deck that the network joins for a role.
  module.def("linked_fatos", &LinkedFatos, py::arg("network"), py::arg("vertiport_id"), py::arg("role"));
  module.def("fato_for", &FatoFor, py::arg("layout"), py::arg("role"), py::arg("wanted") = py::none(),
             py::arg("connected") = py::none());

  py::list stages;
  for (const models::PlanStage& stage : models::PlanStages()) {
    py::object record = python::FromJson(stage.ToRecord());
    record["tilt"] = py::tuple(record["tilt"]);
    stages.append(record);
  }
  module.attr("STAGES") = stages;
  module.attr("SCHEMA_VERSION") = models::kFlightPlanVersion;
  module.attr("MAXIMUM_SEATS") = models::kMaximumSeats;
  module.attr("DEFAULT_BATTERY_START_PCT") = models::kDefaultBatteryStartPct;
  module.attr("DEFAULT_CHARGE_TARGET_PCT") = models::kDefaultChargeTargetPct;
  module.attr("GATE_HOLD_SECONDS") = models::kGateHoldS;

  module.def(
      "air_taxi",
      [](const Json& two_seats) {
        return models::PlannedAircraft::AirTaxi(models::EnergyProfile::FromRecord(two_seats)).ToRecord();
      },
      py::arg("energy_profile"));
  module.def("plan_choices", &PlanChoices, py::arg("vertiports"), py::arg("network"));
  module.def("build_plan", &BuildPlan, py::arg("request"), py::arg("vertiports"), py::arg("network"), py::kw_only(),
             py::arg("air_taxi"), py::arg("aircraft"), py::arg("door"), py::arg("profile"),
             py::arg("supplied_air_path") = py::none(), py::arg("departure_taxi") = py::none());
  module.def("ground_leg", &GroundLeg, py::arg("stage_id"), py::arg("name"), py::arg("taxi"), py::arg("datum"),
             py::arg("aircraft"), py::arg("speed") = py::none());
}
