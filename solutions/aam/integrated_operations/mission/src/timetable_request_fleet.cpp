#include <algorithm>
#include <cstdint>
#include <iterator>
#include <string>
#include <utility>

#include "aerodt/solutions/aam/mission/timetable_request.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;

// UAM0001 is the first.
[[nodiscard]] std::string NameOfTail(std::size_t number) {
  const std::string digits = std::to_string(number);
  return "UAM" + std::string(digits.size() < 4 ? 4 - digits.size() : 0, '0') + digits;
}

void AssignModels(std::vector<models::FleetAircraft>& fleet, const TimetableRequest& request,
                  const std::vector<AircraftPlaces>& decks, const models::CatalogSource& catalog) {
  std::vector<models::FleetPlace> places;
  for (const models::FleetAircraft& aircraft : fleet) places.push_back(aircraft.place);
  models::DeckTable markings;
  for (const AircraftPlaces& deck : decks)
    if (deck.markings) markings.Set(deck.vertiport, *deck.markings);
  std::vector<std::pair<std::string, std::string>> links;
  for (const models::DeckLeg& pair : request.pairs) {
    links.emplace_back(pair.from, pair.to);
    links.emplace_back(pair.to, pair.from);
  }
  const models::ModelOfTail chosen = models::AssignModels(*catalog(), places, markings, links);
  for (models::FleetAircraft& aircraft : fleet) {
    const std::string* const model = chosen.Find(aircraft.place.aircraft_id);
    if (!model) {
      const models::FleetPlace& place = aircraft.place;
      throw GenerationRefused(place.vertiport + " " + place.stand + ": 주기장 규격에 맞는 " + std::to_string(place.seats) +
                                  "인승 AAM 기체가 없습니다",
                              "fleet");
    }
    aircraft.asset_id = *model;
  }
}

}  // namespace

std::vector<AircraftPlaces> PlacesOf(const TimetablePorts& ports) {
  std::vector<AircraftPlaces> decks;
  for (const TimetablePort& port : ports) {
    AircraftPlaces& deck = decks.emplace_back(AircraftPlaces{port.Id(), port.Stands(), std::nullopt});
    if (port.has_layout) deck.markings = port.markings;
  }
  return decks;
}

std::vector<models::FleetAircraft> FleetOf(const TimetableRequest& request, const std::vector<AircraftPlaces>& decks,
                                           const models::CatalogSource& catalog) {
  std::vector<models::FleetAircraft> fleet;
  for (const DeckFleet& stated : request.fleet) {
    const auto deck = std::ranges::find(decks, stated.vertiport, &AircraftPlaces::vertiport);
    if (deck == decks.end()) continue;
    auto stand = deck->stands.begin();
    const std::pair<std::int64_t, std::int64_t> cabins[]{{2, stated.two_seats}, {4, stated.four_seats}, {6, stated.six_seats}};
    for (const auto& [seats, count] : cabins) {
      for (std::int64_t i = 0; i < count && stand != deck->stands.end(); ++i, ++stand) {
        models::FleetAircraft& aircraft = fleet.emplace_back();
        aircraft.place = {.aircraft_id = NameOfTail(fleet.size()),
                          .vertiport = stated.vertiport,
                          .stand = *stand,
                          .seats = seats};
      }
    }
  }
  if (request.mixed_fleet) AssignModels(fleet, request, decks, catalog);
  return fleet;
}

Json ToRecord(const models::FleetAircraft& aircraft) {
  Json::Record record{{"aircraft_id", aircraft.place.aircraft_id},
                      {"vertiport", aircraft.place.vertiport},
                      {"stand", aircraft.place.stand},
                      {"seats", aircraft.place.seats}};
  if (!aircraft.asset_id.empty()) record.Append("asset_id", aircraft.asset_id);
  return record;
}

}  // namespace aerodt::solutions::aam::mission
