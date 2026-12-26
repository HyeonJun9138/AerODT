// The diagnostics as the records a browser gets, and as a file.
#include <algorithm>
#include <utility>

#include "aerodt/solutions/aam/mission/operations_diagnostics.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;

constexpr std::size_t kMostRows = 100;
constexpr std::int64_t kLargestPage = 100;

[[nodiscard]] std::string_view NameOf(Finding::Level level) {
  switch (level) {
    case Finding::Level::kObserved: return "observed";
    case Finding::Level::kHypothesis: return "hypothesis";
    case Finding::Level::kInsufficient: return "insufficient";
  }
  return "";
}

[[nodiscard]] Json FindingsToRecord(std::span<const Finding> findings) {
  Json::List shown;
  shown.reserve(findings.size());
  for (const Finding& finding : findings) shown.push_back(finding.ToRecord());
  return Json(std::move(shown));
}

}  // namespace

Json Finding::ToRecord() const {
  return Json::Object({{"id", id},
                       {"code", code},
                       {"evidence_level", NameOf(level)},
                       {"title", title},
                       {"detail", detail},
                       {"flight_ids", Json::List(flight_ids.begin(), flight_ids.end())},
                       {"affected_sorties", affected_sorties},
                       {"evidence", evidence},
                       {"effect_estimate", nullptr},
                       {"limitations", "기록된 사실과 원인 가설을 구분합니다. 시설 용량과 개선 효과는 비교 실행 전 미확정입니다."},
                       {"next_check", next_check}});
}

Json Diagnostics::ToRecord() const {
  const OperationsRecords& records = facts_.Day().Records();
  return Json::Object({{"meta", meta_},
                       {"quality", facts_.Quality().ToRecord()},
                       {"facilities", records.facilities},
                       {"planning_context", records.planning_context}});
}

Json Diagnostics::Answer(const DiagnosticsSelection& selection, Json fit, Json findings, Json pagination) const {
  const OperationsRecords& records = facts_.Day().Records();
  Json meta(meta_);
  meta.Set("selected_sorties", selection.sorties);
  Json answer = Json::Object({{"schema_version", 1},
                              {"available", true},
                              {"meta", std::move(meta)},
                              {"quality", facts_.Quality().ToRecord()},
                              {"facilities", records.facilities},
                              {"planning_context", records.planning_context}});
  Json waits = selection.waits.ToRecord();
  for (auto& [name, table] : waits.AsRecord().Members()) answer.Set(name, std::move(table));
  answer.Set("plan_fit", std::move(fit));
  answer.Set("findings", std::move(findings));
  answer.Set("pagination", std::move(pagination));
  return answer;
}

Json Diagnostics::PageToRecord(const DiagnosticsFilter& filter) const {
  const DiagnosticsSelection selection = Select(filter);
  const auto total = static_cast<std::int64_t>(selection.findings.size());
  const std::int64_t size = std::clamp<std::int64_t>(filter.page_size, 1, kLargestPage);
  const std::int64_t pages = std::max<std::int64_t>(1, (total + size - 1) / size);
  const std::int64_t page = std::clamp<std::int64_t>(filter.page, 1, pages);
  const std::int64_t first = std::min((page - 1) * size, total);
  const auto shown = std::span(selection.findings)
                         .subspan(static_cast<std::size_t>(first), static_cast<std::size_t>(std::min(size, total - first)));
  // Large OD/connection tables are bounded independently; their totals remain explicit.
  return Answer(selection, selection.fit.ToRecord(kMostRows), FindingsToRecord(shown),
                Json::Object({{"page", page}, {"pages", pages}, {"page_size", size}, {"total", total}}));
}

std::optional<Json> Diagnostics::SortieToRecord(std::string_view flight_id) const {
  const auto flight = facts_.Day().Find(flight_id);
  if (!flight) return std::nullopt;
  return Json::Object({{"schema_version", 1},
                       {"meta", meta_},
                       {"row", Json::Object({{"plan", *fits_[*flight].plan->record},
                                             {"waits", waits_[*flight].ToRecord()},
                                             {"fit", fits_[*flight].ToRecord()}})},
                       {"quality", facts_.Quality().ToRecord()}});
}

std::string Diagnostics::ExportText(const DiagnosticsFilter& filter) const {
  const DiagnosticsSelection selection = Select(filter);
  return Answer(selection, selection.fit.ToRecord(), FindingsToRecord(selection.findings), Json())
      .Dump({.ascii_only = false, .allow_nan = false});
}

}  // namespace aerodt::solutions::aam::mission
