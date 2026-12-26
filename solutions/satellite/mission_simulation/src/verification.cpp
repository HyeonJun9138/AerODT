#include "aerodt/solutions/satellite/mission_simulation/verification.hpp"

#include <algorithm>
#include <array>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::satellite::mission_simulation {
namespace {

using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::OrNull;
using foundation::records::OrderedMap;
using foundation::records::RecordsOf;

constexpr std::array<std::string_view, 2> kTargetFigures{"target_latency_p95_ms", "target_missing_pct"};

[[nodiscard]] Json Written(const OrderedMap<std::string, std::string>& texts) {
  Json::Record record;
  for (const auto& [key, text] : texts) record.Append(key, text);
  return Json(std::move(record));
}

[[nodiscard]] Figure Counted(std::string id, std::string name, std::string unit, std::optional<double> value,
                             std::int64_t samples, int digits = 1) {
  if (samples == 0) value.reset();
  if (value) value = RoundToDigits(*value, digits);
  return {std::move(id), std::move(name), std::move(unit), samples, value};
}

[[nodiscard]] std::optional<double> Share(std::int64_t part, std::int64_t whole) {
  if (whole == 0) return std::nullopt;
  return 100.0 * static_cast<double>(part) / static_cast<double>(whole);
}

[[nodiscard]] std::optional<double> Median(std::vector<double> values) {
  if (values.empty()) return std::nullopt;
  std::stable_sort(values.begin(), values.end());
  const std::size_t half = values.size() / 2;
  return values.size() % 2 ? values[half] : (values[half - 1] + values[half]) / 2;
}

}  // namespace

TargetFacts TargetFacts::FromRecord(const Json& record) {
  TargetFacts facts;
  facts.bound = record.At("bound").AsInteger();
  facts.sent = record.At("sent").AsInteger();
  facts.missing = record.At("missing").AsInteger();
  for (const Json& latency_ms : record.At("latencies_ms").AsList()) facts.latencies_ms.push_back(latency_ms.AsReal());
  return facts;
}

Json TargetFacts::ToRecord() const {
  return Json::Object({{"bound", bound},
                       {"sent", sent},
                       {"missing", missing},
                       {"latencies_ms", Json(Json::List(latencies_ms.begin(), latencies_ms.end()))}});
}

DatumFacts DatumFacts::FromRecord(const Json& record) {
  DatumFacts facts;
  facts.created_s = record.At("created_s").AsReal();
  facts.analysed_s = record.RealIf("analysed_s");
  if (const Json& keep = record.At("keep"); !keep.IsNull()) facts.keep = keep.Truthy();
  facts.delivered_s = record.RealIf("delivered_s");
  facts.lost = record.Flag("lost");
  return facts;
}

Json DatumFacts::ToRecord() const {
  return Json::Object({{"created_s", created_s},
                       {"analysed_s", OrNull(analysed_s)},
                       {"keep", OrNull(keep)},
                       {"delivered_s", OrNull(delivered_s)},
                       {"lost", lost}});
}

RunFacts RunFacts::FromRecord(const Json& record) {
  RunFacts facts;
  facts.run_id = record.At("run_id").AsText();
  facts.time_s = record.At("time_s").AsReal();
  facts.steps = record.At("steps").AsInteger();
  facts.events = record.At("events").AsInteger();
  for (const Json& datum : record.At("data").AsList()) facts.data.push_back(DatumFacts::FromRecord(datum));
  facts.overflows = record.At("overflows").AsInteger();
  facts.battery_min = record.At("battery_min").AsReal();
  facts.isl_up = record.At("isl_up").AsInteger();
  facts.isl_total = record.At("isl_total").AsInteger();
  for (const auto& [seat, model] : record.At("models").AsRecord().Members()) facts.models.Set(seat, model.AsText());
  facts.targets = TargetFacts::FromRecord(record.At("targets"));
  return facts;
}

Json RunFacts::ToRecord() const {
  return Json::Object({{"run_id", run_id},
                       {"time_s", time_s},
                       {"steps", steps},
                       {"events", events},
                       {"data", RecordsOf(data)},
                       {"overflows", overflows},
                       {"battery_min", battery_min},
                       {"isl_up", isl_up},
                       {"isl_total", isl_total},
                       {"models", Written(models)},
                       {"targets", targets.ToRecord()}});
}

Figure Figure::FromRecord(const Json& record) {
  return {record.At("id").AsText(), record.TextOr("name", ""), record.TextOr("unit", ""), record.IntegerOr("samples", 0),
          record.RealIf("value")};
}

Json Figure::ToRecord() const {
  return Json::Object({{"id", id}, {"name", name}, {"unit", unit}, {"samples", samples}, {"value", OrNull(value)}});
}

std::string_view WordOf(Verdict verdict) {
  constexpr std::array<std::string_view, 4> kWords{"PASS", "FAIL", "INVALID", "NA"};
  return kWords[static_cast<std::size_t>(verdict)];
}

Json VerificationReport::ToRecord() const {
  Json judged = Json::Array();
  for (const JudgedRequirement& requirement : requirements) {
    Json record = requirement.document;
    record.Set("status", WordOf(requirement.status));
    record.Set("value", OrNull(requirement.value));
    record.Set("samples", requirement.samples);
    judged.Append(std::move(record));
  }
  return Json::Object({{"figures", RecordsOf(figures)},
                       {"requirements", std::move(judged)},
                       {"verdict", WordOf(verdict)},
                       {"evidence", Json::Object({{"run_id", run_id},
                                                  {"sim_time_s", time_s},
                                                  {"events", events},
                                                  {"models", Written(models)},
                                                  {"deadline_s", kDeliveryDeadlineS}})}});
}

std::span<const std::string_view> TargetFigures() { return kTargetFigures; }

std::vector<Figure> FiguresOf(const RunFacts& facts) {
  std::int64_t due = 0;      // kept, and analysed long enough ago to have to be down
  std::int64_t on_time = 0;  // of those
  std::vector<double> delivery_min;
  std::vector<double> analysis_min;
  for (const DatumFacts& datum : facts.data) {
    const bool kept = datum.keep.value_or(false);
    if (kept && datum.analysed_s && *datum.analysed_s <= facts.time_s - kDeliveryDeadlineS) {
      ++due;
      if (datum.delivered_s && *datum.delivered_s - *datum.analysed_s <= kDeliveryDeadlineS) ++on_time;
    }
    if (kept && datum.delivered_s) delivery_min.push_back((*datum.delivered_s - datum.created_s) / 60.0);
    if (datum.analysed_s) analysis_min.push_back((*datum.analysed_s - datum.created_s) / 60.0);
  }
  const auto delivered = static_cast<std::int64_t>(delivery_min.size());
  const auto analysed = static_cast<std::int64_t>(analysis_min.size());
  const TargetFacts& targets = facts.targets;
  std::vector<double> latencies = targets.latencies_ms;
  std::stable_sort(latencies.begin(), latencies.end());
  std::optional<double> p95;
  if (!latencies.empty()) {
    p95 = latencies[std::min(latencies.size() - 1, static_cast<std::size_t>(0.95 * static_cast<double>(latencies.size())))];
  }
  return {
      Counted("delivery_ratio", "선별 데이터 지상 전달률", "%", Share(on_time, due), due),
      Counted("delivery_latency_median_min", "전달 지연 중앙값", "min", Median(std::move(delivery_min)), delivered),
      Counted("analysis_latency_median_min", "분석 대기 중앙값", "min", Median(std::move(analysis_min)), analysed),
      Counted("storage_overflows", "저장 초과", "건", static_cast<double>(facts.overflows), facts.steps, 0),
      Counted("battery_min_pct", "배터리 최저 잔량", "%", 100.0 * facts.battery_min, facts.steps),
      Counted("isl_availability_pct", "위성 간 링크 가용률", "%", Share(facts.isl_up, facts.isl_total), facts.isl_total),
      Counted("target_latency_p95_ms", "실행 대상 응답 지연 p95", "ms", p95, static_cast<std::int64_t>(latencies.size()), 0),
      Counted("target_missing_pct", "실행 대상 응답 누락", "%", Share(targets.missing, targets.sent), targets.sent),
  };
}

Verdict Judge(const Requirement& requirement, const Figure* figure, bool has_targets) {
  if (!figure) return Verdict::kInvalid;
  if (!has_targets && std::find(kTargetFigures.begin(), kTargetFigures.end(), figure->id) != kTargetFigures.end())
    return Verdict::kNotApplicable;
  if (!figure->value) return Verdict::kInvalid;
  const bool met = requirement.compare == Requirement::Comparison::kAtLeast ? *figure->value >= requirement.threshold
                                                                            : *figure->value <= requirement.threshold;
  return met ? Verdict::kPass : Verdict::kFail;
}

VerificationReport Evaluate(const RunFacts& facts, std::span<const Requirement> requirements) {
  VerificationReport report;
  report.figures = FiguresOf(facts);
  report.run_id = facts.run_id;
  report.time_s = facts.time_s;
  report.events = facts.events;
  report.models = facts.models;
  const bool has_targets = facts.targets.bound > 0;
  bool failed = false;
  bool unknown = false;
  bool applicable = false;
  for (const Requirement& requirement : requirements) {
    const auto found = std::find_if(report.figures.begin(), report.figures.end(),
                                    [&](const Figure& figure) { return figure.id == requirement.kpi; });
    const Figure* const figure = found == report.figures.end() ? nullptr : &*found;
    const Verdict status = Judge(requirement, figure, has_targets);
    report.requirements.push_back(
        {requirement.document, status, figure ? figure->value : std::nullopt, figure ? figure->samples : 0});
    failed = failed || status == Verdict::kFail;
    unknown = unknown || status == Verdict::kInvalid;
    applicable = applicable || status != Verdict::kNotApplicable;
  }
  report.verdict = failed ? Verdict::kFail : unknown || !applicable ? Verdict::kInvalid : Verdict::kPass;
  return report;
}

}  // namespace aerodt::solutions::satellite::mission_simulation
