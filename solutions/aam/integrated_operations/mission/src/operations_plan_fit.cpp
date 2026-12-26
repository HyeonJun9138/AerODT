#include "aerodt/solutions/aam/mission/operations_plan_fit.hpp"

#include <algorithm>
#include <limits>
#include <unordered_map>
#include <utility>

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;
using foundation::records::Number;
using Time = std::optional<Number>;

// Times before the day began are none.
[[nodiscard]] Time NotBeforeZero(const Time& time) { return time && time->Real() >= 0.0 ? time : std::nullopt; }

[[nodiscard]] Time Duration(const Time& start_s, const Time& end_s) {
  if (!start_s || !end_s || end_s->Real() < start_s->Real()) return std::nullopt;
  return Subtracted(*end_s, *start_s);
}

// The first time of every milestone.
struct Milestones {
  Time off_block_s;
  Time takeoff_s;
  Time touchdown_s;
  Time in_block_s;

  void Take(const RecordedEvent& event) {
    Time* const place = event.kind == EventKind::kOffBlock    ? &off_block_s
                        : event.kind == EventKind::kTakeoff   ? &takeoff_s
                        : event.kind == EventKind::kTouchdown ? &touchdown_s
                        : event.kind == EventKind::kInBlock   ? &in_block_s
                                                              : nullptr;
    if (place && !*place) *place = event.time_s;
  }
  [[nodiscard]] bool OutOfOrder() const {
    double last_s = 0.0;
    for (const Time& time : {off_block_s, takeoff_s, touchdown_s, in_block_s}) {
      if (!time) continue;
      if (time->Real() < last_s) return true;
      last_s = time->Real();
    }
    return false;
  }
};

[[nodiscard]] bool IsManual(const RecordedEvent& event) {
  const auto text = [](const Json* value) {
    return value && value->IsText() ? std::string_view(value->AsText()) : std::string_view();
  };
  return Truthy(event.raw.manual) || text(event.raw.source).starts_with("manual") ||
         (event.kind == EventKind::kOther && text(event.raw.kind).find("manual") != std::string_view::npos);
}

[[nodiscard]] bool IsReassigned(const RecordedEvent& event, const PlannedSortie& plan) {
  const Json* const planned = event.kind == EventKind::kTakeoff     ? plan.raw.departure_fato
                              : event.kind == EventKind::kTouchdown ? plan.raw.arrival_fato
                                                                    : nullptr;
  return Truthy(event.raw.fato) && Truthy(planned) && !Same(event.raw.fato, planned);
}

[[nodiscard]] StretchFit FitOf(const Time& planned_start_s, const Time& planned_end_s, const Time& start_s, const Time& end_s,
                               const Number& now_s, bool ordered, bool goes_on) {
  StretchFit fit;
  fit.planned_s = Duration(planned_start_s, planned_end_s);
  if (ordered) fit.actual_s = Duration(start_s, end_s);
  if (fit.actual_s && fit.planned_s) fit.delta_s = Subtracted(*fit.actual_s, *fit.planned_s);
  const bool ongoing = start_s && !end_s && ordered && goes_on;
  if (ongoing) fit.elapsed_lower_bound_s = Subtracted(now_s, *start_s);
  const bool scheduled = !start_s && !end_s && planned_start_s && planned_start_s->Real() > now_s.Real() && ordered;
  fit.status = fit.actual_s ? StretchFit::Status::kCompleted
               : ongoing    ? StretchFit::Status::kOngoing
               : scheduled  ? StretchFit::Status::kScheduled
                            : StretchFit::Status::kUnavailable;
  return fit;
}

struct RouteName {
  std::string_view origin;
  std::string_view destination;
  const Json* seats{};

  friend bool operator==(const RouteName& a, const RouteName& b) {
    return a.origin == b.origin && a.destination == b.destination && MemberEqual{}(a.seats, b.seats);
  }
};
struct RouteNameHash {
  std::size_t operator()(const RouteName& name) const {
    const std::hash<std::string_view> hash;
    return (hash(name.origin) * 31 + hash(name.destination)) * 31 + MemberHash{}(name.seats);
  }
};

[[nodiscard]] PlanFitSummary::Stretch StretchOf(const std::vector<const SortieFit*>& members, std::size_t stretch) {
  constexpr FitExclusions kNotComparable(FitExclusion::kFailedOrCancelled, FitExclusion::kRecordQuality,
                                         FitExclusion::kMilestoneOrder);
  PlanFitSummary::Stretch summary;
  std::vector<Number> actual;
  std::vector<Number> delta;
  std::vector<Number> planned;
  for (const SortieFit* member : members) {
    const StretchFit& fit = member->stretches[stretch];
    summary.ongoing_sorties += fit.status == StretchFit::Status::kOngoing;
    summary.scheduled_sorties += fit.status == StretchFit::Status::kScheduled;
    summary.missing_sorties += fit.status == StretchFit::Status::kUnavailable;
    if (fit.status != StretchFit::Status::kCompleted || member->exclusions.AnyOf(kNotComparable)) continue;
    actual.push_back(*fit.actual_s);
    if (fit.delta_s) delta.push_back(*fit.delta_s);
    if (fit.planned_s) planned.push_back(*fit.planned_s);
  }
  summary.actual = StatisticsOf(actual);
  summary.delta = StatisticsOf(delta);
  summary.planned = StatisticsOf(planned);
  return summary;
}

}  // namespace

std::vector<SortieFit> AnalyzePlanFit(const OperationsFacts& facts, std::span<const SortieWaits> waits) {
  const auto flights = facts.Day().Flights();
  const bool native = Is(facts.Day().Records().meta.Find("engine"), "native");
  std::vector<SortieFit> rows(flights.size());
  std::vector<Time> in_block_s(flights.size());
  std::unordered_map<std::string_view, std::vector<std::uint32_t>> flown_by;
  for (std::uint32_t flight = 0; flight < rows.size(); ++flight) {
    const PlannedSortie& plan = *flights[flight];
    SortieFit& row = rows[flight];
    row.plan = &plan;
    Milestones times;
    bool ended = false;
    bool manual = Truthy(plan.raw.manual);
    bool reassigned = false;
    for (const RecordedEvent* event : facts.EventsOf(flight)) {
      times.Take(*event);
      const bool ends = event->kind == EventKind::kPilotFailed || event->kind == EventKind::kCancelled;
      ended = ended || ends;
      manual = manual || IsManual(*event);
      reassigned = reassigned || IsReassigned(*event, plan);
      if (ends || event->kind == EventKind::kOffBlock || event->kind == EventKind::kTouchdown ||
          event->kind == EventKind::kInBlock)
        row.evidence.push_back(event);
    }
    row.milestone_order_invalid = times.OutOfOrder();
    const auto exclude = [&](bool holds, FitExclusion exclusion) {
      if (holds) row.exclusions.Add(exclusion);
    };
    exclude(ended, FitExclusion::kFailedOrCancelled);
    exclude(manual, FitExclusion::kManual);
    exclude(facts.Quality().affected[flight], FitExclusion::kRecordQuality);
    exclude(waits[flight].total_s.Real() > 0.0, FitExclusion::kRecordedWait);
    exclude(!native, FitExclusion::kNotNative);
    exclude(row.milestone_order_invalid, FitExclusion::kMilestoneOrder);
    exclude(reassigned, FitExclusion::kFatoReassigned);

    const Time off_block_s = NotBeforeZero(plan.off_block_s);
    const Time touchdown_s = NotBeforeZero(plan.touchdown_s);
    const Time planned_in_block_s = NotBeforeZero(plan.in_block_s);
    const auto fit = [&](const Time& planned_start_s, const Time& planned_end_s, const Time& start_s, const Time& end_s) {
      return FitOf(planned_start_s, planned_end_s, start_s, end_s, facts.Now(), !row.milestone_order_invalid, !ended);
    };
    row.stretches = {fit(off_block_s, touchdown_s, times.off_block_s, times.touchdown_s),
                     fit(touchdown_s, planned_in_block_s, times.touchdown_s, times.in_block_s),
                     fit(off_block_s, planned_in_block_s, times.off_block_s, times.in_block_s)};
    if (times.off_block_s && off_block_s) row.departure_delay_s = Subtracted(*times.off_block_s, *off_block_s);
    in_block_s[flight] = times.in_block_s;
    flown_by[plan.aircraft_id].push_back(flight);
  }

  const auto leaves_at = [&](std::uint32_t flight) {
    const Time time = NotBeforeZero(flights[flight]->off_block_s);
    return time ? time->Real() : std::numeric_limits<double>::infinity();
  };
  for (auto& [aircraft_id, chain] : flown_by) {
    std::stable_sort(chain.begin(), chain.end(), [&](std::uint32_t a, std::uint32_t b) {
      const double first = leaves_at(a);
      const double second = leaves_at(b);
      return first < second || (first == second && flights[a]->flight_id < flights[b]->flight_id);
    });
    for (std::size_t at = 1; at < chain.size(); ++at) {
      const PlannedSortie& previous = *flights[chain[at - 1]];
      const PlannedSortie& next = *flights[chain[at]];
      const Time off_s = NotBeforeZero(next.off_block_s);
      const Time ready_s = NotBeforeZero(previous.turnaround_s);
      const Time& arrived_s = in_block_s[chain[at - 1]];
      FlightConnection connection{&previous, &next, std::nullopt, std::nullopt, arrived_s};
      if (off_s && ready_s) connection.planned_margin_s = Subtracted(*off_s, *ready_s);
      if (off_s && arrived_s) connection.arrival_overlap_lower_bound_s = AtLeastZero(Subtracted(*arrived_s, *off_s));
      rows[chain[at]].connection = connection;
    }
  }
  return rows;
}

PlanFitSummary SummarizePlanFit(std::span<const SortieFit* const> sorties) {
  constexpr FitExclusions kLimited(FitExclusion::kRecordQuality, FitExclusion::kMilestoneOrder);
  PlanFitSummary summary;
  summary.selected_sorties = sorties.size();
  std::unordered_map<RouteName, std::size_t, RouteNameHash> found;
  for (const SortieFit* sortie : sorties) {
    const PlannedSortie& plan = *sortie->plan;
    const auto [place, is_new] =
        found.try_emplace(RouteName{plan.origin, plan.destination, plan.raw.seats}, summary.groups.size());
    if (is_new) {
      PlanFitSummary::Group& group = summary.groups.emplace_back();
      group.origin = plan.origin;
      group.destination = plan.destination;
      group.seats = plan.raw.seats;
    }
    PlanFitSummary::Group& group = summary.groups[place->second];
    group.members.push_back(sortie);
    group.excluded_sorties += !sortie->exclusions.Empty();
    summary.excluded_sorties += !sortie->exclusions.Empty();
    summary.quality_limited_sorties += sortie->exclusions.AnyOf(kLimited);
    if (sortie->connection) summary.connections.push_back(&*sortie->connection);
    for (const StretchFit& fit : sortie->stretches)
      summary.provisional = summary.provisional || fit.status == StretchFit::Status::kOngoing;
  }
  for (PlanFitSummary::Group& group : summary.groups) {
    for (std::size_t stretch = 0; stretch < kFitStretches; ++stretch)
      group.stretches[stretch] = StretchOf(group.members, stretch);
  }
  return summary;
}

}  // namespace aerodt::solutions::aam::mission
