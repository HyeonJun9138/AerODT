#pragma once

// Bounded rolling search for passenger-carrying flights on shared UAM resources: which aircraft carries whom, from which
// stand to which, and when.
//
// A day is planned minute by minute. Whoever is ready takes the people who wait, at most one aircraft of each deck at a time,
// and every flight books all it uses on both decks and in the air before the next one is looked at. The day is planned under
// two rankings of the destinations; the better one is kept.
//
//   const LegNetwork network(...);  // network_slots.hpp; one for a request, however often it is planned
//   DispatchRequest request{.demand = plan.rows, .fleet = fleet, .decks = decks, .start_minutes = 390, .end_minutes = 1290};
//   const Timetable day = Optimize(network, request, catalog);
//   const std::string file = ScheduleText(day.FileRows());  // flight_scheduler.hpp

#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/aam_fleet.hpp"
#include "aerodt/models/demand_profile.hpp"
#include "aerodt/models/flight_scheduler.hpp"
#include "aerodt/models/network_slots.hpp"

namespace aerodt::models {

// Search budget for dense hours, calibrated on the 18-port Seoul case. These are planning choices, independent of physical
// separation minima.
inline constexpr std::int64_t kDispatchWaveS = 60;
inline constexpr std::int64_t kDispatchLookaheadS = 3 * kDispatchWaveS;
inline constexpr int kDenseGroupTrials = 3;

// ------------------------------------------------------------------------------------------------- what is asked for

struct FleetAircraft {
  FleetPlace place;  // a stand that is not free, or none, is replaced by the first free one
  double soc_pct{100.0};
  std::string asset_id;  // empty: nobody chose an airframe
};

struct DispatchDeck {
  std::string vertiport;
  std::string name;
  std::vector<std::string> stands;
  std::vector<std::string> chargers;  // the stands that have one
};

// When the people of an hour are there.
enum class DemandRelease { kHourStart, kSpread };
[[nodiscard]] std::string_view TextOf(DemandRelease release);

// What makes one day better than another.
enum class SearchObjective { kMaxFlights, kPassengers };
[[nodiscard]] std::string_view TextOf(SearchObjective objective);

// The first flight of one aircraft that an operator wants to go before the others.
struct ManualPreference {
  std::optional<std::int64_t> seats;
  std::optional<std::string> vertiport;
};

struct DispatchRequest {
  std::vector<DemandRow> demand;
  std::vector<FleetAircraft> fleet;
  std::vector<DispatchDeck> decks;
  std::int64_t start_minutes{};
  std::int64_t end_minutes{};  // a window that ends before it starts runs past midnight; the same minute is a whole day
  std::int64_t seed{};         // of the minutes at which spread people arrive
  std::string scenario_date;
  DemandRelease release{DemandRelease::kHourStart};
  SearchObjective objective{SearchObjective::kMaxFlights};
  std::optional<ManualPreference> manual;
  // How many people more may be booked from each service hour on; an hour that is not listed adds nobody. Nothing: no limit.
  std::optional<std::map<std::int64_t, std::int64_t>> passenger_limits;
};

// ------------------------------------------------------------------------------------------------- the day that comes of it

struct TimetableFlight {
  PlannedFlight plan;  // as it is written to the file; every time is there
  double departure_soc_pct{};
  double arrival_soc_pct{};
  double charge_window_s{};  // on the charger before departure, without the recovery time
  std::int64_t demand_service_hour{};
  std::int64_t demand_ready_s{};  // when the last of its passengers came
  bool whole_handoff{};           // departure_handoff_s is a whole number and written as one
  std::optional<double> route_distance_m;
  bool on_carrier{};  // moved over the decks by a carrier; told only with an airframe
};

// What became of the people who wanted to go from one deck to another in one hour.
struct DemandReview {
  DeckLeg leg;
  std::int64_t hour{};  // of the clock
  std::int64_t service_hour{};
  std::int64_t passengers{};
  std::int64_t carried{};
  std::vector<std::string> reasons;  // why somebody was left, in the words of the program
};

struct RankingTrial {
  std::string_view method;
  std::int64_t flights{};
  std::int64_t passengers{};
  std::int64_t delay_s{};
};

struct TimetableSummary {
  std::int64_t start_s{};
  std::int64_t end_s{};
  std::int64_t aircraft{};
  std::int64_t used_aircraft{};
  std::int64_t demand_passengers{};
  std::int64_t carried_passengers{};
  std::int64_t delayed_flights{};
  std::int64_t delay_total_s{};
  std::int64_t delay_max_s{};
  double recovery_s{};
  double scheduled_kwh{};
  std::int64_t rotation_flights_min{};
  std::int64_t rotation_flights_max{};
  double rotation_flights_mean{};
  // The ranking that was kept, and what each of them reached.
  std::string_view method;
  std::vector<RankingTrial> trials;
  foundation::records::OrderedMap<std::string, std::int64_t> reservations;  // by kind of resource
  foundation::records::Json charger_kw;                                     // as the pack states it; null without a fleet
  // Only of a fleet with airframes.
  std::vector<ModelShare> models;
  // Tails that could not even carry one person anywhere on a full battery, by vertiport.
  foundation::records::OrderedMap<std::string, std::int64_t> range_limited_aircraft;
  // What stood in the way.
  std::int64_t capacity_spill_events{};
  std::int64_t arrival_gate_rejections{};
  std::int64_t closing_rejections{};
  std::int64_t exchange_groups{};  // several aircraft that left together for each other's stands
  std::int64_t exchange_flights{};
  std::int64_t energy_delayed_flights{};
  double energy_wait_s{};
  bool whole_energy_wait{true};  // it is a sum of whole minutes and written as a whole number
  std::int64_t energy_rejected_options{};
  std::int64_t energy_spill_events{};  // tails still waiting for charge at the end
};

struct Timetable {
  std::string scenario_date;
  DemandRelease release{DemandRelease::kHourStart};
  SearchObjective objective{SearchObjective::kMaxFlights};
  std::vector<TimetableFlight> flights;  // by off-block
  std::vector<std::string> notes;
  std::vector<DemandReview> review;
  TimetableSummary summary;

  [[nodiscard]] std::vector<PlannedFlight> FileRows() const;
  // As the program stores and shows it.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// ------------------------------------------------------------------------------------------------- the search

// Told as (steps done, steps in all), every step once and in order, on the thread that called Optimize. May throw to give up.
using DispatchProgress = std::function<void(std::int64_t, std::int64_t)>;

// Replays the same releases under two rankings, keeps the best feasible day. The rankings run at the same time; what comes out
// does not depend on it. `catalog` is asked once, and only when an aircraft names its airframe. Throws MissingField for an
// airframe or a deck that is not known.
[[nodiscard]] Timetable Optimize(const LegNetwork& network, const DispatchRequest& request, const CatalogSource& catalog,
                                 const DispatchProgress& progress = {});

// Where the aircraft of a deck may go, best first. Decks are numbers here.
struct NextDecks {
  bool ready{};  // somebody is there to leave
  std::vector<std::size_t> decks;
};

// The ways for an aircraft to leave a deck. A vacant stand terminates a single leg. Full decks require a closed cycle, in
// which each aircraft takes the stand of the next one.
//
// Breadth first, with a bounded frontier on dense networks. No carrier or gate changes hands during this search.
class RotationSearch {
 public:
  struct Rotation {
    std::vector<std::size_t> origins;  // one aircraft leaves each of them, for the next one in the list
    std::size_t last{};                // where the last one goes
  };

  // `next` and `free_stands` are by deck, and stay as they are while the search is used.
  RotationSearch(std::size_t origin, std::span<const NextDecks> next, std::span<const std::size_t> free_stands,
                 std::size_t most_aircraft)
      : origin_(origin), next_(next), free_stands_(free_stands), most_aircraft_(most_aircraft), paths_{{origin}} {}

  // The next one, or nothing when there are no more.
  [[nodiscard]] std::optional<Rotation> Next();

 private:
  std::size_t origin_;
  std::span<const NextDecks> next_;
  std::span<const std::size_t> free_stands_;
  std::size_t most_aircraft_;
  std::deque<std::vector<std::size_t>> paths_;
  int examined_{0};
  std::vector<std::size_t> path_;  // the one being continued, and how many of its next decks were looked at
  std::size_t looked_at_{0};
};

}  // namespace aerodt::models
