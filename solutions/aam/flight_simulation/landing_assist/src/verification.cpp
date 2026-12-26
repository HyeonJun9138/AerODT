#include "aerodt/solutions/aam/flight_simulation/landing_assist/verification.hpp"

#include <algorithm>
#include <cmath>
#include <limits>

#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation::landing_assist {
namespace {

namespace numeric = foundation::numeric;
using engine::contracts::LandingPhase;
using foundation::records::Json;
using foundation::records::OrNull;
using perception::LandingAdvice;
using perception::PadStatus;

constexpr double kDetectDelayS = 2.5;
constexpr double kFalseAlarmShare = 0.02;
constexpr double kPositionM = 1.0;
constexpr double kGraceS = 2.5;
constexpr double kNearM = 30.0;
constexpr const char* kNothingToCheck = "해당 없음";

[[nodiscard]] double Share(std::int64_t part, std::int64_t whole) {
  return static_cast<double>(part) / static_cast<double>(std::max<std::int64_t>(whole, 1));
}

[[nodiscard]] Json PassedOf(const Check& check) { return OrNull(check.passed); }

[[nodiscard]] const char* WordFor(LandingAdvice advice) {
  if (advice == LandingAdvice::kGoAround) return "복행";
  if (advice == LandingAdvice::kLand) return "착륙";
  if (advice == LandingAdvice::kHold) return "정지 후 확인";
  return perception::NameOf(advice);
}

}  // namespace

bool ApproachVerdict::Passed() const {
  const auto failed = [](const Check& check) { return check.passed && !*check.passed; };
  return !failed(detect) && !failed(false_alarm) && !failed(unknown) && !failed(position) && !failed(latency) &&
         !failed(decision);
}

Json ApproachVerdict::ToRecord() const {
  const auto of = [](const Check& check) { return Json::Object({{"passed", PassedOf(check)}, {"value", check.value}}); };
  Json alarms = of(false_alarm);
  if (false_alarm_share) {
    alarms["share"] = *false_alarm_share;
    alarms["frames"] = false_alarm_frames;
  }
  Json unseen = of(unknown);
  unseen["clear_while_occupied"] = clear_while_occupied;
  Json places = of(position);
  if (matched_share) {
    places["mean_share"] = OrNull(position_share);
    places["matched"] = *matched_share;
  }
  Json decided = Json::Object({{"passed", PassedOf(decision)},
                               {"held_back", held_back},
                               {"value", decision.value},
                               {"expected", perception::NameOf(expected)},
                               {"t", decision_t}});
  Json checks = Json::Object({{"detect", of(detect)},
                              {"false_alarm", std::move(alarms)},
                              {"unknown", std::move(unseen)},
                              {"position", std::move(places)},
                              {"latency", of(latency)},
                              {"decision", std::move(decided)}});
  Json cells = Json::Object({{"precision", precision}, {"recall", recall}, {"f1", f1}, {"false_alarm", cells_false_alarm}});
  return Json::Object(
      {{"checks", std::move(checks)}, {"cells", std::move(cells)}, {"decision_t", decision_t}, {"passed", Passed()}});
}

void ApproachEvaluation::CompareCells(const LandingFrame& frame) {
  // Cells on the map's own structures are the map, not findings: neither side is counted there.
  for (std::size_t i = 0; i < frame.state.size(); ++i) {
    if (frame.state[i] != static_cast<std::uint8_t>(CellState::kFresh) || (*frame.known)[i]) continue;
    const bool predicted = frame.probability[i] >= 128;
    const bool occupied = frame.truth.occupied[i] != 0;
    ++(predicted ? (occupied ? found_ : imagined_) : (occupied ? overlooked_ : empty_));
  }
}

void ApproachEvaluation::ComparePlaces(const LandingFrame& frame) {
  for (const deck::TruthObject& item : frame.truth.objects) {
    if (item.known || !item.on_deck || numeric::Hypot(item.pose.x, item.pose.y) > kNearM) continue;
    double nearest = std::numeric_limits<double>::infinity();
    for (const perception::DeckObject& object : frame.objects) {
      if (object.known) continue;
      nearest = numeric::MinOf(nearest, numeric::Hypot(object.shape.x - item.pose.x, object.shape.y - item.pose.y));
    }
    // A large object is seen from one side first: its error is judged against its size.
    const double allowed = kPositionM + 0.1 * item.extent.length_m;
    if (nearest <= 3.0 * allowed) {
      errors_.push_back(nearest / allowed);
    } else {
      ++misses_;
    }
  }
}

void ApproachEvaluation::Take(const LandingFrame& frame) {
  const Guidance& guidance = frame.guidance;
  moments_.push_back({frame.t, guidance.status, guidance.pad.coverage, guidance.advice, !frame.truth.hazards.empty()});
  CompareCells(frame);
  for (const SensorState& sensor : frame.sensors) {
    if (!sensor.onboard || !sensor.age_s) continue;
    oldest_s_ = numeric::MaxOf(oldest_s_, *sensor.age_s);
    if (*sensor.age_s < sensor.latency_s - 1e-6) ages_right_ = false;
  }
  if (guidance.phase == LandingPhase::kDecision || guidance.phase == LandingPhase::kDescent) ComparePlaces(frame);
}

void ApproachEvaluation::CheckDetection(std::size_t at_decision, ApproachVerdict& verdict) const {
  if (std::none_of(moments_.begin(), moments_.end(), [](const Moment& moment) { return moment.occupied; })) {
    verdict.detect.value = kNothingToCheck;
    return;
  }
  const Moment& decision = moments_[at_decision];
  bool passed = true;
  std::vector<std::string> notes;
  if (decision.occupied) {
    passed = decision.status == PadStatus::kOccupied;
    const auto hit = std::find_if(moments_.begin(), moments_.end(), [&](const Moment& moment) {
      return moment.status == PadStatus::kOccupied && moment.occupied && moment.t <= decision.t;
    });
    notes.push_back(passed && hit != moments_.end() ? "결심 " + numeric::FixedText(decision.t - hit->t, 0) + "초 전 감지"
                                                    : "결심 때 놓침");
  }
  for (std::size_t k = 1; k < moments_.size(); ++k) {
    const Moment& entry = moments_[k];
    if (!entry.occupied || moments_[k - 1].occupied || !(entry.t > decision.t)) continue;
    const auto later = std::find_if(moments_.begin(), moments_.end(), [&](const Moment& moment) {
      return moment.status == PadStatus::kOccupied && moment.t >= entry.t;
    });
    if (later == moments_.end()) {
      passed = false;
      notes.push_back("진입 놓침");
      continue;
    }
    const double delay_s = later->t - entry.t;
    passed = passed && delay_s <= kDetectDelayS;
    notes.push_back("진입 " + numeric::FixedText(delay_s, 1) + "초 뒤 감지");
  }
  if (notes.empty()) notes.push_back("결심 전 빠져나감");
  verdict.detect.passed = passed;
  for (const std::string& note : notes) {
    if (!verdict.detect.value.empty()) verdict.detect.value += ", ";
    verdict.detect.value += note;
  }
}

// From when the pad was first seen whole, with a grace after a real hazard leaves.
void ApproachEvaluation::CheckFalseAlarms(ApproachVerdict& verdict) const {
  const auto start = std::find_if(moments_.begin(), moments_.end(),
                                  [](const Moment& moment) { return moment.coverage >= perception::kCoverageClear; });
  if (start == moments_.end()) {
    verdict.false_alarm.value = "패드를 다 보지 못함";
    return;
  }
  const auto near_a_hazard = [this](double t) {
    return std::any_of(moments_.begin(), moments_.end(), [t](const Moment& moment) {
      return moment.occupied && t >= moment.t && t <= moment.t + kGraceS;
    });
  };
  verdict.false_alarm_frames = std::count_if(start, moments_.end(), [&](const Moment& moment) {
    return moment.status == PadStatus::kOccupied && !moment.occupied && !near_a_hazard(moment.t);
  });
  const double share = Share(verdict.false_alarm_frames, moments_.end() - start);
  verdict.false_alarm_share = share;
  verdict.false_alarm = {share < kFalseAlarmShare, numeric::FixedText(share * 100.0, 1) + "%"};
}

void ApproachEvaluation::CheckPlaces(ApproachVerdict& verdict) const {
  if (errors_.empty() && misses_ == 0) {
    verdict.position.value = kNothingToCheck;
    return;
  }
  const auto found = static_cast<std::int64_t>(errors_.size());
  const double matched = Share(found, found + misses_);
  verdict.matched_share = matched;
  if (errors_.empty()) {
    verdict.position = {false, "찾지 못함"};
    return;
  }
  const double mean = numeric::PairwiseMean(errors_);
  verdict.position_share = mean;
  verdict.position = {mean <= 1.0 && matched >= 0.8, "허용의 " + numeric::FixedText(mean * 100.0, 0) + "%, 찾음 " +
                                                         numeric::FixedText(matched * 100.0, 0) + "%"};
}

// To go round when something is there, to land when nothing is; and where the pad could not be confirmed either way, to hold
// is the right answer for an empty pad (never for an occupied one).
void ApproachEvaluation::CheckDecision(std::size_t at_decision, ApproachVerdict& verdict) const {
  const Moment& decision = moments_[at_decision];
  verdict.expected = decision.occupied ? LandingAdvice::kGoAround : LandingAdvice::kLand;
  verdict.held_back =
      decision.advice == LandingAdvice::kHold && !decision.occupied && decision.status == PadStatus::kUnconfirmed;
  verdict.decision = {decision.advice == verdict.expected || verdict.held_back, WordFor(decision.advice)};
  verdict.decision_t = decision.t;
}

std::optional<ApproachVerdict> ApproachEvaluation::Verdict() const {
  if (moments_.empty()) return std::nullopt;
  const auto after = std::upper_bound(moments_.begin(), moments_.end(), decision_t_,
                                      [](double t, const Moment& moment) { return t < moment.t; });
  const std::size_t at_decision = static_cast<std::size_t>(std::max<std::ptrdiff_t>(after - moments_.begin() - 1, 0));
  ApproachVerdict verdict;
  CheckDetection(at_decision, verdict);
  CheckFalseAlarms(verdict);
  std::int64_t wrong = 0;
  for (const Moment& moment : moments_) {
    if (moment.status != PadStatus::kClear) continue;
    wrong += moment.coverage < perception::kCoverageClear;
    verdict.clear_while_occupied += moment.occupied;
  }
  verdict.unknown = {wrong == 0, std::to_string(wrong) + "회"};
  CheckPlaces(verdict);
  verdict.latency = {ages_right_, "최대 " + numeric::FixedText(oldest_s_, 1) + "초"};
  CheckDecision(at_decision, verdict);

  verdict.precision = Share(found_, found_ + imagined_);
  verdict.recall = Share(found_, found_ + overlooked_);
  verdict.f1 = 2.0 * verdict.precision * verdict.recall / numeric::MaxOf(verdict.precision + verdict.recall, 1e-9);
  verdict.cells_false_alarm = Share(imagined_, imagined_ + empty_);
  return verdict;
}

std::optional<ApproachVerdict> Evaluate(LandingFlight& flight) {
  ApproachEvaluation evaluation(flight.Approach(), flight.RateHz());
  while (const std::optional<LandingFrame> frame = flight.Next()) evaluation.Take(*frame);
  return evaluation.Verdict();
}

}  // namespace aerodt::solutions::aam::flight_simulation::landing_assist
