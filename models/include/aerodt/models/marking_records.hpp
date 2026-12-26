#pragma once

// How the record of a layout becomes the DeckMarkings of aam_fleet.hpp: written once, for a Json value and for a dict of
// Python that is read in place (communication/python/python_record.hpp). Both are a `Record` here.

#include <string>
#include <string_view>

#include "aerodt/models/aam_fleet.hpp"
#include "aerodt/models/layout_records.hpp"

namespace aerodt::models::marking_records {

// A marking the layout names without a size limits nothing.
template <typename Record>
[[nodiscard]] double LimitOf(const Record& record, std::string_view name) {
  const auto stored = record.Find(name);
  return stored && !stored->IsNull() ? stored->AsReal() : DeckMarkings::kUnlimitedM;
}

template <typename Record>
[[nodiscard]] DeckMarkings MarkingsOf(const Record& layout) {
  DeckMarkings deck;
  const auto dimensions = layout_records::Filled(layout, "dimensions");
  auto design = dimensions ? layout_records::Filled(*dimensions, "vehicle_d_m") : layout_records::Filled(layout, "vehicle_d_m");
  if (!design) design = layout_records::Filled(layout, "vehicle_d_m");
  if (design) deck.design_d_m = design->AsReal();
  deck.gates = layout_records::ItemsOf<DeckMarkings::Stand>(layout, "gates", +[](const Record& stored) {
    return DeckMarkings::Stand{layout_records::IdOf(stored), LimitOf(stored, "radius_m")};
  });
  deck.fatos = layout_records::ItemsOf<DeckMarkings::Pad>(layout, "fatos", +[](const Record& stored) {
    return DeckMarkings::Pad{layout_records::IdOf(stored), LimitOf(stored, "radius_m"), LimitOf(stored, "tlof_radius_m")};
  });
  return deck;
}

}  // namespace aerodt::models::marking_records
