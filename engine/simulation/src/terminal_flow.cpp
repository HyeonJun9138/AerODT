#include "aerodt/engine/simulation/terminal_flow.hpp"

#include <algorithm>
#include <cmath>
#include <memory>
#include <span>
#include <string_view>
#include <tuple>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "terminal_flow_run.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::FloorDivide;
using foundation::numeric::MaxOf;
using foundation::numeric::Mean;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;
using foundation::numeric::SumOf;
using foundation::records::Json;
using foundation::records::Number;
using models::TerminalArea;
using terminal_flow::Passenger;
using terminal_flow::PlannedFlight;
using terminal_flow::Station;
using terminal_flow::TerminalRun;

namespace {

using Runs = std::vector<std::unique_ptr<TerminalRun>>;
using Values = std::vector<double>;

[[nodiscard]] constexpr std::size_t PlaceOf(TerminalArea area) { return static_cast<std::size_t>(area); }

[[nodiscard]] double Largest(const Values& values) { return *std::max_element(values.begin(), values.end()); }
[[nodiscard]] double MeanOr(const Values& values, double otherwise) { return values.empty() ? otherwise : Mean(values); }

// A mean of counts is a count when it comes out even.
[[nodiscard]] Number Counted(double mean, int digits) {
  if (mean == std::floor(mean)) return static_cast<std::int64_t>(mean);
  return RoundToDigits(mean, digits);
}

// One value for each run.
template <typename Value>
[[nodiscard]] Values Each(const Runs& runs, Value&& value) {
  Values values;
  values.reserve(runs.size());
  for (const auto& run : runs) values.push_back(static_cast<double>(value(*run)));
  return values;
}

[[nodiscard]] MeanOfRuns Spreading(const Values& values, bool counts) {
  const double mean = Mean(values);
  MeanOfRuns result{counts ? Counted(mean, 3) : Number(RoundToDigits(mean, 3)), 0.0};
  if (values.size() < 2) return result;
  const auto count = static_cast<double>(values.size());
  const double deviation = std::sqrt(SumOf(values, [&](double value) { return Power(value - mean, 2.0); }) / (count - 1));
  result.ci95 = RoundToDigits(1.96 * deviation / std::sqrt(count), 3);
  return result;
}
[[nodiscard]] MeanOfRuns SpreadOfCounts(const Values& values) { return Spreading(values, true); }
[[nodiscard]] MeanOfRuns SpreadOfAmounts(const Values& values) { return Spreading(values, false); }

// The floor each area is taken to have: what stands in it with room round each.
[[nodiscard]] std::array<double, models::kTerminalAreas> AreasOf(const models::TerminalDesign& terminal) {
  using Kind = models::FacilityKind;
  const bool has_counters = std::any_of(terminal.facilities.begin(), terminal.facilities.end(),
                                        [](const models::Facility& item) { return item.kind == Kind::kCafeCounter; });
  std::array<double, models::kTerminalAreas> areas{};
  for (const models::Facility& item : terminal.facilities) {
    const models::FacilitySpec& spec = item.Spec();
    std::optional<TerminalArea> area = spec.area;
    if (spec.role == models::FacilityRole::kSeats)
      area = item.kind == Kind::kTableSet && has_counters ? TerminalArea::kFood : TerminalArea::kLounge;
    if (item.kind == Kind::kEntrance) area = TerminalArea::kCheckIn;
    if (item.kind == Kind::kExit) area = TerminalArea::kArrivals;
    if (!area) continue;
    const auto [w, d] = spec.size_m;
    areas[PlaceOf(*area)] += (w + 2 * models::kRoomAroundM) * (d + 2 * models::kRoomAroundM);
  }
  return areas;
}

// ----------------------------------------------------------------------------------------- one run over time

// The most people present and waiting in each bin, and the mean wait of those served in it.
struct AreaCourse {
  Values occupants;
  Values queue;
  Values wait_s;
};
using Courses = std::array<AreaCourse, models::kTerminalAreas>;

[[nodiscard]] Courses CoursesOf(const TerminalRun& run, double begin_s, double bin_s, std::size_t bins) {
  Courses courses;
  for (AreaCourse& course : courses) course = {Values(bins), Values(bins), Values(bins)};
  std::vector<TerminalRun::AreaEvent> events = run.events;
  std::sort(events.begin(), events.end(), [](const auto& a, const auto& b) {
    return std::tuple(a.time_s, NameOf(a.area).id, a.present, a.waiting) <
           std::tuple(b.time_s, NameOf(b.area).id, b.present, b.waiting);
  });
  std::array<int, models::kTerminalAreas> present{};
  std::array<int, models::kTerminalAreas> waiting{};
  auto event = events.begin();
  for (std::size_t bin = 0; bin < bins; ++bin) {
    const double end_s = begin_s + static_cast<double>(bin + 1) * bin_s;
    auto most_waiting = waiting;
    auto most_present = present;
    for (std::size_t area = 0; area < present.size(); ++area) most_present[area] += waiting[area];
    for (; event != events.end() && event->time_s < end_s; ++event) {
      const std::size_t area = PlaceOf(event->area);
      present[area] += event->present;
      waiting[area] += event->waiting;
      most_present[area] = std::max(most_present[area], present[area] + waiting[area]);
      most_waiting[area] = std::max(most_waiting[area], waiting[area]);
    }
    for (std::size_t area = 0; area < present.size(); ++area) {
      courses[area].occupants[bin] = most_present[area];
      courses[area].queue[bin] = most_waiting[area];
    }
  }
  for (std::size_t area = 0; area < courses.size(); ++area) {
    std::vector<int> counts(bins);
    for (const auto& [time_s, wait_s] : run.waits[area]) {
      const double bin = FloorDivide(time_s - begin_s, bin_s);
      if (!(0 <= bin && bin < static_cast<double>(bins))) continue;
      courses[area].wait_s[static_cast<std::size_t>(bin)] += wait_s;
      ++counts[static_cast<std::size_t>(bin)];
    }
    for (std::size_t bin = 0; bin < bins; ++bin)
      if (counts[bin] > 0) courses[area].wait_s[bin] /= counts[bin];
  }
  return courses;
}

// ------------------------------------------------------------------------------------------------ the report

[[nodiscard]] TerminalFlowReport::Area AreaReport(TerminalArea area, double area_m2, const Runs& runs,
                                                  const std::vector<Courses>& courses, std::size_t bins,
                                                  const models::CongestionMeasure& measure) {
  const auto averaged = [&](Values AreaCourse::* course) {
    Values means(bins);
    Values of_runs(courses.size());
    for (std::size_t bin = 0; bin < bins; ++bin) {
      for (std::size_t run = 0; run < courses.size(); ++run) of_runs[run] = (courses[run][PlaceOf(area)].*course)[bin];
      means[bin] = Mean(of_runs);
    }
    return means;
  };
  const Values occupants = averaged(&AreaCourse::occupants);
  const Values queue = averaged(&AreaCourse::queue);
  const Values wait_s = averaged(&AreaCourse::wait_s);
  Values occupancy(bins);
  for (std::size_t bin = 0; bin < bins; ++bin)
    occupancy[bin] = area_m2 > 0 ? occupants[bin] * measure.space_per_person_m2 / area_m2 : 0.0;
  const auto scale = [](const Values& values) {
    const double largest = Largest(values);
    return largest != 0 ? largest : 1.0;
  };
  const double most_occupants = scale(occupants);
  const double longest_wait_s = scale(wait_s);
  const double fullest = scale(occupancy);
  const auto [users, waiting, space] = measure.weights;

  TerminalFlowReport::Area report;
  report.area = area;
  report.area_m2 = RoundToDigits(area_m2, 1);
  TerminalFlowReport::AreaSeries& series = report.series;
  int very_congested = 0;
  for (std::size_t bin = 0; bin < bins; ++bin) {
    series.occupants.push_back(Counted(occupants[bin], 2));
    series.queue.push_back(Counted(queue[bin], 2));
    series.wait_s.push_back(RoundToDigits(wait_s[bin], 1));
    series.occupancy.push_back(RoundToDigits(occupancy[bin], 3));
    series.congestion.push_back(RoundToDigits(
        users * occupants[bin] / most_occupants + waiting * wait_s[bin] / longest_wait_s + space * occupancy[bin] / fullest,
        3));
    if (series.congestion.back() >= measure.very_congested) ++very_congested;
  }
  Values all_waits;
  for (const auto& run : runs)
    for (const TerminalRun::AreaWait& wait : run->waits[PlaceOf(area)]) all_waits.push_back(wait.wait_s);
  const Values shown(series.occupants.begin(), series.occupants.end());
  const double mean_occupants = Mean(shown);
  const bool all_whole =
      std::all_of(series.occupants.begin(), series.occupants.end(), [](const Number& count) { return count.IsWhole(); });
  report.mean_occupants = all_whole ? Counted(mean_occupants, 2) : Number(RoundToDigits(mean_occupants, 2));
  report.max_occupants = Counted(Largest(shown), 2);
  report.mean_wait_s = RoundToDigits(MeanOr(all_waits, 0.0), 1);
  report.max_wait_s = all_waits.empty() ? 0.0 : RoundToDigits(Largest(all_waits), 1);
  report.mean_occupancy = RoundToDigits(Mean(series.occupancy), 3);
  report.max_occupancy = RoundToDigits(Largest(series.occupancy), 3);
  report.very_congested_share = RoundToDigits(very_congested / static_cast<double>(bins), 3);
  if (Largest(shown) > 0) report.m2_per_person_at_peak = RoundToDigits(area_m2 / Largest(shown), 1);
  return report;
}

[[nodiscard]] TerminalFlowReport::Facility FacilityReport(std::size_t index, const Runs& runs, double hours) {
  const auto station_of = [index](const TerminalRun& run) -> const Station& { return *run.stations[index]; };
  const Station& first = station_of(*runs.front());
  Values waits;
  std::size_t max_queue = 0;
  for (const auto& run : runs) {
    const Station& station = station_of(*run);
    waits.insert(waits.end(), station.waits_s.begin(), station.waits_s.end());
    max_queue = std::max(max_queue, station.max_queue);
  }
  std::sort(waits.begin(), waits.end());
  TerminalFlowReport::Facility report;
  report.id = first.item->id;
  report.kind = first.item->kind;
  report.servers = first.servers;
  report.served = Counted(Mean(Each(runs, [&](const TerminalRun& run) { return station_of(run).served; })), 1);
  report.mean_wait_s = RoundToDigits(MeanOr(waits, 0.0), 1);
  if (!waits.empty()) {
    report.p95_wait_s = RoundToDigits(waits[static_cast<std::size_t>(0.95 * static_cast<double>(waits.size() - 1))], 1);
    report.max_wait_s = RoundToDigits(waits.back(), 1);
  }
  report.max_queue = max_queue;
  const double busy_s = Mean(Each(runs, [&](const TerminalRun& run) { return station_of(run).busy_s; }));
  report.utilization = RoundToDigits(busy_s / (first.servers * hours * 3600.0), 3);
  return report;
}

[[nodiscard]] TerminalFlowReport::Economics EconomicsReport(const models::TerminalEconomics& rates, const Runs& runs,
                                                            double hours) {
  int staffed = 0;
  int kiosks = 0;
  for (const auto& station : runs.front()->stations) {
    if (station->item->Spec().staffed.value_or(false)) staffed += station->servers;
    if (station->item->kind == models::FacilityKind::kKiosk) kiosks += station->servers;
  }
  TerminalFlowReport::Economics report;
  report.fnb = SpreadOfAmounts(Each(runs, [&](const TerminalRun& run) { return run.fnb_visits * rates.fnb_spend; }));
  report.shop = SpreadOfAmounts(Each(runs, [&](const TerminalRun& run) { return run.shop_buyers * rates.shop_spend; }));
  report.staff = RoundToInteger(staffed * hours * rates.staff_per_hour);
  report.kiosks = RoundToInteger(kiosks * hours * rates.kiosk_per_hour);
  report.net = RoundToInteger(report.fnb.mean + report.shop.mean - static_cast<double>(report.staff) -
                              static_cast<double>(report.kiosks));
  return report;
}

[[nodiscard]] double SatisfactionOf(const Passenger& person, double satisfied_wait_min) {
  double score = 100.0;
  for (const double wait_s : person.waits_s) score -= MaxOf(0.0, wait_s / 60.0 - satisfied_wait_min) * 4.0;
  if (person.unseated) score -= 5.0;
  if (person.missed) score -= 60.0;
  return MaxOf(0.0, MinOf(100.0, score));
}

[[nodiscard]] TerminalFlowReport::Summary SummaryReport(const models::TerminalEconomics& rates, const Runs& runs,
                                                        const std::vector<TerminalFlowReport::Area>& areas) {
  const auto count = [](bool departs) {
    return [departs](const TerminalRun& run) {
      return std::count_if(run.passengers.begin(), run.passengers.end(),
                           [&](const Passenger& person) { return person.departs == departs; });
    };
  };
  TerminalFlowReport::Summary summary;
  summary.passengers = SpreadOfCounts(Each(runs, [](const TerminalRun& run) { return run.passengers.size(); }));
  summary.departing = SpreadOfCounts(Each(runs, count(true)));
  summary.arriving = SpreadOfCounts(Each(runs, count(false)));
  summary.satisfaction = SpreadOfAmounts(Each(runs, [&](const TerminalRun& run) {
    Values scores;
    for (const Passenger& person : run.passengers) scores.push_back(SatisfactionOf(person, rates.satisfied_wait_min));
    return MeanOr(scores, 100.0);
  }));
  summary.missed = SpreadOfCounts(Each(runs, [](const TerminalRun& run) { return run.missed; }));
  summary.late_flights = SpreadOfCounts(Each(runs, [](const TerminalRun& run) {
    return std::count_if(run.flight_late_s.begin(), run.flight_late_s.end(),
                         [](const auto& late_s) { return late_s && *late_s > 0; });
  }));
  summary.mean_wait_s = SpreadOfAmounts(Each(runs, [](const TerminalRun& run) {
    Values waits;
    for (const Passenger& person : run.passengers) waits.insert(waits.end(), person.waits_s.begin(), person.waits_s.end());
    return MeanOr(waits, 0.0);
  }));
  summary.runs = runs.size();
  const auto worst = std::max_element(areas.begin(), areas.end(), [](const auto& a, const auto& b) {
    return std::pair(a.very_congested_share, a.mean_wait_s) < std::pair(b.very_congested_share, b.mean_wait_s);
  });
  summary.bottleneck = worst->area;
  return summary;
}

[[nodiscard]] Number RoundedAs(const Number& value, int digits) {
  return value.IsWhole() ? value : Number(RoundToDigits(value, digits));
}

[[nodiscard]] std::vector<PlannedFlight> PlannedOf(std::span<const TerminalFlight> flights,
                                                   const TerminalOperations& operations,
                                                   const models::PassengerHabits& habits) {
  std::vector<PlannedFlight> planned;
  for (std::size_t i = 0; i < flights.size(); ++i) {
    const TerminalFlight& flight = flights[i];
    if (!flight.ready_s || !flight.at_stand_s) continue;
    // Boarding ends with the turnaround; a hold for departure after it is not boarding time.
    const double board_s = *flight.ready_s - operations.departure_hold_s - operations.board_s;
    planned.push_back({flight.aircraft + "@" + std::to_string(i), flight.aircraft, flight.stand, *flight.ready_s, board_s,
                       board_s - habits.boarding_call_min * 60.0, flight.lands, *flight.at_stand_s});
  }
  return planned;
}

}  // namespace

TerminalFlight TerminalFlight::FromRecord(const Json& record) {
  TerminalFlight flight;
  flight.aircraft = record.At("aircraft").AsText();
  flight.stand = record.TextIf("stand").value_or("");
  if (const Json* const ready = record.Find("ready_s"); ready && !ready->IsNull()) flight.ready_s = ready->AsNumber();
  flight.at_stand_s = record.RealIf("at_stand_s");
  flight.lands = !record.Flag("initial") && record.RealIf("landing_s").has_value();
  return flight;
}

TerminalOperations TerminalOperations::FromRecord(const Json& record) {
  TerminalOperations operations;
  const auto step = [&](std::string_view id, double& seconds) {
    for (const Json& item : record.At("turnaround").AsList()) {
      if (item.At("id").AsText() != id) continue;
      seconds = item.At("seconds").AsReal();
      return;
    }
  };
  step("board", operations.board_s);
  step("deboard", operations.deboard_s);
  operations.departure_hold_s = record.RealOr("departure_hold_s", 0.0);
  operations.seats = static_cast<int>(record.At("seats").AsInteger());
  operations.load_factor = record.At("load_factor").AsReal();
  return operations;
}

TerminalFlowReport SimulateTerminal(const models::TerminalDesign& terminal, std::span<const TerminalFlight> flights,
                                    const TerminalOperations& operations, const TerminalRunPlan& plan) {
  TerminalFloor floor(terminal);
  std::array<Number, 2> window{0.0, 0.0};
  if (plan.window_s) {
    window = *plan.window_s;
  } else {
    for (const TerminalFlight& flight : flights)
      if (flight.ready_s && *flight.ready_s > window[1]) window[1] = *flight.ready_s;
    if (3600.0 > window[1]) window[1] = 3600.0;
  }
  const std::vector<PlannedFlight> planned = PlannedOf(flights, operations, terminal.passengers);
  // One after the other: the distance fields are kept from run to run, and of two targets a centimetre apart the first one
  // asked for decides the field of both.
  Runs runs;
  const int count = std::clamp(plan.runs, 1, kMaxTerminalRuns);
  for (int r = 0; r < count; ++r) {
    runs.push_back(std::make_unique<TerminalRun>(terminal, planned, operations, plan.seed * 1000 + r, floor, r == 0));
    runs.back()->Run();
  }

  TerminalFlowReport report;
  report.window_s = {RoundedAs(window[0], 1), RoundedAs(window[1], 1)};
  report.bin_s = terminal.congestion.bin_s;
  const double begin_s = window[0];
  const double length_s = window[1] - window[0];
  const auto bins = static_cast<std::size_t>(std::max(1, static_cast<int>(std::ceil(length_s) / report.bin_s)));
  const double hours = MaxOf(1e-9, length_s / 3600.0);
  std::vector<Courses> courses;
  for (const auto& run : runs) courses.push_back(CoursesOf(*run, begin_s, report.bin_s, bins));
  const auto areas_m2 = AreasOf(terminal);
  for (std::size_t area = 0; area < areas_m2.size(); ++area)
    report.areas.push_back(
        AreaReport(static_cast<TerminalArea>(area), areas_m2[area], runs, courses, bins, terminal.congestion));
  for (std::size_t i = 0; i < runs.front()->stations.size(); ++i) report.facilities.push_back(FacilityReport(i, runs, hours));
  for (std::size_t i = 0; i < planned.size(); ++i) {
    Values lates;
    for (const auto& run : runs)
      if (run->flight_late_s[i]) lates.push_back(*run->flight_late_s[i]);
    report.flights.push_back({planned[i].key, planned[i].aircraft, planned[i].stand, RoundedAs(planned[i].ready_s, 1),
                              RoundToDigits(MaxOf(0.0, MeanOr(lates, 0.0)), 1)});
  }
  report.economics = EconomicsReport(terminal.economics, runs, hours);
  report.summary = SummaryReport(terminal.economics, runs, report.areas);
  for (Passenger& person : runs.front()->passengers)
    if (!person.track.empty())
      report.replay.push_back({person.id, person.departs, planned[person.flight].key, person.look, std::move(person.track)});
  return report;
}

}  // namespace aerodt::engine::simulation
