#pragma once

// The route autopilot of a cockpit: follows the climb and the cruise of the flight plan in heading, height and speed.
//
// In-flight route intent only. The aircraft library of the cockpit owns the motion; it gets a goal and flies there itself.
// The goal is always one the aircraft can fly now: a turn begins before its corner, slows down first where the corner is
// sharp, is never harder than every aircraft of the cockpit can fly, and waits while the aircraft is slow or loses height.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/pilot_vehicle.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/mission/cockpit_motion.hpp"

namespace aerodt::solutions::aam::mission {

using engine::contracts::PilotGuidanceGoal;

// The turn an aircraft holds its height in. Without a word of its flight model it is one that
// every aircraft of the cockpit can fly.
struct TurnLimits {
  double acceleration_mps2{1.25};
  double slowest_mps{47.0};  // through the air; the autopilot flies no slower
};

// What the page and the panel see.
struct AutopilotState {
  bool enabled{};
  std::optional<double> target_speed_mps;  // both only while it flies
  std::optional<std::int64_t> waypoint;    // the point it flies to, counted from 1
  std::string message;
};

class ManualAutopilot {
 public:
  // A straight piece of the route, longer than a metre.
  struct Segment {
    LocalPosition from;
    LocalPosition to;
    double length_m{};  // over the ground
    double speed_mps{};
  };
  // Where a piece meets the next one.
  struct Corner {
    double angle_rad{};  // to the right is positive
    TurnLimits limits;   // with the wind of the turn, so over the ground
  };

  // Reads the legs `climb` and `cruise` of a plan. `origin` is the start point of the cockpit, also for its later flights.
  // From the weather of the plan it knows the wind.
  ManualAutopilot(const foundation::records::Json& plan, const Geodetic& origin, const TurnLimits& turn = {});

  // Joins the route at the nearest piece that is not behind the aircraft. `last` is null before the first sample. Throws
  // std::invalid_argument with the reason for the pilot when it cannot.
  void Engage(const AircraftMotion* last);
  void SetWind(double north, double east) { wind_north_mps_ = north; wind_east_mps_ = east; }
  // Why it cannot be engaged, wherever the route is; null when only that remains to be seen.
  [[nodiscard]] const char* Refusal(const AircraftMotion* last) const;
  void Disable(std::string reason = "AP OFF");

  // Where to fly now, or nothing while it is off. Switches itself off when the pilot takes the stick, when the aircraft gets
  // too slow and before the end of the route.
  [[nodiscard]] std::optional<PilotGuidanceGoal> Update(const AircraftMotion& last, const PilotInput& pilot);
  // Why it goes off with this sample and this stick, wherever the aircraft is; null while it stays on.
  [[nodiscard]] static const char* ReasonToLetGo(const AircraftMotion& last, const PilotInput& pilot);

  [[nodiscard]] AutopilotState State() const;
  [[nodiscard]] bool Enabled() const { return enabled_; }
  [[nodiscard]] const std::string& Reason() const { return reason_; }
  void SetTurn(const TurnLimits& turn) { turn_ = turn; }
  [[nodiscard]] const TurnLimits& Turn() const { return turn_; }
  // The switch and its text as given, without looking at the aircraft.
  void Assume(bool enabled, std::string reason);
  [[nodiscard]] std::size_t Index() const { return index_; }  // the piece it flies on
  [[nodiscard]] const std::vector<Segment>& Segments() const { return segments_; }

 private:
  // The limits of a turn from this direction by this angle.
  [[nodiscard]] TurnLimits OverTheGround(double from_rad, double angle_rad) const;
  [[nodiscard]] Corner CornerAfter(std::size_t index) const;
  [[nodiscard]] double RouteSpeed(double course_rad) const;  // of the plan, and never too slow
  // Slower in a turn and before one. The course is `off_course_rad` beside the direction it flies along.
  [[nodiscard]] double SpeedAt(double share, double along_rad, double off_course_rad) const;
  [[nodiscard]] double HeightAt(const LocalPosition& here, double share, double speed_mps) const;  // downward

  Geodetic origin_;
  TurnLimits turn_;
  double wind_north_mps_{};
  double wind_east_mps_{};
  std::vector<Segment> segments_;
  bool enabled_{};
  std::size_t index_{};
  std::string reason_{"AP OFF"};
};

}  // namespace aerodt::solutions::aam::mission
