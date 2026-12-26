#pragma once

// Deterministic AAM assignments for a finite inventory of passenger cabins.
//
// A visual is eligible only with its own authored cabin, true display dimension and a flight model binding. Never substitute
// a bigger aircraft at a small deck.

#include <cstdint>
#include <functional>
#include <limits>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::models {

// An airframe that a day may name for a tail.
struct AamModel {
  std::string asset_id;
  std::int64_t seats{};      // passengers, the pilot not counted
  double extent_m{};         // the largest dimension it is shown with
  std::string flight_model;  // the id of the model that flies it
  std::string name;
};

// The airframes of the program in the order of its visual models, no two with one id.
class FleetCatalog {
 public:
  explicit FleetCatalog(std::vector<AamModel> models) : models_(std::move(models)) {}

  [[nodiscard]] const AamModel* Find(std::string_view asset_id) const;
  // Throws MissingField with the id when there is no such airframe.
  [[nodiscard]] const AamModel& At(std::string_view asset_id) const;
  [[nodiscard]] std::span<const AamModel> Models() const { return models_; }

 private:
  std::vector<AamModel> models_;
};

// Asked only when a day names an airframe: the catalogue is read from the files of the visual models.
using CatalogSource = std::function<std::shared_ptr<const FleetCatalog>()>;

// The markings of a deck that say how large an aircraft may be there. What the layout leaves out limits nothing.
struct DeckMarkings {
  static constexpr double kUnlimitedM = std::numeric_limits<double>::infinity();

  struct Stand {
    std::string id;
    double radius_m{kUnlimitedM};
  };
  struct Pad {
    std::string id;
    double radius_m{kUnlimitedM};
    double tlof_radius_m{kUnlimitedM};
  };

  double design_d_m{kUnlimitedM};  // the largest aircraft the deck is drawn for
  std::vector<Stand> gates;
  std::vector<Pad> fatos;
};

// Whether an aircraft of this size may use the deck. A stand or a pad that is named has to be on the deck and large enough;
// where the layout lists none at all, nothing is asked of them. Uses the layout's design D and the selected markings, not a
// port average.
[[nodiscard]] bool Fits(const DeckMarkings& deck, double extent_m, std::string_view stand = {}, std::string_view fato = {});

// A tail and where it stands before the day begins.
struct FleetPlace {
  std::string aircraft_id;
  std::string vertiport;
  std::string stand;
  std::int64_t seats{};
};

using DeckTable = foundation::records::OrderedMap<std::string, DeckMarkings>;  // by vertiport
using ModelOfTail = foundation::records::OrderedMap<std::string, std::string>;  // aircraft_id -> asset_id

// One model for the entire rotation, before any search or capacity probe: prefers types able to reach other decks, covers
// the compatible models first, then weights the reference fleet more heavily than research variants. A tail no model fits is
// left out: a requested placement and an automatic estimate have different error policies. `links` are the pairs of decks
// with a route from the first to the second. Throws MissingField for a tail on a deck that is not in the table.
[[nodiscard]] ModelOfTail AssignModels(const FleetCatalog& catalog, std::span<const FleetPlace> places, const DeckTable& decks,
                                       std::span<const std::pair<std::string, std::string>> links);

struct ServedFlight {
  std::string_view aircraft_id;
  std::int64_t passengers{};
  bool on_carrier{};  // moved over the deck by a carrier, not on its own wheels
};

// What one model has in a day and what it does there.
struct ModelShare {
  AamModel model;
  std::int64_t aircraft{};  // tails, idle ones included
  std::int64_t used_aircraft{};
  std::int64_t flights{};
  std::int64_t passengers{};
  std::int64_t carrier_flights{};
};

// Allocated tails versus flights and people served: small cabins first, then the model that flies most, then by name.
// Throws MissingField for a model that is not in the catalogue and for a flight of a tail that is not in the inventory.
[[nodiscard]] std::vector<ModelShare> FleetBreakdown(const FleetCatalog& catalog, const ModelOfTail& inventory,
                                                     std::span<const ServedFlight> flights);

// As the panels show it. The flights on carriers are told only where somebody reserved them.
[[nodiscard]] foundation::records::Json ToRecord(const ModelShare& share, bool with_carriers);

}  // namespace aerodt::models
