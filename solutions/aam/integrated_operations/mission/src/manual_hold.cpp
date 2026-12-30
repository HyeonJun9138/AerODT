#include "aerodt/solutions/aam/mission/manual_hold.hpp"

#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {

using foundation::numeric::ClampOf;
using foundation::numeric::FixedText;
using foundation::numeric::MaxOf;
using foundation::numeric::Radians;

namespace {

[[nodiscard]] double ClimbRate(const AircraftMotion& motion) { return -motion.velocity_ned_mps[2]; }

// Forward and rightward stick, in the aircraft's own frame.
struct Push {
  double forward{};
  double right{};
};

[[nodiscard]] Push TowardsPlace(const Geodetic& target, const AircraftMotion& last) {
  const LocalPosition away = LocalPositionOf(target, last.position);
  const double heading = Radians(last.heading_deg);
  const double cosine = std::cos(heading);
  const double sine = std::sin(heading);
  const double north_mps = last.velocity_ned_mps[0];
  const double east_mps = last.velocity_ned_mps[1];
  const auto stick = [](double error_m, double speed_mps) {
    const double wanted = ClampOf(0.28 * error_m, -ManualHold::kGroundSpeedLimitMps, ManualHold::kGroundSpeedLimitMps);
    return 0.25 * (wanted - speed_mps);
  };
  return {stick(away.north_m * cosine + away.east_m * sine, north_mps * cosine + east_mps * sine),
          stick(-away.north_m * sine + away.east_m * cosine, -north_mps * sine + east_mps * cosine)};
}

}  // namespace

std::string_view NameOf(HoldMode mode) {
  switch (mode) {
    case HoldMode::kAltitude:
      return "altitude";
    case HoldMode::kPosition:
      return "position";
    case HoldMode::kOff:
      break;
  }
  return "off";
}

HoldMode HoldModeOf(std::string_view name) {
  for (const HoldMode mode : {HoldMode::kAltitude, HoldMode::kPosition}) {
    if (name == NameOf(mode)) return mode;
  }
  return HoldMode::kOff;
}

PilotInput HoldStick::Over(PilotInput pilot) const {
  pilot.throttle = throttle.value_or(pilot.throttle);
  if (throttle) pilot.direct_power = false;  // the lever of a hold asks for a height
  pilot.pitch = pitch.value_or(pilot.pitch);
  pilot.roll = roll.value_or(pilot.roll);
  return pilot;
}

ManualHoldState ManualHold::State() const {
  return {mode_, reason_, target_ ? std::optional(target_->altitude_m) : std::nullopt};
}

// ---- engaging and letting go ----

std::optional<std::string> ManualHold::Refusal(HoldMode mode, const AircraftMotion* last, const PilotInput& pilot,
                                               bool ground_locked) {
  if (mode == HoldMode::kOff) return "고도 유지 또는 위치 유지만 걸 수 있습니다";
  if (ground_locked) return "지상 작업 중에는 유지를 걸 수 없습니다";
  if (!last || !last->airborne) return "비행 중에만 유지를 걸 수 있습니다";
  if (MaxOf(MaxOf(std::abs(pilot.roll), std::abs(pilot.pitch)), std::abs(pilot.yaw)) > kStickRelease) {
    return "스틱을 중립으로 놓은 뒤 유지를 거세요";
  }
  if (mode == HoldMode::kPosition) {
    // A wing cannot hold a spot, and neither can a machine still tilted most of the way into being one.
    if (last->mode != FlightMode::kMultirotor || last->tilt_deg > 15) return "위치 유지는 멀티로터 모드에서만 걸 수 있습니다";
    if (last->speed_mps > kEngageSpeedLimitMps) {
      return FixedText(kEngageSpeedLimitMps, 0) + " m/s 이하로 줄인 뒤 위치 유지를 거세요";
    }
  }
  return std::nullopt;
}

void ManualHold::Engage(HoldMode mode, const AircraftMotion* last, const PilotInput& pilot, bool ground_locked) {
  if (const auto refusal = Refusal(mode, last, pilot, ground_locked)) throw std::invalid_argument(*refusal);
  target_ = last->position;
  entry_throttle_ = ClampOf(pilot.throttle, 0, 1);
  // A lever that is the thrust says nothing of the one the hold moves: that one begins where the height is held.
  trim_ = pilot.direct_power ? kLevelLever : entry_throttle_;
  least_ = pilot.direct_power ? kLeastLever : 0.0;
  mode_ = mode;
  reason_ = mode == HoldMode::kAltitude ? "고도 유지" : "위치 유지";
}

void ManualHold::Disable(std::string reason) {
  mode_ = HoldMode::kOff;
  target_.reset();
  reason_ = std::move(reason);
}

const char* ManualHold::ReasonToLetGo(const AircraftMotion& last, const PilotInput& pilot) const {
  if (!last.airborne) return "착지, 유지 해제";
  const bool multirotor = last.mode == FlightMode::kMultirotor;
  if (mode_ == HoldMode::kPosition && !multirotor) return "비행 모드 전환, 유지 해제";
  // Which axes this hold owns, and therefore which ones the pilot touching means they have taken the aircraft back.
  const bool owns_roll = mode_ == HoldMode::kPosition;
  const bool owns_pitch = mode_ == HoldMode::kPosition || !multirotor;
  if ((owns_roll && std::abs(pilot.roll) > kStickRelease) || (owns_pitch && std::abs(pilot.pitch) > kStickRelease)) {
    return "직접 조종 입력, 유지 해제";
  }
  if (OwnsThrottle(last) && std::abs(pilot.throttle - entry_throttle_) > kThrottleRelease) return "스로틀 조작, 유지 해제";
  return nullptr;
}

bool ManualHold::OwnsThrottle(const AircraftMotion& last) const {
  return mode_ == HoldMode::kPosition || last.mode == FlightMode::kMultirotor;
}

// ---- the loops ----

std::optional<HoldStick> ManualHold::Update(const AircraftMotion* last, const PilotInput& pilot, double elapsed_s) {
  if (mode_ == HoldMode::kOff || !last) return std::nullopt;
  if (const char* const reason = ReasonToLetGo(*last, pilot)) {
    Disable(reason);
    return std::nullopt;
  }
  const double step_s = ClampOf(elapsed_s != 0 && std::isfinite(elapsed_s) ? elapsed_s : 0.05, 0.004, 0.5);
  const double climb_error_mps = WantedClimb(*last) - ClimbRate(*last);
  HoldStick stick;
  if (OwnsThrottle(*last)) {
    stick.throttle = Collective(climb_error_mps, step_s);
  } else {
    // A wing changes height with the elevator, and the pilot keeps the throttle, which is how a fixed-wing altitude hold is
    // flown. Nose up is a positive stick: the keyboard's ArrowDown sends pitch +1.
    stick.pitch = ClampOf(0.12 * climb_error_mps, -kAuthority, kAuthority);
  }
  if (mode_ == HoldMode::kPosition) {
    const Push push = TowardsPlace(*target_, *last);
    // Forward is a nose-down stick: the keyboard's ArrowUp, which moves the aircraft forward, sends pitch -1.
    stick.pitch = ClampOf(-push.forward, -kAuthority, kAuthority);
    stick.roll = ClampOf(push.right, -kAuthority, kAuthority);
  }
  return stick;
}

// The climb rate this hold wants, in m/s, positive up.
double ManualHold::WantedClimb(const AircraftMotion& last) const {
  return ClampOf(0.35 * (target_->altitude_m - last.position.altitude_m), -kClimbLimitMps, kClimbLimitMps);
}

double ManualHold::Collective(double climb_error_mps, double step_s) {
  const double raw = trim_ + kClimbGain * climb_error_mps;
  const double output = ClampOf(raw, least_, 1.0);
  // The trim is where the collective has to sit to stay level, and only the aircraft knows it: engaging in a climb hands
  // over one far too high. Measured on the shipped airframe, hover is about 0.135 of the lever and a tenth of lever is worth
  // some thirteen metres a second of climb, so a hold engaged at 0.6 has to travel a very long way, which is why the trim is
  // free to go anywhere in the range rather than being penned in around where the pilot left it.
  //
  // It stops integrating while the collective is against a stop, because a trim that keeps winding up there only has to be
  // unwound afterwards, and that unwinding is exactly the overshoot a pilot reads as hunting.
  if (raw == output) trim_ = ClampOf(trim_ + kClimbTrim * climb_error_mps * step_s, 0.0, 1.0);
  return output;
}

}  // namespace aerodt::solutions::aam::mission
