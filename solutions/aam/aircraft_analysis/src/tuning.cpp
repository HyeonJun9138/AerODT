#include "aerodt/solutions/aam/aircraft_analysis/tuning.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using engine::runtime::ElectricFlight;
using foundation::numeric::MaxOf;
using foundation::numeric::Power;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::OrNull;
using models::electric_lab::DesignFamily;
using models::electric_lab::ElectricDesign;

namespace {

// The root of the mean of squares; 0 of nothing.
class RootMeanSquare {
 public:
  void Add(double value) {
    squares_.Add(value * value);
    ++count_;
  }
  [[nodiscard]] double Value() const {
    return std::sqrt(squares_.Value() / static_cast<double>(std::max<std::size_t>(1, count_)));
  }

 private:
  foundation::numeric::CompensatedSum squares_;
  std::size_t count_{};
};

[[nodiscard]] Json PlotRecord(const std::vector<SceneMeasure::PlotPoint>& plot) {
  Json::List points;
  points.reserve(plot.size());
  for (const auto& [time_s, flown, target] : plot) points.push_back(Json::Array({time_s, flown, target}));
  return points;
}

// What a scene is graded by: something that was flown, and what was asked for.
struct Tracked {
  double flown{};
  double target{};
};
[[nodiscard]] Tracked TrackedBy(Manoeuvre scene, const TrialFrame& frame) {
  switch (scene) {
    case Manoeuvre::kStep: return {frame.state.east_mps, frame.demand.east_mps};
    case Manoeuvre::kGust: return {frame.state.east_m, 0.};
    case Manoeuvre::kLanding: return {frame.state.climb_mps, frame.demand.climb_mps};
    default: return {frame.state.north_mps, frame.demand.north_mps};
  }
}

// The candidate to fly next.
[[nodiscard]] ElectricDesign NextCandidate(const ElectricDesign& design, std::span<const CandidateRank> ranks,
                                           const DesignFamily& family) {
  if (ranks.empty()) return design;
  const auto seen = [&](const ControllerSetting& setting) {
    return std::any_of(ranks.begin(), ranks.end(), [&](const CandidateRank& rank) { return rank.setting == setting; });
  };
  if (ranks.size() >= 6) {
    // Interpolate towards the runner-up, then try a short step past the best observed candidate. Re-rank using actual flights
    // at each step.
    std::vector<CandidateRank> ordered(ranks.begin(), ranks.end());
    std::stable_sort(ordered.begin(), ordered.end(),
                     [](const CandidateRank& a, const CandidateRank& b) { return a.IsBetterThan(b); });
    const ControllerSetting& best = ordered.front().setting;
    const double way = ranks.size() == 6 ? .45 : -.36;
    for (std::size_t i = 1; i < ordered.size(); ++i) {
      if (ordered.front().eligible && !ordered[i].eligible) break;
      const ControllerSetting& runner = ordered[i].setting;
      const ControllerSetting between{best.response + way * (runner.response - best.response),
                                      best.damping + way * (runner.damping - best.damping),
                                      best.velocity_gain + way * (runner.velocity_gain - best.velocity_gain)};
      try {
        ElectricDesign refined = between.PutInto(design, family);
        if (!seen(ControllerSetting::Of(refined))) return refined;
      } catch (const std::invalid_argument&) {
        continue;  // outside of the limits
      }
    }
  }
  const auto fresh = std::find_if_not(kSettingSeeds.begin(), kSettingSeeds.end(), seen);
  if (fresh == kSettingSeeds.end()) throw std::logic_error("every seed has flown");
  return fresh->PutInto(design, family);
}

}  // namespace

// ------------------------------------------------------------------------------------------------ settings

ControllerSetting ControllerSetting::Of(const ElectricDesign& design) {
  return {design.response, design.damping, design.velocity_gain};
}

ElectricDesign ControllerSetting::PutInto(const ElectricDesign& design, const DesignFamily& family) const {
  ElectricDesign changed = design;
  changed.response = response;
  changed.damping = damping;
  changed.velocity_gain = velocity_gain;
  ElectricDesign checked = family.Checked(changed);
  checked.lattice = design.lattice;  // the shape is the same
  return checked;
}

Json ControllerSetting::ToRecord() const {
  return Json::Object({{"response", response}, {"damping", damping}, {"velocity_gain", velocity_gain}});
}

// ------------------------------------------------------------------------------------------------ a flight, measured

SceneMeasure Measure(const TrialRun& run, double target_speed_mps) {
  const TrialResult& result = run.result;
  const std::vector<TrialFrame>& frames = run.frames;
  SceneMeasure measure{.scene = run.manoeuvre,
                       .failure = result.failure,
                       .cross_m = result.cross_m,
                       .pad_error_m = result.pad_error_m,
                       .cruise_mps = result.cruise_mps,
                       .max_tilt_deg = frames.at(0).state.tilt_deg};

  // Sample rate and actuator travel are the same even when replay is sped up.
  RootMeanSquare bank_rate, cruise_error;
  std::size_t saturated = 0;
  bool cruised = false;
  for (std::size_t i = 0; i < frames.size(); ++i) {
    const auto& state = frames[i].state;
    measure.max_tilt_deg = MaxOf(measure.max_tilt_deg, state.tilt_deg);
    if (i > 0 && !state.grounded) bank_rate.Add((state.roll_deg - frames[i - 1].state.roll_deg) * 10);
    if (state.saturation > .98) ++saturated;
    if (frames[i].stage == TrialStage::kCruise) {
      cruise_error.Add(state.north_mps - frames[i].demand.north_mps);
      cruised = true;
    }
  }
  measure.bank_rate_rms_dps = bank_rate.Value();
  measure.saturated_share = static_cast<double>(saturated) / static_cast<double>(frames.size());
  if (cruised) measure.cruise_rms_mps = cruise_error.Value();

  // The take-off belongs to the whole flight only.
  std::vector<const TrialFrame*> active;
  for (const TrialFrame& frame : frames) {
    if (run.manoeuvre == Manoeuvre::kMission || frame.stage != TrialStage::kTakeoff) active.push_back(&frame);
  }
  if (active.empty()) {
    for (const TrialFrame& frame : frames) active.push_back(&frame);
  }
  RootMeanSquare tracking;
  double farthest = 0.;
  std::vector<SceneMeasure::PlotPoint> trace;
  for (const TrialFrame* frame : active) {
    const auto [value, target] = TrackedBy(run.manoeuvre, *frame);
    tracking.Add(value - target);
    farthest = trace.empty() ? std::fabs(value) : MaxOf(farthest, std::fabs(value));
    trace.push_back({RoundToDigits(frame->state.time_s - active.front()->state.time_s, 2), RoundToDigits(value, 4),
                     RoundToDigits(target, 4)});
  }
  measure.tracking_rms = tracking.Value();
  const double at_the_end = std::fabs(TrackedBy(run.manoeuvre, *active.back()).flown);
  double loss = 0.;
  switch (run.manoeuvre) {
    case Manoeuvre::kStep:
      loss = measure.tracking_rms / 1.5 + .5 * MaxOf(0., farthest - 3.) + .25 * at_the_end;
      break;
    case Manoeuvre::kGust: loss = measure.tracking_rms + .35 * result.cross_m + at_the_end; break;
    case Manoeuvre::kLanding: loss = measure.tracking_rms + result.impact_mps + result.pad_error_m.value_or(0.); break;
    default:
      loss = std::fabs(result.cruise_mps.value_or(0.) - target_speed_mps) / target_speed_mps * 5 +
             measure.tracking_rms / target_speed_mps + .2 * result.cross_m + .5 * result.impact_mps;
  }
  const double score = loss + .9 * result.height_rms_m + .12 * Power(result.peak_deg / 25, 2) +
                       .12 * Power(measure.bank_rate_rms_dps / 15, 2) + .18 * measure.saturated_share;
  const bool passed = !result.failure && std::isfinite(score);
  measure.grade = {.passed = passed,
                   .score = passed ? score : kFailedScore,
                   .duration_s = result.duration_s,
                   .peak_deg = result.peak_deg,
                   .height_rms_m = result.height_rms_m,
                   .impact_mps = result.impact_mps,
                   .energy_wh = result.energy_wh};

  // Keep full-rate indicators. Only the optional plot is decimated.
  const std::size_t step = std::max<std::size_t>(1, (trace.size() + 199) / 200);
  for (std::size_t i = 0; i + 1 < trace.size(); i += step) measure.plot.push_back(trace[i]);
  measure.plot.push_back(trace.back());
  for (const TrialRun::Segment& segment : run.segments) measure.stages.push_back(segment.stage);
  return measure;
}

Json SceneMeasure::ToRecord() const {
  Json::List flown;
  for (const TrialStage stage : stages) flown.emplace_back(NameOf(stage));
  return Json::Object({{"case", NameOf(scene)},
                       {"score", grade.score},
                       {"passed", grade.passed},
                       {"reason", failure ? Json(NameOf(*failure)) : Json()},
                       {"duration_s", grade.duration_s},
                       {"height_rms_m", grade.height_rms_m},
                       {"bank_rate_rms_dps", bank_rate_rms_dps},
                       {"saturation_fraction", saturated_share},
                       {"peak_deg", grade.peak_deg},
                       {"cross_m", cross_m},
                       {"pad_m", OrNull(pad_error_m)},
                       {"impact_mps", grade.impact_mps},
                       {"cruise_mps", OrNull(cruise_mps)},
                       {"cruise_rms_mps", OrNull(cruise_rms_mps)},
                       {"max_tilt_deg", max_tilt_deg},
                       {"energy_wh", grade.energy_wh},
                       {"tracking_rms", tracking_rms},
                       {"plot", PlotRecord(plot)},
                       {"stages", std::move(flown)}});
}

// ------------------------------------------------------------------------------------------------ candidates compared

bool Guarded(std::span<const FlightGrade> baseline, std::span<const FlightGrade> flights) {
  for (std::size_t i = 0; i < std::min(baseline.size(), flights.size()); ++i) {
    const FlightGrade& before = baseline[i];
    const FlightGrade& after = flights[i];
    if (!after.passed) return false;
    if (before.passed && (after.score > before.score * 1.18 + .045 || after.peak_deg > before.peak_deg + 6. ||
                          after.height_rms_m > before.height_rms_m * 1.4 + .08 || after.impact_mps > before.impact_mps + .16 ||
                          after.energy_wh > before.energy_wh * 1.10)) {
      return false;
    }
  }
  return true;
}

double ScoreOf(std::span<const FlightGrade> flights) {
  foundation::numeric::CompensatedSum sum;
  double worst = flights.empty() ? 0. : flights.front().score;
  for (const FlightGrade& flight : flights) {
    sum.Add(flight.score);
    worst = MaxOf(worst, flight.score);
  }
  return .75 * sum.Value() / static_cast<double>(flights.size()) + .25 * worst;
}

CandidateRank CandidateRank::Of(std::size_t index, const ControllerSetting& setting, std::span<const FlightGrade> baseline,
                                std::span<const FlightGrade> flights) {
  const auto passed = std::count_if(flights.begin(), flights.end(), [](const FlightGrade& flight) { return flight.passed; });
  return {.index = index,
          .setting = setting,
          .score = ScoreOf(flights),
          .passed = static_cast<int>(passed),
          .eligible = Guarded(baseline, flights)};
}

bool CandidateRank::IsBetterThan(const CandidateRank& other) const {
  if (eligible != other.eligible) return eligible;
  if (passed != other.passed) return passed > other.passed;
  return score < other.score;
}

// ------------------------------------------------------------------------------------------------ the search

TuningStudy SearchSetting(const ElectricDesign& design, const DesignFamily& family, const FlyTuningScene& fly,
                          const ReportTuning& report) {
  const auto started = std::chrono::steady_clock::now();
  TuningStudy study;
  std::vector<CandidateRank> ranks;
  std::vector<FlightGrade> baseline;
  std::size_t completed = 0;
  for (std::size_t index = 0; index < kTuningCandidates; ++index) {
    TuningStudy::Candidate candidate{.aircraft = NextCandidate(design, ranks, family)};
    std::vector<FlightGrade> grades;
    for (const Manoeuvre scene : kTuningScenes) {
      const SceneMeasure& flown = candidate.scenes.emplace_back(fly(index, candidate.aircraft, scene));
      grades.push_back(flown.grade);
      study.simulated_s += flown.grade.duration_s;
      ++completed;
      if (report) report({.candidate = index + 1, .completed = completed, .scene = scene, .passed = flown.grade.passed});
    }
    if (index == 0) baseline = grades;
    candidate.rank = ranks.emplace_back(CandidateRank::Of(index, ControllerSetting::Of(candidate.aircraft), baseline, grades));
    study.candidates.push_back(std::move(candidate));
  }
  const CandidateRank* best = nullptr;
  for (const CandidateRank& rank : ranks) {
    if (rank.eligible && (!best || rank.score < best->score)) best = &rank;
  }
  if (!best) {
    throw std::invalid_argument("네 시험을 모두 통과한 제어기가 없습니다. 비행 시험에서 중량, 추력과 시험 조건을 확인하세요.");
  }
  study.selected = best->index;
  study.elapsed_s = std::chrono::duration<double>(std::chrono::steady_clock::now() - started).count();
  return study;
}

TuningStudy Tune(const ElectricDesign& design, const TrialOptions& options, const DesignFamily& family,
                 const ReportTuning& report) {
  TrialOptions healthy = options;
  healthy.motor = 1.;  // every scene flies with all drives
  const FlyTuningScene fly = [&](std::size_t, const ElectricDesign& aircraft, Manoeuvre scene) {
    return Measure(FlyTrial(aircraft, scene, healthy), design.cruise_mps);
  };
  return SearchSetting(design, family, fly, report);
}

Json TuningStudy::ToRecord() const {
  const Candidate& unchanged = candidates.front();
  const auto plot_of = [](const Candidate& candidate) { return PlotRecord(candidate.scenes.front().plot); };
  Json::List comparisons, all;
  for (std::size_t i = 0; i < kTuningScenes.size(); ++i) {
    comparisons.push_back(Json::Object({{"case", NameOf(kTuningScenes[i])},
                                        {"before", unchanged.scenes[i].ToRecord()},
                                        {"after", Chosen().scenes[i].ToRecord()}}));
  }
  for (const Candidate& candidate : candidates) {
    Json::List costs;
    for (const SceneMeasure& scene : candidate.scenes) costs.emplace_back(scene.grade.score);
    all.push_back(Json::Object({{"index", candidate.rank.index},
                                {"score", candidate.rank.score},
                                {"costs", std::move(costs)},
                                {"passed", candidate.rank.passed},
                                {"eligible", candidate.rank.eligible},
                                {"gains", candidate.rank.setting.ToRecord()}}));
  }
  return Json::Object({{"design", Chosen().aircraft.ToRecord()},
                       {"before", unchanged.rank.score},
                       {"after", Chosen().rank.score},
                       {"baseline", plot_of(unchanged)},
                       {"trace", plot_of(Chosen())},
                       {"evaluations", candidates.size()},
                       {"runs", candidates.size() * kTuningScenes.size()},
                       {"selected", selected},
                       {"comparisons", std::move(comparisons)},
                       {"candidates", std::move(all)},
                       {"simulated_s", RoundToDigits(simulated_s, 2)},
                       {"dt_s", ElectricFlight::kStepS},
                       {"elapsed_s", RoundToDigits(elapsed_s, 3)}});
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
