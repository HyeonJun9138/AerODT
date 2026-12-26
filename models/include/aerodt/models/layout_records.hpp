#pragma once

// How the record of a layout becomes the types of vertiport_layout.hpp: written once, for a Json value and for a dict of
// Python that is read in place (communication/python/python_record.hpp). Both are a `Record` here.

#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/models/boarding_records.hpp"
#include "aerodt/models/deck_ground_records.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::models::layout_records {

// The member `name` when there is something in it: one that is missing, null, zero or empty is none. A pointer or an
// optional, as the record's own Find gives.
template <typename Record>
[[nodiscard]] auto Filled(const Record& record, std::string_view name) {
  auto found = record.Find(name);
  if (found && !found->Truthy()) found = {};
  return found;
}

template <typename Record>
[[nodiscard]] double RealOrZero(const Record& record, std::string_view name) {
  const auto found = Filled(record, name);
  return found ? found->AsReal() : 0.0;
}

template <typename Record>
[[nodiscard]] TaxiwayGraph TaxiwaysOf(const Record& layout) {
  LayoutFrame frame;  // its heading is in the points already
  if (const auto stored = Filled(layout, "frame")) {
    boarding_records::Fill(frame.latitude_deg, *stored, boarding_records::RealOf<Record>);
    boarding_records::Fill(frame.longitude_deg, *stored, boarding_records::RealOf<Record>);
  }
  std::vector<LayoutNode> nodes;
  if (const auto list = Filled(layout, "nodes")) {
    nodes = boarding_records::ListOf<LayoutNode>(*list, [](const Record& stored) {
      LayoutNode node;
      node.id = stored.At("id").AsText();
      boarding_records::Fill(node.position, stored, boarding_records::PairOf<EastNorth, Record>);
      return node;
    });
  }
  std::vector<LayoutEdge> edges;
  if (const auto list = Filled(layout, "edges")) {
    edges.reserve(list->Size());
    for (std::size_t i = 0; i < list->Size(); ++i) {
      const auto& stored = list->At(i);
      const auto from = stored.Find("from");
      const auto to = stored.Find("to");
      if (!from || !from->IsText() || !to || !to->IsText()) continue;  // joins nothing
      const auto direction = stored.Find("direction");
      edges.push_back({std::string(from->AsText()), std::string(to->AsText()), RealOrZero(stored, "length_m"),
                       direction && direction->IsText() && direction->AsText() == "forward"});
    }
  }
  return TaxiwayGraph(std::move(frame), std::move(nodes), edges);
}

// The items of the list `name`; none when there is no such list.
template <typename Item, typename Record>
[[nodiscard]] std::vector<Item> ItemsOf(const Record& record, std::string_view name, Item (*read)(const Record&)) {
  const auto list = Filled(record, name);
  return list ? boarding_records::ListOf<Item>(*list, read) : std::vector<Item>();
}

template <typename Record>
[[nodiscard]] std::optional<double> RealIf(const Record& record, std::string_view name) {
  const auto found = record.Find(name);
  return found ? std::optional(found->AsReal()) : std::nullopt;
}

template <typename Record>
[[nodiscard]] std::string IdOf(const Record& stored) {
  return std::string(stored.At("id").AsText());
}

template <typename Record>
[[nodiscard]] LayoutFato FatoOf(const Record& stored) {
  LayoutFato fato;
  fato.id = IdOf(stored);
  boarding_records::Fill(fato.center, stored, boarding_records::PairOf<EastNorth, Record>);
  if (const auto radius = stored.Find("radius_m"); radius && radius->Truthy()) fato.radius_m = radius->AsReal();
  if (const auto role = stored.Find("role"); role && role->IsText()) {
    const std::string_view text = role->AsText();
    if (text == "takeoff") fato.role = PadRole::kTakeoff;
    if (text == "landing") fato.role = PadRole::kLanding;
    if (text == "both") fato.role = PadRole::kBoth;
  }
  return fato;
}

template <typename Record>
[[nodiscard]] LayoutCharger ChargerOf(const Record& stored) {
  LayoutCharger charger;
  charger.id = IdOf(stored);
  if (const auto gate = stored.Find("gate"); gate && gate->IsText()) charger.gate = std::string(gate->AsText());
  boarding_records::Fill(charger.center, stored, boarding_records::PairOf<EastNorth, Record>);
  return charger;
}

// Anything that is not one of the three texts, and nothing at all, is the highest.
template <typename Record>
[[nodiscard]] GroundReference GroundReferenceOf(const Record& layout) {
  const auto stored = layout.Find("ground_reference");
  if (!stored || !stored->IsText()) return GroundReference::kHighest;
  const std::string_view text = stored->AsText();
  return text == "lowest" ? GroundReference::kLowest
       : text == "mean"   ? GroundReference::kMean
       : text == "manual" ? GroundReference::kManual
                          : GroundReference::kHighest;
}

// What a flight needs to know of a deck, except its lounges and the rest of `boarding`.
template <typename Record>
void ReadDeck(VertiportLayout& deck, const Record& layout) {
  deck.gates = ItemsOf<std::string>(layout, "gates", &IdOf<Record>);
  if (const auto listed = layout.Find("gates")) deck.lists_gates = !listed->IsNull();
  deck.fatos = ItemsOf<LayoutFato>(layout, "fatos", &FatoOf<Record>);
  deck.chargers = ItemsOf<LayoutCharger>(layout, "chargers", &ChargerOf<Record>);
  if (const auto sizes = Filled(layout, "dimensions")) {
    deck.charger_size_m = RealIf(*sizes, "charger_size_m").value_or(deck.charger_size_m);
  }
  deck.taxiways = TaxiwaysOf(layout);
  deck.ground_reference = GroundReferenceOf(layout);
  if (const auto frame = Filled(layout, "frame")) deck.frame_altitude_m = RealOrZero(*frame, "altitude_m");
  if (const auto platform = Filled(layout, "platform")) deck.platform_height_m = RealOrZero(*platform, "height_m");
  deck.takeoff_height_m = RealIf(layout, "takeoff_height_m");
  deck.landing_height_m = RealIf(layout, "landing_height_m");
}

template <typename Record>
[[nodiscard]] VertiportLayout LayoutOf(const Record& layout) {
  VertiportLayout deck;
  ReadDeck(deck, layout);
  deck.boarding = boarding_records::DeckOf(layout);
  return deck;
}

// With the ground of the deck, which a plan has no use for.
template <typename Record>
[[nodiscard]] VertiportLayout WholeLayoutOf(const Record& layout) {
  VertiportLayout deck = LayoutOf(layout);
  deck.ground = deck_ground_records::GroundOf(layout);
  if (const auto platform = Filled(layout, "platform")) {
    deck.platform_width_m = RealIf(*platform, "width_m").value_or(100.0);
    deck.platform_length_m = RealIf(*platform, "length_m").value_or(100.0);
  }
  return deck;
}

// The name a record gives itself: an empty one when it has none, nothing when it says null.
template <typename Record>
[[nodiscard]] std::optional<std::string> NameOf(const Record& stored) {
  const auto name = stored.Find("name");
  if (!name) return std::string();
  return name->IsNull() ? std::nullopt : std::optional(std::string(name->AsText()));
}

template <typename Record>
void ReadPlace(VertiportRecord& vertiport, const Record& stored) {
  if (const auto latitude = Filled(stored, "latitude")) vertiport.latitude_deg = latitude->AsReal();
  if (const auto longitude = Filled(stored, "longitude")) vertiport.longitude_deg = longitude->AsReal();
}

// Everything but its layout.
template <typename Record>
[[nodiscard]] VertiportRecord DefinitionOf(const Record& stored) {
  VertiportRecord vertiport;
  vertiport.id = IdOf(stored);
  vertiport.name = NameOf(stored);
  vertiport.takeoff_height_m = RealIf(stored, "takeoff_height_m");
  vertiport.landing_height_m = RealIf(stored, "landing_height_m");
  ReadPlace(vertiport, stored);
  return vertiport;
}

template <typename Record>
[[nodiscard]] VertiportRecord VertiportOf(const Record& stored) {
  VertiportRecord vertiport = DefinitionOf(stored);
  if (const auto layout = Filled(stored, "layout")) vertiport.layout = WholeLayoutOf(*layout);
  return vertiport;
}

}  // namespace aerodt::models::layout_records
