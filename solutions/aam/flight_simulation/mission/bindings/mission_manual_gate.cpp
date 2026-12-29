#include "aerodt/solutions/aam/flight_simulation/gate_flight.hpp"

#include <algorithm>
#include <array>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/solutions/aam/flight_simulation/practice_aircraft.hpp"
#include "aerodt/solutions/aam/flight_simulation/vertiport_sites.hpp"
#include "vdt_flight_binding.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;
using aerodt::engine::runtime::DeckStand;
using aerodt::foundation::records::Json;

namespace {

// ------------------------------------------------------------------------------------------------------- the stands

// A stand with the records it was made from. Python gets parts of them back as they are.
struct HeldStand {
  std::shared_ptr<GateStand> stand;
  py::object port;
  py::object pad;

  [[nodiscard]] py::object Layout() const { return port["record"]["layout"]; }
};

[[nodiscard]] py::object FatoOf(const py::object& layout, const std::string& id) {
  for (const py::handle fato : layout["fatos"]) {
    if (fato["id"].cast<std::string>() == id) return py::reinterpret_borrow<py::object>(fato);
  }
  return py::none();
}

[[nodiscard]] std::shared_ptr<HeldStand> Hold(std::shared_ptr<GateStand> stand, py::object port) {
  auto held = std::make_shared<HeldStand>(HeldStand{std::move(stand), std::move(port), py::none()});
  held->pad = FatoOf(held->Layout(), held->stand->Pad().id);
  return held;
}

[[nodiscard]] LonLat OriginFrom(const py::object& origin) {
  return {.longitude_deg = Real(origin["longitude"]), .latitude_deg = Real(origin["latitude"])};
}

[[nodiscard]] py::tuple PairOf(const LonLat& place) { return py::make_tuple(place.latitude_deg, place.longitude_deg); }
[[nodiscard]] py::tuple PairOf(const GroundPoint& point) { return py::make_tuple(point.north_m, point.east_m); }
[[nodiscard]] std::array<double, 2> TwoFrom(const py::object& pair) {
  const Items parts(pair);
  if (parts.Size() != 2) throw py::value_error("a place has two numbers");
  return {Real(parts[0]), Real(parts[1])};
}

[[nodiscard]] py::dict RouteOf(const GateStand& stand) {
  py::dict route;
  route["nodes"] = stand.Route().nodes;
  route["distance_m"] = stand.Route().distance_m;
  return route;
}

// The door of an aircraft as its asset describes it; {} is one that says nothing.
[[nodiscard]] aerodt::models::AircraftDoor DoorFrom(const py::object& door) {
  return aerodt::models::AircraftDoor::FromRecord(ToJson(door));
}

[[nodiscard]] py::object WalkOf(const HeldStand& held, int seats, const py::object& door, bool leaving, const py::object& pose) {
  std::optional<DeckStand> stopped;
  if (!pose.is_none()) {
    const Items parts(pose);
    stopped = DeckStand{.place_m = {Real(parts[0]), Real(parts[1])}, .heading_deg = Real(parts[2])};
  }
  const auto walk = held.stand->Walk(seats, DoorFrom(door), leaving, stopped ? &*stopped : nullptr);
  return walk ? FromJson(walk->ToRecord()) : py::none();
}

// ------------------------------------------------------------------------------------------------------ the flights

// What the room asks for: {vertiport, gate, passengers} as they came, with what the asset of the aircraft says of its cabin.
[[nodiscard]] GateService ServiceFrom(const py::dict& service) {
  const auto text = [&](const char* name) -> std::optional<std::string> {
    const py::object value = service[name];
    return py::isinstance<py::str>(value) ? std::optional(value.cast<std::string>()) : std::nullopt;
  };
  GateService wanted{.vertiport = text("vertiport"),
                     .gate = text("gate"),
                     .passengers = -1,  // of anything that is no whole number: refused by the procedure
                     .seats = service["seats"].cast<int>(),
                     .on_skids = service["on_skids"].cast<bool>(),
                     .door = DoorFrom(service["door"]),
                     .battery = std::make_shared<const aerodt::models::EnergyProfile>(
                         aerodt::models::EnergyProfile::FromRecord(ToJson(service["battery"])))};
  // A name that is no text belongs to no gate, and one name without the other is refused.
  if (!wanted.vertiport && !wanted.gate && !(service["vertiport"].is_none() && service["gate"].is_none())) wanted.gate = "";
  const py::object passengers = service["passengers"];
  if (PyLong_CheckExact(passengers.ptr())) {
    int overflow = 0;
    const long count = PyLong_AsLongAndOverflow(passengers.ptr(), &overflow);
    if (overflow == 0 && count >= 0 && count <= wanted.seats) wanted.passengers = static_cast<int>(count);
  }
  return wanted;
}

// The Python objects of the stands, one for each for as long as the flight lives.
[[nodiscard]] py::list HoldStands(const GroundProcedure& ground, const py::object& site) {
  py::list held;
  for (const auto& stand : ground.Stands()) {
    for (const py::handle port : site["vertiports"]) {
      if (port["id"].cast<std::string>() != stand->Deck().id) continue;
      held.append(py::cast(Hold(stand, py::reinterpret_borrow<py::object>(port))));
      break;
    }
  }
  return held;
}

template <typename Flight>
[[nodiscard]] std::unique_ptr<PythonFlight<Flight>> HoldGateFlight(FlightObjects given, std::unique_ptr<Flight> flight) {
  given.stands = HoldStands(flight->Ground(), given.site);
  return HoldFlight(std::move(given), std::move(flight));
}

[[nodiscard]] std::unique_ptr<PythonFlight<GateFlight>> OpenGateFlight(
    const py::object& runtime, const py::object& site, const py::object& profile, const py::object& scenario,
    const py::dict& service, std::string mode, py::object logger, py::object dynamics, py::object wind_resolver,
    py::object initial_wind) {
  const VdtFlightWords words{std::move(mode), logger, std::move(dynamics), std::move(wind_resolver), std::move(initial_wind)};
  VdtFlightOptions options = words.Options();
  FlightProfile aircraft = ProfileFrom(profile);
  VdtMission mission = VdtMission::FromRecord(ToJson(scenario), aircraft.id);
  const Json place = ToJson(site);
  auto flight = std::make_unique<GateFlight>(Kp2From(runtime), FlightSite::FromRecord(place), std::move(aircraft),
                                             std::move(mission), std::move(options), GateSite::FromRecord(place),
                                             ServiceFrom(service));
  return HoldGateFlight(FlightObjects{runtime, site, profile, scenario, std::move(logger)}, std::move(flight));
}

[[nodiscard]] std::unique_ptr<PythonFlight<PracticeGateFlight>> OpenPracticeGateFlight(
    const py::object& runtime, const py::object& site, const py::object& profile, const py::object& scenario,
    const py::dict& service, const std::string& mode, py::object logger, bool fixed_area,
    const std::shared_ptr<FlightSurroundings>& surroundings) {
  const std::optional<PilotMode> known = PilotModeOf(mode);
  if (!known) throw std::invalid_argument("비행 모드를 선택하세요.");
  std::shared_ptr<aerodt::engine::runtime::FlownKp2> charged;
  if (py::isinstance<VdtPractice>(runtime)) charged = runtime.cast<std::shared_ptr<VdtPractice>>()->Aircraft();
  PracticeDeck::Charge charge;
  if (py::isinstance<MultirotorPractice>(runtime)) {
    charge = [plant = runtime.cast<std::shared_ptr<MultirotorPractice>>()->Aircraft()](double share) { plant->ChargeOnDeck(share); };
  }
  const Json place = ToJson(site);
  FlightOptions options{.mode = *known, .log = FlightLogFrom(logger), .fixed_area = fixed_area, .surroundings = surroundings};
  auto flight = std::make_unique<PracticeGateFlight>(
      std::make_shared<PracticeDeck>(VelocityRuntimeFrom(runtime), std::move(charged), std::move(charge)), FlightSite::FromRecord(place),
      ProfileFrom(profile), ScenarioFrom(scenario), std::move(options), GateSite::FromRecord(place), ServiceFrom(service));
  return HoldGateFlight(FlightObjects{runtime, site, profile, scenario, std::move(logger)}, std::move(flight));
}

template <typename Flight>
void DefineGround(py::class_<PythonFlight<Flight>>& type) {
  using Held = PythonFlight<Flight>;
  type.def_property_readonly("stage", [](const Held& self) { return NameOf(self.flight->Ground().Stage()); })
      .def_property_readonly("ports", [](const Held& self) { return self.given.stands; })
      .def_property_readonly("stand",
                             [](const Held& self) {
                               const auto& stands = self.flight->Ground().Stands();
                               const auto here = std::ranges::find(stands, self.flight->Ground().Stand());
                               return py::object(self.given.stands[py::int_(here - stands.begin())]);
                             })
      .def_property_readonly("frame", [](const Held& self) { return self.flight->Ground().Frame(); })
      .def_property_readonly("skid", [](const Held& self) { return self.flight->Ground().OnSkids(); })
      .def_property_readonly("carrier", [](const Held& self) { return self.flight->Ground().Carrier(); })
      .def_property_readonly("bays",
                             [](const Held& self) {
                               py::dict bays;
                               for (const auto& stand : self.flight->Ground().Stands()) {
                                 const auto homes = self.flight->Ground().Bays().find(stand->Deck().id);
                                 if (homes == self.flight->Ground().Bays().end()) continue;
                                 py::dict places;
                                 for (const auto& [equipment, home] : homes->second) {
                                   places[py::str(equipment)] =
                                       py::make_tuple(PairOf(home.bay_m), home.junction_id, home.heading_deg);
                                 }
                                 bays[py::str(homes->first)] = places;
                               }
                               return bays;
                             })
      .def_property_readonly("walks", [](const Held& self) { return FromJson(self.flight->Ground().WalksRecord()); });
}

}  // namespace

AERODT_PYTHON_BINDING(mission_manual_gate, "velocity_runtime", "flown_kp2", "vdt_deck", "skid_transport", "practice_aircraft",
                      "places") {
  module.def(
      "gate_choices",
      [](const py::object& port) {
        std::vector<std::pair<std::string, double>> rows;
        for (GateChoice& choice : GateChoices(DrawnDeck::FromRecord(ToJson(port)))) {
          rows.emplace_back(std::move(choice.gate), choice.distance_m);
        }
        return rows;
      },
      py::arg("port"),
      "The gates of a drawn deck a flight can start from, as (gate, metres to its nearest take-off FATO), nearest first.");

  py::class_<HeldStand, std::shared_ptr<HeldStand>>(module, "Stand", "The gate a flight begins at (gate_stand.hpp).")
      .def(py::init([](const py::object& port, const py::object& origin, const std::optional<std::string>& gate) {
             auto deck = std::make_shared<const DrawnDeck>(DrawnDeck::FromRecord(ToJson(port)));
             return Hold(std::make_shared<GateStand>(std::move(deck), OriginFrom(origin), gate), port);
           }),
           py::arg("port"), py::arg("origin"), py::arg("gate") = py::none())
      .def_readonly("port", &HeldStand::port)
      .def_property_readonly("layout", &HeldStand::Layout)
      .def_property_readonly("gate", [](const HeldStand& self) { return self.stand->Gate(); })
      .def_property_readonly("charger", [](const HeldStand& self) { return self.stand->Charger(); })
      .def_property_readonly("route", [](const HeldStand& self) { return RouteOf(*self.stand); })
      .def_property(
          "pad", [](const HeldStand& self) { return self.pad; },
          [](HeldStand& self, const py::object& pad) {
            DeckPad changed = self.stand->Pad();
            changed.id = pad["id"].cast<std::string>();
            changed.radius_m = Real(pad["radius_m"]);
            changed.tlof_radius_m = Real(pad["tlof_radius_m"]);
            self.stand->SetPad(std::move(changed));
            self.pad = pad;
          })
      .def_property_readonly("parked",
                             [](const HeldStand& self) {
                               const DeckStand& parked = self.stand->Parked();
                               return py::make_tuple(parked.place_m.north, parked.place_m.east, parked.heading_deg);
                             })
      .def_property_readonly("outbound",
                             [](const HeldStand& self) {
                               py::list places;
                               for (const LonLat& place : self.stand->Outbound()) places.append(PairOf(place));
                               return places;
                             })
      .def(
          "local",
          [](const HeldStand& self, const py::object& point) {
            const auto [latitude, longitude] = TwoFrom(point);
            return PairOf(self.stand->Local({.longitude_deg = longitude, .latitude_deg = latitude}));
          },
          py::arg("point"), "(north, east) of a (latitude, longitude)")
      .def(
          "coordinates",
          [](const HeldStand& self, double north_m, double east_m) {
            return PairOf(self.stand->Coordinates(GroundPoint{north_m, east_m}));
          },
          py::arg("n"), py::arg("e"))
      .def(
          "point",
          [](const HeldStand& self, const py::object& xy) {
            const auto [east_m, north_m] = TwoFrom(xy);
            return PairOf(self.stand->Coordinates(aerodt::models::EastNorth{east_m, north_m}));
          },
          py::arg("xy"), "(latitude, longitude) of a point of the layout")
      .def(
          "at_pad",
          [](const HeldStand& self, const py::object& state) {
            const DeckPad* const pad = self.stand->PadAt({Real(state["north_m"]), Real(state["east_m"])});
            return pad == nullptr ? py::object(py::none()) : FatoOf(self.Layout(), pad->id);
          },
          py::arg("state"))
      .def(
          "preview",
          [](const HeldStand& self) {
            const DeckStand& parked = self.stand->Parked();
            py::dict shown;
            shown["vertiport"] = self.stand->Deck().id;
            shown["gate"] = self.stand->Gate();
            shown["fato"] = self.stand->Pad().id;
            shown["charger"] = self.stand->Charger();
            shown["north_m"] = parked.place_m.north;
            shown["east_m"] = parked.place_m.east;
            shown["heading_deg"] = parked.heading_deg;
            shown["distance_m"] = WayTo(parked.place_m.north, parked.place_m.east).distance_m;
            return shown;
          },
          "Where the aircraft stands before the flight connects.")
      .def("walk", &WalkOf, py::arg("seats"), py::arg("door"), py::arg("leaving"), py::arg("pose") = py::none(),
           "The passengers' walk to or from an aircraft with this door (models.passenger_boarding.door_spec), None without one.");

  py::class_<PythonFlight<GateFlight>> gate_flight(module, "GateFlight", "A KP-2 flown by hand from its gate and back (gate_flight.hpp).");
  gate_flight.def(py::init(&OpenGateFlight), py::arg("runtime"), py::arg("site"), py::arg("profile"), py::arg("scenario"),
                  py::kw_only(), py::arg("service"), py::arg("mode") = "normal", py::arg("logger") = py::none(),
                  py::arg("dynamics") = py::none(), py::arg("wind_resolver") = py::none(), py::arg("initial_wind") = py::none());
  DefineVdtFlight(gate_flight);
  DefineGround(gate_flight);

  py::class_<PythonFlight<PracticeGateFlight>> practice(module, "PracticeGateFlight",
                                                        "An aircraft of the practice field on a drawn deck (gate_flight.hpp).");
  practice.def(py::init(&OpenPracticeGateFlight), py::arg("runtime"), py::arg("site"), py::arg("profile"), py::arg("scenario"),
               py::kw_only(), py::arg("service"), py::arg("mode") = "normal", py::arg("logger") = py::none(),
               py::arg("fixed_area") = false, py::arg("surroundings") = py::none());
  DefineFlight(practice);
  DefineGround(practice);
}
