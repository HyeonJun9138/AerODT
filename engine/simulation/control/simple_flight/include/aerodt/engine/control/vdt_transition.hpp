#pragma once

// How a KP-2 turns its nacelles between hover and wing flight: the motion of the two hinges, and the scenarios a pilot or a
// plan can choose for the way out (forward) and the way back (reverse).
//
// A scenario says which leads, the nacelles, the attitude, the height or the speed. It gives references only: the
// controller still owns stability and allocation. Nacelle angles are degrees from vertical, 0 in hover and 90 on the wing.

#include <array>
#include <cstddef>
#include <limits>
#include <optional>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::control {

using models::NacelleValues;

// A share of the way from 0 to 1 that leaves and reaches the ends without a slope. Outside it stays at the end.
[[nodiscard]] constexpr double SmoothProgress(double share) {
  share = models::Limit(share, 0.0, 1.0);
  return share * share * (3.0 - 2.0 * share);
}

// The motion of both nacelles over one control interval.
//
// It is planned from the measured angles. The allocation uses the end of the plan, and the plant applies the single
// commands in between at its own fixed frequency.
class NacellePair {
 public:
  // One command for each of the plant's `ticks` in a control interval. Throws std::invalid_argument for an acceleration that
  // is not a positive number, and without ticks.
  NacellePair(double acceleration_deg_s2, int ticks);

  // Goes on with the rates the last plan ended with and returns where both nacelles will be at the end. Throws
  // numeric::ZeroDivision for an interval without length, std::invalid_argument for an angle that is not a number and
  // std::overflow_error for an infinite one.
  NacelleValues Plan(const NacelleValues& measured_deg, const NacelleValues& target_deg, double rate_limit_deg_s,
                     double interval_s);

  [[nodiscard]] double AccelerationDegS2() const { return acceleration_; }
  [[nodiscard]] NacelleValues TargetDeg() const { return target_; }
  // One for each tick, as planned last; at rest upright before the first plan.
  [[nodiscard]] const std::vector<NacelleValues>& AnglesDeg() const { return angles_; }
  [[nodiscard]] const std::vector<NacelleValues>& RatesDegS() const { return rates_; }

 private:
  double acceleration_;
  NacelleValues target_;
  std::vector<NacelleValues> angles_;
  std::vector<NacelleValues> rates_;
};

enum class TransitionDirection : std::size_t { kForward, kReverse };
[[nodiscard]] std::string_view NameOf(TransitionDirection direction);  // "forward"
[[nodiscard]] std::optional<TransitionDirection> TransitionDirectionNamed(std::string_view name);

// What leads. Their names for the screen are in the profiles of the package (`transition_modes`).
enum class TransitionMethod {
  kAuto,          // no scenario: the controller's own schedule over airspeed
  kNacelleLead,   // level, the nacelles first
  kPitchLead,     // level, the attitude first
  kHoldAttitude,  // level, with the attitude of the moment it began
  kClimb,         // attitude held, the height may grow
  kPath,          // along a climbing or descending path
  kStaged,        // a stop at an intermediate tilt and speed
  kShortStop,     // the shortest way to a hover; only for the way back
};
[[nodiscard]] std::string_view NameOf(TransitionMethod method);  // "short_stop"
[[nodiscard]] std::optional<TransitionMethod> TransitionMethodNamed(std::string_view name);

enum class TransitionStage { kPitchLead, kTiltLead, kCapture, kHold, kHandover };
[[nodiscard]] std::string_view NameOf(TransitionStage stage);  // "tilt_lead"

// How briskly the aircraft answers its pilot.
enum class FlightHandling { kCinema, kNormal, kSport };
[[nodiscard]] std::string_view NameOf(FlightHandling handling);  // "sport"
[[nodiscard]] std::optional<FlightHandling> FlightHandlingNamed(std::string_view name);

// The numbers of an aircraft's `transition_tuning` that a scenario uses.
struct TransitionTuning {
  // Below this tilt the rotors keep the yaw until the aircraft moves over the ground.
  struct YawHandover {
    double tilt_deg{};
    double ground_mps{};
  };

  double attitude_handover_s{};
  double pitch_slew_deg_s{};
  std::optional<double> short_stop_pitch_slew_deg_s;

  double tilt_lead_deg{};
  double pitch_lead_mps{};
  std::optional<YawHandover> yaw_handover;

  double climb_height_m{};
  double path_height_m{};
  double path_slope{};
  double vertical_rate_mps{};

  double staged_fraction{};  // of the way from the first tilting speed to the full one
  double staged_forward_tilt_deg{};
  double staged_return_tilt_deg{};
  double staged_dwell_s{};

  double attitude_return_tilt_deg{};
  std::optional<double> attitude_return_limit_s;  // from then on the nacelles go upright whatever the airspeed says

  double return_deceleration_mps2{};
  double short_stop_mps2{};

  // Throws records::MissingField for a number that is not there.
  [[nodiscard]] static TransitionTuning FromRecord(const foundation::records::Json& record);
};

// What a scenario sees of the aircraft at one control step.
struct TransitionState {
  bool grounded{false};
  double tilt_deg{};     // mean of both front nacelles
  double forward_mps{};  // through the air, along the body
  double north_mps{};    // over the ground
  double east_mps{};
  double climb_mps{};
  double north_m{};
  double east_m{};
  double height_m{};
  double roll_rad{};
  double pitch_rad{};
  double yaw_rad{};
  double yaw_rate_radps{};
};

// The airspeeds the controller converts at: tilting begins, the wing carries, cruise.
struct TransitionSpeeds {
  double start_mps{};
  double full_tilt_mps{};
  double cruise_mps{};
};

struct AttitudeReference {
  double pitch_rad{};
  double bank_rad{};
};

// What a flight shows of its scenarios.
struct TransitionSnapshot {
  // Of the scenario that runs.
  struct Running {
    TransitionMethod method{};
    TransitionDirection direction{};
    TransitionStage stage{};
    std::optional<double> height_goal_m;
  };

  std::array<TransitionMethod, 2> selected{};  // by TransitionDirection
  std::optional<Running> running;

  void WriteTo(foundation::records::RecordWriter& record) const;
};

class Kp2Transition {
 public:
  // What the pilot and the route say, to be set before each `Update`.
  struct Guidance {
    FlightHandling handling{FlightHandling::kNormal};
    double lowest_height_m{4.0};
    double highest_height_m{std::numeric_limits<double>::infinity()};
    std::optional<double> route_height_m;            // where the route wants the aircraft now
    bool follow_route_height{false};                 // the climbing scenario follows it as well, not only the path
    std::optional<double> forward_rate_limit_deg_s;  // of the nacelles on the way out, for the controller
    bool pilot_vertical{false};                      // a hand on the climb, or on the bank
    bool pilot_lateral{false};
    double pilot_forward{0.0};  // stick, -1 to 1
  };

  explicit Kp2Transition(const TransitionTuning& tuning) : tuning_(tuning) {}

  // The scenario for the next turn in this direction. Throws std::invalid_argument for a short stop on the way out.
  void Select(TransitionDirection direction, TransitionMethod method);
  [[nodiscard]] TransitionMethod Selected(TransitionDirection direction) const {
    return selected_[static_cast<std::size_t>(direction)];
  }

  // One control step. `cruise` is whether the flight wants the wing; a change of it begins the selected scenario. A pilot who
  // holds the nacelles somewhere in between (`manual_tilt_deg`) ends it, and so do the wheels on the ground.
  void Update(const TransitionState& state, bool cruise, std::optional<double> manual_tilt_deg, const TransitionSpeeds& speeds,
              double dt_s);

  // These three give the references of the running scenario. The controller asks for them only while there is one.
  // The climb rate: that of the scenario's height, or `climb_mps` as asked for.
  [[nodiscard]] double VerticalGoal(const TransitionState& state, double climb_mps);
  // The tilt, no further forward than the controller's `target_deg`. `fraction` is the share of the speed corridor flown.
  [[nodiscard]] double TiltTarget(const TransitionState& state, double target_deg, double fraction) const;
  // The attitude, slewed. `rotor_pitch_rad` is what the rotors alone would need.
  AttitudeReference ShapeAttitude(AttitudeReference wanted, double rotor_pitch_rad, const TransitionState& state,
                                  double climb_mps, bool pilot_turn, double dt_s);
  // Starts the new references at the attitude actually flown, including after a reversal halfway. It goes on without a
  // scenario for as long as `HandoverLeftS` says.
  [[nodiscard]] AttitudeReference HandoverAttitude(AttitudeReference wanted) const;

  // kAuto while no scenario runs.
  [[nodiscard]] TransitionMethod Method() const { return method_; }
  [[nodiscard]] bool Active() const { return method_ != TransitionMethod::kAuto; }
  [[nodiscard]] bool Cruise() const { return cruise_; }
  [[nodiscard]] TransitionDirection Direction() const {
    return cruise_ ? TransitionDirection::kForward : TransitionDirection::kReverse;
  }
  [[nodiscard]] TransitionStage Stage() const { return stage_; }
  [[nodiscard]] double HandoverLeftS() const { return handover_left_s_; }
  // Whether it is still on its way to, or at, the intermediate tilt, and the speed to hold there.
  [[nodiscard]] bool Intermediate() const { return intermediate_; }
  [[nodiscard]] double StageSpeedMps() const { return stage_speed_mps_; }
  // Whether the pilot has taken the height for the rest of this scenario.
  [[nodiscard]] bool VerticalOverridden() const { return vertical_overridden_; }
  // The height the scenario leaves the aircraft at. The controller sets it while the scenario does not guide the height.
  [[nodiscard]] std::optional<double> HeightGoalM() const { return height_goal_m_; }
  void SetHeightGoalM(std::optional<double> height_m) { height_goal_m_ = height_m; }

  // By how much the handling changes rates and accelerations.
  [[nodiscard]] double ResponseFactor() const;
  [[nodiscard]] double DecelerationMps2() const { return DecelerationMps2(method_); }
  [[nodiscard]] double DecelerationMps2(TransitionMethod method) const;

  [[nodiscard]] const TransitionTuning& Tuning() const { return tuning_; }
  [[nodiscard]] TransitionSnapshot Snapshot() const;

  Guidance guidance;

 private:
  void Begin(const TransitionState& state, const TransitionSpeeds& speeds);
  void Advance(const TransitionState& state, const TransitionSpeeds& speeds, double dt_s);

  TransitionTuning tuning_;
  std::array<TransitionMethod, 2> selected_{TransitionMethod::kAuto, TransitionMethod::kAuto};
  TransitionMethod method_{TransitionMethod::kAuto};
  bool cruise_{false};

  // The handover of the attitude, with or without a scenario.
  AttitudeReference entry_attitude_;
  double handover_s_{};
  double handover_left_s_{};
  bool hold_pitch_{false};
  bool hold_bank_{false};

  // The scenario: where it began, how it is going.
  double entry_tilt_deg_{};
  double entry_speed_mps_{};
  double entry_height_m_{};
  std::array<double, 2> entry_position_m_{};  // north, east
  std::array<double, 2> track_{};             // the direction of the path, as a unit vector
  double full_speed_mps_{};
  double ground_speed_mps_{};
  double age_s_{};
  double settled_s_{};
  double dwell_s_{};
  double stage_speed_mps_{};
  double stage_tilt_deg_{};
  TransitionStage stage_{TransitionStage::kHandover};
  bool pitch_leads_{false};
  bool yaw_handed_over_{false};
  bool intermediate_{false};
  bool vertical_overridden_{false};
  AttitudeReference reference_;
  std::optional<double> height_goal_m_;
};

}  // namespace aerodt::engine::control
