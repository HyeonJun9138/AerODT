// The comparison with the plan as the records a browser gets.
#include <initializer_list>
#include <string>
#include <utility>

#include "aerodt/solutions/aam/mission/operations_plan_fit.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;
using foundation::records::OrNull;

constexpr std::size_t kSampleFlights = 20;

constexpr std::array<std::string_view, kFitStretches> kStretchNames{"off_block_to_touchdown", "touchdown_to_in_block", "block"};
constexpr std::array<std::string_view, kFitExclusions> kExclusionNames{
    "failed_or_cancelled", "manual", "record_quality", "recorded_wait", "not_native", "milestone_order", "fato_reassigned"};

[[nodiscard]] std::string_view NameOf(StretchFit::Status status) {
  switch (status) {
    case StretchFit::Status::kUnavailable: return "unavailable";
    case StretchFit::Status::kScheduled: return "scheduled";
    case StretchFit::Status::kOngoing: return "ongoing";
    case StretchFit::Status::kCompleted: return "completed";
  }
  return "";
}

template <typename Convert>
[[nodiscard]] Json ByStretch(const Convert& convert) {
  Json record = Json::Object();
  for (std::size_t at = 0; at < kFitStretches; ++at) record.Set(std::string(kStretchNames[at]), convert(at));
  return record;
}

}  // namespace

std::string_view NameOf(FitStretch stretch) { return kStretchNames[static_cast<std::size_t>(stretch)]; }

Json FitExclusions::ToRecord() const {
  Json::List names;
  for (std::size_t at = 0; at < kFitExclusions; ++at) {
    if (Contains(static_cast<FitExclusion>(at))) names.push_back(kExclusionNames[at]);
  }
  return Json(std::move(names));
}

Json StretchFit::ToRecord() const {
  return Json::Object({{"planned_s", OrNull(planned_s)},
                       {"actual_s", OrNull(actual_s)},
                       {"delta_s", OrNull(delta_s)},
                       {"elapsed_lower_bound_s", OrNull(elapsed_lower_bound_s)},
                       {"status", NameOf(status)}});
}

Json FlightConnection::ToRecord() const {
  return Json::Object({{"previous_flight_id", previous->flight_id},
                       {"flight_id", next->flight_id},
                       {"planned_margin_s", OrNull(planned_margin_s)},
                       {"arrival_overlap_lower_bound_s", OrNull(arrival_overlap_lower_bound_s)},
                       {"actual_turnaround_ready_s", nullptr},
                       {"previous_in_block_s", OrNull(previous_in_block_s)},
                       {"note", "이전 도착으로 소진된 여유의 하한이며 실제 충전과 승하차 완료 시각이 아닙니다."}});
}

Json SortieFit::EvidenceToRecord(std::size_t event) const {
  const auto& raw = evidence[event]->raw;
  Json::Record record;
  for (const auto& [name, value] : std::initializer_list<std::pair<const char*, const Json*>>{
           {"kind", raw.kind}, {"time_s", raw.time_s}, {"event_sequence", raw.event_sequence}, {"flight_id", raw.flight_id}}) {
    if (value) record.Append(name, *value);
  }
  return Json(std::move(record));
}

Json SortieFit::ToRecord() const {
  Json::List shown;
  for (std::size_t event = 0; event < evidence.size(); ++event) shown.push_back(EvidenceToRecord(event));
  return Json::Object({{"flight_id", plan->flight_id},
                       {"aircraft_id", plan->aircraft_id},
                       {"origin", plan->origin},
                       {"destination", plan->destination},
                       {"seats", Said(plan->raw.seats)},
                       {"metrics", ByStretch([&](std::size_t at) { return stretches[at].ToRecord(); })},
                       {"connection", connection ? connection->ToRecord() : Json()},
                       {"exclusions", exclusions.ToRecord()},
                       {"departure_delay_s", OrNull(departure_delay_s)},
                       {"quality", Json::Object({{"condition_verified", false},
                                                 {"milestone_order_invalid", milestone_order_invalid},
                                                 {"note", "경로, 정책 조건 일치와 정상 소요는 별도 검증 필요"}})},
                       {"evidence", std::move(shown)}});
}

Json PlanFitSummary::Group::ToRecord() const {
  Json::List sample;
  for (std::size_t at = 0; at < std::min(members.size(), kSampleFlights); ++at) sample.push_back(members[at]->plan->flight_id);
  return Json::Object({{"origin", origin},
                       {"destination", destination},
                       {"seats", Said(seats)},
                       {"sorties", members.size()},
                       {"metrics", ByStretch([&](std::size_t at) {
                          const Stretch& stretch = stretches[at];
                          return Json::Object({{"actual", stretch.actual.ToRecord(true)},
                                               {"delta", stretch.delta.ToRecord(true)},
                                               {"planned", stretch.planned.ToRecord(true)},
                                               {"ongoing_sorties", stretch.ongoing_sorties},
                                               {"scheduled_sorties", stretch.scheduled_sorties},
                                               {"missing_sorties", stretch.missing_sorties}});
                        })},
                       {"excluded_from_calibration_sorties", excluded_sorties},
                       {"calibration_verified", false},
                       {"sample_flight_ids", std::move(sample)}});
}

Json PlanFitSummary::ToRecord(std::optional<std::size_t> most_rows) const {
  Json::List shown_groups;
  for (std::size_t at = 0; at < std::min(groups.size(), most_rows.value_or(groups.size())); ++at)
    shown_groups.push_back(groups[at].ToRecord());
  Json::List shown_connections;
  for (std::size_t at = 0; at < std::min(connections.size(), most_rows.value_or(connections.size())); ++at)
    shown_connections.push_back(connections[at]->ToRecord());
  Json record = Json::Object({{"groups", std::move(shown_groups)},
                              {"connections", std::move(shown_connections)},
                              {"coverage", Json::Object({{"selected_sorties", selected_sorties},
                                                         {"minimum_sample_sorties", kMinimumSampleSorties},
                                                         {"quality_limited_sorties", quality_limited_sorties},
                                                         {"excluded_sorties", excluded_sorties}})},
                              {"provisional", provisional}});
  if (most_rows) record.Set("row_counts", Json::Object({{"groups", groups.size()}, {"connections", connections.size()}}));
  return record;
}

}  // namespace aerodt::solutions::aam::mission
