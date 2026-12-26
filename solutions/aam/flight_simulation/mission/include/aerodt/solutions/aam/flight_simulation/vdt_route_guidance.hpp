#pragma once

// What an automatic KP-2 flight between two pads asks of its controller: headings, velocities and climb rates, each from where
// the aircraft is and where it should be. A procedure (VdtFlight::RouteCommand) decides which of them holds when.

#include <cstddef>
#include <optional>
#include <span>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/control/vdt_controller.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/flight_simulation/vdt_turn_course.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// Over the ground, north and east.
struct LevelVelocity {
  double north_mps{};
  double east_mps{};
};
struct LevelOffset {
  double north_m{};
  double east_m{};
  [[nodiscard]] double DistanceM() const;
};

// An upwind velocity that eases in on the last metres and opposes the drift of the roll-out on unbraked wheels.
struct FlareTrim {
  double upwind_mps{};
  double start_height_m{};
  double full_height_m{};

  [[nodiscard]] static FlareTrim FromRecord(const foundation::records::Json& record);
};
[[nodiscard]] LevelVelocity FlareVelocity(const LevelVelocity& wanted, const engine::contracts::WindVelocity& wind_mps,
                                          double height_m, const FlareTrim& trim);

// Turns towards a strong cross-gust on final; in a lull the mean heading stays.
struct FlareYawAssist {
  engine::control::FadeWindow wind_mps;
  engine::control::FadeWindow error_deg;
  double gain_per_s{};
  double limit_deg_s{};

  [[nodiscard]] static FlareYawAssist FromRecord(const foundation::records::Json& record);
};
[[nodiscard]] double FlareYawRate(double yaw_deg_s, double wind_mps, double bearing_deg, double reference_deg,
                                  const FlareYawAssist& assist);

// How one aircraft flies the route, from the profile of its control. What the control law itself reads is in Kp2LawProfile.
struct RouteHandling {
  // The last metres in turbulence that is strong for the aircraft.
  struct TurbulenceFlare {
    // A sharp change of the normal load makes a large steering correction rock the gear: from the first gust like this one
    // on the wheels are steered with `steadied`.
    struct VerticalGust {
      double height_m{};
      double speed_mps{};
      engine::control::GroundWindTrim steadied;
    };
    struct Rollout {
      engine::control::GroundWindTrim trim;
      std::optional<VerticalGust> gust;
    };
    FlareTrim trim;
    bool local_wind{};  // against the wind at the aircraft, not the mean one
    std::optional<FlareYawAssist> yaw_assist;
    std::optional<Rollout> rollout;
  };
  // The arrival in a strong wind that veers: converted low, nose into the wind of the moment.
  struct VeeringApproach {
    // The front rotors carry a part of the horizontal demand. This preserves the incidence of the wing in downflow when the
    // voltage left in the battery limits the collective thrust.
    struct DownflowTrim {
      FlareTrim flare;
      double max_tilt_deg{};
      double full_downflow_mps{};
    };
    double departure_yaw_limit_deg_s{};
    double descent_slope{};
    double conversion_height_m{};
    double heading_gain_per_s{};
    double yaw_limit_deg_s{};
    double flare_lookahead_s{};
    double flare_gain_per_s{};
    std::optional<DownflowTrim> flare_trim;
  };

  std::optional<TurbulenceFlare> turbulence_flare;
  std::optional<VeeringApproach> veering_approach;
  double alignment_cruise_fraction{};  // wind as a share of the cruise speed from which a hover turns into it
  std::optional<double> hover_wind_off_nose_limit_deg;
  std::optional<double> departure_turn_height_m;
  double max_deceleration_mps2{2.0};
  double braking_scale{1.0};

  [[nodiscard]] static RouteHandling FromRecord(const foundation::records::Json& profile);
};

// ---- references ---------------------------------------------------------------------------------------------------------

// Ground speed to build on the vertical rotors before accelerating on the wing.
[[nodiscard]] double RunupSpeedMps(double cruise_mps);
[[nodiscard]] double ClimbTowards(double height_m, double altitude_m, double limit_mps);
[[nodiscard]] LevelVelocity HoverVelocity(const LevelOffset& to_go, double limit_mps);
// `reference_deg` is the heading the controller aims at now.
[[nodiscard]] double TurnTowards(double heading_deg, double reference_deg, double limit_deg_s, double gain_per_s = .55);

// The mean wind blows where it goes to; nose into it.
[[nodiscard]] double IntoWindDeg(double north_mps, double east_mps);

struct CourseGuidance {
  double heading_deg{};
  double distance_m{};  // to the waypoint
};
// Along the straight leg to a waypoint, crabbing into the prevailing wind. Throws numeric::ZeroDivision for a leg without
// length.
[[nodiscard]] CourseGuidance CourseTo(std::span<const RouteWaypoint> waypoints, std::size_t index,
                                      const engine::contracts::AircraftState& state, double cruise_mps,
                                      const engine::contracts::WindVelocity& wind_mps);

// References that change at a limited pace from one command to the next.
class PacedVelocity {
 public:
  void Restart(double time_s, const LevelVelocity& from) {
    time_s_ = time_s;
    last_ = from;
  }
  LevelVelocity Towards(const LevelVelocity& wanted, double time_s, double acceleration_mps2);

 private:
  double time_s_{};
  LevelVelocity last_;
};
class PacedTurn {
 public:
  void Restart(double time_s) {
    time_s_ = time_s;
    rate_deg_s_ = 0.0;
  }
  double Towards(double rate_deg_s, double time_s);

 private:
  double time_s_{};
  double rate_deg_s_{};
};

}  // namespace aerodt::solutions::aam::flight_simulation
