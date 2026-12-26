#pragma once

// One approach checked against the truth (ADR 20261123_uam_landing_assist):
//  1. detect: a hazard in the final approach area is reported before the decision height, and one that comes in later within
//     2.5 s;
//  2. false_alarm: "obstacle on the pad" while the pad is clear for under 2% of the time it was watched;
//  3. unknown: never "clear" while less than 95% of the touchdown area has been seen recently;
//  4. position: objects found within 1.0 m (plus a tenth of their length) of where they are, on average, when near;
//  5. latency: the data age shown is never less than the true delay;
//  6. decision: the advice at the decision height matches the pad as it really is (to hold over an empty pad that could not be
//     confirmed counts as right, and is marked).

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/flight_simulation/landing_assist/episode.hpp"

namespace aerodt::solutions::aam::flight_simulation::landing_assist {

struct Check {
  std::optional<bool> passed;  // nothing when the approach had nothing to check
  std::string value;           // what the display writes beside it
};

struct ApproachVerdict {
  Check detect;
  Check false_alarm;
  std::optional<double> false_alarm_share;  // of the frames since the pad was first seen whole
  std::int64_t false_alarm_frames{};
  Check unknown;
  std::int64_t clear_while_occupied{};
  Check position;
  std::optional<double> position_share;     // of the allowed error, on average
  std::optional<double> matched_share;
  Check latency;
  Check decision;
  bool held_back{};
  perception::LandingAdvice expected{};
  double decision_t{};
  // The fresh cells against the truth.
  double precision{};
  double recall{};
  double f1{};
  double cells_false_alarm{};

  [[nodiscard]] bool Passed() const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Takes the frames of an approach one after the other.
class ApproachEvaluation {
 public:
  ApproachEvaluation(const deck::ApproachProfile& approach, double rate_hz)
      : decision_t_(approach.DescentStartS() - 1.0 / rate_hz) {}

  void Take(const LandingFrame& frame);
  // Nothing without a frame.
  [[nodiscard]] std::optional<ApproachVerdict> Verdict() const;

 private:
  struct Moment {
    double t{};
    perception::PadStatus status{};
    double coverage{};
    perception::LandingAdvice advice{};
    bool occupied{};  // in truth
  };

  void CompareCells(const LandingFrame& frame);
  void ComparePlaces(const LandingFrame& frame);
  void CheckDetection(std::size_t at_decision, ApproachVerdict& verdict) const;
  void CheckFalseAlarms(ApproachVerdict& verdict) const;
  void CheckPlaces(ApproachVerdict& verdict) const;
  void CheckDecision(std::size_t at_decision, ApproachVerdict& verdict) const;

  double decision_t_;
  std::vector<Moment> moments_;
  std::int64_t found_{};      // cells: occupied and said to be
  std::int64_t imagined_{};   // empty and said to be occupied
  std::int64_t overlooked_{};
  std::int64_t empty_{};
  std::vector<double> errors_;  // of the objects found, as a share of what is allowed
  std::int64_t misses_{};
  bool ages_right_{true};
  double oldest_s_{0.0};
};

// Flies the rest of the approach.
[[nodiscard]] std::optional<ApproachVerdict> Evaluate(LandingFlight& flight);

}  // namespace aerodt::solutions::aam::flight_simulation::landing_assist
