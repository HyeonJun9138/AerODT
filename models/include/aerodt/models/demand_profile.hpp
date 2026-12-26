#pragma once

// When in the day the demand happens, and who wants to go where.
//
// `demand_ratios.hpp` says how much of a day belongs to each deck. This says when in the day it happens, and turns the two into
// the thing a schedule is built from: how many people want to travel from A to B in each hour of the operating window.
//
// The hourly shape is the Seoul travel-demand timeline we were handed: twenty-four departure shares that sum to 100. It is a
// working day, not a flat line: the 08 hour carries five times what the 03 hour does, and a schedule built on a flat day would
// put the fleet in the wrong place all morning.
//
// Two decisions are worth saying out loud because neither is visible afterwards:
//
// * The daily total is a 24-hour potential demand. The baseline traffic times the UAM conversion rate answers the whole day.
//   An operating window takes only the part of the reference curve it covers; it does not squeeze demand from closed hours
//   into the hours that remain. Half an hour takes half of that hour's share.
// * A missing pair does not move all of its demand elsewhere. Demand is first formed over every selected origin and
//   destination. If a leg cannot be flown, 85% of that leg's demand is spread over plausible connected alternatives and 15%
//   leaves the UAM day. This keeps a sparse network from manufacturing the same total demand as a fully connected one.
//
// Nothing here schedules anything, opens a file or reads a clock. It answers what the demand is; the flight scheduler decides
// who flies it.
//
// A timetable asks in this order; the allocation can be kept while the number of people changes:
//
//   const OdAllocation allocation = AllocateOd({.decks = shares, .pairs = pairs, .available_legs = flown});
//   const DemandPlan plan = PlanDemand(allocation, TripsByHour(WindowDemand(daily_trips, start, end), start, end));

#include <array>
#include <compare>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::models {

inline constexpr std::string_view kDemandProfileSource = "서울시 시간대별 통행 비율 (외부 제공, 2026-09-10 수신)";

// Per-hour share of a day's departures, 00 through 23, as percentages. The arrival curve is kept beside it because the two are
// not the same shape (the morning peak arrives an hour after it leaves) and a later version of the scheduler may want to place
// arrivals on their own curve.
inline constexpr std::array<double, 24> kHourlyDeparturePct{
    1.9581, 1.3959, 1.0857, 0.8918, 1.2796, 2.7142, 4.2458, 5.3509,
    5.6223, 5.3121, 5.1764, 5.1377, 5.0407, 5.1764, 5.2927, 5.4672,
    5.7387, 5.8938, 5.7774, 5.2540, 4.7111, 4.4785, 4.0132, 2.9857,
};
inline constexpr std::array<double, 24> kHourlyArrivalPct{
    1.7840, 1.2743, 0.9998, 0.9018, 1.3135, 2.8818, 4.8814, 6.0772,
    6.1164, 5.8224, 5.4695, 5.2735, 5.1362, 5.2735, 5.3323, 5.3519,
    5.4891, 5.5479, 5.3715, 4.8030, 4.3717, 4.1560, 3.6463, 2.7250,
};

// The part of a missing leg's demand that finds another way.
inline constexpr double kOdRedistributionRate = 0.85;

// `total` whole units shared out by `shares`, adding up to `total` exactly. Whoever is owed the most by the rounding gets the
// next unit, and ties are broken by position so the same request is always the same answer.
[[nodiscard]] std::vector<std::int64_t> LargestRemainder(std::int64_t total, std::span<const double> shares);

struct WindowHour {
  std::int64_t hour{};  // of the clock
  double held{};        // how much of it the window holds, up to 1
};

// The hours a window touches: (6, 0.5), (7, 1.0), ..., (21, 0.5) for 06:30 to 21:30. A window that ends before it starts runs
// past midnight; one that starts where it ends is empty rather than a whole day, because that is what the operator typed.
[[nodiscard]] std::vector<WindowHour> WindowHours(std::int64_t start_minutes, std::int64_t end_minutes);
// Share of the 24-hour departure curve covered by an operating window.
[[nodiscard]] double WindowShare(std::int64_t start_minutes, std::int64_t end_minutes);
// Whole passengers available while the service is open.
[[nodiscard]] std::int64_t WindowDemand(std::int64_t daily_trips, std::int64_t start_minutes, std::int64_t end_minutes);

struct HourTrips {
  std::int64_t service_hour{};  // counted on past midnight: 25 is one o'clock of the next day
  std::int64_t trips{};
};

// The people of the whole window over its hours, along the departure curve.
[[nodiscard]] std::vector<HourTrips> TripsByHour(std::int64_t window_trips, std::int64_t start_minutes,
                                                 std::int64_t end_minutes);
// The 24-hour potential trips that fall inside the operating window, by the hour of the clock. First the window takes its
// proportional share of the 24-hour curve; only that clipped whole-person total is shared between the included hours. The
// second allocation keeps integer rounding deterministic without changing the window total.
[[nodiscard]] foundation::records::OrderedMap<std::int64_t, std::int64_t> HourlyTrips(std::int64_t daily_trips,
                                                                                      std::int64_t start_minutes,
                                                                                      std::int64_t end_minutes);

// From one deck to another, by the names the request gives them.
struct DeckLeg {
  std::string from;
  std::string to;
  auto operator<=>(const DeckLeg&) const = default;
};

// How much of the travel starts and ends at a deck. Only the proportion between the decks counts.
struct DeckShare {
  std::string vertiport;
  double departure_share{};
  double arrival_share{};
};

struct OdNetwork {
  std::vector<DeckShare> decks;
  std::vector<DeckLeg> pairs;                          // connected both ways
  std::optional<std::vector<DeckLeg>> available_legs;  // the directions of `pairs` that can be flown; not given: all
  double redistribution_rate{kOdRedistributionRate};
};

// What part of the window's demand a connected leg carries.
struct LegDemand {
  DeckLeg leg;
  double share{};                // both of the below
  double direct_share{};         // people who asked for this leg
  double redistributed_share{};  // people whose own leg is missing
};

struct LegShare {
  DeckLeg leg;
  double share{};
};

struct OdAllocation {
  std::vector<LegDemand> legs;      // the largest share first
  std::vector<LegShare> lost_legs;  // what leaves the UAM day, by the leg that was asked for
  double direct_share{};
  double disconnected_share{};
  double redistributed_share{};
  double lost_share{};
  double redistribution_rate{};
};

// Connected OD shares after partial diffusion of disconnected demand.
//
// A disconnected leg first looks for connected alternatives from the same origin, then alternatives arriving at the same
// destination. A reverse trip or an unrelated OD cannot carry a passenger in the requested direction. The chosen alternatives
// divide the transferable share in proportion to their unconstrained OD shares. No direct route is invented.
[[nodiscard]] OdAllocation AllocateOd(const OdNetwork& network);

struct DemandRow {
  std::int64_t service_hour{};  // counted on past midnight
  DeckLeg leg;
  std::int64_t passengers{};

  [[nodiscard]] std::int64_t Hour() const;  // of the clock
};

// Whole people by hour and by leg, and an explicit account of demand diffusion. A leg that comes to nobody in an hour is left
// out rather than carried as a zero.
struct DemandPlan {
  std::vector<DemandRow> rows;       // to be scheduled
  std::vector<DemandRow> lost_rows;  // the network loss, by the direction originally requested
  std::int64_t window{};             // everybody who wants to travel while the service is open: the three below
  std::int64_t direct{};
  std::int64_t redistributed{};
  std::int64_t lost{};
  double redistribution_rate{};

  [[nodiscard]] std::int64_t Schedulable() const { return direct + redistributed; }
  [[nodiscard]] std::int64_t Disconnected() const { return redistributed + lost; }
};

[[nodiscard]] DemandPlan PlanDemand(const OdAllocation& allocation, const std::vector<HourTrips>& hours);

// The same rows with the requests of a direction gathered into cabins of `size`. The people of every hour and of every
// direction stay exactly as many as they were.
[[nodiscard]] std::vector<DemandRow> CabinGroups(const std::vector<DemandRow>& rows, std::int64_t size);

}  // namespace aerodt::models
