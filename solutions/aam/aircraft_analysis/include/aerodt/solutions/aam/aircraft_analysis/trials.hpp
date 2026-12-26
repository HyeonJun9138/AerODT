#pragma once

// What a drawn electric aircraft is tried with in the flight laboratory: a steady wind tunnel, nine manoeuvres that are flown
// and graded, and other proportions for the design itself.
//
// A trial follows a track that leads north from the pad. Every tenth of a second the track asks the aircraft for a velocity;
// what becomes of it is decided by the flight alone (electric_lab_motion.hpp).
//
//   const TrialRun run = FlyTrial(design, Manoeuvre::kGust, {.height_m = 10., .wind_speed_mps = 2.});
//   if (run.result.failure) ...  // it did not pass, NameOf says why
//
// What a designer may not choose is a std::invalid_argument with the text for the screen.

#include <array>
#include <cstddef>
#include <optional>
#include <string_view>
#include <vector>

#include "aerodt/engine/control/electric_design.hpp"
#include "aerodt/engine/runtime/electric_lab_motion.hpp"
#include "aerodt/engine/simulation/electric_loads.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/electric_lab/design.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// ------------------------------------------------------------------------------------------------ what is chosen

// Everything a designer chooses for the tunnel and for a trial. What was left open is as the comment says. A number outside of
// its limits is refused, and so is NaN, which stands for something that is no number.
struct TrialOptions {
  std::optional<double> height_m{};       // 20, from 5 to 90: of the hover and the cruise
  std::optional<double> temperature_c{};  // 15, from -30 to 50
  std::optional<double> elevation_m{};    // 0, from 0 to 4500: of the pad over the sea

  // The wind. The angles name where it comes from: ahead at 0, the right at 90, above at 90 of elevation.
  std::optional<double> wind_speed_mps{};      // 0, up to 14
  std::optional<double> wind_azimuth_deg{};    // -90, from -180 to 180
  std::optional<double> wind_elevation_deg{};  // 0, from -90 to 90
  // Eastwards, when nothing of the three above was chosen.
  std::optional<double> crosswind_mps{};  // 0, from -14 to 14

  std::optional<double> motor{};  // 1, up to as many as there are: the one that fails

  // Of the tunnel.
  std::optional<double> speed_mps{};  // the cruise speed, up to 125
  std::optional<double> alpha_deg{};  // 4, from -12 to 22
};

[[nodiscard]] double DensityOf(const TrialOptions& options);  // of the air over the pad, kg/m3

struct TrialWind {
  foundation::math::Vector3 steady_ned_mps{};
  foundation::math::Vector3 gust_axis{};  // where a gust pushes, a unit vector north, east, down
};
[[nodiscard]] TrialWind WindOf(const TrialOptions& options);

// ------------------------------------------------------------------------------------------------ the tunnel

struct Examination {
  models::electric_lab::DesignReport report{};
  engine::simulation::LoadSweep tunnel{};
  engine::control::DesignGains gains{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};
[[nodiscard]] Examination Examine(const models::electric_lab::ElectricDesign& design, const TrialOptions& options = {});

// ------------------------------------------------------------------------------------------------ a trial

// What is tried. Whatever has to come before it is flown first.
enum class Manoeuvre { kMission, kTakeoff, kTransition, kCruise, kReverse, kLanding, kMotorOut, kGust, kStep };
inline constexpr std::array kManoeuvres{Manoeuvre::kMission,  Manoeuvre::kTakeoff, Manoeuvre::kTransition,
                                        Manoeuvre::kCruise,   Manoeuvre::kReverse, Manoeuvre::kLanding,
                                        Manoeuvre::kMotorOut, Manoeuvre::kGust,    Manoeuvre::kStep};
[[nodiscard]] std::string_view NameOf(Manoeuvre manoeuvre);  // "mission", "oei"
[[nodiscard]] Manoeuvre ManoeuvreNamed(std::string_view name);

// A part of a trial. An aircraft whose drives do not tilt has no transition: it accelerates, and decelerates again.
enum class TrialStage {
  kTakeoff,
  kTransition,
  kAccelerate,
  kCruise,
  kReverse,
  kDecelerate,
  kLanding,
  kMotorOut,
  kGust,
  kStep
};
[[nodiscard]] std::string_view NameOf(TrialStage stage);  // "takeoff", "oei"
[[nodiscard]] TrialStage TrialStageNamed(std::string_view name);

// The aircraft after a tenth of a second.
struct TrialFrame {
  engine::runtime::ElectricFlightState state{};
  TrialStage stage{};
  // What the track had asked for.
  engine::control::VelocityDemand demand{};
  double target_height_m{};
  // The air it flew in, and what the controller allocated to each drive with the air drawn through its disk. This is
  // independent of the manual motor power in the steady tunnel.
  foundation::math::Vector3 wind_ned_mps{};
  std::vector<double> thrust_n{};
  std::vector<double> induced_mps{};

  [[nodiscard]] double AirspeedMps() const;
  [[nodiscard]] double TargetSpeedMps() const;  // over the ground
};

// Why a trial did not pass, in the order it is looked for: while it flies, then when it has ended.
enum class TrialFailure {
  kAttitude,
  kBattery,
  kImpact,    // touched down too hard
  kTouch,     // touched the ground when it should not
  kLift,      // never got off
  kSettling,  // still in the air when the time for the landing was over
  kSpeed,     // of the cruise
  kHeight,
  kControl,   // of the attitude, with a drive out
  kPosition
};
[[nodiscard]] std::string_view NameOf(TrialFailure failure);  // "attitude"
[[nodiscard]] TrialFailure TrialFailureNamed(std::string_view name);

struct TrialResult {
  std::optional<TrialFailure> failure{};  // nothing: it passed
  double duration_s{};
  double energy_wh{};
  double peak_deg{};      // the largest roll or pitch
  double height_rms_m{};  // off the height that was asked for
  double max_speed_mps{};
  std::optional<double> cruise_mps{};  // the mean of its last three seconds; nothing for a trial without a cruise
  double battery_pct{};
  double max_power_kw{};
  double impact_mps{};
  double drift_m{};                     // east of the line at the end
  double cross_m{};                     // the farthest from it
  std::optional<double> pad_error_m{};  // where it touched down; nothing without a landing
  double peak_load{};                   // of the busiest drive, of its power
};

struct TrialRun {
  struct Segment {
    TrialStage stage{};
    double start_s{};
    double end_s{};
  };

  Manoeuvre manoeuvre{};
  std::vector<Segment> segments{};
  std::vector<TrialFrame> frames{};  // at least one
  TrialResult result{};
};

[[nodiscard]] TrialRun FlyTrial(const models::electric_lab::ElectricDesign& design, Manoeuvre manoeuvre,
                                const TrialOptions& options = {});

// ------------------------------------------------------------------------------------------------ other proportions

enum class DesignGoal { kRange, kHover, kReserve };  // the last one: thrust with a drive out
[[nodiscard]] std::string_view NameOf(DesignGoal goal);  // "range"
[[nodiscard]] DesignGoal DesignGoalNamed(std::string_view name);

struct Recommendation {
  models::electric_lab::ElectricDesign design{};
  bool changed{};  // false: nothing was better than the design as it is
  std::size_t evaluations{};
  models::electric_lab::DesignReport before{};
  models::electric_lab::DesignReport after{};
};
// Discrete propeller, power and wing trades. Separate from the optional learned policy.
[[nodiscard]] Recommendation Recommend(const models::electric_lab::ElectricDesign& chosen, DesignGoal goal, double rho_kgpm3,
                                       const models::electric_lab::DesignFamily& family);

}  // namespace aerodt::solutions::aam::aircraft_analysis
