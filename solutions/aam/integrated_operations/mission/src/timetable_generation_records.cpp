// A generated timetable as the program stores and shows it, and why one is empty.

#include <algorithm>
#include <iterator>
#include <set>
#include <tuple>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_schedule.hpp"
#include "aerodt/solutions/aam/mission/timetable_generation.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

namespace numeric = foundation::numeric;
using foundation::records::Json;
using foundation::records::OrNull;
using foundation::records::OrderedMap;

// `demand_plan`'s own account of who wants to travel.
[[nodiscard]] Json::Record SummaryOf(const models::DemandPlan& demand) {
  return {{"operating_window_demand_passengers", demand.window},
          {"direct_connected_demand_passengers", demand.direct},
          {"disconnected_od_demand_passengers", demand.Disconnected()},
          {"redistributed_demand_passengers", demand.redistributed},
          {"network_lost_demand_passengers", demand.lost},
          {"network_schedulable_demand_passengers", demand.Schedulable()},
          {"od_redistribution_rate", demand.redistribution_rate}};
}

// A share of the capacity asks for a number of people, with no guaranteed direction.
[[nodiscard]] Json::Record SummaryOfTarget(std::int64_t target) {
  return {{"operating_window_demand_passengers", target},
          {"network_schedulable_demand_passengers", target},
          {"network_lost_demand_passengers", 0}};
}

void Update(Json::Record& record, const Json::Record& changes) {
  for (const auto& [name, value] : changes.Members()) record.Set(name, value);
}

[[nodiscard]] Json NamesOf(const OrderedMap<std::string, std::string>& names) {
  Json::Record record;
  for (const auto& [id, name] : names) record.Append(id, name);
  return record;
}

[[nodiscard]] double PercentOf(double part, double whole) { return numeric::RoundToDigits(part / whole * 100.0, 2); }

// Only those who got a seat, and one row for all the others of the target.
[[nodiscard]] Json::List TargetRows(const Json::List& rows, const models::CapacityReport& report, std::int64_t assigned) {
  Json::List shown;
  for (const Json& row : rows) {
    if (!row.At("carried_passengers").Truthy()) continue;
    Json& kept = shown.emplace_back(row);
    kept.AsRecord().Set("passengers", row.At("carried_passengers"));
    kept.AsRecord().Set("unserved_passengers", 0);
    kept.AsRecord().Set("reasons", Json::List());
  }
  if (const std::int64_t missing = report.target_passengers - assigned; missing > 0) {
    const std::int64_t last = report.hours.back().service_hour;
    shown.push_back(Json::Record{{"hour", numeric::FloorModulo(last, std::int64_t{24})},
                                 {"service_hour", last},
                                 {"passengers", missing},
                                 {"carried_passengers", 0},
                                 {"unserved_passengers", missing},
                                 {"network_lost_passengers", 0},
                                 {"reasons", Json::List{"영업 종료 시 미충족 목표"}},
                                 {"from", ""},
                                 {"to", ""}});
  }
  return shown;
}

// The people the network cannot carry, with the reason of the direction they asked for.
[[nodiscard]] Json::List LostRows(const GeneratedTimetable& made) {
  Json::List rows;
  for (const models::DemandRow& lost : made.demand.lost_rows) {
    const auto blocked = std::ranges::find(made.blocked, lost.leg, &BlockedLeg::leg);
    rows.push_back(Json::Record{
        {"hour", lost.Hour()},
        {"service_hour", lost.service_hour},
        {"from", lost.leg.from},
        {"to", lost.leg.to},
        {"passengers", lost.passengers},
        {"carried_passengers", 0},
        {"unserved_passengers", lost.passengers},
        {"network_lost_passengers", lost.passengers},
        {"reasons", Json::List{blocked == made.blocked.end() ? "선택한 운항 구간에서 제외" : blocked->reason}}});
  }
  return rows;
}

[[nodiscard]] Json::List ByHourAndDirection(Json::List rows) {
  const auto key = [](const Json& row) {
    return std::tuple(row.At("service_hour").AsInteger(), std::string_view(row.At("from").AsText()),
                      std::string_view(row.At("to").AsText()));
  };
  std::vector<std::size_t> order(rows.size());
  for (std::size_t i = 0; i < order.size(); ++i) order[i] = i;
  std::ranges::stable_sort(order, {}, [&](std::size_t i) { return key(rows[i]); });
  Json::List sorted;
  sorted.reserve(rows.size());
  for (const std::size_t i : order) sorted.push_back(std::move(rows[i]));
  return sorted;
}

[[nodiscard]] Json::List NotesOf(const GeneratedTimetable& made) {
  std::set<std::string> notes(made.day.notes.begin(), made.day.notes.end());
  notes.insert(made.route_notes.begin(), made.route_notes.end());
  Json::List shown(notes.begin(), notes.end());
  if (const models::DemandPlan& demand = made.demand; !made.capacity && demand.lost > 0) {
    shown.push_back("연결되지 않은 OD 수요 " + std::to_string(demand.Disconnected()) + "명 중 " +
                    std::to_string(demand.redistributed) + "명은 대체 항로로 분산하고 " + std::to_string(demand.lost) +
                    "명은 UAM 수요에서 이탈했습니다");
  }
  return shown;
}

void CompleteSummary(const GeneratedTimetable& made, Json::Record& summary) {
  const TimetableRequest& request = made.request;
  if (made.capacity) {
    const std::int64_t target = made.capacity->report.target_passengers;
    summary.Set("capacity", made.capacity->ToRecord());
    summary.Set("demand_passengers", target);
    summary.Set("unserved_passengers", target - made.day.summary.carried_passengers);
  } else {
    summary.Set("od_timing", made.od_timing);
  }
  if (!made.distribution_trials.empty()) {
    Json::List trials;
    for (const auto& [method, passengers, flights, group_size] : made.distribution_trials) {
      trials.push_back(Json::Record{
          {"method", method}, {"passengers", passengers}, {"flights", flights}, {"group_size", group_size}});
    }
    summary.Set("distribution_trials", std::move(trials));
  }
  Update(summary, made.capacity ? SummaryOfTarget(made.capacity->report.target_passengers) : SummaryOf(made.demand));
  const std::int64_t in_window = made.capacity ? made.capacity->report.target_passengers : made.demand.window;
  const bool whole_day = request.demand_mode == DemandMode::kDirect || request.demand_mode == DemandMode::kBaseline;
  const std::int64_t full_day = whole_day ? request.daily_trips.value() : in_window;
  const auto real = [](std::int64_t count) { return static_cast<double>(count); };
  summary.Set("demand_mode", TextOf(request.demand_mode));
  summary.Set("full_day_demand_passengers", whole_day ? Json(full_day) : Json());
  summary.Set("out_of_window_demand_passengers", std::max<std::int64_t>(0, full_day - in_window));
  summary.Set("operating_window_demand_pct", full_day != 0 ? PercentOf(real(in_window), real(full_day)) : 0.0);
  summary.Set("seed", request.seed);
  summary.Set("objective", models::TextOf(request.objective));
  summary.Set("pairs", request.pairs.size());
  summary.Set("vertiports", made.vertiport_names.Size());
  summary.Set("direct_pairs", 0);  // of older clients: no route is ever invented
  summary.Set("routed_pairs", made.routed_pairs);
  summary.Set("initial_free_stands", made.initial_free_stands);
  if (made.day.flights.empty()) summary.Set("empty_reason", ReasonOf(EmptyDay::FromSummary(summary)).words);
  summary.Set("blocked_pairs", made.blocked.size());
  summary.Set("planning_parameters", request.planning.ToRecord());
  summary.Set("demand_source", models::kDemandProfileSource);
  std::int64_t seats = 0;
  for (const models::TimetableFlight& flight : made.day.flights) {
    if (flight.plan.flight_status == models::kReadyStatus) seats += flight.plan.seat_capacity;
  }
  summary.Set("scheduled_seats", seats);
  summary.Set(
      "seat_load_pct",
      seats != 0 ? Json(numeric::RoundToDigits(100.0 * real(made.day.summary.carried_passengers) / real(seats), 2)) : Json());
}

}  // namespace

Json CapacityOutcome::ToRecord() const {
  Json::List trial_records;
  for (const CapacityReference::Trial& trial : trials) {
    trial_records.push_back(
        Json::Record{{"offered", trial.offered}, {"passengers", trial.passengers}, {"flights", trial.flights}});
  }
  Json::List hours;
  for (const models::CapacityReport::Hour& hour : report.hours) {
    Json::Record row{{"service_hour", hour.service_hour}, {"reference", hour.reference}, {"target", hour.target}};
    if (hour.assigned) row.Append("assigned", *hour.assigned);
    hours.push_back(std::move(row));
  }
  Json::Record record{{"reference_passengers", report.reference_passengers},
                      {"target_passengers", report.target_passengers},
                      {"percent", report.percent},
                      {"reference_flights", reference_flights},
                      {"trials", std::move(trial_records)},
                      {"hours", std::move(hours)}};
  if (const auto& result = report.result) {
    record.Append("assigned_passengers", result->assigned_passengers);
    record.Append("shortfall_passengers", result->shortfall_passengers);
    record.Append("achieved_pct", OrNull(result->achieved_pct));
  }
  if (probe) record.Append("probe", SummaryOf(*probe));
  return record;
}

GeneratedTimetable::SharedRecord GeneratedTimetable::ToSharedRecord() const {
  Json answer = day.ToRecord();
  answer.At("notes") = NotesOf(*this);
  Json& rows = answer.At("demand_review");
  if (capacity) rows = TargetRows(rows.AsList(), capacity->report, day.summary.carried_passengers);
  CompleteSummary(*this, answer.At("summary").AsRecord());

  Json::List shown = rows.AsList();
  std::ranges::move(LostRows(*this), std::back_inserter(shown));
  Json::List blocked_routes;
  for (const auto& [leg, reason] : blocked)
    blocked_routes.push_back(Json::Record{{"from", leg.from}, {"to", leg.to}, {"reason", reason}});
  Json::Record review{{"demand", ByHourAndDirection(std::move(shown))},
                      {"blocked_routes", std::move(blocked_routes)},
                      {"vertiports", NamesOf(vertiport_names)},
                      {"waypoint_names", NamesOf(waypoint_names)}};
  return {std::move(answer), std::move(review)};
}

Json GeneratedTimetable::ToRecord() const {
  auto [answer, own] = ToSharedRecord();
  const Json summary = answer.At("summary");
  const Json notes = answer.At("notes");
  Json::Record review{{"summary", summary}, {"notes", notes}, {"flights", answer.At("flights")}};
  Update(review, own.AsRecord());
  return Json::Record{
      {"answer", std::move(answer)}, {"csv", file}, {"summary", summary}, {"notes", notes}, {"review", std::move(review)}};
}

EmptyDay EmptyDay::FromSummary(const Json& summary) {
  const auto told = [&](std::string_view name) {
    const Json* const found = summary.Find(name);
    return found && found->Truthy();
  };
  EmptyDay day;
  day.routed = told("routed_pairs");
  // Only a day with routes has to say how many stands were free.
  if (day.routed) day.no_free_stand = summary.At("initial_free_stands").AsReal() == 0.0;
  day.arrivals_refused = told("arrival_gate_rejections");
  day.energy_short = told("energy_rejected_options") || told("energy_spill_events");
  day.closing = told("closing_rejections");
  day.nobody = !told("network_schedulable_demand_passengers") && !told("capacity");
  return day;
}

EmptyReason ReasonOf(const EmptyDay& day) {
  EmptyReason reason{"planning", {}};
  const auto add = [&](std::string_view words) {
    if (!reason.words.empty()) reason.words += " / ";
    reason.words += words;
  };
  if (!day.routed) {
    add("연결된 운항 항로가 없습니다. 이륙, 순항, 착륙 항로의 연결을 확인하세요");
    reason.field = "pairs";
  } else if (day.no_free_stand) {
    // Late trials also hit closing: a longer day does not help when no arriving aircraft has a place at the beginning.
    return {"fleet", "초기 주기장이 모두 찼습니다. 기체 배치에서 ‘도착용 1곳 확보’를 선택하거나 한 곳을 비우세요."};
  } else if (day.arrivals_refused) {
    add("도착 주기장을 확보할 수 없습니다. 초기 기체 배치와 반대 방향 출발 수요, 항로를 확인하세요");
    reason.field = "fleet";
  }
  if (day.energy_short) add("필요한 배터리 잔량과 충전 시간을 확보할 수 없습니다");
  if (day.closing) add("운영 종료 전에 도착과 회전 준비를 마칠 수 없습니다. 운영 시간을 확인하세요");
  if (reason.words.empty() && day.nobody) {
    add("운영 시간과 연결된 항로에 배정할 수요가 없습니다");
    reason.field = "demand";
  }
  if (reason.words.empty()) reason.words = "수요, 기체 배치, 항로, 운영 시간을 확인하세요";
  return reason;
}

}  // namespace aerodt::solutions::aam::mission
