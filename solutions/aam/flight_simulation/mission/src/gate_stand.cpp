#include "aerodt/solutions/aam/flight_simulation/gate_stand.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <tuple>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {

using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::records::Json;
using models::EastNorth;
using models::TaxiRoute;

namespace {

[[nodiscard]] EastNorth PlaceFrom(const Json& pair) { return {pair.At(std::size_t{0}).AsReal(), pair.At(std::size_t{1}).AsReal()}; }

[[nodiscard]] DeckPad PadFrom(const Json& fato) {
  const Json* const role = fato.Find("role");
  return {.id = fato.At("id").AsText(),
          .takeoff = role != nullptr && role->IsText() && role->AsText() == "takeoff",
          .center = PlaceFrom(fato.At("center_m")),
          .radius_m = fato.At("radius_m").AsReal(),
          .tlof_radius_m = fato.At("tlof_radius_m").AsReal()};
}

// Of two ways of the same length the first one.
template <typename Ways, typename Length>
[[nodiscard]] auto Shortest(Ways& ways, Length length) {
  return std::min_element(ways.begin(), ways.end(), [&](const auto& a, const auto& b) { return length(a) < length(b); });
}

}  // namespace

// ------------------------------------------------------------------------------------------------------- the deck

DrawnDeck DrawnDeck::FromRecord(const Json& port) {
  const Json& layout = port.At("record").At("layout");
  DrawnDeck deck;
  deck.id = port.At("id").AsText();
  if (const Json* const role = port.Find("role"); role != nullptr && role->IsText()) deck.role = role->AsText();
  deck.place_m = {.north_m = port.At("north_m").AsReal(), .east_m = port.At("east_m").AsReal()};
  for (const Json& fato : layout.At("fatos").AsList()) deck.pads.push_back(PadFrom(fato));
  if (deck.pads.empty()) throw std::out_of_range("a deck without pads");
  for (const Json& gate : layout.At("gates").AsList()) {
    deck.gate_radius_m.insert_or_assign(gate.At("id").AsText(), gate.At("radius_m").AsReal());
  }
  for (const Json& charger : layout.At("chargers").AsList()) {
    const Json& gate = charger.At("gate");
    if (gate.IsText()) deck.chargers.insert_or_assign(gate.AsText(), charger.At("id").AsText());
  }
  for (const Json& point : layout.At("boarding_points").AsList()) {
    const Json& gate = point.At("gate");
    if (gate.IsText() && deck.chargers.contains(gate.AsText())) deck.equipped.insert(gate.AsText());
  }
  deck.taxiways = models::VertiportLayout::FromRecord(layout).taxiways;
  deck.ground = models::DeckGround::FromRecord(layout);
  deck.boarding = models::BoardingDeck::FromRecord(layout);
  return deck;
}

std::vector<DrawnDeck::Departure> DrawnDeck::DeparturesFrom(std::string_view gate) const {
  const bool named = std::ranges::any_of(pads, &DeckPad::takeoff);
  std::vector<Departure> departures;
  for (const DeckPad& pad : pads) {
    if (named && !pad.takeoff) continue;
    if (auto route = taxiways.Between(gate, pad.id)) departures.push_back({std::move(*route), &pad});
    if (!named) break;
  }
  return departures;
}

std::vector<GateChoice> GateChoices(const DrawnDeck& deck) {
  std::vector<GateChoice> choices;
  for (const std::string& gate : deck.equipped) {
    const auto departures = deck.DeparturesFrom(gate);
    if (departures.empty()) continue;
    const auto best = Shortest(departures, [](const DrawnDeck::Departure& way) { return way.route.distance_m; });
    choices.push_back({gate, foundation::numeric::RoundToDigits(best->route.distance_m, 1)});
  }
  std::ranges::stable_sort(choices, [](const GateChoice& a, const GateChoice& b) {
    return std::tie(a.distance_m, a.gate) < std::tie(b.distance_m, b.gate);
  });
  return choices;
}

// ------------------------------------------------------------------------------------------------------- the stand

GateStand::GateStand(std::shared_ptr<const DrawnDeck> deck, const LonLat& origin, const std::optional<std::string>& gate)
    : deck_(std::move(deck)), origin_(origin), degree_(foundation::geodesy::DegreeLengthsAt(origin.latitude_deg)) {
  const auto takeoff = std::ranges::find_if(deck_->pads, &DeckPad::takeoff);
  pad_ = takeoff != deck_->pads.end() ? *takeoff : deck_->pads.front();
  std::vector<DrawnDeck::Departure> ways;
  if (!gate) {
    for (const std::string& equipped : deck_->equipped) {
      if (auto route = deck_->taxiways.Between(equipped, pad_.id)) ways.push_back({std::move(*route), nullptr});
    }
  } else if (deck_->equipped.contains(*gate)) {
    ways = deck_->DeparturesFrom(*gate);
  } else {
    throw std::invalid_argument("출발 게이트를 확인하세요.");
  }
  if (ways.empty()) throw std::invalid_argument("충전기와 탑승 시설이 있는 게이트의 유도로를 확인하세요.");
  const auto best = Shortest(ways, [](const DrawnDeck::Departure& way) { return way.route.distance_m; });
  if (best->pad != nullptr) pad_ = *best->pad;
  route_ = std::move(best->route);
  gate_ = route_.nodes.front();
  charger_ = deck_->chargers.at(gate_);
  outbound_ = PlacesOf(route_);
  const GroundPoint here = Local(outbound_.at(0));
  const GroundPoint next = Local(outbound_.at(1));
  parked_ = {.place_m = {here.north_m, here.east_m},
             .heading_deg = FloorModulo(Degrees(std::atan2(next.east_m - here.east_m, next.north_m - here.north_m)), 360.0)};
}

GroundPoint GateStand::Local(const LonLat& place) const {
  return {.north_m = (place.latitude_deg - origin_.latitude_deg) * degree_.latitude_m,
          .east_m = (place.longitude_deg - origin_.longitude_deg) * degree_.longitude_m};
}

LonLat GateStand::Coordinates(const GroundPoint& point) const {
  return {.longitude_deg = origin_.longitude_deg + point.east_m / degree_.longitude_m,
          .latitude_deg = origin_.latitude_deg + point.north_m / degree_.latitude_m};
}

LonLat GateStand::Coordinates(const EastNorth& of_layout) const {
  return Coordinates(
      GroundPoint{.north_m = deck_->place_m.north_m + of_layout.north_m, .east_m = deck_->place_m.east_m + of_layout.east_m});
}

std::vector<LonLat> GateStand::PlacesOf(const TaxiRoute& route) const {
  const auto& nodes = deck_->taxiways.Nodes();
  std::vector<LonLat> places;
  places.reserve(route.nodes.size());
  for (const std::string& id : route.nodes) {
    const auto node = std::ranges::find(nodes, id, &models::TaxiwayGraph::Node::id);
    places.push_back(Coordinates(*node->position));  // a route has only nodes of this deck
  }
  return places;
}

const DeckPad* GateStand::PadAt(const GroundPoint& aircraft) const {
  for (const DeckPad& pad : deck_->pads) {
    const GroundPoint centre = Local(Coordinates(pad.center));
    if (Hypot(centre.north_m - aircraft.north_m, centre.east_m - aircraft.east_m) <= pad.radius_m) return &pad;
  }
  return nullptr;
}

std::optional<models::BoardingSchedule> GateStand::Walk(int passengers, const models::AircraftDoor& door, bool leaving,
                                                        const engine::runtime::DeckStand* stopped) const {
  const engine::runtime::DeckStand& stand = stopped != nullptr ? *stopped : parked_;
  const LonLat here = Coordinates(GroundPoint{stand.place_m.north, stand.place_m.east});
  const LonLat& next = outbound_.at(1);
  models::BoardingRequest request;
  request.gate = gate_;
  request.count = passengers;
  request.alighting = leaving;
  request.taxi = leaving ? models::StandTaxi{next, here, std::nullopt} : models::StandTaxi{here, next, std::nullopt};
  if (stopped != nullptr) request.stand_position = here;
  request.parked_heading_deg = stand.heading_deg;
  return models::PrepareBoarding(deck_->boarding, door, request);
}

}  // namespace aerodt::solutions::aam::flight_simulation
