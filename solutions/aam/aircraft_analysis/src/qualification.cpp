#include "aerodt/solutions/aam/aircraft_analysis/qualification.hpp"

#include <algorithm>
#include <chrono>
#include <limits>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/runtime/electric_lab_motion.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::OrNull;
using models::electric_lab::DesignFamily;
using models::electric_lab::ElectricDesign;

namespace {

// How far a step along one number goes, of the way between its limits.
constexpr double kStepShares[]{.20, .10, .045, .02};

using Number = double ControllerSetting::*;
struct Tuned {
  Number number;
  std::string_view name;  // as the family calls it
};
constexpr Tuned kTuned[]{{&ControllerSetting::response, "response"},
                         {&ControllerSetting::damping, "damping"},
                         {&ControllerSetting::velocity_gain, "velocity_gain"}};

[[nodiscard]] std::vector<FlightGrade> GradesOf(std::span<const StudyFlight> flights) {
  std::vector<FlightGrade> grades;
  grades.reserve(flights.size());
  for (const StudyFlight& flight : flights) grades.push_back(flight.grade);
  return grades;
}

[[nodiscard]] Json SummaryOf(std::span<const StudyFlight> flights) {
  constexpr std::string_view kShown[]{"case",         "passed",     "reason",   "peak_deg",
                                      "height_rms_m", "impact_mps", "stop_mps", "max_mps"};
  Json::List rows;
  for (const StudyFlight& flight : flights) {
    Json::Record row;
    for (const std::string_view name : kShown) {
      if (const Json* value = flight.record.Find(name)) row.Append(std::string(name), *value);
    }
    rows.emplace_back(std::move(row));
  }
  return rows;
}

[[nodiscard]] Json RecordOf(const ControllerStudy::Candidate& candidate) {
  const CandidateRank& rank = candidate.rank;
  Json::Record record{{"index", rank.index},
                      {"gains", rank.setting.ToRecord()},
                      {"score", rank.score},
                      {"passed", rank.passed},
                      {"eligible", rank.eligible}};
  if (candidate.validated) {
    record.Append("validated", *candidate.validated);
    record.Append("verified_passed", candidate.verified);
  }
  return record;
}

}  // namespace

// ------------------------------------------------------------------------------------------------ scenes

std::string_view StudyScene::Name() const { return trial ? NameOf(*trial) : "pilot"; }

StudyFlight FlyThrough(const ElectricDesign& aircraft, const StudyScene& scene) {
  if (!scene.trial) {
    const PilotCheck check = CheckWithPilot(aircraft, scene.pilot);
    return {check.grade, check.ToRecord()};
  }
  const SceneMeasure measure = Measure(FlyTrial(aircraft, *scene.trial, scene.options), aircraft.cruise_mps);
  return {measure.grade, measure.ToRecord()};
}

// ------------------------------------------------------------------------------------------------ the study

ElectricDesign NextStudyCandidate(const ElectricDesign& design, std::span<const CandidateRank> ranks,
                                  const DesignFamily& family) {
  if (ranks.empty()) return design;
  const auto fresh = [&](const ControllerSetting& setting) {
    return std::none_of(ranks.begin(), ranks.end(), [&](const CandidateRank& rank) { return rank.setting == setting; });
  };
  for (const ControllerSetting& seed : kSettingSeeds) {
    if (fresh(seed)) return seed.PutInto(design, family);
  }
  const CandidateRank* best = &ranks.front();
  for (const CandidateRank& rank : ranks) {
    if (rank.IsBetterThan(*best)) best = &rank;
  }
  for (const double share : kStepShares) {
    for (const auto& [number, name] : kTuned) {
      const DesignFamily::Limits& limits = family.LimitsOf(name);
      for (const int sign : {-1, 1}) {
        ControllerSetting stepped = best->setting;
        const double moved = stepped.*number + sign * share * (limits.high - limits.low);
        stepped.*number = RoundToDigits(MinOf(limits.high, MaxOf(limits.low, moved)), 4);
        if (fresh(stepped)) return stepped.PutInto(design, family);
      }
    }
  }
  for (std::size_t n = 0; n <= kStudyCandidates; ++n) {
    const ControllerSetting spare{.75 + static_cast<double>(n) * .025, 1., 1.4};
    if (fresh(spare)) return spare.PutInto(design, family);
  }
  throw std::logic_error("every setting has flown");
}

ControllerStudy StudyController(const ElectricDesign& design, const DesignFamily& family, const ReportStudy& report,
                                const FlyStudyScene& fly) {
  const auto started = std::chrono::steady_clock::now();
  ControllerStudy study;
  // Flies the candidate through these scenes and answers its grades there.
  const auto fly_through = [&](std::size_t index, std::span<const StudyScene> scenes, bool holdout) {
    ControllerStudy::Candidate& candidate = study.candidates[index];
    std::vector<FlightGrade> grades;
    for (const StudyScene& scene : scenes) {
      StudyFlight flight = fly ? fly(index, candidate.aircraft, scene) : FlyThrough(candidate.aircraft, scene);
      ++study.flights;
      study.simulated_s += flight.grade.duration_s;
      const bool passed = grades.emplace_back(flight.grade).passed;
      candidate.flights.push_back(std::move(flight));
      if (report) {
        report({.completed = study.flights, .candidate = index + 1, .scene = &scene, .passed = passed, .holdout = holdout});
      }
    }
    return grades;
  };

  std::vector<CandidateRank> ranks;
  std::vector<FlightGrade> baseline;
  for (std::size_t index = 0; index < kStudyCandidates; ++index) {
    study.candidates.push_back({.aircraft = NextStudyCandidate(design, ranks, family)});
    const std::vector<FlightGrade> grades = fly_through(index, kSearchScenes, false);
    if (index == 0) baseline = grades;
    ControllerStudy::Candidate& candidate = study.candidates.back();
    candidate.rank = ranks.emplace_back(CandidateRank::Of(index, ControllerSetting::Of(candidate.aircraft), baseline, grades));
  }

  // The unchanged aircraft is a finalist in any case.
  std::stable_sort(ranks.begin() + 1, ranks.end(),
                   [](const CandidateRank& a, const CandidateRank& b) { return a.IsBetterThan(b); });
  std::vector<FlightGrade> unchanged;
  double best = std::numeric_limits<double>::infinity();
  for (std::size_t place = 0; place < kStudyFinalists; ++place) {
    const std::size_t index = ranks[place].index;
    const std::vector<FlightGrade> grades = fly_through(index, kHoldoutScenes, true);
    if (place == 0) unchanged = grades;
    ControllerStudy::Candidate& candidate = study.candidates[index];
    candidate.validated = candidate.rank.eligible && Guarded(unchanged, grades);
    candidate.verified =
        static_cast<int>(std::count_if(grades.begin(), grades.end(), [](const FlightGrade& grade) { return grade.passed; }));
    const double score = ScoreOf(GradesOf(candidate.flights));
    if (place == 0) study.before = score;
    if (*candidate.validated && score < best) {
      study.selected = index;
      best = score;
    }
  }
  study.elapsed_s = std::chrono::duration<double>(std::chrono::steady_clock::now() - started).count();
  if (study.selected) {
    study.after = best;
    study.gains = Examine(study.candidates[*study.selected].aircraft).gains;
  }
  return study;
}

Json ControllerStudy::ToRecord() const {
  const Candidate& unchanged = candidates.front();
  Json::List ranks;
  for (const Candidate& candidate : candidates) ranks.push_back(RecordOf(candidate));
  Json::Record record{{"evaluations", candidates.size()},
                      {"runs", flights},
                      {"selected", OrNull(selected)},
                      {"candidates", std::move(ranks)},
                      {"search_count", kSearchScenes.size()},
                      {"simulated_s", RoundToDigits(simulated_s, 2)},
                      {"elapsed_s", RoundToDigits(elapsed_s, 2)},
                      {"dt_s", engine::runtime::ElectricFlight::kStepS},
                      {"before", before},
                      {"checks", SummaryOf(unchanged.flights)},
                      {"baseline_checks", SummaryOf(unchanged.flights)}};
  if (!selected) {
    record.Append("after", Json());
    return record;
  }
  const Candidate& chosen = candidates[*selected];
  Json::List comparisons;
  for (std::size_t i = 0; i < kTuningScenes.size(); ++i) {
    comparisons.push_back(Json::Object({{"case", NameOf(kTuningScenes[i])},
                                        {"before", unchanged.flights[i].record},
                                        {"after", chosen.flights[i].record}}));
  }
  record.Append("design", chosen.aircraft.ToRecord());
  record.Append("after", after);
  record.Set("checks", SummaryOf(chosen.flights));
  record.Append("comparisons", std::move(comparisons));
  record.Append("gains", gains.ToRecord());
  return record;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
