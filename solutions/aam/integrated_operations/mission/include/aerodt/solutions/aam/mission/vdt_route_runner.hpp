#pragma once

// A single flight along a plan's waypoints with the VDT KP-2A: its request, its guidance and the lines it answers with.
//
// The single-flight engine writes the request into a pipe and reads the lines. They are those of the C++ runner that flies the
// other aircraft (platform/server/uam_flight_runner), word for word.
//
// The guidance is the DroneSim KP-2 Seoul route procedure's, reduced to a plan's waypoints: vertical climb, heading alignment,
// a run-up on the rotors, wing-borne legs with coordinated turns, reconversion where the measured stopping distance says that
// the aircraft stops at the approach hover point, a hover approach, a vertical landing on the destination deck.
//
// Places are metres north, east and up (waypoints: down) from where the aircraft stood at the start, headings degrees from
// north.

#include <array>
#include <cstddef>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/simulation/aerodynamics/aerodynamic_model.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/stopping.hpp"
#include "aerodt/solutions/aam/mission/route_pilot.hpp"

namespace aerodt::solutions::aam::mission {

using engine::simulation::aerodynamics::FlightWeather;
using solutions::aam::mission::RouteWaypoint;

// The pilot gives a command once in this time.
inline constexpr double kRouteControlS = 0.04;

// ---------------------------------------------------------------------------------------------------- the request

struct RouteOptions {
  double emit_s{};  // a state is written at most this often
  double capture_m{40.0};
  double timeout_s{1800.0};
  double initial_yaw_deg{};
  std::optional<double> landing_yaw_deg;
  std::optional<FlightWeather> weather;
  std::vector<RouteWaypoint> waypoints;
};

// Reads a request line by line, as the lines come.
class RouteOptionsReader {
 public:
  // False for the line `run`, which ends the request. Throws std::invalid_argument for a line that is not understood.
  bool Take(std::string_view line);
  // Throws std::invalid_argument when no waypoint was given.
  [[nodiscard]] const RouteOptions& Finish() const;

 private:
  RouteOptions options_;
  bool at_first_line_{true};
};

// ---------------------------------------------------------------------------------------------------- the aircraft

// What the pilot knows of the aircraft from its flight profile.
struct RouteProfile {
  double climb_mps{};
  double descent_mps{};
  double cruise_mps{};
  double full_tilt_mps{};                // air speed at which the nacelles are all the way forward
  double turn_acceleration_mps2{3.2};    // to the side, on the wing
  double return_deceleration_mps2{1.1};  // with the nacelles standing up, where no stops were measured
};

// How the aircraft stands before the flight, and the wind it flies in.
struct RouteStart {
  double body_above_sea_m{};
  double body_above_deck_m{};
  double yaw_deg{};
  double wind_north_mps{};
  double wind_east_mps{};
};

// The aircraft as the pilot sees it before a command.
struct RouteSample {
  double time_s{};
  double north_m{};
  double east_m{};
  double up_m{};
  double north_mps{};
  double east_mps{};
  double climb_mps{};
  double airspeed_mps{};
  double heading_deg{};
  double heading_reference_deg{};  // what the controller holds: a turn is commanded against it
  double front_tilt_deg{};         // of the nacelles: 90 upright, 0 forward
  double height_m{};               // above the ground
  bool grounded{};
};

// The velocity wanted of the controller for the next kRouteControlS.
struct RouteCommand {
  double north_mps{};
  double east_mps{};
  double climb_mps{};
  double yaw_dps{};
};

// What the pilot does to the aircraft besides commanding its velocity.
class RouteVehicle {
 public:
  virtual ~RouteVehicle() = default;
  virtual void SetCruise(bool on_the_wing) = 0;  // nacelles forward or upright
  virtual void SetCruiseSpeed(double air_speed_mps) = 0;
  virtual void SetGroundHeight(double above_sea_m) = 0;  // the flat ground of the plant
};

// ---------------------------------------------------------------------------------------------------- the pilot

enum class RouteStage { kSpinUp, kClimb, kAlign, kRunup, kWing, kRecover, kApproach, kLand, kParked, kComplete };

// Velocity, climb and yaw-rate commands for the VDT controller. One pilot for each flight.
class VdtRoutePilot {
 public:
  // The vehicle outlives the pilot. Throws std::invalid_argument without waypoints.
  VdtRoutePilot(RouteVehicle& vehicle, std::vector<RouteWaypoint> waypoints, const RouteProfile& profile,
                const RouteStart& start, std::optional<double> landing_yaw_deg,
                std::optional<aircraft_analysis::StoppingTable> stopping);

  [[nodiscard]] RouteCommand Command(const RouteSample& sample);

  [[nodiscard]] RouteStage Stage() const { return stage_; }
  [[nodiscard]] bool Complete() const { return stage_ == RouteStage::kComplete; }
  [[nodiscard]] std::size_t Index() const { return index_; }  // of the waypoint ahead
  [[nodiscard]] std::size_t Reached() const { return Complete() ? waypoints_.size() : index_; }

 private:
  struct NorthEast {
    double north{};
    double east{};
  };
  struct Course {
    double heading_deg{};
    double distance_m{};  // to the end of the leg
    bool passed{};        // the end of the leg
  };

  [[nodiscard]] static NorthEast Between(const RouteSample& sample, const RouteWaypoint& waypoint);
  [[nodiscard]] static NorthEast HoverVelocity(const NorthEast& way, double limit_mps);

  [[nodiscard]] RouteCommand Climb(const RouteSample& sample);
  [[nodiscard]] RouteCommand Align(const RouteSample& sample);
  [[nodiscard]] RouteCommand RunUp(const RouteSample& sample);
  [[nodiscard]] RouteCommand FlyOnWing(const RouteSample& sample);
  [[nodiscard]] RouteCommand Recover(const RouteSample& sample);
  [[nodiscard]] RouteCommand Approach(const RouteSample& sample);
  [[nodiscard]] RouteCommand Land(const RouteSample& sample);

  void Enter(RouteStage stage);
  [[nodiscard]] bool Steady(bool condition, double time_s, double seconds);
  [[nodiscard]] NorthEast Slew(const NorthEast& wanted_mps, double acceleration_mps2);
  void SetCruiseSpeed(double speed_mps);

  [[nodiscard]] const RouteWaypoint& Target() const;
  [[nodiscard]] Course CourseTo(const RouteWaypoint& target, const RouteSample& sample) const;
  [[nodiscard]] double RouteTurn(const RouteSample& sample, double heading_deg);
  [[nodiscard]] double LandingTurn(const RouteSample& sample) const;
  [[nodiscard]] double PathLeft(const RouteSample& sample) const;
  [[nodiscard]] bool SharpCornerAhead(const RouteSample& sample) const;
  [[nodiscard]] double BrakingDistance(double air_speed_mps) const;
  [[nodiscard]] double StoppingSpeed(double distance_m) const;

  RouteVehicle& vehicle_;
  std::vector<RouteWaypoint> waypoints_;
  RouteProfile profile_;
  RouteStart start_;
  std::optional<double> landing_yaw_deg_;
  std::optional<aircraft_analysis::StoppingTable> stopping_;
  std::size_t approach_{};  // the approach hover point: the last waypoint before the closing vertical leg
  double final_leg_m_{};    // into it

  RouteStage stage_{RouteStage::kSpinUp};
  std::size_t index_{};
  NorthEast leg_start_;
  std::optional<double> steady_since_s_;
  NorthEast velocity_mps_;  // the last one that was slewed
  double turn_dps_{};
  std::optional<double> cruise_mps_;
  double hold_up_m_{};
  bool on_deck_{};  // the ground is the destination's deck
};

// ---------------------------------------------------------------------------------------------------- the lines

// What a state line shows of the airframe besides what the pilot sees.
struct RouteAirframe {
  double pitch_deg{};
  double roll_deg{};
  std::array<double, 2> tilt_from_vertical_deg{};
  std::array<double, 4> rotors_rpm{};
};

// "state <t> <n> <e> <d> <vn> <ve> <vd> <yaw> <pitch> <roll> <tilt> <blend> <speed> <grounded> <waypoint> <rotor_radps>"
[[nodiscard]] std::string StateLine(const RouteSample& sample, const RouteAirframe& airframe, std::size_t waypoint);

}  // namespace aerodt::solutions::aam::mission
