#pragma once

// Two holds a pilot can put on a button: keep this height, keep this spot.
//
// Neither of these is the route autopilot. That one follows the flight plan, and only in fixed-wing cruise above 28 m/s
// within 2 km of the route. These are the holds you reach for when you want the aircraft to stop doing something for a
// moment, and they work where a pilot actually wants them, which is a multirotor sitting over a vertiport waiting for a
// slot.
//
// Both are written as an outer loop on the same stick the pilot writes, rather than through the native guidance input.
// That input is the fixed-wing heading/altitude/speed one the route autopilot uses; a multirotor takes a stick and
// nothing else. Writing the stick has a second virtue: a hold comes off the instant the pilot moves that stick, which is
// the one thing every pilot expects a hold to do, and it needs no agreement with the native side to be true.
//
// Nothing here commands more than a third of the available authority and every loop is rate-limited before it is applied,
// so a hold that is badly trimmed (engaged in a climb, say) drifts and recovers rather than diverging. The gains are
// deliberately soft for the same reason: a hold that takes a few seconds to settle is a hold; one that snaps is a hazard.

#include <optional>
#include <string>
#include <string_view>

#include "aerodt/solutions/aam/mission/cockpit_motion.hpp"

namespace aerodt::solutions::aam::mission {

enum class HoldMode { kOff, kAltitude, kPosition };
[[nodiscard]] std::string_view NameOf(HoldMode mode);      // "altitude"
[[nodiscard]] HoldMode HoldModeOf(std::string_view name);  // kOff for a name that is no hold

// The part of the stick a hold flies. What is empty stays with the pilot.
struct HoldStick {
  std::optional<double> throttle;
  std::optional<double> pitch;
  std::optional<double> roll;

  [[nodiscard]] PilotInput Over(PilotInput pilot) const;
};

// What the page and the panel see.
struct ManualHoldState {
  HoldMode mode{HoldMode::kOff};
  std::string message;
  std::optional<double> altitude_m;  // the height it keeps

  [[nodiscard]] bool Engaged() const { return mode != HoldMode::kOff; }
};

// One hold at a time.
class ManualHold {
 public:
  // How far the throttle must move to count as the pilot taking the height back. Smaller than kStickRelease because a
  // throttle is not spring-centred: it sits where it was left, so any movement at all is deliberate.
  static constexpr double kThrottleRelease = 0.06;
  // The most of the stick a hold may use. A hold keeps an aircraft where it is; it does not fly it. A gentle loop that
  // drifts is a great deal better than a confident one that has a sign wrong.
  static constexpr double kAuthority = 0.35;
  // What a hold is allowed to ask the aircraft for.
  static constexpr double kClimbLimitMps = 2.0;
  // What a position hold may ask for across the ground, and what it may still be engaged at. Both are set by what the
  // aircraft can actually do: measured, a third of the stick, all this loop is allowed, buys 2.6 degrees of body pitch
  // and about 1.5 m/s. Promising more would be a hold that says it has the aircraft and then watches it sail on.
  static constexpr double kGroundSpeedLimitMps = 2.0;
  static constexpr double kEngageSpeedLimitMps = 8.0;
  // Collective per m/s of climb-rate error, and how fast the trim walks under it. Measured rather than guessed: a tenth of
  // the lever is worth about thirteen metres a second on this airframe, so unity gain is near 0.008 and anything like the
  // 0.08 this started at oscillates instead of settling.
  static constexpr double kClimbGain = 0.010;
  static constexpr double kClimbTrim = 0.008;
  // Where the lever of the flight holds the height (manual_bridge.cpp), and the least a hold gives that takes over from a lever
  // that is the thrust: half of what carries the aircraft. With none the motors stop and nothing keeps it upright.
  static constexpr double kLevelLever = 0.10;
  static constexpr double kLeastLever = 0.05;

  // Keeps the height, or the place, the aircraft has now. `last` is null before the first sample. Throws
  // std::invalid_argument with the reason for the pilot when that is not possible; the hold there was stays then.
  void Engage(HoldMode mode, const AircraftMotion* last, const PilotInput& pilot, bool ground_locked = false);
  // Why it cannot be engaged now, for the pilot.
  [[nodiscard]] static std::optional<std::string> Refusal(HoldMode mode, const AircraftMotion* last, const PilotInput& pilot,
                                                          bool ground_locked);
  void Disable(std::string reason = "HOLD OFF");

  // The stick to fly this step with, or nothing to leave the pilot's alone. `elapsed_s` is the length of the last step; 0
  // when nobody measured it.
  [[nodiscard]] std::optional<HoldStick> Update(const AircraftMotion* last, const PilotInput& pilot, double elapsed_s);
  // Why the hold comes off with this sample and this stick, or null while it stays.
  [[nodiscard]] const char* ReasonToLetGo(const AircraftMotion& last, const PilotInput& pilot) const;

  [[nodiscard]] HoldMode Mode() const { return mode_; }
  [[nodiscard]] const std::string& Reason() const { return reason_; }
  [[nodiscard]] const std::optional<Geodetic>& Target() const { return target_; }
  [[nodiscard]] double Trim() const { return trim_; }
  [[nodiscard]] double EntryThrottle() const { return entry_throttle_; }
  [[nodiscard]] ManualHoldState State() const;

 private:
  // Whether the hold moves the lever. On the wing the pilot keeps it.
  [[nodiscard]] bool OwnsThrottle(const AircraftMotion& last) const;
  [[nodiscard]] double WantedClimb(const AircraftMotion& last) const;
  [[nodiscard]] double Collective(double climb_error_mps, double step_s);

  HoldMode mode_{HoldMode::kOff};
  std::string reason_{"HOLD OFF"};
  std::optional<Geodetic> target_;  // there while a hold is on
  double trim_{};
  double entry_throttle_{};
  double least_{};
};

}  // namespace aerodt::solutions::aam::mission
