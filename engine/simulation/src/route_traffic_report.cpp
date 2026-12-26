// What a day of study traffic adds up to: its sums, by hour, by vertiport, by link and by pair.
#include <algorithm>
#include <map>
#include <span>
#include <unordered_map>
#include <utility>

#include "aerodt/engine/simulation/route_traffic.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/text/refusal.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::CeilToInteger;
using foundation::numeric::FloorDivide;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;
using foundation::numeric::Sum;
using foundation::numeric::SumOf;
using foundation::records::Json;

namespace {

using Flights = std::vector<const StudyFlight*>;

[[nodiscard]] double Tenth(double value) { return RoundToDigits(value, 1); }
[[nodiscard]] double Percent(std::int64_t part, std::int64_t whole) {
  return whole == 0 ? 0.0 : Tenth(100.0 * static_cast<double>(part) / static_cast<double>(whole));
}
[[nodiscard]] std::int64_t HourOf(double at_s) { return static_cast<std::int64_t>(FloorDivide(at_s, 3600.0)); }
[[nodiscard]] double MeanOf(const Flights& flights, double StudyFlight::*field) {
  if (flights.empty()) return 0.0;
  return Tenth(SumOf(flights, [&](const StudyFlight* flight) { return flight->*field; }) / static_cast<double>(flights.size()));
}

template <typename Values>
[[nodiscard]] Json ListOf(const Values& values) {
  Json::List items;
  items.reserve(values.size());
  for (const auto& value : values) items.emplace_back(value);
  return items;
}
[[nodiscard]] Json PointsOf(const std::vector<models::EastNorth>& points) {
  Json::List items;
  items.reserve(points.size());
  for (const models::EastNorth& point : points) items.push_back(Json::Array({point.east_m, point.north_m}));
  return items;
}
[[nodiscard]] Json CountsOf(const ReasonCounts& counts) {
  Json::Record record;
  for (const auto& [reason, count] : counts) record.Append(reason, count);
  return record;
}

// Adds up one planned day.
class Reporter {
 public:
  Reporter(StudyReport& report, const models::RouteGraph& graph)
      : report_(report), graph_(graph), start_s_(report.traffic.OpeningS()), end_s_(report.traffic.ClosingS()) {
    for (const StudyFlight& flight : report.day.flights)
      if (flight.IsFlown()) done_.push_back(&flight);
  }

  void Fill() {
    CountHours();
    AddUp();
    CountReasons();
    CountPorts();
    CountLinks();
    CountPairs();
    CountDelays();
  }

 private:
  [[nodiscard]] StudyHour& HourAt(std::int64_t hour) {
    return report_.hours.at(static_cast<std::size_t>(hour - report_.hours.front().hour));
  }

  void CountHours() {
    report_.last_s = end_s_;
    for (const StudyFlight* const flight : done_) report_.last_s = MaxOf(report_.last_s, flight->at_stand_s);
    const std::int64_t first = HourOf(start_s_), behind = CeilToInteger(report_.last_s / 3600);
    for (std::int64_t hour = first; hour < behind; ++hour) report_.hours.emplace_back().hour = hour;
    const auto until_last = [&](double at_s) { return std::min(HourOf(at_s), behind - 1); };

    for (const StudyFlight& flight : report_.day.flights)
      ++HourAt(std::min(std::max(HourOf(flight.request.requested_s), first), behind - 1)).requested;
    std::vector<std::pair<double, int>> events;
    for (const StudyFlight* const flight : done_) {
      ++HourAt(HourOf(flight->lift_off_s)).departures;
      ++HourAt(until_last(flight->touchdown_s)).arrivals;
      if (flight->hold_s > 0) {
        double at_s = flight->times_s[flight->times_s.size() - 2];
        const double until_s = at_s + flight->hold_s;
        while (at_s < until_s) {
          const std::int64_t hour = HourOf(at_s);
          const double stop_s = MinOf(until_s, static_cast<double>((hour + 1) * 3600));
          HourAt(hour).hold_aircraft_minutes += (stop_s - at_s) / 60.0;
          at_s = stop_s;
        }
      }
      events.emplace_back(flight->lift_off_s, 1);
      events.emplace_back(flight->touchdown_s, -1);
    }
    // Of a landing and a lift-off at the same moment the landing counts first.
    std::sort(events.begin(), events.end());
    std::int64_t airborne = 0;
    for (const auto& [at_s, change] : events) {
      airborne += change;
      report_.totals.peak_airborne = std::max(report_.totals.peak_airborne, airborne);
      StudyHour& hour = HourAt(until_last(at_s));
      hour.peak_airborne = std::max(hour.peak_airborne, airborne);
    }
    for (StudyHour& hour : report_.hours) hour.hold_aircraft_minutes = Tenth(hour.hold_aircraft_minutes);
  }

  [[nodiscard]] std::vector<double> Of(double StudyFlight::*field) const {
    std::vector<double> values;
    for (const StudyFlight* const flight : done_) values.push_back(flight->*field);
    return values;
  }

  void AddUp() {
    StudyTotals& totals = report_.totals;
    const double on_time_s = report_.traffic.on_time_s;
    totals.planned = std::ssize(report_.day.flights);
    totals.completed = std::ssize(done_);
    totals.fleet_size = std::ssize(report_.day.fleet->Aircraft());
    for (const StudyFlight& flight : report_.day.flights) totals.planned_passengers += flight.request.passengers;
    std::int64_t distance_m = 0;
    std::vector<double> holds_s;
    for (const StudyFlight* const flight : done_) {
      const bool is_late = flight->arrival_delay_s > on_time_s;
      totals.transported_passengers += flight->passengers;
      totals.on_time += is_late ? 0 : 1;
      totals.affected += flight->hold_s > 0 || is_late ? 1 : 0;
      distance_m += flight->distance_m;
      if (flight->hold_s > 0) holds_s.push_back(flight->hold_s);
    }
    totals.departure_delay = DelaySpread::Of(Of(&StudyFlight::departure_delay_s));
    totals.arrival_delay = DelaySpread::Of(Of(&StudyFlight::arrival_delay_s));
    totals.hold = DelaySpread::Of(std::move(holds_s));
    totals.hold_total_s = Tenth(Sum(Of(&StudyFlight::hold_s)));
    totals.flight_km = Tenth(static_cast<double>(distance_m) / 1000.0);
    if (!done_.empty())
      totals.mean_flight_time_s =
          Tenth(SumOf(done_, [](const StudyFlight* flight) { return flight->touchdown_s - flight->lift_off_s; }) /
                static_cast<double>(done_.size()));
  }

  void CountReasons() {
    StudyTotals& totals = report_.totals;
    for (const StudyFlight& flight : report_.day.flights) {
      const std::string reason(flight.unserved ? NameOf(*flight.unserved) : "seat_capacity");
      if (const std::int64_t missing = flight.request.passengers - flight.passengers; missing != 0)
        totals.unmet_passenger_reasons[reason] += missing;
      if (flight.unserved) ++totals.unresolved_reasons[reason];
      for (const WaitReason waited : kWaitReasons)
        if (flight.waited_for.Contains(waited)) ++totals.delay_reasons[std::string(NameOf(waited))];
    }
  }

  void CountPorts() {
    const double window_s = MaxOf(1.0, end_s_ - start_s_);
    std::unordered_map<std::string_view, std::pair<Flights, Flights>> by_port;  // out of it and into it
    for (const StudyFlight* const flight : done_) {
      by_port[flight->request.origin].first.push_back(flight);
      by_port[flight->request.destination].second.push_back(flight);
    }
    for (std::size_t i = 0; i < report_.network.vertiports.size(); ++i) {
      const models::StudyVertiport& port = report_.network.vertiports[i];
      const auto& [out, into] = by_port[port.id];
      std::map<std::int64_t, std::int64_t> movements;
      for (const StudyFlight* const flight : out) ++movements[HourOf(flight->lift_off_s)];
      for (const StudyFlight* const flight : into) ++movements[HourOf(flight->touchdown_s)];
      StudyPortUse& use = report_.vertiports.emplace_back();
      use.id = port.id;
      use.name = port.name;
      use.departures = std::ssize(out);
      use.arrivals = std::ssize(into);
      for (const auto& [hour, count] : movements)
        if (hour <= report_.hours.back().hour) use.peak_hour_movements = std::max(use.peak_hour_movements, count);
      use.mean_departure_delay_s = MeanOf(out, &StudyFlight::departure_delay_s);
      use.mean_hold_s = MeanOf(into, &StudyFlight::hold_s);
      use.held_arrivals = std::count_if(into.begin(), into.end(), [](const auto* flight) { return flight->hold_s > 0; });
      const std::vector<double>& busy_s = report_.day.pads_busy_s[i];
      use.fato_utilization = RoundToDigits(MinOf(1.0, Sum(busy_s) / (window_s * static_cast<double>(busy_s.size()))), 4);
      use.surface = report_.day.surfaces[i];
    }
  }

  void CountLinks() {
    struct Passing {
      std::int64_t hour;
      const std::string* from;
    };
    std::unordered_map<std::string_view, std::vector<Passing>> by_link;
    for (const StudyFlight* const flight : done_) {
      for (std::size_t i = 0; i < flight->links.size(); ++i) {
        const double entry_s = flight->times_s[i] + (i + 1 == flight->links.size() ? flight->hold_s : 0.0);
        by_link[flight->links[i]].push_back({HourOf(entry_s), &flight->ends[i]});
      }
    }
    const double window_s = MaxOf(1.0, end_s_ - start_s_);
    const models::SegmentSpeeds speeds = report_.traffic.Speeds();
    for (std::size_t i = 0; i < report_.network.links.size(); ++i) {
      const models::StudyLink& link = report_.network.links[i];
      StudyLinkUse& use = report_.links.emplace_back();
      std::map<std::pair<std::int64_t, bool>, std::int64_t> by_hour;  // and direction
      for (const Passing& passing : by_link[link.id]) {
        const bool is_forward = *passing.from == link.from;
        ++use.flights;
        use.forward += is_forward ? 1 : 0;
        use.peak_hour_one_way = std::max(use.peak_hour_one_way, ++by_hour[{passing.hour, is_forward}]);
      }
      const auto& ends = graph_.Ends();
      const double capacity = 3600.0 * speeds.Of(link.segment) / report_.traffic.link_separation_m;
      const std::vector<double>& busy_s = report_.day.links_busy_s[i];
      use.id = link.id;
      use.from = link.from;
      use.to = link.to;
      use.segment = link.segment;
      use.length_m = RoundToInteger(
          models::StudyDistanceM(ends[graph_.Find(link.from).value()].place, ends[graph_.Find(link.to).value()].place));
      use.capacity_per_hour = Tenth(capacity);
      use.occupied_fraction = RoundToDigits(Sum(busy_s) / (static_cast<double>(busy_s.size()) * window_s), 4);
      use.peak_utilization = RoundToDigits(MinOf(1.0, static_cast<double>(use.peak_hour_one_way) / capacity), 4);
    }
  }

  void CountPairs() {
    struct Sums {
      std::int64_t flights{};
      double delay_s{};
      double hold_s{};
      double time_s{};
      std::int64_t distance_m{};
    };
    foundation::records::OrderedMap<std::string, std::string> names;
    for (const models::StudyVertiport& port : report_.network.vertiports) names[port.id] = port.name;
    std::map<std::pair<std::string_view, std::string_view>, std::size_t> known;
    std::vector<Sums> sums;
    for (const StudyFlight* const flight : done_) {
      const StudyRequest& request = flight->request;
      const auto [at, is_new] = known.try_emplace({request.origin, request.destination}, sums.size());
      if (is_new) {
        sums.push_back({0, 0.0, 0.0, 0.0, flight->distance_m});
        report_.pairs.push_back({request.origin, request.destination, names.At(request.origin), names.At(request.destination),
                                 0, 0.0, 0.0, 0.0, 0.0});
      }
      Sums& sum = sums[at->second];
      ++sum.flights;
      sum.delay_s += flight->arrival_delay_s;
      sum.hold_s += flight->hold_s;
      sum.time_s += flight->touchdown_s - flight->lift_off_s;
    }
    for (std::size_t i = 0; i < sums.size(); ++i) {
      const Sums& sum = sums[i];
      const auto count = static_cast<double>(sum.flights);
      StudyPairUse& pair = report_.pairs[i];
      pair.flights = sum.flights;
      pair.distance_km = Tenth(static_cast<double>(sum.distance_m) / 1000.0);
      pair.mean_flight_time_s = Tenth(sum.time_s / count);
      pair.mean_arrival_delay_s = Tenth(sum.delay_s / count);
      pair.mean_hold_s = Tenth(sum.hold_s / count);
    }
    std::stable_sort(report_.pairs.begin(), report_.pairs.end(),
                     [](const StudyPairUse& a, const StudyPairUse& b) { return a.flights > b.flights; });
  }

  void CountDelays() {
    report_.delay_bins = {{"≤0", 0}, {"0–5분", 0}, {"5–15분", 0}, {"15–30분", 0}, {"30분 이상", 0}};
    for (const StudyFlight* const flight : done_) {
      const double delay_s = flight->arrival_delay_s;
      const std::size_t bin = delay_s <= 0 ? 0 : delay_s <= 300 ? 1 : delay_s <= 900 ? 2 : delay_s <= 1800 ? 3 : 4;
      ++report_.delay_bins[bin].count;
    }
  }

  StudyReport& report_;
  const models::RouteGraph& graph_;
  double start_s_;
  double end_s_;
  Flights done_;
};

}  // namespace

std::string_view NameOf(UnservedReason reason) {
  static constexpr std::array<std::string_view, 6> kNames{"no_aircraft",  "no_route",   "operating_window",
                                                          "no_taxi_path", "hold_limit", "destination_full"};
  return kNames[static_cast<std::size_t>(reason)];
}

StudyReport AnalyzeStudy(models::StudyNetwork network, StudyTraffic traffic) {
  StudyReport report;
  report.network = std::move(network);
  report.traffic = std::move(traffic);
  const models::RouteGraph graph(report.network);
  report.checks = models::CheckNetwork(report.network, graph);
  for (const models::DesignFinding& check : report.checks)
    if (check.is_error) throw foundation::text::Refusal("network: " + check.message);
  report.day = PlanStudyDay(report.network, graph, report.traffic);
  Reporter(report, graph).Fill();
  return report;
}

DelaySpread DelaySpread::Of(std::vector<double> values) {
  DelaySpread spread;
  if (values.empty()) return spread;
  std::sort(values.begin(), values.end());
  const std::size_t count = values.size();
  const auto at = [&](double share) {
    const auto place = static_cast<std::size_t>(CeilToInteger(share * static_cast<double>(count))) - 1;
    return Tenth(values[std::min(count - 1, place)]);
  };
  spread.count = std::ssize(values);
  spread.mean_s = Tenth(Sum(values) / static_cast<double>(count));
  spread.p50_s = at(0.5);
  spread.p95_s = at(0.95);
  spread.max_s = Tenth(values.back());
  return spread;
}

// ---------------------------------------------------------------------------------------------------------- as records

Json DelaySpread::ToRecord() const {
  return Json::Object({{"count", count}, {"mean_s", mean_s}, {"p50_s", p50_s}, {"p95_s", p95_s}, {"max_s", max_s}});
}

Json StudyTotals::ToRecord() const {
  return Json::Object({{"planned", planned},
                       {"completed", completed},
                       {"unresolved", planned - completed},
                       {"completion_pct", Percent(completed, planned)},
                       {"on_time_count", on_time},
                       {"on_time_pct", Percent(on_time, completed)},
                       {"congestion_pct", Percent(affected, completed)},
                       {"planned_passengers", planned_passengers},
                       {"transported_passengers", transported_passengers},
                       {"unmet_passengers", planned_passengers - transported_passengers},
                       {"departure_delay", departure_delay.ToRecord()},
                       {"arrival_delay", arrival_delay.ToRecord()},
                       {"hold", hold.ToRecord()},
                       {"held_flights", hold.count},
                       {"hold_total_s", completed == 0 ? Json(0) : Json(hold_total_s)},  // a sum of nothing is a whole number
                       {"peak_airborne", peak_airborne},
                       {"flight_km", flight_km},
                       {"mean_flight_time_s", mean_flight_time_s},
                       {"fleet_size", fleet_size},
                       {"unmet_passenger_reasons", CountsOf(unmet_passenger_reasons)},
                       {"unresolved_reasons", CountsOf(unresolved_reasons)},
                       {"delay_reasons", CountsOf(delay_reasons)}});
}

Json StudyFlight::ToRecord() const {
  Json::List heights, reasons;
  for (const auto& altitude_m : altitudes_m) heights.push_back(altitude_m ? Json(*altitude_m) : Json(0));
  for (const WaitReason reason : kWaitReasons)
    if (waited_for.Contains(reason)) reasons.emplace_back(NameOf(reason));
  Json::Record record;
  record.Append("id", request.id);
  record.Append("origin", request.origin);
  record.Append("destination", request.destination);
  record.Append("lift_off_s", lift_off_s);
  record.Append("touchdown_s", touchdown_s);
  record.Append("hold_s", hold_s);
  record.Append("nodes", ListOf(ends));
  record.Append("times", ListOf(times_s));
  record.Append("aircraft_id", aircraft_id);
  record.Append("type_id", type_id);
  record.Append("passengers", passengers);
  record.Append("altitude_layer", layer);
  record.Append("altitudes_m", std::move(heights));
  record.Append("origin_stand", origin_stand);
  record.Append("destination_stand", destination_stand);
  record.Append("requested_s", request.requested_s);
  record.Append("requested_passengers", request.passengers);
  record.Append("delay_reasons", std::move(reasons));
  record.Append("links", ListOf(links));
  record.Append("taxi_out_s", taxi_out_s);
  record.Append("taxi_in_s", touchdown_s);
  record.Append("at_stand_s", at_stand_s);
  record.Append("taxi_out_points_m", PointsOf(taxi_out_points));
  record.Append("taxi_in_points_m", PointsOf(taxi_in_points));
  record.Append("stand_release_s", stand_release_s);
  return record;
}

Json StudyReport::ToRecord() const {
  Json::List check_records, hour_records, port_records, link_records, pair_records, bin_records, replayed, unresolved;
  for (const models::DesignFinding& check : checks) check_records.push_back(check.ToRecord());
  for (const StudyHour& hour : hours)
    hour_records.push_back(Json::Object({{"hour", hour.hour},
                                         {"requested", hour.requested},
                                         {"departures", hour.departures},
                                         {"arrivals", hour.arrivals},
                                         {"hold_aircraft_minutes", hour.hold_aircraft_minutes},
                                         {"peak_airborne", hour.peak_airborne}}));
  for (const StudyPortUse& port : vertiports)
    port_records.push_back(Json::Object({{"id", port.id},
                                         {"name", port.name},
                                         {"departures", port.departures},
                                         {"arrivals", port.arrivals},
                                         {"movements", port.departures + port.arrivals},
                                         {"peak_hour_movements", port.peak_hour_movements},
                                         {"mean_departure_delay_s", port.mean_departure_delay_s},
                                         {"mean_hold_s", port.mean_hold_s},
                                         {"held_arrivals", port.held_arrivals},
                                         {"fato_utilization", port.fato_utilization},
                                         {"surface_model", NameOf(port.surface)}}));
  for (const StudyLinkUse& link : links)
    link_records.push_back(Json::Object({{"id", link.id},
                                         {"from", link.from},
                                         {"to", link.to},
                                         {"segment", models::NameOf(link.segment)},
                                         {"length_m", link.length_m},
                                         {"flights", link.flights},
                                         {"forward", link.forward},
                                         {"backward", link.flights - link.forward},
                                         {"peak_hour_one_way", link.peak_hour_one_way},
                                         {"capacity_per_hour", link.capacity_per_hour},
                                         {"occupied_fraction", link.occupied_fraction},
                                         {"peak_utilization", link.peak_utilization}}));
  for (const StudyPairUse& pair : pairs)
    pair_records.push_back(Json::Object({{"origin", pair.origin},
                                         {"destination", pair.destination},
                                         {"origin_name", pair.origin_name},
                                         {"destination_name", pair.destination_name},
                                         {"flights", pair.flights},
                                         {"distance_km", pair.distance_km},
                                         {"mean_flight_time_s", pair.mean_flight_time_s},
                                         {"mean_arrival_delay_s", pair.mean_arrival_delay_s},
                                         {"mean_hold_s", pair.mean_hold_s}}));
  for (const DelayBin& bin : delay_bins)
    bin_records.push_back(Json::Object({{"label", bin.label}, {"count", bin.count}}));
  for (const StudyFlight& flight : day.flights) {
    if (flight.IsFlown()) {
      if (replayed.size() < kReplayFlights) replayed.push_back(flight.ToRecord());
    } else {
      unresolved.push_back(Json::Object({{"id", flight.request.id},
                                         {"origin", flight.request.origin},
                                         {"destination", flight.request.destination},
                                         {"requested_s", flight.request.requested_s},
                                         {"passengers", flight.request.passengers},
                                         {"reason", NameOf(*flight.unserved)}}));
    }
  }
  Json::Record replay;
  replay.Append("start_s", traffic.OpeningS());
  replay.Append("end_s", last_s);
  replay.Append("truncated", totals.completed > static_cast<std::int64_t>(kReplayFlights));
  replay.Append("flights", std::move(replayed));
  Json::Record record;
  record.Append("schema_version", kStudyTrafficSchemaVersion);
  record.Append("network", network.ToRecord());
  record.Append("traffic", traffic.ToRecord());
  record.Append("checks", std::move(check_records));
  record.Append("totals", totals.ToRecord());
  record.Append("hourly", std::move(hour_records));
  record.Append("vertiports", std::move(port_records));
  record.Append("links", std::move(link_records));
  record.Append("pairs", std::move(pair_records));
  record.Append("delay_bins", std::move(bin_records));
  record.Append("connected_pairs", day.connected_pairs);
  record.Append("replay", std::move(replay));
  record.Append("fleet", day.fleet->ToRecord());
  record.Append("unresolved_requests", std::move(unresolved));
  return record;
}

}  // namespace aerodt::engine::simulation
