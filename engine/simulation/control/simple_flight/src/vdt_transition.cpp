#include "aerodt/engine/control/vdt_transition.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <span>
#include <stdexcept>
#include <tuple>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::control {
namespace {

using foundation::numeric::CeilToInteger;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::numeric::Sum;
using foundation::records::Json;
using models::Limit;

// Tilt and rate of one hinge after `dt_s`. The same discrete stopping envelope as the tilt actuator: a reversal slows each
// hinge down on its own before it changes direction.
[[nodiscard]] std::pair<double, double> StepHinge(double position, double rate, double target, double rate_limit,
                                                  double increment, double dt_s) {
  const double error = target - position;
  if (rate == 0.0 && std::abs(error) < 1e-12) return {target, 0.0};
  // So many steps of braking, each slower by one increment, end at the target.
  const double steps = (std::sqrt(1.0 + Quotient(8.0 * std::abs(error), increment * dt_s)) - 1.0) / 2.0;
  const auto n = static_cast<double>(std::max<std::int64_t>(1, CeilToInteger(steps)));
  const double bound = MinOf(rate_limit, std::abs(error) / (n * dt_s) + 0.5 * (n - 1.0) * increment);
  rate = Limit(error > 0 ? bound : -bound, rate - increment, rate + increment);
  return {Limit(position + rate * dt_s, 0.0, 90.0), rate};
}

template <typename Value>
using Names = std::span<const std::pair<Value, std::string_view>>;

template <typename Value>
[[nodiscard]] std::string_view NameIn(Names<Value> names, Value value) {
  return std::find_if(names.begin(), names.end(), [&](const auto& entry) { return entry.first == value; })->second;
}
template <typename Value>
[[nodiscard]] std::optional<Value> ValueIn(Names<Value> names, std::string_view name) {
  const auto found = std::find_if(names.begin(), names.end(), [&](const auto& entry) { return entry.second == name; });
  return found == names.end() ? std::nullopt : std::optional(found->first);
}

constexpr std::pair<TransitionDirection, std::string_view> kDirections[] = {{TransitionDirection::kForward, "forward"},
                                                                            {TransitionDirection::kReverse, "reverse"}};
constexpr std::pair<TransitionMethod, std::string_view> kMethods[] = {
    {TransitionMethod::kAuto, "auto"},       {TransitionMethod::kNacelleLead, "nacelle"},
    {TransitionMethod::kPitchLead, "pitch"}, {TransitionMethod::kHoldAttitude, "attitude"},
    {TransitionMethod::kClimb, "climb"},     {TransitionMethod::kPath, "path"},
    {TransitionMethod::kStaged, "staged"},   {TransitionMethod::kShortStop, "short_stop"}};
constexpr std::pair<TransitionStage, std::string_view> kStages[] = {{TransitionStage::kPitchLead, "pitch_lead"},
                                                                    {TransitionStage::kTiltLead, "tilt_lead"},
                                                                    {TransitionStage::kCapture, "capture"},
                                                                    {TransitionStage::kHold, "hold"},
                                                                    {TransitionStage::kHandover, "handover"}};
constexpr std::pair<FlightHandling, std::string_view> kHandlings[] = {
    {FlightHandling::kCinema, "cinema"}, {FlightHandling::kNormal, "normal"}, {FlightHandling::kSport, "sport"}};

}  // namespace

std::string_view NameOf(TransitionDirection direction) { return NameIn<TransitionDirection>(kDirections, direction); }
std::string_view NameOf(TransitionMethod method) { return NameIn<TransitionMethod>(kMethods, method); }
std::string_view NameOf(TransitionStage stage) { return NameIn<TransitionStage>(kStages, stage); }
std::string_view NameOf(FlightHandling handling) { return NameIn<FlightHandling>(kHandlings, handling); }
std::optional<TransitionDirection> TransitionDirectionNamed(std::string_view name) {
  return ValueIn<TransitionDirection>(kDirections, name);
}
std::optional<TransitionMethod> TransitionMethodNamed(std::string_view name) {
  return ValueIn<TransitionMethod>(kMethods, name);
}
std::optional<FlightHandling> FlightHandlingNamed(std::string_view name) { return ValueIn<FlightHandling>(kHandlings, name); }

NacellePair::NacellePair(double acceleration_deg_s2, int ticks) : acceleration_(acceleration_deg_s2) {
  if (!std::isfinite(acceleration_deg_s2) || acceleration_deg_s2 <= 0.0 || ticks < 1) {
    throw std::invalid_argument("틸트 가속도와 계산 주기를 확인하세요.");
  }
  angles_.resize(static_cast<std::size_t>(ticks));
  rates_.resize(static_cast<std::size_t>(ticks));
}

NacelleValues NacellePair::Plan(const NacelleValues& measured_deg, const NacelleValues& target_deg, double rate_limit_deg_s,
                                double interval_s) {
  const double dt_s = interval_s / static_cast<double>(angles_.size());
  const double increment = acceleration_ * dt_s;
  target_ = target_deg;
  NacelleValues angle = measured_deg, rate = rates_.back();
  for (std::size_t i = 0; i < angles_.size(); ++i) {
    std::tie(angle.left, rate.left) = StepHinge(angle.left, rate.left, target_deg.left, rate_limit_deg_s, increment, dt_s);
    std::tie(angle.right, rate.right) = StepHinge(angle.right, rate.right, target_deg.right, rate_limit_deg_s, increment, dt_s);
    angles_[i] = angle;
    rates_[i] = rate;
  }
  return angles_.back();
}

TransitionTuning TransitionTuning::FromRecord(const Json& record) {
  const auto number = [&](std::string_view key) { return record.At(key).AsReal(); };
  TransitionTuning tuning;
  tuning.attitude_handover_s = number("attitude_handover_s");
  tuning.pitch_slew_deg_s = number("pitch_slew_deg_s");
  tuning.short_stop_pitch_slew_deg_s = record.RealIf("short_stop_pitch_slew_deg_s");
  tuning.tilt_lead_deg = number("tilt_lead_deg");
  tuning.pitch_lead_mps = number("pitch_lead_mps");
  if (const auto tilt_deg = record.RealIf("yaw_handover_tilt_deg")) {
    tuning.yaw_handover = YawHandover{*tilt_deg, number("yaw_handover_ground_mps")};
  }
  tuning.climb_height_m = number("climb_height_m");
  tuning.path_height_m = number("path_height_m");
  tuning.path_slope = number("path_slope");
  tuning.vertical_rate_mps = number("vertical_rate_mps");
  tuning.staged_fraction = number("staged_fraction");
  tuning.staged_forward_tilt_deg = number("staged_forward_tilt_deg");
  tuning.staged_return_tilt_deg = number("staged_return_tilt_deg");
  tuning.staged_dwell_s = number("staged_dwell_s");
  tuning.attitude_return_tilt_deg = number("attitude_return_tilt_deg");
  tuning.attitude_return_limit_s = record.RealIf("attitude_return_limit_s");
  tuning.return_deceleration_mps2 = number("return_deceleration_mps2");
  tuning.short_stop_mps2 = number("short_stop_mps2");
  return tuning;
}

void Kp2Transition::Select(TransitionDirection direction, TransitionMethod method) {
  if (direction == TransitionDirection::kForward && method == TransitionMethod::kShortStop) {
    throw std::invalid_argument("출발 또는 복귀 틸트 시나리오를 확인하세요.");
  }
  selected_[static_cast<std::size_t>(direction)] = method;
}

void Kp2Transition::Update(const TransitionState& state, bool cruise, std::optional<double> manual_tilt_deg,
                           const TransitionSpeeds& speeds, double dt_s) {
  if (state.grounded || (manual_tilt_deg && *manual_tilt_deg != 0.0 && *manual_tilt_deg != 90.0)) {
    cruise_ = cruise;
    method_ = TransitionMethod::kAuto;
    handover_left_s_ = 0.0;
    return;
  }
  const bool turned = cruise != cruise_;
  if (turned) {
    entry_attitude_ = {.pitch_rad = state.pitch_rad, .bank_rad = state.roll_rad};
    handover_s_ = tuning_.attitude_handover_s / ResponseFactor();
    handover_left_s_ = handover_s_;
    hold_pitch_ = hold_bank_ = true;
  }
  handover_left_s_ = MaxOf(0.0, handover_left_s_ - dt_s);
  if (handover_left_s_ != 0.0) {
    hold_pitch_ = hold_pitch_ && !guidance.pilot_vertical && std::abs(guidance.pilot_forward) < 0.01;
    hold_bank_ = hold_bank_ && !guidance.pilot_lateral;
  }
  if (!turned && !Active()) return;

  full_speed_mps_ = speeds.full_tilt_mps;
  ground_speed_mps_ = Hypot(state.north_mps, state.east_mps);
  if (turned) {
    cruise_ = cruise;
    method_ = Selected(Direction());
    if (Active()) Begin(state, speeds);
  }
  if (Active()) Advance(state, speeds, dt_s);
}

void Kp2Transition::Begin(const TransitionState& state, const TransitionSpeeds& speeds) {
  const double tilt = state.tilt_deg, forward = state.forward_mps;
  age_s_ = settled_s_ = dwell_s_ = 0.0;
  entry_tilt_deg_ = tilt;
  entry_speed_mps_ = forward;
  entry_height_m_ = state.height_m;
  entry_position_m_ = {state.north_m, state.east_m};
  if (!cruise_ && ground_speed_mps_ > 2.0) {
    track_ = {state.north_mps / ground_speed_mps_, state.east_mps / ground_speed_mps_};
  } else {
    track_ = {std::cos(state.yaw_rad), std::sin(state.yaw_rad)};
  }
  reference_ = entry_attitude_;
  height_goal_m_ = entry_height_m_;
  vertical_overridden_ = false;
  pitch_leads_ = method_ == TransitionMethod::kPitchLead && (cruise_ ? tilt < 3.0 : tilt > 75.0);
  yaw_handed_over_ = !tuning_.yaw_handover || tilt >= tuning_.yaw_handover->tilt_deg;
  stage_speed_mps_ = speeds.start_mps + tuning_.staged_fraction * (full_speed_mps_ - speeds.start_mps);
  stage_tilt_deg_ = cruise_ ? tuning_.staged_forward_tilt_deg : tuning_.staged_return_tilt_deg;
  // Begun beyond the intermediate tilt or speed already, there is nothing to stop at.
  const bool ahead = cruise_ ? tilt < stage_tilt_deg_ + 8.0 && forward < stage_speed_mps_ + 1.0
                             : tilt > stage_tilt_deg_ - 8.0 && forward > stage_speed_mps_ + 1.0;
  intermediate_ = method_ == TransitionMethod::kStaged && ahead;
}

void Kp2Transition::Advance(const TransitionState& state, const TransitionSpeeds& speeds, double dt_s) {
  const double tilt = state.tilt_deg, forward = state.forward_mps;
  age_s_ += dt_s;
  if (!yaw_handed_over_ && ground_speed_mps_ >= tuning_.yaw_handover->ground_mps) {
    yaw_handed_over_ = std::abs(state.yaw_rate_radps) < Radians(15.0) || age_s_ > 16.0;
  }
  if (pitch_leads_) {
    if (cruise_) {
      pitch_leads_ = (forward < tuning_.pitch_lead_mps || ground_speed_mps_ < 0.45 * tuning_.pitch_lead_mps) && age_s_ < 12.0;
    } else {
      pitch_leads_ = forward > 1.05 * full_speed_mps_ && age_s_ < 1.6;
    }
  }
  if (intermediate_) {
    const bool steady = std::abs(forward - stage_speed_mps_) < MaxOf(1.2, 0.12 * stage_speed_mps_) &&
                        std::abs(tilt - stage_tilt_deg_) < 8.0 && std::abs(state.climb_mps) < 0.8;
    dwell_s_ = steady ? dwell_s_ + dt_s : 0.0;
    const bool pilot_goes_on = guidance.pilot_forward * (cruise_ ? 1.0 : -1.0) > 0.8;
    intermediate_ = dwell_s_ < tuning_.staged_dwell_s && age_s_ < 50.0 && !pilot_goes_on;
  }
  if (intermediate_) {
    stage_ = dwell_s_ > 0.0 ? TransitionStage::kHold : TransitionStage::kCapture;
  } else if (pitch_leads_) {
    stage_ = TransitionStage::kPitchLead;
  } else {
    stage_ =
        method_ == TransitionMethod::kNacelleLead && age_s_ < 1.8 ? TransitionStage::kTiltLead : TransitionStage::kHandover;
  }

  bool settled = false;
  if (cruise_) {
    settled = tilt > 88.0 && forward >= MaxOf(full_speed_mps_, 0.88 * speeds.cruise_mps);
  } else {
    // A pilot who already flies the hover does not have to come to a stop first.
    const bool pilot_translates =
        (guidance.pilot_lateral || std::abs(guidance.pilot_forward) > 0.01) && forward <= full_speed_mps_ * 0.67;
    settled = tilt < 1.0 && (ground_speed_mps_ < 0.65 || pilot_translates) &&
              (std::abs(state.climb_mps) < 0.9 || guidance.pilot_vertical);
  }
  settled_s_ = settled ? settled_s_ + dt_s : 0.0;
  if (settled_s_ >= 0.6) method_ = TransitionMethod::kAuto;
}

double Kp2Transition::VerticalGoal(const TransitionState& state, double climb_mps) {
  vertical_overridden_ = vertical_overridden_ || guidance.pilot_vertical;
  if ((method_ != TransitionMethod::kClimb && method_ != TransitionMethod::kPath) || vertical_overridden_) return climb_mps;
  double target = 0.0;
  if (guidance.route_height_m && (guidance.follow_route_height || method_ == TransitionMethod::kPath)) {
    target = *guidance.route_height_m;
  } else if (method_ == TransitionMethod::kClimb) {
    const double share = cruise_ ? 1.0 : SmoothProgress((70.0 - state.tilt_deg) / 52.0);
    target = entry_height_m_ + share * tuning_.climb_height_m;
  } else {
    const double traveled =
        Sum({(state.north_m - entry_position_m_[0]) * track_[0], (state.east_m - entry_position_m_[1]) * track_[1]});
    const double increment = Limit(traveled * tuning_.path_slope, 0.0, tuning_.path_height_m);
    target = entry_height_m_ + (cruise_ ? increment : -increment);
  }
  height_goal_m_ = Limit(target, guidance.lowest_height_m, guidance.highest_height_m);
  // Taper before capture and carry the same height reference through to ordinary flight.
  return Limit(0.63 * (*height_goal_m_ - state.height_m), -tuning_.vertical_rate_mps, tuning_.vertical_rate_mps);
}

double Kp2Transition::TiltTarget(const TransitionState& state, double target_deg, double fraction) const {
  if (cruise_) {
    if (pitch_leads_) return 0.0;
    const double lead = tuning_.tilt_lead_deg;
    if (entry_tilt_deg_ < 3.0) {
      // A headwind raises airspeed before the vehicle moves. Keep the initial tilt small while the low-speed rotors still
      // own yaw.
      fraction *= SmoothProgress(Quotient(ground_speed_mps_, 0.5 * tuning_.pitch_lead_mps));
    }
    double goal = lead + (90.0 - lead) * fraction;
    if (tuning_.yaw_handover && tuning_.yaw_handover->tilt_deg != 0.0) {
      goal = yaw_handed_over_ ? MaxOf(tuning_.yaw_handover->tilt_deg, goal) : lead;
    }
    const double ahead = MinOf(target_deg, goal);
    return intermediate_ ? MinOf(ahead, stage_tilt_deg_) : ahead;
  }
  if (intermediate_) return MinOf(entry_tilt_deg_, stage_tilt_deg_);
  switch (method_) {
    case TransitionMethod::kPitchLead:
      return pitch_leads_ ? entry_tilt_deg_ - 4.0 * age_s_ : target_deg;
    case TransitionMethod::kHoldAttitude:
    case TransitionMethod::kClimb:
    case TransitionMethod::kPath: {
      // Retain some forward thrust while the wing still carries the load. A headwind cannot hold the nacelles forward once
      // ground motion has stopped.
      const double minimum_speed = 0.58 * full_speed_mps_;
      const double authority = MinOf((state.forward_mps - minimum_speed) / MaxOf(1.0, entry_speed_mps_ - minimum_speed),
                                     ground_speed_mps_ / MaxOf(2.0, minimum_speed));
      double cap = MinOf(entry_tilt_deg_, tuning_.attitude_return_tilt_deg);
      // The small aircraft must finish rotating upright even if a headwind keeps its indicated progress through the speed
      // corridor unchanged.
      const double hold_s = tuning_.attitude_return_limit_s.value_or(0.0);
      if (hold_s != 0.0) cap *= 1.0 - SmoothProgress((age_s_ - hold_s) / 4.0);
      return cap * Limit(authority, 0.0, 1.0);
    }
    default:
      return target_deg;
  }
}

AttitudeReference Kp2Transition::ShapeAttitude(AttitudeReference wanted, double rotor_pitch_rad, const TransitionState& state,
                                               double climb_mps, bool pilot_turn, double dt_s) {
  const double tilt = state.tilt_deg, forward = state.forward_mps;
  const bool holds_attitude = method_ == TransitionMethod::kHoldAttitude || method_ == TransitionMethod::kClimb;
  // The attitude gives way while the climb rate is off its goal.
  const double tracking = 1.0 - SmoothProgress((std::abs(state.climb_mps - climb_mps) - 0.18) / 0.65);
  double pitch = wanted.pitch_rad, bank = wanted.bank_rad;
  if (cruise_) {
    const bool nacelles_lead = method_ == TransitionMethod::kNacelleLead;
    if (pitch_leads_) {
      pitch = rotor_pitch_rad;
    } else if ((nacelles_lead || holds_attitude) && !guidance.pilot_vertical) {
      const double start = nacelles_lead ? 0.55 : 0.70;
      double release = SmoothProgress((Quotient(forward, full_speed_mps_) - start) / (1.0 - start));
      if (!yaw_handed_over_) release = MaxOf(release, 0.20 * SmoothProgress((age_s_ - 5.0) / 4.0));
      // Keep the captured pitch near the horizontal reference at low airspeed.
      const double capture = Limit(entry_attitude_.pitch_rad, Radians(-3.0), Radians(3.0));
      pitch += tracking * (1.0 - release) * (capture - pitch);
    }
  } else if (method_ == TransitionMethod::kPitchLead && pitch_leads_) {
    pitch += Radians(0.7) * std::sin(1.96 * age_s_);
  } else if (holds_attitude && !guidance.pilot_vertical) {
    const double weight = 0.83 * SmoothProgress((tilt - 4.0) / 45.0);
    pitch += tracking * weight * (entry_attitude_.pitch_rad - pitch);
  }
  if (holds_attitude && !(pilot_turn || guidance.pilot_lateral)) {
    // Recede as hover position hold needs to make lateral corrections.
    const double share = cruise_ ? 1.0 - SmoothProgress((Quotient(forward, full_speed_mps_) - 0.8) / 0.35)
                                 : SmoothProgress(tilt / 50.0);
    bank += 0.6 * share * (Limit(entry_attitude_.bank_rad, Radians(-2.0), Radians(2.0)) - bank);
  }
  double rate = tuning_.pitch_slew_deg_s;
  if (method_ == TransitionMethod::kShortStop) rate = tuning_.short_stop_pitch_slew_deg_s.value_or(rate);
  rate = Radians(rate * ResponseFactor());
  reference_.pitch_rad += Limit(pitch - reference_.pitch_rad, -rate * dt_s, rate * dt_s);
  const double bank_step = 2.5 * rate * dt_s;
  reference_.bank_rad += Limit(bank - reference_.bank_rad, -bank_step, bank_step);
  return reference_;
}

AttitudeReference Kp2Transition::HandoverAttitude(AttitudeReference wanted) const {
  if (handover_left_s_ == 0.0) return wanted;
  // A smoothstep starts and ends with zero slope. A pilot input releases its axis for the rest of this handover, including
  // after the stick returns to centre.
  const double held = SmoothProgress(handover_left_s_ / handover_s_);
  if (hold_pitch_) wanted.pitch_rad += held * (entry_attitude_.pitch_rad - wanted.pitch_rad);
  if (hold_bank_) wanted.bank_rad += held * (entry_attitude_.bank_rad - wanted.bank_rad);
  return wanted;
}

double Kp2Transition::ResponseFactor() const {
  switch (guidance.handling) {
    case FlightHandling::kCinema:
      return 0.78;
    case FlightHandling::kSport:
      return 1.18;
    default:
      return 1.0;
  }
}

double Kp2Transition::DecelerationMps2(TransitionMethod method) const {
  double factor = 1.0;
  switch (method) {
    case TransitionMethod::kPitchLead:
      factor = 1.05;
      break;
    case TransitionMethod::kHoldAttitude:
      factor = 0.76;
      break;
    case TransitionMethod::kClimb:
      factor = 0.85;
      break;
    case TransitionMethod::kPath:
      factor = 0.93;
      break;
    case TransitionMethod::kStaged:
      factor = 0.92;
      break;
    default:
      break;
  }
  const double base = method == TransitionMethod::kShortStop ? tuning_.short_stop_mps2 : tuning_.return_deceleration_mps2;
  return base * factor * ResponseFactor();
}

TransitionSnapshot Kp2Transition::Snapshot() const {
  TransitionSnapshot snapshot{.selected = selected_, .running = std::nullopt};
  if (Active()) {
    snapshot.running = {.method = method_, .direction = Direction(), .stage = stage_, .height_goal_m = height_goal_m_};
  }
  return snapshot;
}

void TransitionSnapshot::WriteTo(foundation::records::RecordWriter& record) const {
  for (const auto direction : {TransitionDirection::kForward, TransitionDirection::kReverse}) {
    record.Set(NameOf(direction), NameOf(selected[static_cast<std::size_t>(direction)]));
  }
  record.Set("active", running ? foundation::records::Json(NameOf(running->method)) : nullptr);
  record.Set("direction", running ? foundation::records::Json(NameOf(running->direction)) : nullptr);
  record.Set("stage", running ? foundation::records::Json(NameOf(running->stage)) : nullptr);
  record.SetOrNull("height_goal_m", running ? running->height_goal_m : std::nullopt);
}

}  // namespace aerodt::engine::control
