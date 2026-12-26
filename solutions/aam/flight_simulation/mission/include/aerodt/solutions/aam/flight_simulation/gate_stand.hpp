#pragma once

// The gate a pilot's flight begins at: which one of a drawn deck, the way from it to its take-off pad, and the walks of its
// passengers there.
//
//   const auto deck = std::make_shared<const DrawnDeck>(DrawnDeck::FromRecord(port));
//   const GateStand stand(deck, origin);           // the equipped gate with the shortest way to the first take-off pad
//   const GateStand mine(deck, origin, "G05");     // this gate, to its own nearest take-off pad
//
// Metres are north and east of the place the flight's site counts from.

#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/runtime/vdt_deck.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/geodesy/ground_point.hpp"
#include "aerodt/foundation/geodesy/lon_lat.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/deck_ground.hpp"
#include "aerodt/models/passenger_boarding.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::solutions::aam::flight_simulation {

using foundation::geodesy::GroundPoint;
using foundation::geodesy::LonLat;

struct DeckPad {
  std::string id;
  bool takeoff{};
  models::EastNorth center;
  double radius_m{};
  double tlof_radius_m{};  // of the part that is touched down on
};

// A vertiport of the flight's site with the layout that is drawn there.
struct DrawnDeck {
  std::string id;
  std::string role;    // of the port in the flight: "origin", "destination", "other"
  GroundPoint place_m;  // of the layout's frame
  std::vector<DeckPad> pads;                    // at least one
  std::map<std::string, double> gate_radius_m;  // by the gate
  std::map<std::string, std::string> chargers;  // by the gate they serve
  std::set<std::string> equipped;               // the gates with a charger and a place to board at
  models::TaxiwayGraph taxiways;
  models::DeckGround ground;
  models::BoardingDeck boarding;

  // From {id, role, north_m, east_m, record: {layout}}.
  [[nodiscard]] static DrawnDeck FromRecord(const foundation::records::Json& port);

  struct Departure {
    models::TaxiRoute route;
    const DeckPad* pad{};
  };
  // The ways from a gate to the take-off pads, or to the first pad of a deck that names none.
  [[nodiscard]] std::vector<Departure> DeparturesFrom(std::string_view gate) const;
};

struct GateChoice {
  std::string gate;
  double distance_m{};  // to its nearest take-off pad, to the decimetre
};
// The gates a flight can begin at, the nearest first. The shared flight hands them out, one pilot to a gate.
[[nodiscard]] std::vector<GateChoice> GateChoices(const DrawnDeck& deck);

class GateStand {
 public:
  // `origin` is where the site counts its metres from. Throws std::invalid_argument, with the text for the pilot, for a gate
  // that is not equipped or not joined to a pad.
  GateStand(std::shared_ptr<const DrawnDeck> deck, const LonLat& origin, const std::optional<std::string>& gate = std::nullopt);

  [[nodiscard]] const DrawnDeck& Deck() const { return *deck_; }
  [[nodiscard]] const std::string& Gate() const { return gate_; }
  [[nodiscard]] const std::string& Charger() const { return charger_; }
  [[nodiscard]] const models::TaxiRoute& Route() const { return route_; }
  [[nodiscard]] const std::vector<LonLat>& Outbound() const { return outbound_; }  // from the gate to the pad
  [[nodiscard]] const engine::runtime::DeckStand& Parked() const { return parked_; }
  [[nodiscard]] const DeckPad& Pad() const { return pad_; }  // the one it leaves from
  void SetPad(DeckPad pad) { pad_ = std::move(pad); }
  [[nodiscard]] const foundation::geodesy::DegreeLengths& DegreeLengths() const { return degree_; }

  [[nodiscard]] GroundPoint Local(const LonLat& place) const;
  [[nodiscard]] LonLat Coordinates(const GroundPoint& point) const;
  [[nodiscard]] LonLat Coordinates(const models::EastNorth& of_layout) const;
  // The nodes of a way over this deck.
  [[nodiscard]] std::vector<LonLat> PlacesOf(const models::TaxiRoute& route) const;
  // The pad the aircraft is on.
  [[nodiscard]] const DeckPad* PadAt(const GroundPoint& aircraft) const;
  // The walk of the passengers to the aircraft, or from it when they are `leaving`. `stopped` is where it stands when that is
  // not the middle of the stand.
  [[nodiscard]] std::optional<models::BoardingSchedule> Walk(int passengers, const models::AircraftDoor& door, bool leaving,
                                                             const engine::runtime::DeckStand* stopped = nullptr) const;

 private:
  std::shared_ptr<const DrawnDeck> deck_;
  LonLat origin_;
  foundation::geodesy::DegreeLengths degree_;
  DeckPad pad_;
  models::TaxiRoute route_;
  std::string gate_;
  std::string charger_;
  std::vector<LonLat> outbound_;
  engine::runtime::DeckStand parked_;
};

}  // namespace aerodt::solutions::aam::flight_simulation
