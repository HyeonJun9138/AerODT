#pragma once

// The control law that flies a KP-2 from its wheels into a hover, onto the wing and back.
//
// In every control step it takes what the plant measured and a velocity to fly, and answers the angles of both front
// nacelles, a thrust for each rotor and a deflection for each control surface. The references come from the pilot or the
// route and from the conversion scenario (vdt_transition.hpp), the moments from the attitude law of SimpleFlight, and all
// seven actuators from one bounded solve for the forces and moments that are wanted.
//
// An aircraft's control profile (`Kp2LawProfile`) says how it is flown. A part that it leaves out is a behaviour this
// aircraft does not have. A tuning preset (`TuningPreset`) puts other numbers in the place of some of them for one flight.
//
// Nacelle angles are degrees from vertical: 0 in a hover, 90 on the wing. Body axes point forward, right and down.

#include <array>
#include <cstddef>
#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "aerodt/engine/control/vdt_transition.hpp"
#include "aerodt/engine/simulation/vdt_electric.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::control {

using foundation::math::Vector3;

// ---- the actuators ------------------------------------------------------------------------------------------------------

// Front right, rear left, front left, rear right. The front pair tilts, the rear pair only lifts.
inline constexpr std::size_t kRotorCount = 4;
using RotorValues = std::array<double, kRotorCount>;
// Ailerons, left and right ruddervator, each as a share of its travel, -1 to 1.
using SurfaceValues = std::array<double, models::kControlSurfaceCount>;
using SurfaceSlopes = std::array<models::Kp2AircraftModel::AxisSlopes, models::kControlSurfaceCount>;

// The rotors, then the surfaces.
inline constexpr std::size_t kActuatorCount = kRotorCount + models::kControlSurfaceCount;
using ActuatorValues = std::array<double, kActuatorCount>;
// Three forces and the three moments about the same axes, forward, right and down.
using Wrench = std::array<double, 6>;
using ActuatorEffects = std::array<Wrench, kActuatorCount>;

struct WrenchSolution {
  ActuatorValues actuators{};
  bool solved{};
};

// The actuators whose effects come closest to a wrench: rotors from 0 to 1, surfaces from -1 to 1.
[[nodiscard]] WrenchSolution SolveWrench(const ActuatorEffects& effects, const Wrench& target);

// `value`, moved towards `target` by at most `step`.
[[nodiscard]] constexpr double Approach(double value, double target, double step) {
  return value + models::Limit(target - value, -step, step);
}

// Two values between which something fades in: nothing at `start`, everything from `full` on.
struct FadeWindow {
  double start{};
  double full{};

  // Throws numeric::ZeroDivision for a window without width.
  [[nodiscard]] double Share(double value) const {
    return SmoothProgress(foundation::numeric::Quotient(value - start, full - start));
  }
};

// ---- after a touchdown --------------------------------------------------------------------------------------------------

// After a touchdown the rotors are not cut at once (2026-12-03 user request: the landing's rotor speeds and sound). The
// collective comes down onto the wheels over kGroundLowerS from at most kGroundLoadShare of the weight, the rotors run at
// ground idle (kGroundIdleShare of the weight in thrust, about 35% of the hover speed) for kGroundIdleS, and then the drives
// let them go and they wind down on their own drag, as they did at once before.
inline constexpr double kGroundLowerS = 1.5;
inline constexpr double kGroundIdleS = 5.0;
inline constexpr double kGroundLoadShare = 0.85;
inline constexpr double kGroundIdleShare = 0.12;

// How the tail holds an aircraft on unbraked gear in the wind.
struct GroundWindTrim {
  // Both ruddervators push the nose down, over the airspeed along the body.
  struct NoseDown {
    FadeWindow airspeed_mps;
    double tail_norm{};
  };
  // After the rotors have wound down a crosswind can still exhaust the grip. This steers into the wind again.
  struct Realignment {
    FadeWindow error_deg;
    double full_wind_mps{};
  };
  // Steers as drag and side force use up the grip of the tires.
  struct Crossload {
    FadeWindow friction_share;
    double heading_gain{};
    double yaw_damping_s{};
    bool lateral_only{false};  // the side force alone counts
  };

  FadeWindow wind_mps;  // from a gentle steering to the full one; the nose goes down over the same numbers
  double tail_norm{};
  double full_updraft_mps{};
  double low_gain{};
  double unload_start{};  // share of the weight the wing carried at touchdown
  double unload_full{};
  double unloaded_gain{};
  double yaw_damping_s{};
  double side_trim_fade_mps{0.0};           // over which the side-force trim hands over to the steering
  std::optional<double> idle_floor_ratio;   // rotors go below ground idle as the gear needs grip, down to this share of it
  std::optional<NoseDown> preflight;        // before the first launch
  std::optional<Realignment> realignment;
  std::optional<Crossload> crossload;

  [[nodiscard]] static GroundWindTrim FromRecord(const foundation::records::Json& record);
};

// ---- the numbers a tuning preset may change -----------------------------------------------------------------------------

inline constexpr std::size_t kFlightHandlingCount = 3;

struct ControlGains {
  double attitude_radps{};  // bandwidth of roll and pitch
  double yaw_radps{};
  double damping{};
  double velocity_gain{};  // horizontal acceleration for each m/s of error
  double vertical_gain{};
  double tilt_rate_deg_s{};  // of the nacelles

  // Throws records::MissingField for one that is not there.
  [[nodiscard]] static ControlGains FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The control law's fixed numbers. Without a preset each keeps the value it was written with before 2026-11-27, so the
// default flight is unchanged.
struct ControlLimits {
  double pitch_limit_rad{0.38};  // attitude reference limits (wing-borne; see hover_pitch_limit_rad)
  double bank_limit_rad{0.48};
  double pedal_sideslip_limit_rad{foundation::numeric::Radians(9.0)};  // full sport pedal at wing-borne speed
  double lateral_accel_mps2{3.5};                                      // horizontal side-acceleration request
  double climb_accel_mps2{4.0};                                        // vertical acceleration request, up / down
  double sink_accel_mps2{3.0};
  double altitude_hold_gain_per_s{0.65};  // captured-height hold
  double altitude_hold_rate_mps{2.0};
  double tilt_floor_deg{14.0};  // nacelle schedule: floor + span x conversion progress
  double tilt_span_deg{76.0};
  double lift_tilt_span_deg{100.0};  // ... and the wing-lift limit on it
  // Added 2026-11-28. Each default is the literal it replaces, or a value that turns it off.
  double position_hold_gain_per_s{0.32};  // hands-off hover position hold
  double wing_climb_slew_mps2{4.0};       // wing-borne manual climb reference slew, onset and level-off
  // Allocator weight on vertical force once wing-borne (per weight; forward force has 1 and moments 15 per weight x half
  // span), blended in with conversion progress x sin(tilt) while cruise is requested (a hover-mode manual tilt keeps 3). The
  // wing trims the fixed lift rotors near zero thrust; a lower weight leaves a small lift excess to the inverse lift law
  // instead of cancelling it with ruddervator down-force and front thrust.
  double wing_vertical_weight{3.0};
  double blade_fraction_max{0.8};  // top of the variable-pitch blade schedule, share of the blade range
  // Automatic cruise only: a turn that needs more than this lateral acceleration lowers a speed limit once the aircraft has
  // reached 0.92 x cruise after the conversion. The limit drops at once and recovers at the release rate. The speed reference
  // follows it but never goes below 1.2 x full_tilt_mps, so after a tight turn it stays at that floor until the limit climbs
  // past it. 100 never acts.
  double turn_speed_accel_mps2{100.0};
  double turn_speed_release_mps2{0.5};
  double turn_margin_min_tilt_deg{65.0};  // above this tilt a turn relaxes on low airspeed or sink
  // Ride comfort, off at infinity: slews of the horizontal acceleration request and of the attitude references, above
  // `shaping_min_airspeed_mps` forward airspeed (0: at every speed).
  double accel_jerk_mps3{std::numeric_limits<double>::infinity()};
  double pitch_rate_dps{std::numeric_limits<double>::infinity()};
  double bank_rate_dps{std::numeric_limits<double>::infinity()};
  double shaping_min_airspeed_mps{0.0};
  // Conversion paced by the measured acceleration, off at infinity: above the acceleration limit plus this margin the
  // nacelles stop advancing and fold back by `conversion_fold_deg_per_mps2`.
  double conversion_accel_margin_mps2{std::numeric_limits<double>::infinity()};
  double conversion_fold_deg_per_mps2{20.0};
  double conversion_accel_filter_s{0.5};
  double tail_lift_compensation{1.0};  // share of the V-tail lift increment the inverse lift law asks of the wing
  // Rotor-borne attitude limits, blended into the wing-borne ones with airspeed progress from the transition start to the
  // full-tilt speed. Without a value each follows its wing-borne limit.
  std::optional<double> hover_pitch_limit_rad;
  std::optional<double> hover_bank_limit_rad;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Speeds and accelerations of a profile that a preset may replace for its flight. What neither gives follows from another
// one, see `FlightPace`.
struct ProfileValues {
  std::optional<double> cruise_mps;
  std::optional<double> transition_start_mps;
  std::optional<double> full_tilt_mps;
  std::optional<double> acceleration_limit_mps2;
  std::optional<double> deceleration_limit_mps2;
  std::optional<double> turn_jerk_mps3;
  std::optional<double> blade_reference_mps;
  std::optional<double> conversion_tilt_rate_deg_s;
  std::optional<double> hover_acceleration_limit_mps2;
  std::optional<double> cruise_acceleration_limit_mps2;
  std::optional<double> auto_deceleration_limit_mps2;
  std::optional<double> braking_blend_start_mps;
  std::optional<double> braking_blend_full_mps;
  std::optional<double> auto_braking_blend;
  std::optional<double> climb_release_gain_per_s;

  [[nodiscard]] static ProfileValues FromRecord(const foundation::records::Json& record);  // null counts as left out
  [[nodiscard]] foundation::records::Json ToRecord() const;                                 // only what is there
  // By its name in the records; nothing for a name it does not know.
  [[nodiscard]] std::optional<double> ValueOf(std::string_view name) const;
};

// What a pilot may ask for in one mode, as far as a record gives it.
struct HandlingValues {
  std::optional<double> climb_angle_deg;
  std::optional<double> descent_angle_deg;
  std::optional<double> tilt_rate_factor;
  std::optional<double> speed_up_mps;
  std::optional<double> speed_down_mps;
  std::optional<double> turn_accel_mps2;
  // Return limits apply when the pilot asks to leave cruise.
  std::optional<double> return_tilt_rate_factor;
  std::optional<double> return_deceleration_mps2;

  [[nodiscard]] static HandlingValues FromRecord(const foundation::records::Json& record);  // null counts as left out
  [[nodiscard]] foundation::records::Json ToRecord() const;                                  // only what is there
};

// A preset whose numbers were all checked (`Kp2Controller::CheckTuning`), or the aircraft's own flight without one.
struct TuningPreset {
  ControlLimits limits;
  ProfileValues profile;
  std::array<std::optional<HandlingValues>, kFlightHandlingCount> handling;  // by FlightHandling
  ControlGains gains;
};

// ---- how an aircraft is flown -------------------------------------------------------------------------------------------

// The lift pair stops over the last part of the forward tilt. On the way back it waits a moment and then ramps its throttle.
struct RearMotorSchedule {
  double forward_ramp_start_deg{};
  double reverse_throttle_start_s{};
  double reverse_throttle_ramp_s{};

  [[nodiscard]] static RearMotorSchedule FromRecord(const foundation::records::Json& record);
};

struct Kp2LawProfile {
  // References of a light wing in gusts: they follow the prevailing wind, the plant still sees each gust.
  struct WingControl {
    double track_wind_filter_s{};
    double climb_slew_mps2{};
    double pitch_filter_s{};
    double rear_collective_filter_s{};
  };
  // Keeps some incidence as the dynamic pressure of a headwind comes near the aircraft's wing loading.
  struct HoverWind {
    double pressure_ratio_start{};
    double pressure_ratio_full{};
    double minimum_incidence_deg{};
    double maximum_bank_rad{};
  };
  struct VerticalTrim {
    FadeWindow wind_mps;
    double gain_boost{};
  };
  // Turns a light airframe into the flow while its wing hands the lift back to the rotors.
  struct RotorCrossflow {
    // Advances one front nacelle from the vertical stop where the diagonal split cannot turn the aircraft.
    struct HoverYaw {
      FadeWindow heading_error_deg;
      FadeWindow clearance_m;
      double max_tilt_deg{};
    };
    double tilt_full_deg{};  // all of it below, nothing from tilt_end_deg on
    double tilt_end_deg{};
    double forward_floor_mps{};
    FadeWindow return_slip_deg;
    FadeWindow hover_slip_deg;
    FadeWindow flow_mps;
    double rate_limit_radps{};
    double turn_gain_per_s{};
    std::optional<HoverYaw> hover_yaw;
  };
  // Automatic conversion of a heavy airframe: the nacelles are paced by the climb rate, the tail keeps authority.
  struct ConversionSupport {
    double accel_filter_s{};
    double lookahead_s{};
    double hold_deficit_mps{};
    double wing_incidence_deg{};
    double release_speed_ratio{};
  };
  // The travel of the surfaces, from none to all over the dynamic pressure in terms of the wing loading.
  struct SurfaceMotion {
    double rate_deg_s{};
    FadeWindow load_ratio;
  };
  // Yaw by differential tilt during the conversion.
  struct YawAssist {
    FadeWindow fade_out_deg;
    FadeWindow crossflow_mps;
    double max_offset_deg{};
  };
  // A slower yaw loop while the thrust of the tilted pair cancels the torque of the rotors.
  struct YawBandwidth {
    std::array<double, 4> tilt_deg{};  // slows down over the first two, comes back over the last two
    double scale{};
    double full_reverse_authority{};
  };

  ControlGains gains;
  ProfileValues values;
  std::array<HandlingValues, kFlightHandlingCount> handling;  // by FlightHandling
  RearMotorSchedule rear_motors;
  double nacelle_acceleration_deg_s2{};
  double yaw_rate_deg_s{};  // of a full pedal
  double route_turn_accel_mps2{3.2};
  double landing_alignment_wind_mps{};
  double hover_trim_groundspeed_mps{};
  double sideslip_gain_per_s{};
  double yaw_rate_damping_gain{};
  HoverWind hover_wind;

  // On the wheels.
  std::optional<double> ground_roll_rate_gain_s;
  std::optional<double> ground_roll_gain_qbar_pa;  // the gain falls with the dynamic pressure from here on
  double ground_wind_heading_gain{};
  std::optional<GroundWindTrim> ground_wind_trim;

  std::optional<WingControl> wing_control;
  std::optional<VerticalTrim> hover_vertical_trim;
  std::optional<RotorCrossflow> rotor_crossflow;
  std::optional<ConversionSupport> conversion_support;
  std::optional<SurfaceMotion> surface_motion;

  // Between hover and wing flight (`transition_tuning`).
  TransitionTuning transition;
  double surface_slew_deg_s{};
  double short_stop_tilt_factor{};
  double short_stop_low_speed_pitch_deg{0.0};
  std::optional<double> sink_tilt_reserve_deg;
  std::optional<double> return_sink_thrust_share;
  std::optional<YawAssist> yaw_assist;
  std::optional<YawBandwidth> yaw_bandwidth;

  // The control profile of an aircraft, and the schedule all aircraft of its package share (`rear_motor_schedule`). Throws
  // records::MissingField for a number every aircraft needs.
  [[nodiscard]] static Kp2LawProfile FromRecord(const foundation::records::Json& record,
                                                const RearMotorSchedule& rear_motors);
};

// What a pilot may ask for in one mode: the aircraft's numbers, with the preset's in their place.
struct HandlingLimits {
  double climb_angle_deg{};
  double descent_angle_deg{};
  double tilt_rate_factor{};
  double speed_up_mps{};  // from the cruise speed
  double speed_down_mps{};
  double turn_accel_mps2{};
  double return_tilt_rate_factor{1.0};
  std::optional<double> return_deceleration_mps2;
};

// The speeds and accelerations in force, each worked out from the preset, the profile or the number it follows.
struct FlightPace {
  TransitionSpeeds speeds;
  double turn_jerk_mps3{};
  double acceleration_mps2{};         // along the heading: 2.0 where nobody says
  double cruise_acceleration_mps2{};  // ... of the wing-borne speed hold: a preset may chase gusts less hard than it converts
  double hover_acceleration_mps2{};   // ... on the rotors, which pitch by atan(acceleration / g)
  double deceleration_mps2{};
  std::optional<double> auto_deceleration_mps2;  // braking automatically out of wing-borne speed
  // Braking pitch from the rotors below the first speed to the wing's level pitch above the second, and the share of that
  // blend in automatic flight.
  double braking_blend_start_mps{};
  double braking_blend_full_mps{};
  double auto_braking_blend{0.0};
  std::optional<double> climb_release_gain_per_s;  // wing-borne level-off taper
  double conversion_tilt_rate_deg_s{};
  // The variable-pitch blade schedule keeps the airframe's own speed scale: a preset that flies faster keeps the blade angle
  // each speed had.
  double blade_reference_mps{};
};

// ---- one step -----------------------------------------------------------------------------------------------------------

// What the plant measured.
struct Kp2Feedback {
  bool grounded{false};
  Vector3 attitude_rad;  // roll, pitch, yaw
  Vector3 rates_radps;   // about the body axes
  double north_mps{};    // over the ground
  double east_mps{};
  double climb_mps{};
  double north_m{};
  double east_m{};
  double height_m{};
  Vector3 wind_mps;      // north, east, down
  Vector3 body_air_mps;  // velocity through the air
  double forward_mps{};  // its part along the nose, over which the conversion is scheduled
  double dynamic_pressure_pa{};
  double air_density_kgpm3{};
  Vector3 aero_force_n;
  Vector3 aero_moment_nm;
  NacelleValues front_tilts_deg;
  double tilt_deg{};  // the mean of both
  SurfaceValues surfaces{};
  RotorValues rotor_thrust_n{};
  RotorValues rotor_rpm{};
  double bus_v{};

  // The part of it a conversion scenario looks at.
  [[nodiscard]] TransitionState Motion() const;
};

// The velocity to fly over the ground. With cruise requested only its part along the heading counts, as an offset of the
// cruise speed.
struct Kp2Command {
  double north_mps{};
  double east_mps{};
  double climb_mps{};
  double turn_deg_s{};
};

// What the rotors of a plant can give at this moment. The law asks after it has moved the nacelles for this step.
class RotorAuthority {
 public:
  struct Point {
    double axial_mps{};
    double blade_deg{};
  };

  virtual ~RotorAuthority() = default;

  // The inflow a rotor works in and the angle its blades will really stand at, from the signed inflow and the angle of the
  // law's schedule. They stay as they are unless the plant has a blade schedule of its own.
  [[nodiscard]] virtual Point PointOf(std::size_t rotor, const Point& scheduled) const;
  // The highest thrust. `flow.blade_deg` is the angle of the law's schedule.
  [[nodiscard]] virtual double ThrustLimitN(std::size_t rotor, const simulation::RotorFlow& flow, double bus_v,
                                            double duty_limit) const = 0;

 protected:
  RotorAuthority() = default;
  RotorAuthority(const RotorAuthority&) = default;
  RotorAuthority& operator=(const RotorAuthority&) = default;
};

// A plant that knows how fast its drives can turn: the thrust then follows from the aircraft's propeller table.
class DrivenRotors : public RotorAuthority {
 public:
  explicit DrivenRotors(std::shared_ptr<const models::Kp2AircraftModel> aircraft) : aircraft_(std::move(aircraft)) {}

  [[nodiscard]] double ThrustLimitN(std::size_t rotor, const simulation::RotorFlow& flow, double bus_v,
                                    double duty_limit) const override;

 protected:
  [[nodiscard]] virtual double AvailableRps(const simulation::RotorFlow& flow, double bus_v, double duty_limit) const = 0;

 private:
  std::shared_ptr<const models::Kp2AircraftModel> aircraft_;
};

// For an aircraft whose surface coefficients are given in stability axes about a reference point of their own: they turn with
// the incidence, also in the reversed flow of a tiltrotor that slows to a hover.
struct SurfaceProjection {
  Vector3 reference_arm_m;   // from the centre of gravity to that point, in body axes
  double span_m{};
  double chord_m{};
  FadeWindow incidence_deg;  // over which the turned slopes take the place of the neutral ones

  // The slopes in body axes about the centre of gravity, for this velocity through the air.
  [[nodiscard]] SurfaceSlopes InBodyAxes(const Vector3& air_mps, const SurfaceSlopes& neutral) const;
};

// What held the nacelles back from the angle that was asked for.
enum class TiltLimit { kNone, kAirspeed, kWingLift, kSinkRate, kTransitionProfile, kAcceleration };
[[nodiscard]] std::string_view NameOf(TiltLimit limit);  // "sink_rate"

struct TiltReference {
  double tilt_deg{};
  TiltLimit limit{TiltLimit::kNone};
};

// What the law aimed at in its last step, for the screens and the records.
struct ControlReport {
  struct Allocation {
    Vector3 torque_nm;
    Vector3 force_n;  // asked of the actuators; with the moments the wrench the allocation solves for
    RotorValues thrust_limit_n{};
    RotorValues rotor_fraction{};
    SurfaceValues surfaces{};
  };

  std::optional<std::string> preset{};
  double roll_deg{};
  std::optional<double> sideslip_deg{};  // of a coordinated flight with cruise requested
  double pitch_deg{};
  double heading_deg{};
  double climb_mps{};
  double speed_mps{};
  TiltReference tilt{};
  bool solved{true};
  double residual{0.0};  // of the bounded solve
  double rotor_yaw_share{1.0};
  std::optional<Allocation> allocation{};  // in the air

  void WriteTo(foundation::records::RecordWriter& record) const;
};

// ---- the law ------------------------------------------------------------------------------------------------------------

class Kp2Controller {
 public:
  // What the pilot and the route ask for besides the command, to be set between two steps. The wheels on the ground end the
  // cruise, a tilt held by hand and the wind tilt.
  struct Request {
    bool cruise{false};
    std::optional<double> manual_tilt_deg;
    std::optional<FlightHandling> handling;       // flown by hand, within the limits of this mode
    std::optional<double> pilot_pedal;            // signed manual cruise pedal; without it guidance is coordinated
    double wind_tilt_deg{0.0};                    // trims a hover against the wind
    std::optional<double> route_speed_limit_mps;  // a route's own ceiling on the wing-borne speed (an approach speed before
                                                  // the last bend)
    std::optional<GroundWindTrim> rollout_trim;   // after a touchdown; at first the profile's
  };

  // What goes to the actuators until the next step. Where the nacelles are in between says `Nacelles`.
  struct Actuation {
    NacelleValues front_tilts_deg;
    RotorValues thrusts_n{};
    SurfaceValues surfaces{};
    double blade_deg{};
    double rear_duty_limit{1.0};  // of the lift pair
  };

  // The rotors after a touchdown.
  struct GroundSpool {
    double age_s{};
    double lift_share{};  // of the weight, on the wing at the moment of the touchdown
    RotorValues start_n{};
    double idle_n{};
    std::optional<double> idle_ratio;
  };

  // The references and holds of a flight between two steps. Without a value one starts again from the present flight.
  struct Memory {
    double heading_rad{};
    double tilt_deg{};
    std::optional<double> altitude_goal_m;
    std::optional<std::array<double, 2>> hold_position_m;  // north, east
    std::optional<std::array<double, 2>> track_wind_mps;   // north, east, filtered
    std::optional<double> wing_climb_mps;
    double turn_accel_mps2{0.0};
    bool returning_to_hover{false};
    bool post_conversion_hover{false};
    std::optional<double> rear_restart_s;
    std::optional<GroundSpool> ground_spool;

    // Reference shaping and the turn speed limit: forgotten on the ground and with a new preset.
    struct Shaping {
      std::optional<double> along_mps2;
      std::optional<double> pitch_rad;
      std::optional<double> bank_rad;
      std::optional<double> wing_pitch_rad;
      double measured_accel_mps2{0.0};
      std::optional<double> last_along_mps;
      double climb_accel_mps2{0.0};
      std::optional<double> last_climb_mps;
      std::optional<double> turn_speed_cap_mps;
      bool turn_speed_armed{false};
    } shaping;
  };

  // `inertia_kgm2` about the centre of gravity. `control_ticks` is the number of steps of the plant in one of the law.
  // `projection` belongs to a profile with `rotor_crossflow` or `conversion_support`. Without a `transition` the law makes
  // its own from the profile. Throws std::invalid_argument for an aircraft without the parts the law steers by.
  Kp2Controller(std::shared_ptr<const models::Kp2AircraftModel> aircraft, const foundation::math::Matrix3& inertia_kgm2,
                Kp2LawProfile profile, double heading_rad, int control_ticks,
                std::optional<SurfaceProjection> projection = std::nullopt,
                std::shared_ptr<Kp2Transition> transition = nullptr);
  virtual ~Kp2Controller() = default;

  Kp2Controller(const Kp2Controller&) = delete;
  Kp2Controller& operator=(const Kp2Controller&) = delete;

  virtual void Update(const Kp2Feedback& feedback, const Kp2Command& command, const RotorAuthority& rotors, double dt_s);

  // Reads a preset without applying it, so that a caller can check one before deciding. Throws std::invalid_argument with
  // the reason for the pilot when anything in it is malformed or out of range.
  [[nodiscard]] TuningPreset CheckTuning(const foundation::records::Json& preset) const;
  // Flies with a checked preset. The reference shaping and the turn speed limit start again from the present flight.
  void ApplyTuning(std::optional<std::string> name, TuningPreset preset);
  // Back to the profile and its default gains.
  void ClearTuning();
  // Changes single gains by name. Throws std::invalid_argument for a name or a value that does not fit, and changes nothing
  // then.
  void Tune(const foundation::records::Json& gains);

  [[nodiscard]] const models::Kp2AircraftModel& Aircraft() const { return *aircraft_; }
  [[nodiscard]] const Kp2LawProfile& Profile() const { return profile_; }
  [[nodiscard]] const TuningPreset& Tuning() const { return tuning_; }
  [[nodiscard]] const std::optional<std::string>& PresetName() const { return preset_name_; }
  [[nodiscard]] const FlightPace& Pace() const { return pace_; }
  [[nodiscard]] const HandlingLimits& Handling(FlightHandling mode) const {
    return handling_[static_cast<std::size_t>(mode)];
  }
  [[nodiscard]] Kp2Transition& Transition() const { return *transition_; }
  [[nodiscard]] const NacellePair& Nacelles() const { return nacelles_; }
  // Nothing before the first step.
  [[nodiscard]] const std::optional<ControlReport>& Report() const { return report_; }

  // Parts of a step, which stand on their own.
  // Rotor thrusts on the wheels: none where the flight began, and after a touchdown the collective lowered onto the gear, a
  // spell at ground idle, then none. `actuation.thrusts_n` still holds the last thrusts flown.
  RotorValues GroundThrusts(const Kp2Feedback& feedback, double dt_s);
  // The angle both nacelles aim at. `fraction` is the share of the speed corridor flown, `sink_limit_deg` the angle that
  // keeps the vertical support, worked out from the climb rate alone where it is left out.
  [[nodiscard]] TiltReference TiltReferenceFor(double fraction, double forward_mps, double climb_mps, double climb_goal_mps,
                                               double aero_down_n, std::optional<double> sink_limit_deg) const;
  // Limits broadside flow as the wing unloads, leaving manual yaw and tilt in command.
  [[nodiscard]] double HoverHeadingRate(const Kp2Feedback& feedback, double requested_radps) const;
  // The delivered surface authority as the wing hands lift back to the rotors. Nothing: the neutral slopes.
  [[nodiscard]] std::optional<SurfaceSlopes> ProjectedSlopes(const Kp2Feedback& feedback) const;
  // Plans both nacelles to `memory.tilt_deg`, apart where that helps to turn. Returns where they will be.
  NacelleValues MoveNacelles(const Kp2Feedback& feedback, double yaw_torque_nm, double tilt_rate_deg_s, double dt_s);

  // Where a surface can be at the end of this step.
  struct TravelWindow {
    double centre{};
    double half_range{};
  };
  using TravelWindows = std::array<TravelWindow, models::kControlSurfaceCount>;
  // The bounded solve, and outside the cruise the smallest of the answers that make the same wrench. With `windows` it is
  // the smallest in terms of the whole travel.
  [[nodiscard]] WrenchSolution Allocate(const ActuatorEffects& effects, const Wrench& target,
                                        const TravelWindows* windows) const;

  Request request;
  Actuation actuation;
  Memory memory;

 private:
  struct Step;
  struct RotorEffects;
  struct SurfaceEffects;
  struct SplitSolution;

  // vdt_controller_tuning.cpp
  void Resolve();  // after a change of the preset

  // vdt_controller_ground.cpp
  void StayOnWheels(Step& step);
  [[nodiscard]] SurfaceValues SteerOnWheels(const Step& step) const;

  // vdt_controller.cpp: a step in the air, in this order.
  void FollowScenario(Step& step);
  void GuideHeight(Step& step);
  void GuideTurn(Step& step);
  void LimitSpeedInTurn(Step& step);
  void GuideVelocity(Step& step);
  void LimitAccelerations(Step& step);
  void GuideTilt(Step& step);
  [[nodiscard]] double ConversionSinkLimitDeg(const Kp2LawProfile::ConversionSupport& support, const Step& step);
  void PaceByAcceleration(const Step& step, TiltReference& target);
  [[nodiscard]] double TiltRateDegS(const Step& step) const;
  void GuideAttitude(Step& step);
  [[nodiscard]] double WingIncidenceRad(const Step& step) const;
  void GuideRates(Step& step);
  void ScheduleLiftPair(double dt_s);

  // vdt_controller_allocation.cpp
  void DriveActuators(Step& step);
  [[nodiscard]] RotorEffects RotorEffectsOf(const Step& step);
  [[nodiscard]] SurfaceEffects SurfaceEffectsOf(const Step& step, bool converting) const;
  [[nodiscard]] SplitSolution SplitForYaw(const ActuatorEffects& effects, const Wrench& target,
                                          const WrenchSolution& solution, const RotorValues& torque_yaw,
                                          const TravelWindows* windows) const;

  std::shared_ptr<const models::Kp2AircraftModel> aircraft_;
  foundation::math::Matrix3 inertia_;
  Kp2LawProfile profile_;
  std::optional<SurfaceProjection> projection_;
  std::shared_ptr<Kp2Transition> transition_;
  NacellePair nacelles_;
  SurfaceSlopes slopes_;

  std::optional<std::string> preset_name_;
  TuningPreset tuning_;
  FlightPace pace_;
  std::array<HandlingLimits, kFlightHandlingCount> handling_;  // by FlightHandling
  std::optional<ControlReport> report_;
};

}  // namespace aerodt::engine::control
