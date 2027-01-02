#pragma once

// A single flight along a plan's waypoints with the VDT KP-2A: its request, its guidance and the lines it answers with.
//
// The single-flight engine writes the request into a pipe and reads the lines. They are those of the C++ runner that flies the
// other aircraft (platform/server/uam_flight_runner), word for word.
//
// The guidance: vertical climb, heading alignment, a run-up on the rotors, then the way of the plan as the maps draw it
// (curved_route.hpp), on the wing with coordinated turns and from where the measured stopping distance asks for it on the
// rotors, slower and slower, down the last leg to the approach hover point, and a vertical landing on the destination deck.
// The aircraft never leaves the way to slow down (docs/adr/20261231_kp2a_flies_its_way.md).
//
// Places are metres north, east and up (waypoints: down) from where the aircraft stood at the start, headings degrees from
// north.

#include <array>
#include <cstddef>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/runtime/gust_profile.hpp"

#include "aerodt/engine/simulation/aerodynamics/aerodynamic_model.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/stopping.hpp"
#include "aerodt/solutions/aam/mission/curved_route.hpp"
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
  void SetWindProgram(const std::string& wire) { wind_ = engine::runtime::WindProgram::Decode(wire); }

  [[nodiscard]] RouteStage Stage() const { return stage_; }
  [[nodiscard]] bool Complete() const { return stage_ == RouteStage::kComplete; }
  [[nodiscard]] std::size_t Index() const { return index_; }  // of the waypoint ahead
  [[nodiscard]] std::size_t Reached() const { return Complete() ? waypoints_.size() : index_; }

 private:
  struct NorthEast {
    double north{};
    double east{};
  };
  // What keeps the aircraft on the way, or brings it back to it.
  struct Steering {
    double along_m{};   // of the way
    double off_m{};     // from it
    double course{};    // over the ground, radians
    double nose_deg{};  // turned into the wind
    double bend_dps{};  // what the way itself turns
  };

  [[nodiscard]] static NorthEast Between(const RouteSample& sample, const RouteWaypoint& waypoint);
  [[nodiscard]] static NorthEast HoverVelocity(const NorthEast& way, double limit_mps);
  [[nodiscard]] NorthEast HoldOver(const NorthEast& way, double limit_mps);
  [[nodiscard]] bool Turned(const RouteSample& sample, double heading_deg, double near_deg);

  [[nodiscard]] RouteCommand Climb(const RouteSample& sample);
  [[nodiscard]] RouteCommand Align(const RouteSample& sample);
  [[nodiscard]] RouteCommand RunUp(const RouteSample& sample);
  [[nodiscard]] RouteCommand FlyOnWing(const RouteSample& sample);
  [[nodiscard]] RouteCommand Recover(const RouteSample& sample);
  [[nodiscard]] RouteCommand Approach(const RouteSample& sample);
  [[nodiscard]] RouteCommand OnRotors(const RouteSample& sample, const Steering& steering, double speed_mps) const;
  [[nodiscard]] RouteCommand Land(const RouteSample& sample);

  void Enter(RouteStage stage);
  [[nodiscard]] bool Steady(bool condition, double time_s, double seconds);
  [[nodiscard]] NorthEast Slew(const NorthEast& wanted_mps, double acceleration_mps2);
  void SetCruiseSpeed(double speed_mps);

  [[nodiscard]] const RouteWaypoint& Target() const;
  [[nodiscard]] Steering Steer(const RouteSample& sample);
  [[nodiscard]] double TurnToward(const RouteSample& sample, const Steering& steering, double limit_dps) const;
  [[nodiscard]] double LandingTurn(const RouteSample& sample) const;
  [[nodiscard]] double LowestWingSpeed() const { return 1.05 * profile_.full_tilt_mps; }
  [[nodiscard]] double SpeedInCurve(const CurvedRoute::Curve& curve) const;
  [[nodiscard]] double FastestAt(const Steering& steering) const;
  [[nodiscard]] double RotorSpeed(const Steering& steering, double room_m, double slowest_mps);
  [[nodiscard]] double DescentSpeedAt(double along_m) const;
  [[nodiscard]] double RoomToCurve(const CurvedRoute::Curve& curve, double along_m) const;
  [[nodiscard]] double RoomToBrake(double along_m) const;
  [[nodiscard]] double HeadWind(double course) const;
  [[nodiscard]] double BrakingDistance(double speed_mps) const;
  [[nodiscard]] double StoppingSpeed(double distance_m) const;

  RouteVehicle& vehicle_;
  std::vector<RouteWaypoint> waypoints_;
  RouteProfile profile_;
  RouteStart start_;
  std::optional<engine::runtime::WindProgram> wind_;
  std::optional<double> landing_yaw_deg_;
  std::optional<aircraft_analysis::StoppingTable> stopping_;
  std::size_t approach_{};  // the approach hover point: the last waypoint before the closing vertical leg
  CurvedRoute route_;       // to it
  double last_leg_m_{};     // where it begins, behind the curve before it
  double head_wind_mps_{};  // against the way here and on the last leg, whichever helps the braking less
  double descent_mps_{};    // and the speed along it
  double wing_from_m_{};    // up to here only the rotors turn as tightly as the way

  RouteStage stage_{RouteStage::kSpinUp};
  std::size_t index_{};
  std::optional<double> steady_since_s_;
  struct Nose {
    double error_deg{360.0};  // the smallest so far
    double since_s{};
  };
  Nose nose_;
  bool with_the_wind_{};        // too strong a wind to land in the heading that was asked for
  NorthEast velocity_mps_;      // the last one that was slewed
  NorthEast against_wind_mps_;  // what keeps the aircraft over its place
  double turn_dps_{};
  std::optional<double> cruise_mps_;
  double rotor_mps_{};  // the speed asked of the rotors on the way
  bool over_pad_{};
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
