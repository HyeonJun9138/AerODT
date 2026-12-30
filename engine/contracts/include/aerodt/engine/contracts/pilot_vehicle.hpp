#pragma once

// What passes between a pilot and the aircraft it flies: the command one way, the state after every step the other way.
//
// Manual controls, automatic guidance and pilot-assist output use the same command. It holds the intent of a pilot only;
// the runtime and the simulation own the controllers, the actuators and the physical state.

#include <array>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::contracts {

// ---- pilot -> aircraft ----

// Where the guidance shall fly to. North-east-down, relative to the origin of the flight.
struct PilotGuidanceGoal {
  double heading_deg{};  // 0 to 360
  double down_m{};
  double speed_mps{};

  // Puts the heading on the compass. Throws std::invalid_argument for numbers no aircraft can follow.
  [[nodiscard]] static PilotGuidanceGoal Of(double heading_deg, double down_m, double speed_mps);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  friend bool operator==(const PilotGuidanceGoal&, const PilotGuidanceGoal&) = default;
};

struct PilotVehicleCommand {
  static constexpr std::int64_t kSchemaVersion = 1;

  std::string command_id;
  std::string pilot_id;
  std::string vehicle_id;
  std::string source;  // manual, automatic, assisted
  std::int64_t sequence{};
  double issued_at_s{};
  double expires_at_s{};
  double throttle{};  // 0 to 1
  double roll{};      // -1 to 1, like the two below
  double pitch{};
  double yaw{};
  std::string flight_mode;  // multirotor, fixed_wing
  bool direct_power{};      // the throttle is the share of the thrust, 0 is no motor; else it asks for a height and a climb
  std::optional<std::string> flight_id;
  std::optional<PilotGuidanceGoal> guidance;
  std::int64_t schema_version{kSchemaVersion};

  // Throws std::invalid_argument for the first thing that is wrong with it.
  void Validate() const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
  friend bool operator==(const PilotVehicleCommand&, const PilotVehicleCommand&) = default;
};

// ---- aircraft -> pilot and engine ----

// What the guidance of a flight says it is doing. Every sample brings a new one, and nobody writes over it: who kept the last
// one (the engine, to see that the reason changed) still has it. A telemetry holds the one of its sample.
struct GuidanceStatus {
  bool available{};                           // false for a flight library that cannot tell
  std::string reason;                         // "route_tracking", "vertical_landing", ...; "unsupported" when it cannot tell
  std::optional<std::int64_t> waypoint_index;
  std::optional<bool> landing_yaw_mutable;    // whether the heading of the landing can still be changed

  friend bool operator==(const GuidanceStatus&, const GuidanceStatus&) = default;
};

// The state of one flight after a step. What the engine cannot do without is always there; the rest is there for every flight
// the program flies, and missing in the short answers of a test's pilot.
struct PilotSample {
  double latitude_deg{};
  double longitude_deg{};
  double altitude_m{};
  std::optional<double> heading_deg;  // 0 to 360, both ends possible
  double speed_mps{};                 // in space, not over the ground
  std::int64_t phase_index{};         // the phase of the route it is in, ground phases counted
  double phase_elapsed{};             // and for how long, in seconds
  bool done{};                        // landed: nothing left to fly

  std::optional<double> pitch_deg;
  std::optional<double> roll_deg;
  std::optional<double> tilt_deg;  // where the rotors point: 0 is up, 90 is forward
  std::optional<double> climb_mps;
  std::optional<double> ground_speed_mps;
  std::optional<std::array<double, 3>> velocity_ned_mps;  // north, east, DOWN
  std::optional<double> north_mps;
  std::optional<double> east_mps;
  std::optional<std::int64_t> route_target_index;  // the waypoint it flies to
  std::optional<std::int64_t> segment_index;       // which leg of its phase that is
  std::optional<std::array<double, 4>> control_surface_deg;  // nothing before the first physics tick or without surfaces
  // What the rotors, hinges and surfaces measure: the JSON text of the flight model, nothing before the first physics tick.
  // It is long and only a screen reads it, a few times a second, so it stays a text until somebody looks (Json::Parse,
  // then ActuatorObservation::FromRecord).
  std::shared_ptr<const std::string> actuator_observation;
  std::optional<double> rotor_radps;
  std::optional<bool> grounded;
  std::optional<double> physics_time_s;  // since the start of the flight
  std::shared_ptr<GuidanceStatus> guidance;
};

// What is known of an aircraft right now: the members of a sample, any of them missing. An aircraft on the ground has none, one
// flown by hand has the six its cockpit reports (pitch, roll, tilt, rotor speed, surfaces, velocity).
struct Telemetry {
  Telemetry() = default;
  explicit Telemetry(const PilotSample& sample);
  [[nodiscard]] bool IsEmpty() const;  // no pilot has said anything yet

  std::optional<double> latitude_deg;
  std::optional<double> longitude_deg;
  std::optional<double> altitude_m;
  std::optional<double> heading_deg;
  std::optional<double> pitch_deg;
  std::optional<double> roll_deg;
  std::optional<double> tilt_deg;
  std::optional<double> climb_mps;
  std::optional<double> ground_speed_mps;
  std::optional<std::array<double, 3>> velocity_ned_mps;
  std::optional<std::int64_t> route_target_index;
  std::optional<std::array<double, 4>> control_surface_deg;
  std::shared_ptr<const std::string> actuator_observation;
  std::optional<double> rotor_radps;
  std::optional<double> speed_mps;
  std::optional<bool> grounded;
  std::optional<double> north_mps;
  std::optional<double> east_mps;
  std::optional<std::int64_t> segment_index;
  std::optional<std::int64_t> phase_index;
  std::optional<double> phase_elapsed;
  std::optional<bool> done;
  std::optional<double> physics_time_s;
  std::shared_ptr<GuidanceStatus> guidance;
  // One answer of a pilot: every name is in its record, also one without a value. Otherwise a name is there when it has one.
  bool whole{};
};

}  // namespace aerodt::engine::contracts
