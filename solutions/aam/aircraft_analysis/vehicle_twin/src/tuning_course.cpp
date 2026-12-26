#include "aerodt/solutions/aam/aircraft_analysis/tuning_course.hpp"

#include <algorithm>
#include <cmath>
#include <exception>
#include <functional>
#include <iterator>
#include <memory>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/problem.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using engine::contracts::VelocityCommand;
using engine::runtime::FlightRegime;
using engine::runtime::FlownKp2;
using engine::runtime::Kp2Observation;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::SumOf;
using foundation::records::Json;

namespace {

using Seen = std::shared_ptr<const Kp2Observation>;
using Flown = std::vector<Seen>;

constexpr VelocityCommand kHold{};
constexpr double kAirborneM = 2.0;
constexpr double kClimbToM = 20.0;

struct CourseFailure {
  std::string_view reason;
};

template <typename Read>
[[nodiscard]] double RootMeanSquare(const Flown& flown, Read read) {
  const double squares = SumOf(flown, [&](const Seen& seen) {
    const double value = read(*seen);
    return value * value;
  });
  return std::sqrt(squares / static_cast<double>(flown.size()));
}
template <typename Read>
[[nodiscard]] double Highest(const Flown& flown, Read read) {
  double highest = read(*flown.front());
  for (const Seen& seen : flown) highest = MaxOf(highest, read(*seen));
  return highest;
}
template <typename Read>
[[nodiscard]] double Lowest(const Flown& flown, Read read) {
  double lowest = read(*flown.front());
  for (const Seen& seen : flown) lowest = MinOf(lowest, read(*seen));
  return lowest;
}
// How much a step was missed by: towards `wanted`, and then back to zero.
template <typename Read>
[[nodiscard]] double AbsoluteError(const Flown& step, double wanted, const Flown& back, Read read) {
  const double during = SumOf(step, [&](const Seen& seen) { return std::fabs(read(*seen) - wanted); });
  const double after = SumOf(back, [&](const Seen& seen) { return std::fabs(read(*seen)); });
  return (during + after) * kCourseStepS;
}
[[nodiscard]] Flown Joined(Flown first, const Flown& second) {
  first.insert(first.end(), second.begin(), second.end());
  return first;
}

[[nodiscard]] double ClimbOf(const Kp2Observation& seen) { return seen.climb_mps; }
[[nodiscard]] auto RateOf(std::size_t axis) {
  return [axis](const Kp2Observation& seen) { return seen.rates_deg_s[axis]; };
}
[[nodiscard]] auto HeightFrom(double height_m) {
  return [height_m](const Kp2Observation& seen) { return seen.altitude_m - height_m; };
}

class Course {
 public:
  explicit Course(FlownKp2& aircraft) : aircraft_(aircraft), seen_(aircraft.Look()) {}

  void Climb();
  void Hover();
  void Transition(bool measured);
  void Cruise();
  void Reconversion();

  std::vector<CourseFigure> figures;
  [[nodiscard]] double TimeS() const { return seen_->time_s; }

 private:
  using Pilot = std::function<VelocityCommand(const Kp2Observation&)>;
  using Until = std::function<bool(const Kp2Observation&, double elapsed_s)>;

  // Flies for a time, or until `until` says so.
  Flown Fly(double seconds, const Pilot& pilot, const Until& until = {});
  Flown Fly(double seconds, const VelocityCommand& command = kHold) {
    return Fly(seconds, [&command](const Kp2Observation&) { return command; });
  }
  void Figure(std::string name, double value) { figures.push_back({std::move(name), value}); }
  [[nodiscard]] double CruiseMps() const { return aircraft_.Controller().Pace().speeds.cruise_mps; }

  FlownKp2& aircraft_;
  Seen seen_;
  bool airborne_{false};
};

Flown Course::Fly(double seconds, const Pilot& pilot, const Until& until) {
  Flown flown;
  double elapsed = 0.0;
  while (elapsed < seconds) {
    const VelocityCommand command = pilot(*seen_);
    try {
      seen_ = aircraft_.Fly(command, kCourseStepS);
    } catch (const std::exception& problem) {
      if (!foundation::records::IsOneOf(problem, {foundation::records::ProblemKind::kRuntime})) throw;
      throw CourseFailure{"diverged"};
    }
    elapsed += kCourseStepS;
    flown.push_back(seen_);
    airborne_ = airborne_ || seen_->altitude_m > kAirborneM;
    if (airborne_ && seen_->grounded) throw CourseFailure{"ground"};
    if (std::fabs(seen_->roll_deg) > 75 || std::fabs(seen_->pitch_deg) > 60) throw CourseFailure{"attitude"};
    if (until && until(*seen_, elapsed)) break;
  }
  return flown;
}

void Course::Climb() {
  const Pilot climb = [](const Kp2Observation& seen) {
    return VelocityCommand{.climb_mps = MaxOf(-1.5, MinOf(2.0, 0.8 * (kClimbToM - seen.altitude_m)))};
  };
  Fly(40.0, climb, [](const Kp2Observation& seen, double) {
    return std::fabs(seen.altitude_m - kClimbToM) < 0.4 && std::fabs(seen.climb_mps) < 0.3;
  });
  if (std::fabs(seen_->altitude_m - kClimbToM) > 3.0) throw CourseFailure{"climb"};
  Fly(3.0);
}

void Course::Hover() {
  // Climb-rate step up and back.
  const Flown up = Fly(4.0, {.climb_mps = 1.5}), back = Fly(4.0);
  Figure("hover_climb_iae", AbsoluteError(up, 1.5, back, ClimbOf));
  Figure("hover_climb_overshoot_mps", MaxOf(0.0, Highest(up, ClimbOf) - 1.5) + MaxOf(0.0, -Lowest(back, ClimbOf)));
  // Forward speed step along the nose and back to rest.
  const double heading = foundation::numeric::Radians(seen_->heading_deg);
  const double north = std::cos(heading), east = std::sin(heading);
  const double height = seen_->altitude_m;
  const auto along = [&](const Kp2Observation& seen) { return seen.north_mps * north + seen.east_mps * east; };
  const Flown go = Fly(6.0, {.north_mps = 4.0 * north, .east_mps = 4.0 * east}), stop = Fly(6.0);
  Figure("hover_speed_iae", AbsoluteError(go, 4.0, stop, along));
  const Flown step = Joined(go, stop);
  Figure("hover_step_height_rms_m", RootMeanSquare(step, HeightFrom(height)));
  Figure("hover_step_pitch_rate_dps", RootMeanSquare(step, RateOf(1)));
  // Yaw-rate step.
  const Flown turn = Fly(3.0, {.yaw_rate_deg_s = 15.0}), rest = Fly(4.0);
  Figure("hover_yaw_iae", AbsoluteError(turn, 15.0, rest, RateOf(2)));
  // Hold still, in whatever wind there is.
  const Seen from = seen_;
  const Flown hold = Fly(6.0);
  Figure("hover_position_rms_m", RootMeanSquare(hold, [&](const Kp2Observation& seen) {
           return Hypot(seen.north_m - from->north_m, seen.east_m - from->east_m);
         }));
  Figure("hover_height_rms_m", RootMeanSquare(hold, HeightFrom(from->altitude_m)));
  Figure("hover_rate_dps", RootMeanSquare(hold, [](const Kp2Observation& seen) {
           return Hypot(seen.rates_deg_s[0], seen.rates_deg_s[1]);
         }));
}

void Course::Transition(bool measured) {
  const double height = seen_->altitude_m, cruise = CruiseMps();
  aircraft_.SetCruise(true);
  const Flown flown = Fly(110.0, [](const Kp2Observation&) { return kHold; }, [&](const Kp2Observation& seen, double) {
    return seen.regime == FlightRegime::kCruise && seen.aero.airspeed_mps >= 0.95 * cruise;
  });
  if (flown.back()->regime != FlightRegime::kCruise) throw CourseFailure{"conversion"};
  if (!measured) return;
  Figure("transition_height_rms_m", RootMeanSquare(flown, HeightFrom(height)));
  Figure("transition_height_max_m",
         Highest(flown, [&](const Kp2Observation& seen) { return std::fabs(seen.altitude_m - height); }));
  Figure("transition_pitch_rate_dps", RootMeanSquare(flown, RateOf(1)));
  Figure("transition_time_s", static_cast<double>(flown.size()) * kCourseStepS);
}

void Course::Cruise() {
  const double cruise = CruiseMps();
  Fly(4.0);
  const double height = seen_->altitude_m;
  const Flown hold = Fly(6.0);
  Figure("cruise_height_rms_m", RootMeanSquare(hold, HeightFrom(height)));
  Figure("cruise_speed_rms_mps",
         RootMeanSquare(hold, [&](const Kp2Observation& seen) { return seen.aero.airspeed_mps - cruise; }));
  const double rate = 0.05 * cruise;
  const Flown up = Fly(6.0, {.climb_mps = rate}), level = Fly(8.0);
  Figure("cruise_climb_iae", Quotient(AbsoluteError(up, rate, level, ClimbOf), rate));
  const double turn_height = seen_->altitude_m;
  const double turn_rate = foundation::numeric::Degrees(Quotient(1.5, cruise));
  Flown turn = Fly(10.0, {.yaw_rate_deg_s = turn_rate});
  const Flown flown = Joined(std::move(turn), Fly(8.0));
  Figure("cruise_turn_height_rms_m", RootMeanSquare(flown, HeightFrom(turn_height)));
  Figure("cruise_sideslip_deg", RootMeanSquare(flown, [](const Kp2Observation& seen) { return seen.aero.beta_deg; }));
  Figure("cruise_roll_rate_dps", RootMeanSquare(flown, RateOf(0)));
}

void Course::Reconversion() {
  const double height = seen_->altitude_m;
  aircraft_.SetCruise(false);
  std::optional<double> still_since;
  const Flown flown = Fly(150.0, [](const Kp2Observation&) { return kHold; }, [&](const Kp2Observation& seen, double elapsed) {
    const bool still =
        seen.front_tilt_deg > 89 && Hypot(seen.north_mps, seen.east_mps) < 0.6 && std::fabs(seen.climb_mps) < 0.35;
    if (!still) {
      still_since.reset();
      return false;
    }
    if (!still_since) still_since = elapsed;
    return elapsed - *still_since >= 2.0;
  });
  if (flown.back()->front_tilt_deg <= 89) throw CourseFailure{"reconversion"};
  Figure("reconversion_height_rms_m", RootMeanSquare(flown, HeightFrom(height)));
  Figure("reconversion_height_max_m",
         Highest(flown, [&](const Kp2Observation& seen) { return std::fabs(seen.altitude_m - height); }));
  Figure("reconversion_pitch_rate_dps", RootMeanSquare(flown, RateOf(1)));
  Figure("reconversion_time_s", static_cast<double>(flown.size()) * kCourseStepS);
}

}  // namespace

std::string_view NameOf(CourseSegment segment) {
  constexpr std::array<std::string_view, kCourseSegments> kNames{"hover", "transition", "cruise", "reconversion"};
  return kNames[static_cast<std::size_t>(segment)];
}

CourseResult FlyCourse(FlownKp2& aircraft, const ChosenSegments& segments, const Json& preset) {
  const auto wanted = [&](CourseSegment segment) { return segments[static_cast<std::size_t>(segment)]; };
  Course course(aircraft);
  if (!preset.IsNull()) aircraft.Controller().ApplyTuning("candidate", aircraft.Controller().CheckTuning(preset));
  std::optional<std::string> failed;
  try {
    course.Climb();
    if (wanted(CourseSegment::kHover)) course.Hover();
    const bool cruise = wanted(CourseSegment::kCruise), reconversion = wanted(CourseSegment::kReconversion);
    if (wanted(CourseSegment::kTransition) || cruise || reconversion) {
      course.Transition(wanted(CourseSegment::kTransition));
      if (cruise) course.Cruise();
      if (reconversion) course.Reconversion();
    }
  } catch (const CourseFailure& failure) {
    failed = std::string(failure.reason);
  }
  return {std::move(course.figures), std::move(failed), foundation::numeric::RoundToDigits(course.TimeS(), 1)};
}

double FloorOf(std::string_view figure) {
  constexpr std::pair<std::string_view, double> kFloors[]{
      {"rms_m", 0.05}, {"max_m", 0.15}, {"_dps", 0.3}, {"_iae", 0.2}, {"_time_s", 2.0}, {"_deg", 0.1}, {"_mps", 0.1}};
  for (const auto& [suffix, floor] : kFloors) {
    if (figure.ends_with(suffix)) return floor;
  }
  return 0.1;
}

double CourseCost(std::span<const CourseFigure> figures, std::span<const CourseFigure> baseline) {
  double total = 0.0, weight = 0.0, worst = 0.0;
  for (const auto& [name, reference] : baseline) {
    const auto found = std::ranges::find(figures, name, &CourseFigure::name);
    if (found == figures.end()) return kFailedCourseCost;
    const double floor = FloorOf(name);
    const double ratio = MaxOf(found->value, floor) / MaxOf(reference, floor);
    const double share = name.ends_with("_time_s") ? 0.3 : 1.0;  // a time counts for less than an error
    total += share * ratio;
    weight += share;
    worst = MaxOf(worst, ratio);
  }
  if (weight == 0.0) return kFailedCourseCost;
  // No part may pay for another: a figure half as bad again as the untuned one's costs extra.
  return total / weight + 2.0 * MaxOf(0.0, worst - 1.5);
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
