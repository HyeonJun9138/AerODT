#pragma once

// What an operator asks for when a day of flights is to be made: which decks, how much demand between them, when the day runs,
// which seed, and what stands on the decks.
//
//   const TimetableRequest request = TimetableRequest::Validated(sent, DrawSeed);  // throws GenerationRefused
//   const GeneratedTimetable day = GenerateTimetable(request, sources);            // timetable_generation.hpp

#include <cstdint>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/aam_fleet.hpp"
#include "aerodt/models/demand_profile.hpp"
#include "aerodt/models/rotation_dispatch.hpp"
#include "aerodt/models/schedule_planning.hpp"
#include "aerodt/solutions/aam/mission/timetable_port.hpp"

namespace aerodt::solutions::aam::mission {

// A request that cannot be built, in the words the operator is shown, with the field that stopped it. GenerationError in
// Python.
class GenerationRefused : public std::invalid_argument {
 public:
  explicit GenerationRefused(std::string words, std::string field = {})
      : std::invalid_argument(words), words_(std::move(words)), field_(std::move(field)) {}
  [[nodiscard]] const std::string& Words() const { return words_; }
  [[nodiscard]] const std::string& Field() const { return field_; }

 private:
  std::string words_;
  std::string field_;
};

// What the number of people means.
enum class DemandMode {
  kDirect,    // everybody of a whole day, of whom the operating hours take their share
  kBaseline,  // the same, worked out from the traffic of today
  kWindow,    // everybody of the operating hours
  kCapacity,  // no number: a share of what the fleet can carry
};
[[nodiscard]] std::string_view TextOf(DemandMode mode);

// How the requests of a direction are spread over an hour.
enum class OdTiming {
  kProportional,  // hour by hour in proportion
  kCompare,       // that and gathered into cabins; the better day is kept
};
[[nodiscard]] std::string_view TextOf(OdTiming timing);

// The aircraft on a deck before the day begins. The cabins the deck setup offers are those of flight_schedule.hpp; a count of
// another size, from an older page, names no airframe and is left out.
struct DeckFleet {
  std::string vertiport;
  std::int64_t two_seats{};
  std::int64_t four_seats{};
  std::int64_t six_seats{};
  foundation::records::Json record;  // as it was sent, with whatever else it says

  [[nodiscard]] static DeckFleet FromRecord(const foundation::records::Json& record);
};

struct TimetableRequest {
  std::vector<std::string> vertiports;
  std::vector<models::DeckLeg> pairs;  // flown both ways where the network joins them
  std::optional<std::int64_t> daily_trips;  // nothing for a share of the capacity
  std::vector<models::DeckShare> weights;
  DemandMode demand_mode{DemandMode::kDirect};
  std::optional<std::int64_t> capacity_pct;
  OdTiming od_timing{OdTiming::kProportional};
  models::SearchObjective objective{models::SearchObjective::kPassengers};
  std::int64_t start_minutes{};
  std::int64_t end_minutes{};  // before the start: on the next day
  std::int64_t seed{};
  std::vector<DeckFleet> fleet;
  bool mixed_fleet{};  // every aircraft gets a model of the catalogue, of many kinds
  std::string scenario_date;
  models::PlanningValues planning;
  std::optional<models::ManualPreference> manual;
  bool review_only{};
  models::DemandRelease release{models::DemandRelease::kHourStart};

  // What a page sent, checked. `draw_seed` is asked when the page did not fix one. Throws GenerationRefused.
  [[nodiscard]] static TimetableRequest Validated(const foundation::records::Json& sent,
                                                  const std::function<std::int64_t()>& draw_seed);
  // A checked request that was kept. What is not there has the value above.
  [[nodiscard]] static TimetableRequest FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// From 1 to 2^31 - 1, from the operating system.
[[nodiscard]] std::int64_t DrawSeed();

// The aircraft of a request, one by one, on the stands of their decks in the order the stands are listed: the same request
// always puts the same aircraft in the same place. A deck cannot hold more aircraft than it has stands. A deck that `ports`
// does not have holds none. `catalog` is asked for a mixed fleet only; throws GenerationRefused when no model fits a stand.
struct AircraftPlaces {
  std::string vertiport;
  std::vector<std::string> stands;
  std::optional<models::DeckMarkings> markings;  // none: nothing is known of its deck
};
[[nodiscard]] std::vector<models::FleetAircraft> FleetOf(const TimetableRequest& request,
                                                         const std::vector<AircraftPlaces>& decks,
                                                         const models::CatalogSource& catalog);
[[nodiscard]] std::vector<AircraftPlaces> PlacesOf(const TimetablePorts& ports);
[[nodiscard]] foundation::records::Json ToRecord(const models::FleetAircraft& aircraft);

}  // namespace aerodt::solutions::aam::mission
