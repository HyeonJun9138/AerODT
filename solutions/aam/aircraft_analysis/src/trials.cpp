#include "aerodt/solutions/aam/aircraft_analysis/trials.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <iterator>
#include <span>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using engine::control::VelocityDemand;
using engine::runtime::ElectricFlight;
using engine::runtime::ElectricFlightFailure;
using engine::runtime::ElectricFlightState;
using foundation::math::Vector3;
using foundation::numeric::ClampOf;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using models::electric_lab::ElectricDesign;

namespace {

// ------------------------------------------------------------------------------------------------ what may be chosen

// A number the designer may choose: its name on the screen, what holds when it was left open, and its limits.
struct Choice {
  std::string_view name;
  double otherwise;
  int low;
  int high;

  [[nodiscard]] double Of(const std::optional<double>& chosen) const {
    const double value = chosen.value_or(otherwise);
    if (!(low <= value && value <= high)) {
      throw std::invalid_argument(std::string(name) + ", " + std::to_string(low) + " ~ " + std::to_string(high));
    }
    return value;
  }
};

constexpr Choice kHeight{"height", 20., 5, 90};
constexpr Choice kElevation{"elevation", 0., 0, 4500};
constexpr Choice kTemperature{"temp", 15., -30, 50};
constexpr Choice kCrosswind{"wind", 0., -14, 14};
constexpr Choice kWindSpeed{"wind_speed_mps", 0., 0, 14};
constexpr Choice kWindAzimuth{"wind_azimuth_deg", -90., -180, 180};
constexpr Choice kWindElevation{"wind_elevation_deg", 0., -90, 90};
constexpr Choice kAlpha{"alpha", 4., -12, 22};

constexpr std::string_view kManoeuvreNames[]{"mission", "takeoff", "transition", "cruise", "reverse",
                                             "landing", "oei",     "gust",       "step"};
constexpr std::string_view kStageNames[]{"takeoff",    "transition", "accelerate", "cruise", "reverse",
                                         "decelerate", "landing",    "oei",        "gust",   "step"};
constexpr std::string_view kFailureNames[]{"attitude", "battery", "impact", "touch",   "lift",
                                           "settling", "speed",   "height", "control", "position"};

template <typename Named, std::size_t Count>
[[nodiscard]] std::string_view NameIn(const std::string_view (&names)[Count], Named value) {
  return names[static_cast<std::size_t>(value)];
}

template <typename Named, std::size_t Count>
[[nodiscard]] Named NamedIn(const std::string_view (&names)[Count], std::string_view name, const char* refusal) {
  const auto found = std::find(std::begin(names), std::end(names), name);
  if (found == std::end(names)) throw std::invalid_argument(refusal);
  return static_cast<Named>(found - std::begin(names));
}

// ------------------------------------------------------------------------------------------------ the track

constexpr int kTicksPerSecond = 10;
constexpr double kTickS = .1;

[[nodiscard]] std::vector<TrialStage> StagesOf(Manoeuvre manoeuvre, bool tilts, bool pusher_fails) {
  using enum TrialStage;
  const TrialStage away = tilts ? kTransition : kAccelerate;
  const TrialStage back = tilts ? kReverse : kDecelerate;
  switch (manoeuvre) {
    case Manoeuvre::kMission: return {kTakeoff, away, kCruise, back, kLanding};
    case Manoeuvre::kTakeoff: return {kTakeoff};
    case Manoeuvre::kTransition: return {kTakeoff, away};
    case Manoeuvre::kCruise: return {kTakeoff, away, kCruise};
    case Manoeuvre::kReverse: return {kTakeoff, away, kCruise, back};
    case Manoeuvre::kLanding: return {kTakeoff, kLanding};
    case Manoeuvre::kGust: return {kTakeoff, kGust};
    case Manoeuvre::kStep: return {kTakeoff, kStep};
    case Manoeuvre::kMotorOut: break;
  }
  // A dedicated pusher produces no thrust in hover. Fail it under load and grade the interval after the fault, not the healthy
  // approach to cruise.
  if (pusher_fails) return {kTakeoff, away, kCruise, kMotorOut};
  return {kTakeoff, kMotorOut};
}

// The seconds a stage takes; a landing ends sooner, on the ground.
[[nodiscard]] double LengthOf(TrialStage stage, double height_m, double cruise_mps) {
  switch (stage) {
    case TrialStage::kTakeoff: return 5 + height_m / 3;
    case TrialStage::kTransition:
    case TrialStage::kAccelerate: return 9 + cruise_mps / 2.25;
    case TrialStage::kCruise: return 10;
    case TrialStage::kReverse:
    case TrialStage::kDecelerate: return 9 + cruise_mps / 1.95;
    case TrialStage::kLanding: return 7 + height_m / 2;
    case TrialStage::kGust: return 13;
    case TrialStage::kMotorOut: return 12;
    case TrialStage::kStep: return 14;
  }
  return 0;
}

class FlownTrial {
 public:
  FlownTrial(const ElectricDesign& design, Manoeuvre manoeuvre, const TrialOptions& options)
      : height_m_(kHeight.Of(options.height_m)),
        wind_(WindOf(options)),
        flight_(design, {.wind_ned_mps = wind_.steady_ned_mps, .rho_kgpm3 = DensityOf(options)}),
        start_(flight_.Observe()) {
    const auto& geometry = flight_.Report().geometry;
    const bool tilts = geometry.tilt_count > 0;
    if ((manoeuvre == Manoeuvre::kTransition || manoeuvre == Manoeuvre::kReverse) && !tilts) {
      throw std::invalid_argument("틸트가 있는 형상에서 선택할 수 있습니다.");
    }
    const Choice motors{"motor", 1., 1, static_cast<int>(geometry.motors.size())};
    const double motor = motors.Of(options.motor);
    if (std::trunc(motor) != motor) throw std::invalid_argument("모터 번호를 확인하세요.");
    motor_ = static_cast<int>(motor) - 1;
    pusher_fails_ = manoeuvre == Manoeuvre::kMotorOut && geometry.motors[static_cast<std::size_t>(motor_)].pusher;
    stages_ = StagesOf(manoeuvre, tilts, pusher_fails_);
    run_.manoeuvre = manoeuvre;
  }

  [[nodiscard]] TrialRun Fly() && {
    for (const TrialStage stage : stages_) {
      FlyStage(stage);
      if (failure_) break;
    }
    run_.result = Grade();
    return std::move(run_);
  }

 private:
  [[nodiscard]] double CruiseMps() const { return flight_.Design().cruise_mps; }
  [[nodiscard]] const ElectricFlightState& Last() const { return run_.frames.empty() ? start_ : run_.frames.back().state; }

  void FlyStage(TrialStage stage) {
    const double begun_s = flight_.Time();
    if (stage == TrialStage::kMotorOut) flight_.SetLostDrive(motor_);
    const bool down = stage == TrialStage::kLanding;
    // Back from the cruise it lands where it has come to a stop.
    pad_north_m_ = down && run_.manoeuvre == Manoeuvre::kMission ? Last().north_m : 0.;
    const auto ticks = foundation::numeric::RoundToInteger(LengthOf(stage, height_m_, CruiseMps()) * kTicksPerSecond);
    for (std::int64_t tick = 0; tick < ticks; ++tick) {
      if (stage == TrialStage::kGust) {
        flight_.SetWind(20 <= tick && tick < 65 ? wind_.steady_ned_mps + 7. * wind_.gust_axis : wind_.steady_ned_mps);
      }
      TrialFrame& frame = Advance(stage, DemandAt(stage, tick), down ? 0. : height_m_);
      airborne_ = airborne_ || frame.state.altitude_m > 1.;
      failure_ = FailureOf(frame.state, down);
      if (failure_ || (down && frame.state.grounded)) break;
    }
    run_.segments.push_back({stage, RoundToDigits(begun_s, 2), RoundToDigits(flight_.Time(), 2)});
    if (stage == TrialStage::kTakeoff && !airborne_ && !failure_) failure_ = TrialFailure::kLift;
  }

  [[nodiscard]] VelocityDemand DemandAt(TrialStage stage, std::int64_t tick) const {
    const ElectricFlightState& state = Last();
    VelocityDemand demand;
    switch (stage) {
      case TrialStage::kTransition:
      case TrialStage::kAccelerate:
      case TrialStage::kCruise: demand.north_mps = CruiseMps(); break;
      case TrialStage::kReverse:
      case TrialStage::kDecelerate:
      case TrialStage::kStep: break;
      case TrialStage::kMotorOut:
        if (pusher_fails_) {
          demand.north_mps = CruiseMps();
          break;
        }
        [[fallthrough]];
      case TrialStage::kTakeoff:
      case TrialStage::kLanding:
      case TrialStage::kGust: demand.north_mps = ClampOf(.42 * (pad_north_m_ - state.north_m), -3., 3.); break;
    }
    // The test track follows a northbound centreline. Hold position during vertical phases. A lateral velocity step
    // intentionally leaves the line.
    if (stage == TrialStage::kStep) {
      demand.east_mps = 15 <= tick && tick < 55 ? 3. : 55 <= tick && tick < 95 ? -3. : 0.;
    } else {
      demand.east_mps = ClampOf(-.40 * state.east_m, -4., 4.);
    }
    demand.climb_mps = stage == TrialStage::kLanding ? -MinOf(2., .24 + .75 * state.altitude_m)
                                                     : MinOf(3., MaxOf(-2., (height_m_ - state.altitude_m) * .78));
    return demand;
  }

  TrialFrame& Advance(TrialStage stage, const VelocityDemand& demand, double target_height_m) {
    ElectricFlightState state = flight_.Step(demand, kTickS);
    return run_.frames.emplace_back(TrialFrame{.state = std::move(state),
                                               .stage = stage,
                                               .demand = demand,
                                               .target_height_m = target_height_m,
                                               .wind_ned_mps = flight_.Wind(),
                                               .thrust_n = flight_.Thrust(),
                                               .induced_mps = flight_.Induced()});
  }

  [[nodiscard]] std::optional<TrialFailure> FailureOf(const ElectricFlightState& state, bool landing) const {
    if (state.aborted) {
      return *state.aborted == ElectricFlightFailure::kAttitude ? TrialFailure::kAttitude : TrialFailure::kBattery;
    }
    if (state.impact_mps > 1.5) return TrialFailure::kImpact;
    if (state.grounded && airborne_ && !landing) return TrialFailure::kTouch;
    return std::nullopt;
  }

  // ---- when it has ended

  template <typename Number>
  [[nodiscard]] double Largest(const Number& of) const {
    double largest = of(run_.frames.front());
    for (std::size_t i = 1; i < run_.frames.size(); ++i) largest = MaxOf(largest, of(run_.frames[i]));
    return largest;
  }

  // Grade height while holding the requested altitude. For the stand-alone landing the hover datum is the last second before
  // the descent, never the touchdown.
  [[nodiscard]] std::vector<const TrialFrame*> HeldFrames() const {
    std::vector<const TrialFrame*> held, takeoff;
    for (const TrialFrame& frame : run_.frames) {
      if (frame.stage == TrialStage::kTakeoff) {
        takeoff.push_back(&frame);
      } else if (frame.stage != TrialStage::kLanding) {
        held.push_back(&frame);
      }
    }
    if (!held.empty()) return held;
    return {takeoff.end() - static_cast<std::ptrdiff_t>(std::min<std::size_t>(takeoff.size(), kTicksPerSecond)), takeoff.end()};
  }

  // The mean of the last three seconds of the cruise, or of the flight without its pusher.
  [[nodiscard]] std::optional<double> SustainedSpeed() const {
    const TrialStage graded = pusher_fails_ ? TrialStage::kMotorOut : TrialStage::kCruise;
    std::vector<double> speeds;
    for (const TrialFrame& frame : run_.frames) {
      if (frame.stage == graded) speeds.push_back(frame.state.north_mps);
    }
    if (speeds.empty()) return std::nullopt;
    const std::size_t count = std::min<std::size_t>(speeds.size(), 3 * kTicksPerSecond);
    return foundation::numeric::Sum(std::span(speeds).last(count)) / static_cast<double>(count);
  }

  [[nodiscard]] TrialResult Grade() const {
    const ElectricFlightState& last = Last();
    const std::vector<const TrialFrame*> held = HeldFrames();
    TrialResult result{
        .failure = failure_,
        .duration_s = last.time_s,
        .energy_wh = last.energy_wh,
        .peak_deg = Largest([](const TrialFrame& frame) {
          return MaxOf(std::fabs(frame.state.pitch_deg), std::fabs(frame.state.roll_deg));
        }),
        .height_rms_m = std::sqrt(foundation::numeric::SumOf(held, [&](const TrialFrame* frame) {
                                    return foundation::numeric::Power(frame->state.altitude_m - height_m_, 2);
                                  }) / static_cast<double>(held.size())),
        .max_speed_mps = Largest([](const TrialFrame& frame) { return frame.state.speed_mps; }),
        .cruise_mps = SustainedSpeed(),
        .battery_pct = last.battery_pct,
        .max_power_kw = Largest([](const TrialFrame& frame) { return frame.state.power_kw; }),
        .impact_mps = last.impact_mps,
        .drift_m = last.east_m,
        .cross_m = Largest([](const TrialFrame& frame) { return std::fabs(frame.state.east_m); }),
        .peak_load = Largest([](const TrialFrame& frame) { return frame.state.saturation; })};
    if (last.grounded && run_.frames.back().stage == TrialStage::kLanding) {
      result.pad_error_m = Hypot(last.north_m - pad_north_m_, last.east_m);
    }
    if (!result.failure) result.failure = Shortcoming(result, held);
    return result;
  }

  // What is wrong with a trial that was flown to its end.
  [[nodiscard]] std::optional<TrialFailure> Shortcoming(const TrialResult& result,
                                                        std::span<const TrialFrame* const> held) const {
    if (stages_.back() == TrialStage::kLanding && !Last().grounded) return TrialFailure::kSettling;
    const double cruise = CruiseMps();
    if (result.cruise_mps && !(.90 * cruise <= *result.cruise_mps && *result.cruise_mps <= 1.10 * cruise)) {
      return TrialFailure::kSpeed;
    }
    if (result.height_rms_m > MaxOf(1., height_m_ * .1)) return TrialFailure::kHeight;
    if (run_.manoeuvre == Manoeuvre::kMotorOut) {
      const auto turned = [](const TrialFrame* frame) {
        return std::fabs(foundation::numeric::FloorModulo(frame->state.heading_deg + 180, 360.) - 180) > 35;
      };
      if (result.peak_deg > 25 || std::any_of(held.begin(), held.end(), turned)) return TrialFailure::kControl;
    }
    if ((result.pad_error_m && *result.pad_error_m > 1.) || (run_.manoeuvre != Manoeuvre::kStep && result.cross_m > 5.)) {
      return TrialFailure::kPosition;
    }
    return std::nullopt;
  }

  double height_m_;
  TrialWind wind_;
  ElectricFlight flight_;
  ElectricFlightState start_;
  int motor_{};
  bool pusher_fails_{};
  std::vector<TrialStage> stages_;

  TrialRun run_;
  double pad_north_m_{};
  bool airborne_{};
  std::optional<TrialFailure> failure_;
};

}  // namespace

// ------------------------------------------------------------------------------------------------ what is chosen

double DensityOf(const TrialOptions& options) {
  const double elevation_m = kElevation.Of(options.elevation_m);
  return models::electric_lab::AirDensity(elevation_m, kTemperature.Of(options.temperature_c));
}

TrialWind WindOf(const TrialOptions& options) {
  if (!options.wind_speed_mps && !options.wind_azimuth_deg && !options.wind_elevation_deg) {
    return {.steady_ned_mps = {0., kCrosswind.Of(options.crosswind_mps), 0.}, .gust_axis = {0., 1., 0.}};
  }
  const double speed = kWindSpeed.Of(options.wind_speed_mps);
  const double azimuth = Radians(kWindAzimuth.Of(options.wind_azimuth_deg));
  const double elevation = Radians(kWindElevation.Of(options.wind_elevation_deg));
  // Angles name the source. Wind from the front blows south.
  const auto along = [](double share) { return std::fabs(share) < 1e-12 ? 0. : share; };
  const Vector3 axis{along(-std::cos(azimuth) * std::cos(elevation)), along(-std::sin(azimuth) * std::cos(elevation)),
                     along(std::sin(elevation))};
  return {.steady_ned_mps = speed * axis, .gust_axis = axis};
}

// ------------------------------------------------------------------------------------------------ the tunnel

Examination Examine(const ElectricDesign& design, const TrialOptions& options) {
  Examination examination{.report = models::electric_lab::ReportOf(design, DensityOf(options))};
  const Choice speeds{"speed", design.cruise_mps, 0, 125};
  const double speed_mps = speeds.Of(options.speed_mps);
  examination.tunnel = engine::simulation::SweepOf(design, examination.report, speed_mps, kAlpha.Of(options.alpha_deg));
  examination.gains = engine::control::GainsOf(design, examination.report.geometry.inertia_kgm2);
  return examination;
}

foundation::records::Json Examination::ToRecord() const {
  foundation::records::Json record = report.ToRecord();
  record.AsRecord().Append("tunnel", tunnel.ToRecord());
  record.AsRecord().Append("gains", gains.ToRecord());
  return record;
}

// ------------------------------------------------------------------------------------------------ a trial

std::string_view NameOf(Manoeuvre manoeuvre) { return NameIn(kManoeuvreNames, manoeuvre); }
std::string_view NameOf(TrialStage stage) { return NameIn(kStageNames, stage); }
std::string_view NameOf(TrialFailure failure) { return NameIn(kFailureNames, failure); }

Manoeuvre ManoeuvreNamed(std::string_view name) {
  return NamedIn<Manoeuvre>(kManoeuvreNames, name, "시험 항목을 선택하세요.");
}
TrialStage TrialStageNamed(std::string_view name) {
  return NamedIn<TrialStage>(kStageNames, name, "a trial has no such stage");
}
TrialFailure TrialFailureNamed(std::string_view name) {
  return NamedIn<TrialFailure>(kFailureNames, name, "a trial does not fail like this");
}

double TrialFrame::AirspeedMps() const {
  return Hypot(state.north_mps - wind_ned_mps.x, state.east_mps - wind_ned_mps.y, state.climb_mps + wind_ned_mps.z);
}

double TrialFrame::TargetSpeedMps() const { return Hypot(demand.north_mps, demand.east_mps); }

TrialRun FlyTrial(const ElectricDesign& design, Manoeuvre manoeuvre, const TrialOptions& options) {
  return FlownTrial(design, manoeuvre, options).Fly();
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
