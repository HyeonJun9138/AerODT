// What a managed day comes to: its sums, by situation, by hour and by place.
#include <algorithm>
#include <map>
#include <unordered_set>

#include "aerodt/engine/simulation/managed_traffic.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/text/refusal.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::CeilToInteger;
using foundation::numeric::CompensatedSum;
using foundation::numeric::FloorDivide;
using foundation::numeric::FloorToInteger;
using foundation::numeric::MaxOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;
using foundation::numeric::SumOf;
using foundation::records::Json;
using foundation::records::OrNull;

namespace {

constexpr std::size_t kShownPlaces = 40;

[[nodiscard]] double Tenth(double value) { return RoundToDigits(value, 1); }
[[nodiscard]] double Percent(std::size_t part, std::size_t whole) {
  return whole == 0 ? 0.0 : Tenth(100.0 * static_cast<double>(part) / static_cast<double>(whole));
}

template <typename Values>
[[nodiscard]] Json RecordsOf(const Values& values) {
  Json::List records;
  records.reserve(values.size());
  for (const auto& value : values) records.emplace_back(value);
  return records;
}

[[nodiscard]] Json DelayStatistics(std::vector<double> values) {
  std::sort(values.begin(), values.end());
  const std::size_t count = values.size();
  double mean = 0.0, p95 = 0.0, largest = 0.0;
  if (count > 0) {
    const auto place = static_cast<std::size_t>(CeilToInteger(0.95 * static_cast<double>(count))) - 1;
    mean = Tenth(foundation::numeric::Sum(values) / static_cast<double>(count));
    p95 = Tenth(values[std::min(count - 1, place)]);
    largest = Tenth(values.back());
  }
  return Json::Object({{"count", count}, {"mean_s", mean}, {"p95_s", p95}, {"max_s", largest}});
}

struct HourCounts {
  std::int64_t requested{};
  std::int64_t departures{};
  std::int64_t arrivals{};
  std::int64_t events{};
  std::int64_t peak_airborne{};
};

// The sums of one day.
class DaySums {
 public:
  explicit DaySums(const TrafficDayReport& day)
      : day_(day),
        start_s_(static_cast<double>(day.traffic.start_minutes) * 60.0),
        last_s_(static_cast<double>(day.traffic.end_minutes) * 60.0) {
    for (const TrafficFlight& flight : day.flights)
      if (flight.IsFlown()) {
        flown_.push_back(&flight);
        last_s_ = MaxOf(last_s_, flight.flown->pad_release_s);
      }
    first_hour_ = FloorToInteger(start_s_ / 3600);
    hours_.resize(static_cast<std::size_t>(CeilToInteger(last_s_ / 3600) - first_hour_));
    CountHours();
  }

  [[nodiscard]] double StartS() const { return start_s_; }
  [[nodiscard]] double LastS() const { return last_s_; }

  [[nodiscard]] Json Hourly() const {
    Json::List records;
    for (std::size_t i = 0; i < hours_.size(); ++i)
      records.push_back(Json::Object({{"hour", first_hour_ + static_cast<std::int64_t>(i)},
                                      {"requested", hours_[i].requested},
                                      {"departures", hours_[i].departures},
                                      {"arrivals", hours_[i].arrivals},
                                      {"events", hours_[i].events},
                                      {"peak_airborne", hours_[i].peak_airborne}}));
    return records;
  }

  [[nodiscard]] Json Totals() const {
    const std::vector<TrafficFlight>& flights = day_.flights;
    const auto count = [&](TrafficFlightStatus status) {
      return static_cast<std::size_t>(
          std::count_if(flights.begin(), flights.end(), [&](const TrafficFlight& flight) { return flight.status == status; }));
    };
    const auto minutes = [&](double FlownTraffic::*field) {
      return Tenth(SumOf(flown_, [&](const TrafficFlight* flight) { return (*flight->flown).*field; }) / 60.0);
    };
    std::int64_t planned = 0, delivered = 0, extra_m = 0;
    std::size_t on_time = 0, held = 0;
    double longest_hold_s = 0.0;
    std::vector<double> delays_s;
    for (const TrafficFlight& flight : flights) planned += flight.request.passengers;
    for (const TrafficFlight* const flight : flown_) {
      const FlownTraffic& flown = *flight->flown;
      delays_s.push_back(flown.arrival_delay_s);
      extra_m += flown.extra_m;
      held += flown.hold_s > 0 ? 1 : 0;
      longest_hold_s = MaxOf(longest_hold_s, flown.hold_s);
      if (flight->status != TrafficFlightStatus::kCompleted) continue;
      delivered += flight->request.passengers;
      on_time += flown.arrival_delay_s <= day_.traffic.on_time_s ? 1 : 0;
    }
    const std::size_t completed = count(TrafficFlightStatus::kCompleted);
    return Json::Object({{"planned", flights.size()},
                         {"completed", completed},
                         {"diverted", count(TrafficFlightStatus::kDiverted)},
                         {"cancelled", count(TrafficFlightStatus::kCancelled)},
                         {"unresolved", count(TrafficFlightStatus::kUnresolved)},
                         {"completion_pct", Percent(completed, flights.size())},
                         {"on_time_pct", Percent(on_time, flights.size())},
                         {"passengers_planned", planned},
                         {"passengers_delivered", delivered},
                         {"arrival_delay", DelayStatistics(std::move(delays_s))},
                         {"ground_wait_min", minutes(&FlownTraffic::ground_delay_s)},
                         {"air_hold_min", minutes(&FlownTraffic::hold_s)},
                         {"fato_wait_min", minutes(&FlownTraffic::fato_wait_s)},
                         {"slow_min", minutes(&FlownTraffic::slow_s)},
                         {"extra_km", Tenth(static_cast<double>(extra_m) / 1000.0)},
                         {"held_flights", held},
                         {"longest_hold_s", Tenth(longest_hold_s)},
                         {"peak_airborne", peak_airborne_},
                         {"events", day_.events.size()},
                         {"events_truncated", day_.events.size() >= kMaxTrafficEvents}});
  }

  [[nodiscard]] Json Situations() const {
    Json::List records;
    for (const TrafficSituation situation : kTrafficSituations) {
      CompensatedSum ground_s, hold_s, fato_wait_s, slow_s, needed_s;
      std::int64_t extra_m = 0;
      std::size_t count = 0, refusals = 0;
      Json actions = Json::Object(), rules = Json::Object();
      std::unordered_set<std::string_view> flights;
      const auto add_one = [](Json& counts, std::string_view name) {
        counts.Set(std::string(name), counts.IntegerOr(name, 0) + 1);
      };
      for (const TrafficEvent& event : day_.events) {
        if (event.situation != situation) continue;
        ++count;
        flights.insert(event.flight);
        add_one(actions, event.action ? NameOf(*event.action) : "unresolved");
        add_one(rules, event.rule && !event.rule->empty() ? *event.rule : "default");
        ground_s.Add(Tenth(event.absorbed.ground_s));
        hold_s.Add(Tenth(event.absorbed.hold_s));
        fato_wait_s.Add(Tenth(event.absorbed.fato_wait_s));
        slow_s.Add(Tenth(event.absorbed.slow_s));
        needed_s.Add(Tenth(event.needed_s));
        extra_m += RoundToInteger(event.absorbed.extra_m);
        refusals += event.refused.size();
      }
      records.push_back(Json::Object({{"id", NameOf(situation)},
                                      {"count", count},
                                      {"flights", flights.size()},
                                      {"actions", std::move(actions)},
                                      {"rules", std::move(rules)},
                                      {"ground_min", Tenth(ground_s.Value() / 60.0)},
                                      {"hold_min", Tenth(hold_s.Value() / 60.0)},
                                      {"fato_wait_min", Tenth(fato_wait_s.Value() / 60.0)},
                                      {"slow_min", Tenth(slow_s.Value() / 60.0)},
                                      {"extra_km", Tenth(static_cast<double>(extra_m) / 1000.0)},
                                      {"mean_needed_s", count ? Tenth(needed_s.Value() / static_cast<double>(count)) : 0.0},
                                      {"refusals", refusals}}));
    }
    return records;
  }

  // Where it happened most.
  [[nodiscard]] Json Places() const {
    struct Place {
      const TrafficPlace* place;
      std::int64_t count;
    };
    std::vector<Place> places;
    std::map<std::pair<TrafficPlaceKind, std::string_view>, std::size_t> index;
    for (const TrafficEvent& event : day_.events) {
      const auto [found, is_new] = index.try_emplace({event.place.kind, event.place.id}, places.size());
      if (is_new) places.push_back({&event.place, 0});
      ++places[found->second].count;
    }
    std::stable_sort(places.begin(), places.end(), [](const Place& a, const Place& b) { return a.count > b.count; });
    Json::List records;
    for (std::size_t i = 0; i < std::min(places.size(), kShownPlaces); ++i)
      records.push_back(Json::Object(
          {{"kind", NameOf(places[i].place->kind)}, {"id", places[i].place->id}, {"count", places[i].count}}));
    return records;
  }

 private:
  [[nodiscard]] HourCounts& HourOf(double at_s) {
    const std::int64_t place = FloorToInteger(FloorDivide(at_s, 3600.0)) - first_hour_;
    return hours_[static_cast<std::size_t>(std::clamp<std::int64_t>(place, 0, std::ssize(hours_) - 1))];
  }

  void CountHours() {
    for (const TrafficFlight& flight : day_.flights) ++HourOf(flight.request.requested_s).requested;
    for (const TrafficEvent& event : day_.events) ++HourOf(Tenth(event.at_s)).events;
    std::vector<std::pair<double, int>> moves;
    for (const TrafficFlight* const flight : flown_) {
      ++HourOf(flight->flown->lift_off_s).departures;
      ++HourOf(flight->flown->touchdown_s).arrivals;
      moves.emplace_back(flight->flown->lift_off_s, 1);
      moves.emplace_back(flight->flown->touchdown_s, -1);
    }
    std::sort(moves.begin(), moves.end());
    std::int64_t airborne = 0;
    for (const auto& [at_s, change] : moves) {
      airborne += change;
      peak_airborne_ = std::max(peak_airborne_, airborne);
      HourCounts& hour = HourOf(at_s);
      hour.peak_airborne = std::max(hour.peak_airborne, airborne);
    }
  }

  const TrafficDayReport& day_;
  double start_s_;
  double last_s_;
  std::int64_t first_hour_{};
  std::vector<const TrafficFlight*> flown_;
  std::vector<HourCounts> hours_;
  std::int64_t peak_airborne_{};
};

}  // namespace

Json TrafficFigures::ToRecord() const {
  return Json::Object({{"needed_s", needed_s},
                       {"delay_s", delay_s},
                       {"ground_wait_s", ground_wait_s},
                       {"held_s", held_s},
                       {"passengers", passengers},
                       {"distance_km", distance_km},
                       {"flight_time_s", flight_time_s},
                       {"reserve_s", reserve_s},
                       {"alternatives", alternatives},
                       {"levels", levels},
                       {"hour", hour},
                       {"airborne", airborne},
                       {"landing_only_fato", landing_only_fato ? 1 : 0}});
}

Json TrafficEvent::ToRecord(std::size_t number) const {
  return Json::Object({{"seq", number},
                       {"flight", flight},
                       {"situation", NameOf(situation)},
                       {"at_s", Tenth(at_s)},
                       {"needed_s", Tenth(needed_s)},
                       {"place", Json::Object({{"kind", NameOf(place.kind)}, {"id", place.id}})},
                       {"other", other.empty() ? Json() : Json(other)},
                       {"rule", OrNull(rule)},
                       {"action", action ? NameOf(*action) : "unresolved"},
                       {"ground_s", Tenth(absorbed.ground_s)},
                       {"hold_s", Tenth(absorbed.hold_s)},
                       {"slow_s", Tenth(absorbed.slow_s)},
                       {"fato_wait_s", Tenth(absorbed.fato_wait_s)},
                       {"extra_m", RoundToInteger(absorbed.extra_m)},
                       {"refused", RecordsOf(refused)},
                       {"context", figures.ToRecord()}});
}

Json TrafficFlight::ToRecord() const {
  Json::Record record;
  record.Append("id", request.id);
  record.Append("origin", request.origin);
  record.Append("destination", request.destination);
  record.Append("requested_s", request.requested_s);
  record.Append("passengers", request.passengers);
  record.Append("status", NameOf(status));
  if (status == TrafficFlightStatus::kDiverted) record.Append("diverted_to", diverted_to);
  if (flown) {
    record.Append("lift_off_s", flown->lift_off_s);
    record.Append("touchdown_s", flown->touchdown_s);
    record.Append("pad_release_s", flown->pad_release_s);
    record.Append("fato_wait_s", flown->fato_wait_s);
    record.Append("ground_delay_s", flown->ground_delay_s);
    record.Append("hold_s", flown->hold_s);
    record.Append("slow_s", flown->slow_s);
    record.Append("arrival_delay_s", flown->arrival_delay_s);
    record.Append("level", flown->level);
    record.Append("extra_m", flown->extra_m);
    record.Append("nodes", RecordsOf(flown->ends));
    record.Append("arrive", RecordsOf(flown->arrive_s));
    record.Append("leave", RecordsOf(flown->leave_s));
  }
  return record;
}

Json TrafficDayReport::ToRecord() const {
  const DaySums sums(*this);
  Json::List check_records, event_records, flight_records;
  for (const models::DesignFinding& check : checks) check_records.push_back(check.ToRecord());
  for (const TrafficEvent& event : events) event_records.push_back(event.ToRecord(event_records.size() + 1));
  for (const TrafficFlight& flight : flights) flight_records.push_back(flight.ToRecord());
  Json::Record record;
  record.Append("schema_version", kTrafficSchemaVersion);
  record.Append("network", network);
  record.Append("traffic", traffic.ToRecord());
  record.Append("checks", std::move(check_records));
  record.Append("totals", sums.Totals());
  record.Append("situations", sums.Situations());
  record.Append("hourly", sums.Hourly());
  record.Append("places", sums.Places());
  record.Append("events", std::move(event_records));
  record.Append("replay",
                Json::Object({{"start_s", sums.StartS()}, {"end_s", sums.LastS()}, {"flights", std::move(flight_records)}}));
  return record;
}

TrafficDayReport AnalyzeTraffic(const models::StudyNetwork& network, const TrafficProfile& traffic, TrafficSeat& seat,
                                const TrafficOrder& order, const std::vector<TrafficRequest>* requests) {
  TrafficDayReport report{network.ToRecord(), traffic, models::CheckNetwork(network), {}, {}};
  for (const models::DesignFinding& check : report.checks)
    if (check.is_error) throw foundation::text::Refusal("network: " + check.message);
  TrafficDay day(network, traffic, seat, requests != nullptr);
  day.Run(requests ? *requests : DayRequests(traffic, day.Reachable()), order);
  report.flights = day.Flights();
  report.events = day.Events();
  return report;
}

}  // namespace aerodt::engine::simulation
