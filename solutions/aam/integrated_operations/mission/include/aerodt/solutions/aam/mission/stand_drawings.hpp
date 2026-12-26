#pragma once

// What the drawing of a vertiport says of the stand a flight is to park on: where it is, its charger, and the ways people
// walk to it.

#include <cmath>
#include <cstddef>
#include <optional>
#include <string>
#include <string_view>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/boarding_records.hpp"
#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::solutions::aam::mission {

using foundation::geodesy::LonLat;

// The flight plan names the stand; PSU may change it on the way.
struct AssignedStand {
  std::optional<std::string> vertiport;
  std::optional<std::string> name;  // of the vertiport, as the pilot reads it
  std::optional<std::string> gate;
  std::optional<std::string> fato;  // the landing pad that goes with it
};

struct DrawnStand {
  std::string gate;
  LonLat center;
  double radius_m{6.0};
};

// A field may be missing in an older drawing: only a charger that is used misses it.
struct StandCharger {
  models::StoredField<std::string> id{"id"};
  models::StoredField<LonLat> place{"center_m"};
};

// The drawings of all vertiports. They are asked again each time: a drawing may be changed while somebody flies.
class StandDrawings {
 public:
  virtual ~StandDrawings() = default;
  // Nothing when there is no drawing of the vertiport or no such stand on it.
  [[nodiscard]] virtual std::optional<DrawnStand> Find(const AssignedStand& stand) const = 0;

  // Of a stand that `Find` finds:
  // the deck people walk over to it, nothing when the drawing has no way for them;
  [[nodiscard]] virtual std::optional<models::BoardingDeck> DeckAt(const AssignedStand& stand) const = 0;
  // its charger, nothing on a stand without one.
  [[nodiscard]] virtual std::optional<StandCharger> ChargerAt(const AssignedStand& stand) const = 0;
};

// ---- out of the record of a layout: a Json, or a dict of Python in place (models/boarding_records.hpp) ----

// A point of the layout, metres east and north of its frame, on the earth.
template <typename Record>
[[nodiscard]] LonLat PlaceOnEarth(const Record& frame, const models::EastNorth& point) {
  using foundation::geodesy::kMetresPerDegree;
  const double longitude_deg = frame.At("longitude").AsReal();
  const double latitude_deg = frame.At("latitude").AsReal();
  return {longitude_deg + point.east_m / (kMetresPerDegree * std::cos(foundation::numeric::Radians(latitude_deg))),
          latitude_deg + point.north_m / kMetresPerDegree};
}

template <typename Record>
[[nodiscard]] std::optional<DrawnStand> StandIn(const Record& layout, std::string_view gate) {
  const auto gates = layout.Find("gates");
  for (std::size_t i = 0; gates && i < gates->Size(); ++i) {
    const auto& stored = gates->At(i);
    if (stored.At("id").AsText() != gate) continue;
    const auto& frame = layout.At("frame");
    DrawnStand stand{.gate = std::string(gate),
                     .center = PlaceOnEarth(frame, models::boarding_records::PairOf<models::EastNorth>(stored.At("center_m")))};
    if (const auto radius = stored.Find("radius_m")) stand.radius_m = radius->AsReal();
    return stand;
  }
  return std::nullopt;
}

template <typename Record>
[[nodiscard]] std::optional<StandCharger> ChargerIn(const Record& layout, std::string_view gate) {
  const auto chargers = layout.Find("chargers");
  for (std::size_t i = 0; chargers && i < chargers->Size(); ++i) {
    const auto& stored = chargers->At(i);
    const auto serves = stored.Find("gate");
    if (!serves || !serves->IsText() || serves->AsText() != gate) continue;
    StandCharger charger;
    if (const auto id = stored.Find("id")) charger.id = std::string(id->AsText());
    if (const auto center = stored.Find("center_m")) {
      charger.place = PlaceOnEarth(layout.At("frame"), models::boarding_records::PairOf<models::EastNorth>(*center));
    }
    return charger;
  }
  return std::nullopt;
}

}  // namespace aerodt::solutions::aam::mission
