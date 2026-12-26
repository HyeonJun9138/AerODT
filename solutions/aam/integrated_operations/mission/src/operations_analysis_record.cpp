// The report as the records a browser gets: names and order of the members are what its pages were written for.
#include <array>
#include <iterator>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "aerodt/solutions/aam/mission/operations_analysis.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;
using foundation::records::OrNull;
using foundation::records::RecordsOf;

constexpr int kSchemaVersion = 1;
constexpr std::array<const char*, 5> kDelayLabels{"조기와 정시", "0–5분", "5–15분", "15–30분", "30분 이상"};

[[nodiscard]] Json Definitions(const Json::Record& meta) {
  const Json* const reconstructed = meta.Find("reconstructed_through_s");
  return Json::Object({
      {"source", reconstructed && !reconstructed->IsNull()
                     ? "Physical이 보고한 운항 이벤트입니다. 시작 시점 이전 구간은 현재 규칙으로 재구성한 기록입니다."
                     : "실행 엔진에서 관측한 운항 이벤트를 집계합니다."},
      {"completed", "착륙(touchdown) 기록이 있는 비행편. 출발은 주기장 출발(off-block) 기준입니다."},
      {"passengers", "완료편의 계획 탑승객 합계(인회). 실측 승객 수나 중복 없는 실인원이 아닙니다."},
      {"congestion", "출발 지연 5분 초과 또는 도착 대기, 도착 지연 5분 초과 비율. 시설 수용능력의 점유율이 아닙니다."},
      {"punctuality", "계획 착륙시각이 있는 실제 착륙편 중 지연 5분 이하 비율. 조기 도착을 포함합니다."},
      {"hold", Is(meta.Find("engine"), "native")
                   ? "native 누적 대기/기록 기준. 시간대별 대기는 hold 시작과 해제 이벤트로 낸 기체별 대기 분의 합입니다."
                   : "간이 실행 또는 이전 기록의 대기 값. 실제 체공시간과 다를 수 있습니다."},
  });
}

[[nodiscard]] Json HoldsOf(const SortieRow& row) {
  Json::List holds;
  holds.reserve(row.hold_intervals.size());
  for (const HoldInterval& interval : row.hold_intervals) holds.push_back(Json::Array({interval.begin_s, interval.end_s}));
  return Json(std::move(holds));
}

[[nodiscard]] Json WarningsOf(const SortieRow& row) {
  Json::List warnings;
  for (const EventKind warning : row.battery_warnings) warnings.push_back(NameOf(warning));
  return Json(std::move(warnings));
}

[[nodiscard]] Json EventsOf(const SortieRow& row) {
  Json::List reported;
  reported.reserve(row.events.size());
  for (const RecordedEvent* event : row.events) reported.push_back(*event->record);
  return Json(std::move(reported));
}

struct NamedMember {
  std::string_view name;
  SortieMember value;
};
constexpr NamedMember kSortieMembers[]{
    {"flight_id", [](const SortieRow& row) { return Json(row.plan->flight_id); }},
    {"aircraft_id", [](const SortieRow& row) { return Json(row.plan->aircraft_id); }},
    {"origin", [](const SortieRow& row) { return Json(row.plan->origin); }},
    {"destination", [](const SortieRow& row) { return Json(row.plan->destination); }},
    {"seats", [](const SortieRow& row) { return Said(row.plan->raw.seats); }},
    {"passengers", [](const SortieRow& row) { return Said(row.plan->raw.passengers); }},
    {"planned_departure_s", [](const SortieRow& row) { return OrNull(row.planned_departure_s); }},
    {"actual_departure_s", [](const SortieRow& row) { return OrNull(row.actual_departure_s); }},
    {"planned_arrival_s", [](const SortieRow& row) { return OrNull(row.planned_arrival_s); }},
    {"actual_arrival_s", [](const SortieRow& row) { return OrNull(row.actual_arrival_s); }},
    {"planned_in_block_s", [](const SortieRow& row) { return OrNull(row.planned_in_block_s); }},
    {"actual_in_block_s", [](const SortieRow& row) { return OrNull(row.actual_in_block_s); }},
    {"departure_delta_s", [](const SortieRow& row) { return OrNull(row.departure_delta_s); }},
    {"arrival_delta_s", [](const SortieRow& row) { return OrNull(row.arrival_delta_s); }},
    {"hold_s", [](const SortieRow& row) { return Json(row.hold_s); }},
    {"status", [](const SortieRow& row) { return Json(NameOf(row.status)); }},
    {"phase", [](const SortieRow& row) { return Said(row.phase); }},
    {"reason", [](const SortieRow& row) { return row.reason ? *row.reason : Json(""); }},
    {"departure_stand", [](const SortieRow& row) { return Said(row.plan->raw.departure_stand); }},
    {"arrival_stand", [](const SortieRow& row) { return Said(row.arrival_stand); }},
    {"planned_departure_fato", [](const SortieRow& row) { return Said(row.plan->raw.departure_fato); }},
    {"planned_arrival_fato", [](const SortieRow& row) { return Said(row.plan->raw.arrival_fato); }},
    {"departure_fato", [](const SortieRow& row) { return Said(row.departure_fato); }},
    {"arrival_fato", [](const SortieRow& row) { return Said(row.arrival_fato); }},
    {"sequence", [](const SortieRow& row) { return Said(row.sequence); }},
    {"hold_intervals", &HoldsOf},
    {"energy_used_kwh", [](const SortieRow& row) { return Said(row.energy_used_kwh); }},
    {"energy_deficit_kwh", [](const SortieRow& row) { return Said(row.energy_deficit_kwh); }},
    {"charge_grid_kwh", [](const SortieRow& row) { return Said(row.charge_grid_kwh); }},
    {"battery_min_pct", [](const SortieRow& row) { return Said(row.battery_min_pct); }},
    {"battery_warnings", &WarningsOf},
};
constexpr std::string_view kAfterEvents = "hold_intervals";  // the events of a flight stand before it

}  // namespace

SortieMember SortieMemberOf(std::string_view name) {
  for (const NamedMember& member : kSortieMembers) {
    if (member.name == name) return member.value;
  }
  throw foundation::records::MissingField(std::string(name));
}

Json SortieRow::ToRecord(bool with_events) const {
  Json::Record record;
  record.Members().reserve(std::size(kSortieMembers) + 1);
  for (const NamedMember& member : kSortieMembers) {
    if (with_events && member.name == kAfterEvents) record.Append("events", EventsOf(*this));
    record.Append(std::string(member.name), member.value(*this));
  }
  return Json(std::move(record));
}

Json SortieTotals::ToRecord() const {
  return Json::Object({{"planned", planned},
                       {"departed", departed},
                       {"completed", completed},
                       {"in_progress", in_progress},
                       {"cancelled", cancelled},
                       {"failed", failed},
                       {"future", future},
                       {"overdue", overdue},
                       {"due_departures", due_departures},
                       {"due_arrivals", due_arrivals},
                       {"completion_pct", OrNull(completion_pct)},
                       {"due_departure_pct", OrNull(due_departure_pct)},
                       {"due_arrival_pct", OrNull(due_arrival_pct)},
                       {"on_time_count", on_time_count},
                       {"on_time_denominator", on_time_denominator},
                       {"on_time_pct", OrNull(on_time_pct)},
                       {"planned_passengers", OrNull(planned_passengers)},
                       {"transported_passengers", OrNull(transported_passengers)},
                       {"departed_passengers", OrNull(departed_passengers)},
                       {"load_factor_pct", OrNull(load_factor_pct)},
                       {"hold_total_s", hold_total_s},
                       {"held_sorties", held_sorties},
                       {"hold", hold.ToRecord(false)},
                       {"departure_delay", departure_delay.ToRecord(false)},
                       {"arrival_delay", arrival_delay.ToRecord(false)},
                       {"observed_sorties", observed_sorties},
                       {"affected_sorties", affected_sorties}});
}

Json VertiportUse::ToRecord() const {
  return Json::Object({{"id", identifier},
                       {"name", name},
                       {"departure", departure.ToRecord()},
                       {"arrival", arrival.ToRecord()},
                       {"movements", movements},
                       {"passenger_movements", OrNull(passenger_movements)},
                       {"congestion_pct", OrNull(congestion_pct)},
                       {"affected_movements", affected_movements},
                       {"observed_movements", observed_movements},
                       {"peak_holding", OrNull(peak_holding)}});
}

Json AircraftUse::ToRecord() const {
  Json record = totals.ToRecord();
  record.Set("id", identifier);
  record.Set("operation_s", operation_s);
  Json::List holds;
  holds.reserve(held.size());
  for (const SortieRow* row : held)
    holds.push_back(Json::Object({{"flight_id", row->plan->flight_id}, {"hold_s", row->hold_s}}));
  record.Set("hold_sorties", std::move(holds));
  return record;
}

Json HourUse::ToRecord() const {
  return Json::Object({{"hour_s", hour_s},
                       {"planned_departures", planned_departures},
                       {"actual_departures", actual_departures},
                       {"planned_arrivals", planned_arrivals},
                       {"actual_arrivals", actual_arrivals},
                       {"hold_aircraft_minutes", hold_aircraft_minutes}});
}

Json OperationsReport::ToRecord() const {
  Json sums = totals.ToRecord();
  sums.Set("congestion_pct", OrNull(congestion_pct));
  Json::List delays;
  for (std::size_t bin = 0; bin < delay_bins.size(); ++bin)
    delays.push_back(Json::Object({{"label", kDelayLabels[bin]}, {"count", delay_bins[bin]}}));
  return Json::Object({{"schema_version", kSchemaVersion},
                       {"meta", meta},
                       {"totals", std::move(sums)},
                       {"vertiports", RecordsOf(vertiports)},
                       {"fatos", decisions.PadsToRecord()},
                       {"decisions", decisions.DecisionsToRecord()},
                       {"aircraft", RecordsOf(aircraft)},
                       {"hourly", RecordsOf(hourly)},
                       {"delay_bins", std::move(delays)},
                       {"definitions", Definitions(meta)}});
}

}  // namespace aerodt::solutions::aam::mission
