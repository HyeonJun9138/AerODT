#pragma once

// What stands and runs on a vertiport's deck, as whoever moves over it in the open has to keep clear of it: the robots that
// carry aircraft on skids and the marshallers. The places with their radii, the taxiways as they are drawn, the edge of the
// platform. The ways between the stands and the pads are a TaxiwayGraph (vertiport_layout.hpp), the rooms people walk round a
// BoardingDeck (passenger_boarding.hpp).
//
// Points are metres east and north of the layout's frame. Layouts of earlier days, decks drawn by hand and tests have only
// some of it: a missing list is empty, and an id or a place that is not there is missed by the calculation that needs it.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::models {

// A stand, a pad, a charging cabinet, or where people come out at a stand.
struct DeckPlace {
  StoredField<std::string> id{"id"};
  StoredField<EastNorth> center{"center_m"};
  std::optional<double> radius_m;
  std::optional<double> safety_radius_m;  // of a pad
};

struct DeckTaxiway {
  StoredField<std::string> from{"from"};
  StoredField<std::string> to{"to"};
  std::vector<EastNorth> points;
  double width_m{};
};

struct DeckGround {
  std::vector<DeckPlace> gates;
  StoredField<std::vector<DeckPlace>> fatos{"fatos"};
  std::vector<DeckPlace> chargers;
  std::vector<DeckPlace> boarding_points;
  std::vector<DeckTaxiway> taxiways;
  std::vector<EastNorth> outline;  // of the platform, when it is not the rectangle of its corners
  std::vector<EastNorth> corners;
  double corner_radius_m{};
  double vehicle_d_m{14.0};  // the largest aircraft the deck is laid out for
  std::optional<std::int64_t> carrier_count;

  [[nodiscard]] static DeckGround FromRecord(const foundation::records::Json& layout);
};

// How many robots a deck with so many stands shares, unless its site says a number. Throws std::invalid_argument for a number
// that is not from 1 to the number of stands.
[[nodiscard]] std::int64_t CarrierCount(std::size_t gates, std::optional<std::int64_t> configured = std::nullopt);

}  // namespace aerodt::models
