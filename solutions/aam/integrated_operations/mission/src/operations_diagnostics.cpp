#include "aerodt/solutions/aam/mission/operations_diagnostics.hpp"

#include <algorithm>
#include <array>
#include <functional>
#include <utility>

#include "aerodt/foundation/hash/sha2.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/canonical_text.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::hash::Sha256Stream;
using foundation::records::AppendCanonicalText;
using foundation::records::AppendQuotedText;
using foundation::records::Json;
using foundation::records::Number;
using foundation::records::OrNull;

constexpr int kAnalysisVersion = 1;
constexpr std::size_t kIdentityDigits = 24;
constexpr std::size_t kShownFlights = 20;
constexpr std::size_t kShownEvidence = 20;

// The identity of a text that is written piece by piece, without ever having it in one piece: a busy day is 20 MB.
class Identity {
 public:
  [[nodiscard]] std::string& Text() {
    if (text_.size() > kPiece) {
      hash_.Add(text_);
      text_.clear();
    }
    return text_;
  }
  [[nodiscard]] std::string Digits() {
    hash_.Add(text_);
    text_.clear();
    return hash_.HexDigest().substr(0, kIdentityDigits);
  }

 private:
  static constexpr std::size_t kPiece = 1 << 16;

  Sha256Stream hash_;
  std::string text_;
};

[[nodiscard]] std::string IdentityOf(const Json::Record& meta, const OperationsDay& day) {
  Identity identity;
  identity.Text() += '[';
  AppendCanonicalText(identity.Text(), Json(meta));
  std::vector<const PlannedSortie*> plans(day.Flights().begin(), day.Flights().end());
  std::sort(plans.begin(), plans.end(), [](const auto* a, const auto* b) { return a->flight_id < b->flight_id; });
  std::string_view before = ",{";
  for (const PlannedSortie* plan : plans) {
    std::string& text = identity.Text();
    text += std::exchange(before, ",");
    AppendQuotedText(text, plan->flight_id, false);
    text += ':';
    AppendCanonicalText(text, *plan->record);
  }
  identity.Text() += plans.empty() ? ",{},[" : "},[";
  before = "";
  for (const SharedRecord& event : day.Records().events) {
    std::string& text = identity.Text();
    text += std::exchange(before, ",");
    AppendCanonicalText(text, *event);
  }
  identity.Text() += "]]";
  return identity.Digits();
}

[[nodiscard]] std::string IdentityOf(const Json& scenario_id, std::string_view code, std::vector<std::string_view> flight_ids) {
  std::sort(flight_ids.begin(), flight_ids.end());
  Identity identity;
  identity.Text() += '[';
  AppendCanonicalText(identity.Text(), scenario_id);
  identity.Text() += ',';
  AppendQuotedText(identity.Text(), code, false);
  std::string_view before = ",[";
  for (const std::string_view flight_id : flight_ids) {
    std::string& text = identity.Text();
    text += std::exchange(before, ",");
    AppendQuotedText(text, flight_id, false);
  }
  identity.Text() += flight_ids.empty() ? ",[]]" : "]]";
  return identity.Digits();
}

// ---- what follows from the sums ----

struct CauseCheck {
  WaitCause cause;
  std::string_view code;
  std::string_view title;
  std::string_view next_check;
};
constexpr std::array<CauseCheck, 7> kCauseChecks{{
    {WaitCause::kTerminalProtection, "terminal_protection_wait", "출발과 접근 보호 대기", "예약 시점과 실제 해제 구간을 비교하세요."},
    {WaitCause::kPadOccupancy, "pad_wait", "패드 차단 기록", "실점유 구간과 예약 구간을 구분해 비교하세요."},
    {WaitCause::kGroundConflict, "ground_conflict_wait", "지상 경로 차단 기록", "교차 동선 및 이탈 경로를 비교하세요."},
    {WaitCause::kDestinationAdmission, "destination_admission_wait", "목적지 수용 대기",
     "목적지 대기점과 도착 배분을 먼저 검토하세요."},
    {WaitCause::kArrivalStand, "arrival_stand_wait", "도착 주기장 대기", "도착 주기장과 출발편 회전 일정을 비교하세요."},
    {WaitCause::kSlotSequence, "slot_wait", "슬롯 순서 대기", "시간대 집중과 배정 순서를 비교하세요."},
    {WaitCause::kCharging, "charger_wait", "충전 자원 대기 기록", "충전기 부족 기록과 정상 충전 시간을 구분하세요."},
}};

// What a finding says, before it is known about which flights.
struct Statement {
  std::string_view code;
  Finding::Level level;
  std::string_view title;
  std::string detail;
  std::string_view next_check;
};

// The flights of a selection, each with its waits and its comparison with the plan.
struct SelectedSortie {
  const SortieWaits* waits;
  const SortieFit* fit;
};

class Findings {
 public:
  Findings(const Json::Record& meta, std::span<const SelectedSortie> sorties) : meta_(meta), sorties_(sorties) {}

  void AddRecordedCauses() {
    for (const CauseCheck& check : kCauseChecks) {
      std::vector<std::string_view> flights;
      std::vector<Json> evidence;
      for (const SelectedSortie& sortie : sorties_) {
        bool affected = false;
        for (const WaitInterval& interval : sortie.waits->intervals) {
          if (!interval.causes.Contains(check.cause)) continue;
          affected = true;
          for (std::size_t at = 0; at < interval.evidence.size() && evidence.size() < kShownEvidence; ++at)
            evidence.push_back(EvidenceOf(*interval.evidence[at]));
        }
        if (affected) flights.push_back(sortie.fit->plan->flight_id);
      }
      if (flights.empty()) continue;
      Add({check.code, Finding::Level::kObserved, check.title,
           "해당 차단 사유가 기록됐습니다. 전체 구간이 이 사유만으로 지연됐다는 뜻은 아닙니다.", check.next_check},
          std::move(flights), std::move(evidence));
    }
  }

  void AddExhaustedConnections() {
    std::vector<std::string_view> flights;
    for (const SelectedSortie& sortie : sorties_) {
      const auto& connection = sortie.fit->connection;
      if (connection && connection->arrival_overlap_lower_bound_s.value_or(Number(0)).Real() != 0.0)
        flights.push_back(sortie.fit->plan->flight_id);
    }
    if (flights.empty()) return;
    Add({"connection_margin_exhausted", Finding::Level::kObserved, "반복편 연결 여유 소진",
         "이전 편이 다음 편의 예정 출발 이후에 주기장에 도착했습니다. 실제 준비 완료는 더 늦을 수 있습니다.",
         "이전 편 소요시간과 충전, 승하차 여유를 재검토하세요."},
        std::move(flights));
  }

  // Routes whose flights take longer than planned with nothing recorded that would explain it by itself.
  void AddOverruns(const PlanFitSummary& fit) {
    constexpr FitExclusions kNotComparable(FitExclusion::kFailedOrCancelled, FitExclusion::kManual,
                                           FitExclusion::kRecordQuality, FitExclusion::kNotNative,
                                           FitExclusion::kMilestoneOrder, FitExclusion::kFatoReassigned);
    for (const PlanFitSummary::Group& group : fit.groups) {
      std::vector<Number> overruns;
      std::vector<std::string_view> flights;
      std::vector<Json> evidence;
      for (const SortieFit* member : group.members) {
        const auto& overrun = member->Of(FitStretch::kOffBlockToTouchdown).delta_s;
        if (!overrun || member->exclusions.AnyOf(kNotComparable)) continue;
        overruns.push_back(*overrun);
        flights.push_back(member->plan->flight_id);
        for (std::size_t at = 0; at < member->evidence.size() && evidence.size() < kShownEvidence; ++at)
          evidence.push_back(member->EvidenceToRecord(at));
      }
      if (overruns.size() < static_cast<std::size_t>(kMinimumSampleSorties)) continue;
      const double median_s = *Percentile(overruns, .5);
      if (!(median_s > 0.0)) continue;
      std::string detail(group.origin);
      detail += " → ";
      detail += group.destination;
      detail += ": 비교 가능한 자동 완료 " + std::to_string(overruns.size()) + "편의 소요 초과 중앙값 ";
      detail += foundation::numeric::ShortestText(median_s) + "초. 혼잡을 포함한 관측입니다.";
      Add({"observed_duration_overrun", Finding::Level::kHypothesis, "계획 소요시간 재검토 후보", std::move(detail),
           "정상 소요 재측정 후 계획 보정 후보를 비교하세요. 자동 적용하지 않습니다."},
          std::move(flights), std::move(evidence));
    }
  }

  // What nobody can say from these records.
  void AddMissingEvidence() {
    if (sorties_.empty()) return;
    Add({"facility_evidence_missing", Finding::Level::kInsufficient, "시설 증설 효과는 추가 자료 필요",
         "대기 합계만으로 FATO, 주기장, 충전기 포화나 신규 버티포트 필요성을 확정할 수 없습니다.",
         "실점유 시계열과 같은 수요 조건의 시설 변경 실험이 필요합니다."});
    Add({"blocking_validity_missing", Finding::Level::kInsufficient, "상호 차단은 별도 확인 필요",
         "과거 차단 ID만으로 현재 위치와 차단 유효시간을 알 수 없어 교착을 확정하지 않습니다.",
         "동시 관측 위치와 차단 시작, 해제 자료를 대조하세요."});
  }

  void AddIncompleteObservation() {
    Add({"incomplete_observation", Finding::Level::kInsufficient, "미완료와 품질 제한 표본 포함",
         "완료편 통계만으로 느린 미완료편의 영향을 판단하지 마세요.", "진행 중 하한과 제외 표본을 함께 확인하세요."});
  }

  [[nodiscard]] std::vector<Finding> Take() { return std::move(found_); }

 private:
  void Add(Statement statement, std::vector<std::string_view> flights = {}, std::vector<Json> evidence = {}) {
    Finding& finding = found_.emplace_back();
    finding.id = IdentityOf(meta_.At("scenario_id"), statement.code, flights);
    finding.code = statement.code;
    finding.level = statement.level;
    finding.title = statement.title;
    finding.detail = std::move(statement.detail);
    finding.next_check = statement.next_check;
    finding.affected_sorties = flights.size();
    flights.resize(std::min(flights.size(), kShownFlights));
    finding.flight_ids = std::move(flights);
    finding.evidence = std::move(evidence);
  }

  const Json::Record& meta_;
  std::span<const SelectedSortie> sorties_;
  std::vector<Finding> found_;
};

[[nodiscard]] bool Chosen(const PlannedSortie& plan, const DiagnosticsFilter& filter, const Json& seats) {
  const auto wanted = [](const std::string& text, std::string_view said) { return text.empty() || text == said; };
  return (filter.vertiport.empty() || filter.vertiport == plan.origin || filter.vertiport == plan.destination) &&
         wanted(filter.aircraft, plan.aircraft_id) && wanted(filter.origin, plan.origin) &&
         wanted(filter.destination, plan.destination) && (seats.IsNull() || Same(&seats, plan.raw.seats));
}

}  // namespace

Diagnostics::Diagnostics(std::shared_ptr<const OperationsDay> day)
    : facts_(std::move(day)),
      waits_(AnalyzeWaits(facts_)),
      fits_(AnalyzePlanFit(facts_, waits_)),
      meta_(facts_.Day().Records().meta) {
  meta_.Set("analysis_version", kAnalysisVersion);
  meta_.Set("minimum_sample_sorties", kMinimumSampleSorties);
  meta_.Set("snapshot_id", IdentityOf(meta_, facts_.Day()));
}

DiagnosticsSelection Diagnostics::Select(const DiagnosticsFilter& filter) const {
  const Json seats = OrNull(filter.seats);
  std::vector<SelectedSortie> sorties;
  std::vector<const SortieWaits*> waits;
  std::vector<const SortieFit*> fits;
  for (std::size_t flight = 0; flight < waits_.size(); ++flight) {
    if (!Chosen(*fits_[flight].plan, filter, seats)) continue;
    waits.push_back(&waits_[flight]);
    fits.push_back(&fits_[flight]);
    sorties.push_back({waits.back(), fits.back()});
  }
  DiagnosticsSelection selection;
  selection.sorties = sorties.size();
  selection.waits = SummarizeWaits(waits);
  selection.fit = SummarizePlanFit(fits);
  Findings findings(meta_, sorties);
  findings.AddRecordedCauses();
  findings.AddExhaustedConnections();
  findings.AddOverruns(selection.fit);
  findings.AddMissingEvidence();
  if (selection.fit.provisional || !facts_.Quality().affected_flights.empty() || selection.fit.quality_limited_sorties > 0)
    findings.AddIncompleteObservation();
  selection.findings = findings.Take();
  return selection;
}

}  // namespace aerodt::solutions::aam::mission
