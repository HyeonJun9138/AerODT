#pragma once

// From the height a cockpit reports to the height of the fleet.
//
// A cockpit flies over the decks as they are drawn, the day over the decks as they were calculated. This takes back what the
// browser adds near a deck (deckSurfaceOffset of vertiport_layer.js, keep the two in step). It is no clamp to the ground: far
// from a deck and high above it nothing changes. Neither the pose of the cockpit nor what it sends is touched.

#include <optional>
#include <string>

#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/flight_schedule.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::engine::simulation {

class ScenarioEngine;

// Where a deck is and how far its platform reaches; 0 for one without corners.
struct DeckDatum {
  std::optional<double> latitude_deg;
  std::optional<double> longitude_deg;
  double radius_m{};

  [[nodiscard]] static DeckDatum Of(const models::VertiportLayout& layout);
};

// The heights at which the cockpit touches the decks, by vertiport.
using ContactHeights = foundation::records::OrderedMap<std::string, double>;

// `reference_m` is the calculated height of the deck, `contact_height_m` the drawn one. With a number that is none the height
// comes back unchanged.
[[nodiscard]] double FleetAltitude(const DeckDatum& deck, double reference_m, double contact_height_m, double latitude_deg,
                                   double longitude_deg, double altitude_m);

// By the nearer deck of the flight, if one is near. Without a flight the height stays.
[[nodiscard]] double RegisteredAltitude(ScenarioEngine& engine, const models::FlightRow* flight, double latitude_deg,
                                        double longitude_deg, double altitude_m, const ContactHeights& heights);

}  // namespace aerodt::engine::simulation
