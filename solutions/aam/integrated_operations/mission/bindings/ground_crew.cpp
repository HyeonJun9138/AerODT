// The ground crew for Python: a day is the engine, whose aircraft and layouts are read in place while the question lasts.
#include "aerodt/solutions/aam/mission/ground_crew.hpp"

#include <map>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/models/boarding_records.hpp"
#include "aerodt/models/deck_ground_records.hpp"
#include "aerodt/solutions/aam/mission/ground_crew_records.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace models = aerodt::models;
namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using mission::CrewAircraft;
using python::Attribute;
using python::Field;
using python::FieldIf;
using python::Key;
using python::PythonRecord;
using python::Real;
using python::Text;
using python::Truthy;

namespace {

[[nodiscard]] double RealOrZero(const py::object& value) { return Truthy(value) ? Real(value) : 0.0; }
[[nodiscard]] std::optional<std::string> TextIf(const py::object& value) {
  return value && !value.is_none() ? std::optional(std::string(Text(value))) : std::nullopt;
}

[[nodiscard]] mission::CrewDeckPtr DeckOf(const std::string& vertiport_id, py::handle layout) {
  const PythonRecord record(layout);
  auto deck = std::make_shared<mission::CrewDeck>();
  deck->vertiport_id = vertiport_id;
  deck->layout_id = reinterpret_cast<std::uintptr_t>(layout.ptr());
  deck->boarding = std::make_shared<const models::BoardingDeck>(models::boarding_records::DeckOf(record));
  deck->ground = std::make_shared<const models::DeckGround>(models::deck_ground_records::GroundOf(record));
  return deck;
}

// None and an empty record are no schedule.
[[nodiscard]] std::optional<mission::StairPlan> StairPlanOf(const py::object& schedule) {
  return Truthy(schedule) ? std::optional(mission::ground_crew_records::StairPlanOf(PythonRecord(schedule))) : std::nullopt;
}

[[nodiscard]] CrewAircraft AircraftOf(py::handle aircraft) {
  static const Key kId("aircraft_id"), kAsset("asset_id"), kPhase("phase"), kVertiport("vertiport"), kStand("stand"), kFlight("flight"),
      kFlightId("flight_id"), kOrigin("origin"), kDestination("destination"), kArrivalStand("arrival_stand"), kClearance("clearance"),
      kAirborne("airborne"), kLongitude("longitude"), kLatitude("latitude"), kHeading("heading"), kSpeed("speed_mps"), kElapsed("elapsed"),
      kInstruction("instruction"), kAction("action"), kPassengers("passengers"), kRoute("route"), kBoarding("boarding"),
      kAlighting("alighting"), kUnloading("unloading"), kFrom("from_s"), kDuration("duration_s"), kSchedule("schedule"), kEnergy("energy"),
      kParkedAt("parked_at"), kChargeState("charge_state"), kProfile("profile"), kConnectDelay("connect_delay_s");
  CrewAircraft found;
  found.aircraft_id = Text(Attribute(aircraft, kId));
  found.asset_id = TextIf(Attribute(aircraft, kAsset)).value_or("");
  found.phase = Text(Attribute(aircraft, kPhase));
  found.vertiport = TextIf(Attribute(aircraft, kVertiport));
  found.stand = TextIf(Attribute(aircraft, kStand));
  found.airborne = Truthy(Attribute(aircraft, kAirborne));
  found.place = {Real(Attribute(aircraft, kLongitude)), Real(Attribute(aircraft, kLatitude))};
  found.heading_deg = RealOrZero(Attribute(aircraft, kHeading));
  found.speed_mps = Real(Attribute(aircraft, kSpeed));
  if (const py::object flight = Attribute(aircraft, kFlight); Truthy(flight)) {
    found.flight = CrewAircraft::Flight{TextIf(FieldIf(flight, kFlightId)), TextIf(FieldIf(flight, kOrigin)).value_or(""),
                                        TextIf(FieldIf(flight, kDestination)).value_or(""), TextIf(FieldIf(flight, kArrivalStand))};
  }
  if (found.flight && (found.phase == "gate_out" || found.phase == "gate_in")) {
    found.elapsed_s = Real(Attribute(aircraft, kElapsed));
    if (const py::object clearance = Attribute(aircraft, kClearance); Truthy(clearance)) {
      found.cleared_stand = TextIf(Attribute(clearance, kStand));
    }
    const py::object action = FieldIf(Attribute(aircraft, kInstruction), kAction);
    found.waits_on_ground = action && Text(action) == "ground_wait";
    const py::object passengers = Attribute(aircraft, kPassengers);
    found.has_passengers = Truthy(passengers) && py::int_(passengers).cast<long long>() != 0;
    if (const py::object route = Attribute(aircraft, kRoute); found.has_passengers && Truthy(route)) {
      if (found.phase == "gate_out") found.boarding = StairPlanOf(Attribute(route, kBoarding));
      if (found.phase == "gate_in") found.alighting = StairPlanOf(Attribute(route, kAlighting));
    }
  }
  if (found.phase == "parked" && found.vertiport && found.stand && !found.stand->empty()) {
    if (const py::object unloading = Attribute(aircraft, kUnloading); Truthy(unloading)) {
      found.unloading = CrewAircraft::Unloading{Real(Field(unloading, kFrom)), Real(Field(unloading, kDuration)),
                                                StairPlanOf(FieldIf(unloading, kSchedule))};
    }
    const py::object energy = Attribute(aircraft, kEnergy);
    if (const py::object since = Attribute(energy, kParkedAt); !since.is_none()) {
      found.parked_at_s = Real(since);
      found.charge_state = simulation::ChargeStateOf(Text(Attribute(energy, kChargeState)));
      if (found.charge_state != simulation::ChargeState::kDisconnected) {
        found.connect_delay_s = Real(Field(Attribute(energy, kProfile), kConnectDelay));
      }
    }
  }
  return found;
}

class PythonCrewDay final : public mission::CrewDay {
 public:
  // `cabin_profile(asset_id)` reads the asset's record; `connection(engine, aircraft)` answers the socket or None.
  PythonCrewDay(py::handle engine, py::handle cabin_profile, py::handle connection)
      : engine_(engine), cabin_profile_(cabin_profile), connection_(connection) {}

  const std::vector<CrewAircraft>& Fleet() override {
    if (!read_) {
      for (const py::handle aircraft : py::iter(engine_.attr("aircraft").attr("values")())) {
        objects_.push_back(py::reinterpret_borrow<py::object>(aircraft));
        fleet_.push_back(AircraftOf(aircraft));
      }
      read_ = true;
    }
    return fleet_;
  }

  std::vector<std::pair<std::string, std::uintptr_t>> Decks() override {
    static const Key kLayout("layout");
    std::vector<std::pair<std::string, std::uintptr_t>> decks;
    const py::object records = py::getattr(engine_, "_vertiports", py::dict());
    for (const py::handle item : py::iter(records.attr("items")())) {
      const python::Items pair(item);
      const py::object layout = Truthy(pair[1]) ? FieldIf(pair[1], kLayout) : py::object();
      decks.emplace_back(std::string(Text(pair[0])), reinterpret_cast<std::uintptr_t>(layout.ptr()));
    }
    return decks;
  }

  mission::CrewDeckPtr DeckAt(const std::string& vertiport_id) override {
    if (const auto known = decks_.find(vertiport_id); known != decks_.end()) return known->second;
    const py::object layout = engine_.attr("_layout")(vertiport_id);
    return decks_.emplace(vertiport_id, Truthy(layout) ? DeckOf(vertiport_id, layout) : nullptr).first->second;
  }

  double DeckHeightM(const std::string& vertiport_id) override { return Real(engine_.attr("_deck_height")(vertiport_id)); }
  double GroundRadiusM(const CrewAircraft& aircraft) override { return Real(engine_.attr("_ground_radius")(ObjectOf(aircraft))); }
  const models::AircraftDoor& DoorOf(const std::string& asset_id) override { return AssetOf(asset_id).door; }
  double WorkerForwardM(const std::string& asset_id) override { return AssetOf(asset_id).worker_forward_m; }

  std::optional<simulation::ChargingConnection> ConnectionOf(const CrewAircraft& aircraft) override {
    static const Key kCharger("charger_id"), kVertiport("vertiport_id"), kLongitude("longitude_deg"), kLatitude("latitude_deg"),
        kAltitude("altitude_m"), kForward("port_forward_m"), kRight("port_right_m"), kHeight("port_height_m");
    const py::object socket = connection_(engine_, ObjectOf(aircraft));
    if (!Truthy(socket)) return std::nullopt;
    const auto real = [&socket](const Key& name) { return Real(Field(socket, name)); };
    return simulation::ChargingConnection{std::string(Text(Field(socket, kCharger))), std::string(Text(Field(socket, kVertiport))),
                                          real(kLongitude), real(kLatitude), real(kAltitude), real(kForward), real(kRight), real(kHeight)};
  }

 private:
  struct Asset {
    models::AircraftDoor door;
    double worker_forward_m{};
  };

  [[nodiscard]] const py::object& ObjectOf(const CrewAircraft& aircraft) const { return objects_.at(static_cast<std::size_t>(&aircraft - fleet_.data())); }

  [[nodiscard]] const Asset& AssetOf(const std::string& asset_id) {
    if (const auto known = assets_.find(asset_id); known != assets_.end()) return known->second;
    static const Key kDoor("ground_door"), kPort("charging_port"), kWorker("worker_forward_m");
    const py::object profile = cabin_profile_(asset_id);
    Asset asset;
    // As door_spec of passenger_boarding.py: an asset that is known and says nothing of its door has none to walk to.
    if (const py::object door = FieldIf(profile, kDoor); Truthy(door)) {
      asset.door = models::boarding_records::DoorOf(PythonRecord(door));
    } else {
      asset.door.walk_visible = !Truthy(profile);
    }
    if (const py::object port = FieldIf(profile, kPort)) asset.worker_forward_m = RealOrZero(FieldIf(port, kWorker));
    return assets_.emplace(asset_id, std::move(asset)).first->second;
  }

  py::handle engine_;
  py::handle cabin_profile_;
  py::handle connection_;
  bool read_{};
  std::vector<py::object> objects_;
  std::vector<CrewAircraft> fleet_;
  std::map<std::string, mission::CrewDeckPtr> decks_;
  std::map<std::string, Asset> assets_;
};

[[nodiscard]] py::list Rows(mission::GroundCrew& crew, py::handle engine, double now_s, py::handle cabin_profile, py::handle connection) {
  PythonCrewDay day(engine, cabin_profile, connection);
  py::list rows;
  for (const mission::CrewRow& row : crew.Rows(day, now_s)) rows.append(python::FromJson(row.ToRecord()));
  return rows;
}

// The pieces of the aircraft standing on a deck, and the key of the walks round them.
[[nodiscard]] py::tuple StandingOn(py::handle engine, const std::string& vertiport_id, py::handle layout, py::handle cabin_profile) {
  PythonCrewDay day(engine, cabin_profile, py::none());
  const mission::StandingAircraft standing = mission::StandingOn(day, *DeckOf(vertiport_id, layout));
  py::tuple rings(standing.rings.size());
  for (std::size_t i = 0; i < standing.rings.size(); ++i) {
    py::tuple ring(standing.rings[i].size());
    for (std::size_t j = 0; j < standing.rings[i].size(); ++j) ring[j] = py::make_tuple(standing.rings[i][j].x_m, standing.rings[i][j].y_m);
    rings[i] = ring;
  }
  return py::make_tuple(rings, py::tuple(py::cast(standing.key)));
}

[[nodiscard]] models::EastNorth PlaceOf(py::handle point) {
  return models::boarding_records::PairOf<models::EastNorth>(PythonRecord(point));
}

}  // namespace

AERODT_PYTHON_BINDING(ground_crew) {
  module.attr("CABLE_MPS") = mission::kCableMps;
  module.attr("PLUG_S") = mission::kPlugS;
  module.attr("MARSHAL_RANGE_M") = mission::kMarshalRangeM;
  module.attr("KEEP_S") = mission::kCrewKeepS;

  module.def("marshaller_post", [](py::handle layout, py::handle gate, double aircraft_radius) -> std::optional<std::pair<double, double>> {
    const PythonRecord record(layout);
    const auto post = mission::MarshallerPost(models::deck_ground_records::GroundOf(record), models::boarding_records::DeckOf(record),
                                              models::deck_ground_records::PlaceOf(PythonRecord(gate)), aircraft_radius);
    return post ? std::optional(std::pair(post->east_m, post->north_m)) : std::nullopt;
  }, py::arg("layout"), py::arg("gate"), py::arg("aircraft_radius"));
  module.def("segment_distance", [](py::handle p, py::handle a, py::handle b) { return mission::SegmentDistance(PlaceOf(p), PlaceOf(a), PlaceOf(b)); },
             py::arg("p"), py::arg("a"), py::arg("b"));
  module.def("standing_aircraft", &StandingOn, py::arg("engine"), py::arg("deck"), py::arg("layout"), py::arg("cabin_profile"));

  py::class_<mission::GroundCrew>(module, "GroundCrew")
      .def(py::init<>())
      .def("rows", &Rows, py::arg("engine"), py::arg("now"), py::arg("cabin_profile"), py::arg("connection"))
      .def("stations", [](mission::GroundCrew& crew, py::handle engine) {
        PythonCrewDay day(engine, py::none(), py::none());
        return python::FromJson(ToRecord(crew.Stations(day)));
      }, py::arg("engine"));
}
