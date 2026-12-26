#include "aerodt/solutions/aam/mission/operations_analysis.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>
#include <numeric>
#include <unordered_set>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::numeric::FloorDivide;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::MissingField;
using foundation::records::Number;

constexpr double kInfinity = std::numeric_limits<double>::infinity();
constexpr std::int64_t kMostHours = 168;

[[nodiscard]] std::optional<double> RealOf(const std::optional<Number>& number) {
  return number ? std::optional(number->Real()) : std::nullopt;
}
// A time beyond all calendars is in an hour beyond them, which is as good as any other.
[[nodiscard]] std::int64_t HourOf(double time_s) {
  return static_cast<std::int64_t>(std::clamp(FloorDivide(time_s, 3600.0), -1e15, 1e15));
}
// Without a delay there is none.
[[nodiscard]] bool Late(const std::optional<double>& delta_s) { return delta_s.value_or(0.0) > kOnTimeSeconds; }

// What such a table of the document says about every flight; nullptr where it says nothing.
[[nodiscard]] std::vector<const Json*> ByFlight(const OperationsDay& day, const Json& table) {
  std::vector<const Json*> entries(day.Flights().size());
  if (!table.Truthy() || entries.empty()) return entries;
  for (const auto& [flight_id, entry] : RecordOf(table, "what is known by flight").Members()) {
    if (const auto flight = day.Find(flight_id)) entries[*flight] = &entry;
  }
  return entries;
}

// ---- one flight ----

// Two reports are the same fact when flight, kind, time and number agree. Without a number everything they say has to agree.
struct Fact {
  const Json* kind{};
  Json number;

  friend bool operator==(const Fact& a, const Fact& b) { return Same(a.kind, b.kind) && a.number == b.number; }
};
struct FactHash {
  std::size_t operator()(const Fact& fact) const { return MemberHash{}(fact.kind) * 31 + MemberHash{}(&fact.number); }
};

class Doubles {
 public:
  // The events of one flight without those that say again what one before them said; empty when every one is new.
  [[nodiscard]] std::vector<const RecordedEvent*> Without(std::span<const RecordedEvent* const> events) {
    std::vector<const RecordedEvent*> once;
    for (std::size_t begin = 0, end = 0; begin < events.size(); begin = end) {
      while (end < events.size() && events[end]->time_s->Real() == events[begin]->time_s->Real()) ++end;
      if (end - begin > 1) seen_.clear();
      for (std::size_t at = begin; at < end; ++at) {
        if (end - begin == 1 || seen_.insert(FactOf(*events[at])).second) {
          once.push_back(events[at]);
        }
      }
    }
    if (once.size() == events.size()) once.clear();
    return once;
  }

 private:
  [[nodiscard]] static Fact FactOf(const RecordedEvent& event) {
    if (Truthy(event.raw.event_sequence)) return {event.raw.kind, *event.raw.event_sequence};
    return {event.raw.kind, Json(event.record->Dump({.sort_keys = true}))};
  }

  std::unordered_set<Fact, FactHash> seen_;
};

// When a flight was held in the air, and what that adds up to.
[[nodiscard]] std::vector<HoldInterval> HoldsOf(std::span<const RecordedEvent* const> events, double now_s) {
  std::vector<HoldInterval> holds;
  std::optional<Number> opened;
  for (const RecordedEvent* event : events) {
    if (event->kind == EventKind::kHold && !opened) {
      opened = event->time_s;
      if (const auto duration = FiniteNumber(event->raw.seconds)) {  // Simplified rehearsal has assigned intervals.
        const Number until = Added(*opened, AtLeastZero(duration->Real()));
        holds.push_back({*opened, until.Real() < now_s ? until : Number(now_s)});
        opened.reset();
      }
    } else if (opened && (event->kind == EventKind::kHoldReleased || event->kind == EventKind::kTouchdown ||
                          event->kind == EventKind::kInBlock || event->kind == EventKind::kPilotFailed ||
                          event->kind == EventKind::kCancelled)) {
      holds.push_back({*opened, *event->time_s});
      opened.reset();
    }
  }
  if (opened) holds.push_back({*opened, now_s});
  return holds;
}

[[nodiscard]] bool WarnsOfBattery(EventKind kind) {
  return kind == EventKind::kBatteryLow || kind == EventKind::kBatteryCritical || kind == EventKind::kBatteryDepleted;
}

// The lowest charge any of the records shows, as it was written.
class LowestCharge {
 public:
  void Look(const Json::Record& energy) {
    const Json* const charge = energy.Find("soc_pct");
    if (!charge) throw MissingField("soc_pct");
    if (!lowest_) {
      lowest_ = charge;
      return;
    }
    if (!Comparable(*charge) || !Comparable(*lowest_)) throw WrongKind("a charge has to be a number");
    if (charge->AsReal() < lowest_->AsReal()) lowest_ = charge;
  }
  [[nodiscard]] const Json* Value() const { return lowest_; }

 private:
  [[nodiscard]] static bool Comparable(const Json& value) { return value.IsNumber() || value.IsBool(); }

  const Json* lowest_{};
};

// `active` is what the aircraft of the flight does now, `energy_now` the present state of its battery; nullptr when unknown.
[[nodiscard]] SortieRow RowOf(const PlannedSortie& plan, std::span<const RecordedEvent* const> events, const Json* active,
                              const Json* energy_now, double now_s) {
  SortieRow row;
  row.plan = &plan;
  row.events = events;
  std::array<const RecordedEvent*, kEventKinds> first{};
  for (const RecordedEvent* event : events) {
    if (!event->raw.kind) throw MissingField("kind");
    const RecordedEvent*& place = first[static_cast<std::size_t>(event->kind)];
    if (!place) place = event;
  }
  const auto earliest = [&](EventKind kind) { return first[static_cast<std::size_t>(kind)]; };
  const auto time_of = [&](EventKind kind) { return earliest(kind) ? RealOf(earliest(kind)->time_s) : std::nullopt; };
  const auto say = [&](EventKind kind, const Json* RecordedEvent::Members::* member) -> const Json* {
    return earliest(kind) ? earliest(kind)->raw.*member : nullptr;
  };

  // An in-block report is not a touchdown timestamp; keep a missing touchdown unknown rather than inventing one from the
  // later milestone.
  row.actual_departure_s = time_of(EventKind::kOffBlock);
  row.actual_arrival_s = time_of(EventKind::kTouchdown);
  row.actual_in_block_s = time_of(EventKind::kInBlock);
  row.planned_departure_s = RealOf(plan.off_block_s);
  row.planned_arrival_s = RealOf(plan.touchdown_s);
  row.planned_in_block_s = RealOf(plan.in_block_s);

  if (active) (void)RecordOf(*active, "what an aircraft does");
  const RecordedEvent* const failed = earliest(EventKind::kPilotFailed);
  const RecordedEvent* const cancelled = earliest(EventKind::kCancelled);
  row.status = row.actual_arrival_s                                              ? SortieStatus::kCompleted
               : failed || (active && active->Flag("failed"))                    ? SortieStatus::kFailed
               : cancelled                                                       ? SortieStatus::kCancelled
               : row.actual_departure_s                                          ? SortieStatus::kActive
               : row.planned_departure_s && *row.planned_departure_s <= now_s    ? SortieStatus::kOverdue
                                                                                 : SortieStatus::kScheduled;

  std::optional<double> recorded_hold;
  for (const RecordedEvent* event : events) {
    if (event->kind != EventKind::kTouchdown && event->kind != EventKind::kInBlock) continue;
    if (const auto held = FiniteNumber(event->raw.hold_s))
      recorded_hold = MaxOf(recorded_hold.value_or(held->Real()), held->Real());
  }
  row.hold_intervals = HoldsOf(events, now_s);
  Number hold(0);
  if (recorded_hold || (active && active->Truthy())) {
    const auto held_now = active ? FiniteNumber(active->Find("hold_s")) : std::nullopt;
    hold = MaxOf(recorded_hold.value_or(0.0), held_now ? held_now->Real() : 0.0);
  } else {
    // Exact native accumulator wins; old records may only have hold events.
    NumberSum total;
    for (const HoldInterval& interval : row.hold_intervals)
      total.Add(AtLeastZero(Subtracted(interval.end_s, interval.begin_s)));
    hold = total.Value();
  }
  row.hold_s = Rounded(AtLeastZero(hold), 1);

  if (row.actual_departure_s && row.planned_departure_s)
    row.departure_delta_s = RoundToDigits(*row.actual_departure_s - *row.planned_departure_s, 1);
  if (row.actual_arrival_s && row.planned_arrival_s)
    row.arrival_delta_s = RoundToDigits(*row.actual_arrival_s - *row.planned_arrival_s, 1);
  row.phase = active ? active->Find("phase") : nullptr;
  row.reason = failed ? failed->raw.reason : cancelled ? cancelled->raw.reason : nullptr;

  const auto either = [](const Json* reported, const Json* otherwise) { return Truthy(reported) ? reported : otherwise; };
  row.arrival_stand = either(say(EventKind::kInBlock, &RecordedEvent::Members::stand), plan.raw.arrival_stand);
  row.departure_fato = either(say(EventKind::kOffBlock, &RecordedEvent::Members::departure_fato), plan.raw.departure_fato);
  row.arrival_fato = either(say(EventKind::kTouchdown, &RecordedEvent::Members::arrival_fato),
                            either(say(EventKind::kOffBlock, &RecordedEvent::Members::arrival_fato), plan.raw.arrival_fato));
  row.sequence = say(EventKind::kArrivalRequest, &RecordedEvent::Members::sequence);

  LowestCharge lowest;
  const Json* latest = nullptr;
  for (const RecordedEvent* event : events) {
    if (!event->raw.energy || !event->raw.energy->IsRecord()) continue;
    latest = event->raw.energy;
    lowest.Look(latest->AsRecord());
    if (WarnsOfBattery(event->kind)) row.battery_warnings.push_back(event->kind);
  }
  if (Truthy(energy_now)) latest = energy_now;
  if (Truthy(latest)) {
    lowest.Look(RecordOf(*latest, "the state of a battery"));
    row.energy_used_kwh = latest->Find("flight_used_kwh");
    row.energy_deficit_kwh = latest->Find("flight_deficit_kwh");
    row.charge_grid_kwh = latest->Find("flight_grid_kwh");
  }
  row.battery_min_pct = lowest.Value();
  return row;
}

// ---- sums over flights ----

using Rows = std::vector<const SortieRow*>;

// The sum of a column, known only when every row says a number.
class KnownSum {
 public:
  void Add(const Json* value) {
    if (!value || value->IsNull()) {
      known_ = false;
    } else if (value->IsNumber()) {
      total_.Add(value->AsNumber());
    } else if (value->IsBool()) {
      total_.Add(Number(value->AsInteger()));
    } else {
      numbers_ = false;
    }
  }
  [[nodiscard]] std::optional<Number> Value() const {
    if (!known_) return std::nullopt;
    if (!numbers_) throw WrongKind("a number is needed to add up");
    return total_.Value();
  }

 private:
  NumberSum total_;
  bool known_{true};
  bool numbers_{true};
};

[[nodiscard]] SortieTotals TotalsOf(const Rows& rows, double now_s) {
  SortieTotals totals;
  totals.planned = rows.size();
  std::size_t departed_of_due = 0;
  std::size_t arrived_of_due = 0;
  KnownSum planned;
  KnownSum transported;
  KnownSum departed;
  KnownSum seats;
  NumberSum hold_total;
  std::vector<Number> holds;
  std::vector<Number> departure_delays;
  std::vector<Number> arrival_delays;
  for (const SortieRow* row : rows) {
    switch (row->status) {
      case SortieStatus::kCompleted: break;
      case SortieStatus::kFailed: ++totals.failed; break;
      case SortieStatus::kCancelled: ++totals.cancelled; break;
      case SortieStatus::kActive: ++totals.in_progress; break;
      case SortieStatus::kOverdue: ++totals.overdue; break;
      case SortieStatus::kScheduled: ++totals.future; break;
    }
    planned.Add(row->plan->raw.passengers);
    hold_total.Add(row->hold_s);
    if (row->actual_departure_s) {
      ++totals.departed;
      departed.Add(row->plan->raw.passengers);
      if (row->departure_delta_s) departure_delays.push_back(AtLeastZero(*row->departure_delta_s));
    }
    if (row->actual_arrival_s) {
      ++totals.completed;
      transported.Add(row->plan->raw.passengers);
      if (Truthy(row->plan->raw.seats)) seats.Add(row->plan->raw.seats);
      if (row->arrival_delta_s) {
        ++totals.on_time_denominator;
        totals.on_time_count += *row->arrival_delta_s <= kOnTimeSeconds;
        arrival_delays.push_back(AtLeastZero(*row->arrival_delta_s));
      }
    }
    if (row->planned_departure_s && *row->planned_departure_s <= now_s) {
      ++totals.due_departures;
      departed_of_due += row->actual_departure_s.has_value();
    }
    if (row->planned_arrival_s && *row->planned_arrival_s <= now_s) {
      ++totals.due_arrivals;
      arrived_of_due += row->actual_arrival_s.has_value();
    }
    if (row->actual_departure_s || row->actual_arrival_s) {
      ++totals.observed_sorties;
      const bool held = row->hold_s.Real() > 0.0;
      if (held) holds.push_back(row->hold_s);
      totals.affected_sorties += held || Late(row->departure_delta_s) || Late(row->arrival_delta_s);
    }
  }
  const auto share = [](std::size_t part, std::size_t whole) {
    return Percentage(static_cast<double>(part), static_cast<double>(whole));
  };
  totals.completion_pct = share(totals.completed, totals.planned);
  totals.due_departure_pct = share(departed_of_due, totals.due_departures);
  totals.due_arrival_pct = share(arrived_of_due, totals.due_arrivals);
  totals.on_time_pct = share(totals.on_time_count, totals.on_time_denominator);
  totals.planned_passengers = planned.Value();
  totals.transported_passengers = transported.Value();
  totals.departed_passengers = departed.Value();
  if (totals.transported_passengers)
    totals.load_factor_pct = Percentage(totals.transported_passengers->Real(), seats.Value()->Real());
  totals.hold_total_s = Rounded(hold_total.Value(), 1);
  totals.held_sorties = holds.size();
  totals.hold = StatisticsOf(holds);
  totals.departure_delay = StatisticsOf(departure_delays);
  totals.arrival_delay = StatisticsOf(arrival_delays);
  return totals;
}

// One hold of one aircraft, on its way to the vertiport that made it wait.
struct HoldAt {
  std::string_view destination;
  HoldInterval interval;
};

// What belongs to one vertiport.
struct Port {
  const Json* name{};
  Rows outgoing;
  Rows incoming;
  std::vector<std::pair<double, int>> holds;  // when one begins (+1) and when it ends (-1)
};

[[nodiscard]] std::size_t MostAtOnce(std::vector<std::pair<double, int>>& changes) {
  std::sort(changes.begin(), changes.end());  // at the same moment an end comes before a beginning
  int count = 0;
  int most = 0;
  for (const auto& [at, change] : changes) {
    count += change;
    most = std::max(most, count);
  }
  return static_cast<std::size_t>(most);
}

[[nodiscard]] VertiportUse UseOf(std::string_view identifier, Port& port, double now_s, bool native) {
  VertiportUse use;
  use.identifier = identifier;
  use.name = *port.name;
  use.departure = TotalsOf(port.outgoing, now_s);
  use.arrival = TotalsOf(port.incoming, now_s);
  for (const SortieRow* row : port.outgoing) {
    if (!row->actual_departure_s) continue;
    ++use.observed_movements;
    use.affected_movements += Late(row->departure_delta_s);
  }
  for (const SortieRow* row : port.incoming) {
    if (!row->actual_departure_s && !row->actual_arrival_s) continue;
    ++use.observed_movements;
    use.affected_movements += row->hold_s.Real() > 0.0 || Late(row->arrival_delta_s);
  }
  use.movements = use.departure.departed + use.arrival.completed;
  if (use.departure.departed_passengers && use.arrival.transported_passengers)
    use.passenger_movements = Added(*use.departure.departed_passengers, *use.arrival.transported_passengers);
  use.congestion_pct = Percentage(static_cast<double>(use.affected_movements), static_cast<double>(use.observed_movements));
  if (native) use.peak_holding = MostAtOnce(port.holds);
  return use;
}

[[nodiscard]] AircraftUse UseOf(std::string_view identifier, const Rows& rows, double now_s) {
  AircraftUse use;
  use.identifier = identifier;
  use.totals = TotalsOf(rows, now_s);
  NumberSum operation;
  for (const SortieRow* row : rows) {
    if (row->hold_s.Real() > 0.0) use.held.push_back(row);
    if (!row->actual_departure_s || row->status == SortieStatus::kFailed) continue;
    const double until = row->actual_in_block_s  ? *row->actual_in_block_s
                         : row->actual_arrival_s ? *row->actual_arrival_s
                                                 : now_s;
    operation.Add(AtLeastZero(until - *row->actual_departure_s));
  }
  use.operation_s = Rounded(operation.Value(), 1);
  return use;
}

[[nodiscard]] std::vector<HourUse> HoursOf(const Json::Record& meta, const std::vector<SortieRow>& rows,
                                           const std::vector<HoldAt>& holds, double now_s) {
  const auto opens = FiniteNumber(meta.Find("start_s"));
  double start_s = 0.0;
  if (opens && opens->Real() != 0.0) {
    start_s = opens->Real();
  } else if (!rows.empty()) {
    start_s = kInfinity;
    for (const SortieRow& row : rows) start_s = MinOf(start_s, row.planned_departure_s.value_or(0.0));
  }
  const auto closes = FiniteNumber(meta.Find("planned_end_s"));
  const double end_s = MaxOf(now_s, closes && closes->Real() != 0.0 ? closes->Real() : now_s);
  const std::int64_t first = HourOf(start_s);
  const std::int64_t beyond = std::max(first, std::min(HourOf(end_s) + 1, first + kMostHours));
  std::vector<HourUse> hours(static_cast<std::size_t>(beyond - first));
  for (std::size_t i = 0; i < hours.size(); ++i) hours[i].hour_s = (first + static_cast<std::int64_t>(i)) * 3600;

  const auto count = [&](const std::optional<double>& at, std::size_t HourUse::* column) {
    if (!at) return;
    const std::int64_t hour = HourOf(*at);
    if (hour >= first && hour < beyond) ++(hours[static_cast<std::size_t>(hour - first)].*column);
  };
  for (const SortieRow& row : rows) {
    count(row.planned_departure_s, &HourUse::planned_departures);
    count(row.actual_departure_s, &HourUse::actual_departures);
    count(row.planned_arrival_s, &HourUse::planned_arrivals);
    count(row.actual_arrival_s, &HourUse::actual_arrivals);
  }
  for (const HoldAt& hold : holds) {
    const double begin_s = hold.interval.begin_s.Real();
    const double end = hold.interval.end_s.Real();
    for (std::int64_t hour = std::max(first, HourOf(begin_s)); hour < std::min(beyond, HourOf(end) + 1); ++hour) {
      const double within =
          MinOf(end, static_cast<double>((hour + 1) * 3600)) - MaxOf(begin_s, static_cast<double>(hour * 3600));
      hours[static_cast<std::size_t>(hour - first)].hold_aircraft_minutes += MaxOf(0.0, within) / 60.0;
    }
  }
  for (HourUse& hour : hours) hour.hold_aircraft_minutes = RoundToDigits(hour.hold_aircraft_minutes, 2);
  return hours;
}

}  // namespace

std::string_view NameOf(SortieStatus status) {
  switch (status) {
    case SortieStatus::kCompleted: return "completed";
    case SortieStatus::kFailed: return "failed";
    case SortieStatus::kCancelled: return "cancelled";
    case SortieStatus::kActive: return "active";
    case SortieStatus::kOverdue: return "overdue";
    case SortieStatus::kScheduled: return "scheduled";
  }
  return "";
}

std::size_t DelayBin(double delay_s) {
  return delay_s <= 0 ? 0 : delay_s <= 300 ? 1 : delay_s <= 900 ? 2 : delay_s <= 1800 ? 3 : 4;
}

OperationsReport BuildReport(std::shared_ptr<const OperationsDay> day) {
  OperationsReport report;
  const OperationsRecords& records = day->Records();
  const auto observed = FiniteNumber(records.meta.Find("observed_s"));
  const double now_s = observed && observed->Real() != 0.0 ? observed->Real() : 0.0;
  report.meta = records.meta;
  report.meta.Set("on_time_seconds", kOnTimeSeconds);
  const Json* const recorded = records.meta.Find("recorded");
  report.meta.Set("scope", Truthy(recorded) ? "recorded" : "current");
  for (const RecordedEvent* event : day->UnreadableEvents()) {
    if (!event->record->IsRecord() || (event->time_s && event->time_s->Real() <= now_s))
      throw WrongKind("an event has to be an object that names its flight, its kind and its number");
  }

  const auto plans = day->Plans();
  const auto active = ByFlight(*day, records.active);
  const auto energy = ByFlight(*day, records.energy_current);
  Doubles doubles;
  std::vector<std::span<const RecordedEvent* const>> events(day->Flights().size());
  for (std::uint32_t flight = 0; flight < events.size(); ++flight) {
    const auto reported = day->EventsOf(flight);
    const auto later = std::partition_point(reported.begin(), reported.end(),
                                            [&](const RecordedEvent* event) { return event->time_s->Real() <= now_s; });
    events[flight] = reported.first(static_cast<std::size_t>(later - reported.begin()));
    if (day->NumberedInOrder()) continue;
    if (auto once = doubles.Without(events[flight]); !once.empty())
      events[flight] = report.events_without_doubles.emplace_back(std::move(once));
  }

  std::map<std::string_view, Port> ports;
  if (records.facilities.Truthy()) {
    for (const auto& [identifier, name] : RecordOf(records.facilities, "the names of the vertiports").Members())
      ports[identifier].name = &name;
  }
  std::vector<SortieRow> rows;
  rows.reserve(plans.size());
  std::vector<HoldAt> holds;  // in the order of the plan: the minutes of an hour are added up in it
  for (const PlannedSortie& plan : plans) {
    const SortieRow& row = rows.emplace_back(RowOf(plan, events[plan.flight], active[plan.flight], energy[plan.flight], now_s));
    for (const HoldInterval& interval : row.hold_intervals) {
      if (interval.end_s.Real() > interval.begin_s.Real()) holds.push_back({plan.destination, interval});
    }
    // A vertiport the document does not name has the name the first flight gives it, or none but its identifier.
    if (const Json*& name = ports[plan.origin].name; !name)
      name = Truthy(plan.raw.origin_name) ? plan.raw.origin_name : plan.raw.origin;
    if (const Json*& name = ports[plan.destination].name; !name)
      name = Truthy(plan.raw.destination_name) ? plan.raw.destination_name : plan.raw.destination;
  }

  std::vector<std::size_t> order(rows.size());
  std::iota(order.begin(), order.end(), std::size_t{0});
  std::stable_sort(order.begin(), order.end(), [&](std::size_t a, std::size_t b) {
    const double first = rows[a].planned_departure_s.value_or(kInfinity);
    const double second = rows[b].planned_departure_s.value_or(kInfinity);
    return first < second || (first == second && rows[a].plan->flight_id < rows[b].plan->flight_id);
  });
  report.sorties.reserve(rows.size());
  for (const std::size_t at : order) report.sorties.push_back(std::move(rows[at]));

  Rows all;
  all.reserve(report.sorties.size());
  std::map<std::string_view, Rows> aircraft;
  for (const SortieRow& row : report.sorties) {
    all.push_back(&row);
    ports[row.plan->origin].outgoing.push_back(&row);
    ports[row.plan->destination].incoming.push_back(&row);
    aircraft[row.plan->aircraft_id].push_back(&row);
    if (row.arrival_delta_s) ++report.delay_bins[DelayBin(*row.arrival_delta_s)];
  }
  for (const HoldAt& hold : holds) {
    auto& changes = ports[hold.destination].holds;
    changes.emplace_back(hold.interval.begin_s.Real(), 1);
    changes.emplace_back(hold.interval.end_s.Real(), -1);
  }

  report.totals = TotalsOf(all, now_s);
  report.congestion_pct =
      Percentage(static_cast<double>(report.totals.affected_sorties), static_cast<double>(report.totals.observed_sorties));
  const bool native = Is(records.meta.Find("engine"), "native");
  for (auto& [identifier, port] : ports) {
    if (!port.outgoing.empty() || !port.incoming.empty()) report.vertiports.push_back(UseOf(identifier, port, now_s, native));
  }
  for (const auto& [identifier, flown] : aircraft) report.aircraft.push_back(UseOf(identifier, flown, now_s));
  report.hourly = HoursOf(records.meta, report.sorties, holds, now_s);
  report.decisions = SummarizeDecisions(records, report.sorties);
  report.day = std::move(day);
  return report;
}

}  // namespace aerodt::solutions::aam::mission
