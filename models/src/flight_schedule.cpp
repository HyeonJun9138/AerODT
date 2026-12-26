#include "aerodt/models/flight_schedule.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <stdexcept>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/text/refusal.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::models {

using namespace foundation::numeric;
using foundation::records::Json;
using foundation::records::OrderedMap;
using foundation::text::IsLetter;
using foundation::text::NextCharacter;
using foundation::text::Quoted;
using foundation::text::Stripped;
using foundation::text::WholeNumberIn;

namespace {

constexpr std::array<std::string_view, 12> kRequiredColumns{
    "flight_plan_id",           "aircraft_id",        "seat_capacity",     "passenger_count",  "origin_vertiport_id",
    "destination_vertiport_id", "departure_stand_id", "departure_fato_id", "arrival_stand_id", "arrival_fato_id",
    "off_block_time",           "flight_status"};

constexpr std::array<std::string_view, 23> kOptionalColumns{
    "scenario_id", "scenario_date", "aircraft_type_id", "aircraft_asset_id", "passenger_load_factor",
    "origin_vertiport_name", "destination_vertiport_name", "demand_hour",
    "departure_handoff_time", "touchdown_time", "in_block_time", "turnaround_complete_time",
    "lift_off_time", "airborne_time_sec", "block_time_sec",
    "off_block_to_departure_handoff_sec", "departure_handoff_to_touchdown_sec",
    "touchdown_to_in_block_sec", "departure_resource_wait_sec", "arrival_resource_wait_sec",
    "route_path", "route_waypoint_count", "required_departure_soc_pct"};

constexpr std::array<std::string_view, 6> kTimeColumns{"off_block_time", "lift_off_time", "departure_handoff_time",
                                                       "touchdown_time", "in_block_time", "turnaround_complete_time"};

constexpr std::array<SeatClass, 3> kSeatClasses{{
    {.seats = 2, .type_id = "a2", .label = "2인승", .asset_id = "projectairsim_airtaxi",
     .cruise_speed_mps = 45.0, .climb_speed_mps = 30.0, .descent_speed_mps = 28.0, .vertical_speed_mps = 3.0,
     .turnaround_seconds = 600.0, .note = "소형, 2석"},
    {.seats = 4, .type_id = "a4", .label = "4인승", .asset_id = "kp2a",
     .cruise_speed_mps = 43.0, .climb_speed_mps = 28.0, .descent_speed_mps = 26.0, .vertical_speed_mps = 2.8,
     .turnaround_seconds = 720.0, .note = "중형, 4석"},
    {.seats = 6, .type_id = "a6", .label = "6인승", .asset_id = "amvlab_evtol",
     .cruise_speed_mps = 40.0, .climb_speed_mps = 26.0, .descent_speed_mps = 24.0, .vertical_speed_mps = 2.5,
     .turnaround_seconds = 900.0, .note = "대형, 6석"},
}};

// The first `G<n>` nobody is standing on; the letters are those of the stand that was asked for.
std::string FreeStand(const std::unordered_set<std::string>& taken, std::string_view wanted) {
  std::string prefix;
  for (std::size_t at = 0; at < wanted.size();) {
    const std::size_t from = at;
    if (IsLetter(NextCharacter(wanted, at))) prefix.append(wanted.substr(from, at - from));
  }
  if (prefix.empty()) prefix = "G";
  for (int number = 1; number < 200; ++number) {
    std::string candidate = prefix + std::to_string(number);
    if (!taken.contains(candidate)) return candidate;
  }
  return prefix + std::to_string(taken.size() + 1);
}

}  // namespace

std::span<const std::string_view> RequiredColumns() { return kRequiredColumns; }
std::span<const std::string_view> OptionalColumns() { return kOptionalColumns; }
std::span<const std::string_view> TimeColumns() { return kTimeColumns; }
std::span<const SeatClass> SeatClasses() { return kSeatClasses; }

const SeatClass& SeatClassFor(std::int64_t seats) {
  const auto found =
      std::find_if(kSeatClasses.begin(), kSeatClasses.end(), [seats](const SeatClass& item) { return seats <= item.seats; });
  return found == kSeatClasses.end() ? kSeatClasses.back() : *found;
}

std::optional<std::int64_t> ClockSeconds(std::string_view text) {
  text = Stripped(text);
  if (text.empty()) return std::nullopt;
  const auto refuse = [text](const char* reason) { return std::invalid_argument(reason + Quoted(text)); };

  std::array<std::int64_t, 3> numbers{};  // hours, minutes, seconds
  const auto parts = static_cast<std::size_t>(std::count(text.begin(), text.end(), ':')) + 1;
  if (parts != 2 && parts != 3) throw refuse("시각 형식이 올바르지 않습니다: ");
  std::string_view rest = text;
  for (std::size_t i = 0; i < parts; ++i) {
    const std::size_t end = std::min(rest.find(':'), rest.size());
    const auto number = WholeNumberIn(rest.substr(0, end));
    if (!number) throw refuse("시각 형식이 올바르지 않습니다: ");
    numbers[i] = *number;
    rest.remove_prefix(std::min(end + 1, rest.size()));
  }
  const auto [hours, minutes, seconds] = numbers;
  if (!(0 <= hours && hours < 48 && 0 <= minutes && minutes < 60 && 0 <= seconds && seconds < 60))
    throw refuse("시각 범위를 벗어났습니다: ");
  return hours * 3600 + minutes * 60 + seconds;
}

std::string ClockText(double seconds) {
  if (std::isnan(seconds)) throw std::domain_error("cannot convert float NaN to integer");
  if (std::isinf(seconds)) throw std::overflow_error("cannot convert float infinity to integer");
  // Treat floating-point jitter below the slot tolerance identically. Rounding a half second in the same direction keeps
  // integer headways intact even for odd intervals and clocks that cross midnight.
  const std::int64_t whole = RoundToInteger(std::floor(RoundToDigits(seconds, 7) + 0.5));
  const std::int64_t in_hour = FloorModulo(whole, std::int64_t{3600});
  const auto two_digits = [](std::int64_t value) { return (0 <= value && value < 10 ? "0" : "") + std::to_string(value); };
  return two_digits(FloorDivide(whole, std::int64_t{3600})) + ':' + two_digits(in_hour / 60) + ':' + two_digits(in_hour % 60);
}

std::vector<std::shared_ptr<FleetRow>> FleetOf(FlightRows flights) {
  std::vector<const FlightRow*> ordered;
  ordered.reserve(flights.size());
  for (const auto& flight : flights) ordered.push_back(flight.get());
  std::stable_sort(ordered.begin(), ordered.end(), [](const FlightRow* a, const FlightRow* b) {
    return std::tie(a->off_block_s, a->flight_id) < std::tie(b->off_block_s, b->flight_id);
  });

  std::map<std::string_view, std::shared_ptr<FleetRow>> by_aircraft;
  for (const FlightRow* const flight : ordered) {
    std::shared_ptr<FleetRow>& aircraft = by_aircraft[flight->aircraft_id];
    if (!aircraft) {
      const SeatClass& cabin = SeatClassFor(flight->seats);
      aircraft = std::make_shared<FleetRow>();
      aircraft->aircraft_id = flight->aircraft_id;
      aircraft->type_id = flight->type_id;
      aircraft->seats = flight->seats;
      aircraft->seat_class = cabin.seats;
      aircraft->asset_id = flight->asset_id.empty() ? std::string(cabin.asset_id) : flight->asset_id;
      aircraft->label = cabin.label;
      aircraft->home = flight->origin;
      aircraft->stand = flight->departure_stand;
      aircraft->first_off_block_s = flight->off_block_s;
    }
    aircraft->flights.push_back(flight->flight_id);
    if (flight->seats != aircraft->seats) aircraft->size_changes.push_back(flight->flight_id);
  }
  std::vector<std::shared_ptr<FleetRow>> fleet;
  fleet.reserve(by_aircraft.size());
  for (auto& [aircraft_id, aircraft] : by_aircraft) fleet.push_back(std::move(aircraft));
  return fleet;
}

DayWindow WindowOf(FlightRows flights) {
  if (flights.empty()) throw std::invalid_argument("min() iterable argument is empty");
  DayWindow window;
  window.start_s = flights.front()->off_block_s;
  window.end_s = flights.front()->off_block_s;
  for (const auto& flight : flights) {
    window.start_s = std::min(window.start_s, flight->off_block_s);
    window.end_s = std::max(window.end_s, flight->off_block_s);
    for (const std::optional<double>& time : {flight->turnaround_s, flight->in_block_s, flight->touchdown_s})
      if (time) window.end_s = std::max(window.end_s, *time);
  }
  window.seconds = std::max(0.0, window.end_s - window.start_s);
  window.start = ClockText(window.start_s);
  window.end = ClockText(window.end_s);
  return window;
}

Json SummaryOf(const DaySchedule& day, const CatalogSource& catalog) {
  static constexpr std::size_t kUnresolvedShown = 50;
  std::map<std::int64_t, std::int64_t> by_class;
  OrderedMap<std::string, std::int64_t> by_origin;
  std::int64_t passengers = 0;
  std::int64_t seats = 0;
  std::int64_t unresolved = 0;
  std::int64_t supplied_routes = 0;
  std::int64_t invalid_routes = 0;
  std::int64_t provisional_routes = 0;
  Json::List unresolved_flights;
  for (const auto& flight : day.flights) {
    ++by_class[flight->seat_class];
    ++by_origin[flight->origin];
    passengers += flight->passengers;
    seats += flight->seats;
    if (!flight->resolved && ++unresolved <= static_cast<std::int64_t>(kUnresolvedShown))
      unresolved_flights.emplace_back(flight->flight_id);
    supplied_routes += flight->route_path ? 1 : 0;
    invalid_routes += flight->route_error && !flight->route_error->empty() ? 1 : 0;
    provisional_routes += flight->provisional_waypoints && !flight->provisional_waypoints->empty() ? 1 : 0;
  }

  const auto count = [](const auto& list) { return Json(static_cast<std::int64_t>(list.size())); };
  Json::Record summary;
  summary.Append("schedule_id", day.schedule_id);
  summary.Append("date", day.date);
  summary.Append("flights", count(day.flights));
  if (!day.planning_exclusions.empty()) {
    summary.Append("requested_flights", static_cast<std::int64_t>(day.flights.size() + day.planning_exclusions.size()));
    Json::List exclusions;
    for (const PlanningExclusion& exclusion : day.planning_exclusions) exclusions.push_back(exclusion.ToRecord());
    summary.Append("planning_exclusions", std::move(exclusions));
  }
  summary.Append("aircraft", count(day.aircraft));
  summary.Append("vertiports", count(day.vertiports));
  summary.Append("passengers", passengers);
  summary.Append("seats", seats);
  if (day.fleet_policy == kMixedFleet) {
    ModelOfTail inventory;
    for (const auto& aircraft : day.aircraft) inventory.Set(aircraft->aircraft_id, aircraft->asset_id);
    std::vector<ServedFlight> served;
    served.reserve(day.flights.size());
    for (const auto& flight : day.flights) served.push_back({flight->aircraft_id, flight->passengers, false});
    Json::List shares;
    for (const ModelShare& share : FleetBreakdown(*catalog(), inventory, served)) shares.push_back(ToRecord(share, false));
    summary.Append("by_aircraft_model", std::move(shares));
  }
  Json::List classes;
  for (const auto& [size, flights] : by_class) {
    const SeatClass& cabin = SeatClassFor(size);
    classes.push_back(Json::Object(
        {{"seats", size}, {"label", cabin.label}, {"asset_id", cabin.asset_id}, {"note", cabin.note}, {"flights", flights}}));
  }
  summary.Append("by_seat_class", std::move(classes));
  summary.Append("model_spans", Json::Object());  // Clears older clients' seat-based scale overrides.
  summary.Append("visual_policy", "single_flight_asset");
  const auto busiest =
      std::max_element(by_origin.begin(), by_origin.end(), [](const auto& a, const auto& b) { return a.second < b.second; });
  summary.Append("busiest_origin", busiest == by_origin.end() ? std::string() : busiest->first);
  summary.Append("unresolved", unresolved);
  summary.Append("unresolved_flights", std::move(unresolved_flights));
  summary.Append("window", day.window.ToRecord());
  summary.Append("problem_count", day.problem_count);
  summary.Append("supplied_routes", supplied_routes);
  summary.Append("invalid_routes", invalid_routes);
  summary.Append("provisional_routes", provisional_routes);
  return Json(std::move(summary));
}

InitialState InitialStateOf(const DaySchedule& day, const StandInventory* inventory) {
  std::vector<const FleetRow*> ordered;
  ordered.reserve(day.aircraft.size());
  for (const auto& aircraft : day.aircraft) ordered.push_back(aircraft.get());
  std::stable_sort(ordered.begin(), ordered.end(), [](const FleetRow* a, const FleetRow* b) {
    return std::tie(a->home, a->first_off_block_s) < std::tie(b->home, b->first_off_block_s);
  });

  InitialState state{.schedule_id = day.schedule_id,
                     .opens_s = day.window.start_s,
                     .opens = day.window.start,
                     .placements = {},
                     .reassigned = {}};
  std::unordered_map<std::string_view, std::unordered_set<std::string>> taken_at;  // by vertiport
  static const std::vector<std::string> kNoStands;
  for (const FleetRow* const aircraft : ordered) {
    std::unordered_set<std::string>& taken = taken_at[aircraft->home];
    const std::vector<std::string>* available = nullptr;  // null: nobody knows the stands
    if (inventory) {
      available = inventory->Find(aircraft->home);
      if (!available) available = &kNoStands;
    }
    std::string stand = aircraft->stand;
    if (stand.empty() || taken.contains(stand) ||
        (available && std::find(available->begin(), available->end(), stand) == available->end())) {
      if (available) {
        const auto free =
            std::find_if(available->begin(), available->end(), [&](const std::string& item) { return !taken.contains(item); });
        if (free == available->end()) {
          throw foundation::text::Refusal(aircraft->home + ": 실제 Gate 수보다 초기 기체가 많습니다 (" + aircraft->aircraft_id + ")");
        }
        stand = *free;
      } else {
        stand = FreeStand(taken, stand);
      }
      state.reassigned.push_back(aircraft->aircraft_id);
    }
    taken.insert(stand);
    state.placements.push_back({.aircraft_id = aircraft->aircraft_id,
                                .vertiport_id = aircraft->home,
                                .stand_id = stand,
                                .seats = aircraft->seats,
                                .seat_class = aircraft->seat_class,
                                .asset_id = aircraft->asset_id,
                                .type_id = aircraft->type_id,
                                .first_flight_s = aircraft->first_off_block_s,
                                .flights = static_cast<std::int64_t>(aircraft->flights.size())});
  }
  return state;
}

}  // namespace aerodt::models
