#pragma once

// How the record of a layout becomes the DeckGround of deck_ground.hpp: written once, for a Json value and for a dict of Python
// that is read in place (communication/python/python_record.hpp). Both are a `Record` here.

#include <string_view>
#include <vector>

#include "aerodt/models/boarding_records.hpp"
#include "aerodt/models/deck_ground.hpp"

namespace aerodt::models::deck_ground_records {

template <typename Record>
[[nodiscard]] DeckPlace PlaceOf(const Record& stored) {
  DeckPlace place;
  boarding_records::Fill(place.id, stored, boarding_records::TextOf<Record>);
  boarding_records::Fill(place.center, stored, boarding_records::PairOf<EastNorth, Record>);
  if (const auto radius = stored.Find("radius_m")) place.radius_m = radius->AsReal();
  if (const auto radius = stored.Find("safety_radius_m")) place.safety_radius_m = radius->AsReal();
  return place;
}

template <typename Record>
[[nodiscard]] std::vector<DeckPlace> PlacesIn(const Record& list) {
  return boarding_records::ListOf<DeckPlace>(list, PlaceOf<Record>);
}

template <typename Record>
[[nodiscard]] DeckTaxiway TaxiwayOf(const Record& stored) {
  DeckTaxiway taxiway;
  boarding_records::Fill(taxiway.from, stored, boarding_records::TextOf<Record>);
  boarding_records::Fill(taxiway.to, stored, boarding_records::TextOf<Record>);
  if (const auto points = stored.Find("points_m")) taxiway.points = boarding_records::PlacesOf(*points);
  if (const auto width = stored.Find("width_m")) taxiway.width_m = width->AsReal();
  return taxiway;
}

template <typename Record>
[[nodiscard]] DeckGround GroundOf(const Record& layout) {
  DeckGround deck;
  if (const auto list = layout.Find("gates")) deck.gates = PlacesIn(*list);
  boarding_records::Fill(deck.fatos, layout, PlacesIn<Record>);
  if (const auto list = layout.Find("chargers")) deck.chargers = PlacesIn(*list);
  if (const auto list = layout.Find("boarding_points")) deck.boarding_points = PlacesIn(*list);
  if (const auto list = layout.Find("edges")) deck.taxiways = boarding_records::ListOf<DeckTaxiway>(*list, TaxiwayOf<Record>);
  if (const auto platform = layout.Find("platform")) {
    if (const auto outline = platform->Find("outline_m"); outline && outline->Truthy()) {
      deck.outline = boarding_records::PlacesOf(*outline);
    }
    if (const auto corners = platform->Find("corners_m")) deck.corners = boarding_records::PlacesOf(*corners);
    if (const auto radius = platform->Find("corner_radius_m")) deck.corner_radius_m = radius->AsReal();
  }
  if (const auto dimensions = layout.Find("dimensions")) {
    if (const auto size = dimensions->Find("vehicle_d_m")) deck.vehicle_d_m = size->AsReal();
  }
  if (const auto count = layout.Find("carrier_count"); count && !count->IsNull()) {
    deck.carrier_count = count->IsInteger() ? count->AsInteger() : 0;  // what is no whole number is no number of robots
  }
  return deck;
}

}  // namespace aerodt::models::deck_ground_records
