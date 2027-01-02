#pragma once

// An aircraft that somebody flies, as its flight sees it: what the flight reads of it after every step and what it may ask
// of it. Which flight model stands behind these classes stays unknown here (the drones of platform/server/drone_native, the
// runway aircraft of platform/server/drone_conventional, the practice aircraft, the designs of the flight lab).
//
//   VelocityRuntime      takes a velocity and a turn rate: everything that can hover
//   CameraDroneRuntime   the same with every reading of the camera's inertial sensor
//   StickRuntime         takes throttle and stick: the aircraft of the runway
//
// Positions are metres north and east of the place the flight began at, and above the level ground there. An aircraft
// belongs to one flight and is asked by one thread at a time; only Close may come from another one. What an aircraft
// refuses is a std::invalid_argument with a text for the pilot.

#include <array>
#include <cstdint>
#include <exception>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

#include "aerodt/foundation/records/record_writer.hpp"

namespace aerodt::engine::contracts {

// Everything an aircraft reports of one moment, in its own order: for the screen and for the log. The flight adds its own.
class AircraftReport {
 public:
  virtual ~AircraftReport() = default;
  virtual void WriteTo(foundation::records::RecordWriter& record) const = 0;
};

// What every flight reads.
struct AircraftState {
  double time_s{};
  bool grounded{};
  double north_m{};
  double east_m{};
  double altitude_m{};
  double heading_deg{};
  double north_mps{};
  double east_mps{};
  double climb_mps{};
  std::shared_ptr<const AircraftReport> report;
};

// The control surfaces of an aircraft with one on each wing and one on the tail, in degrees. Positive takes lift off.
struct WingTailSurfaces {
  double wing_left_deg{};
  double wing_right_deg{};
  double elevator_deg{};
};

struct VelocityState : AircraftState {
  bool rotors_turning{};
  bool hovering{true};                // false while it flies on its wing or changes between the two
  std::optional<double> battery_pct;  // of a model with a battery of its own; the flight estimates the others'
  std::optional<WingTailSurfaces> surfaces;
};

// The three control surfaces of a runway aircraft. Positive rolls right, raises the nose, turns the nose right.
struct RunwaySurfaces {
  double aileron_deg{};
  double elevator_deg{};
  double rudder_deg{};
};

struct StickState : AircraftState {
  double pitch_deg{};
  double roll_deg{};
  double airspeed_mps{};
  double ground_speed_mps{};
  double along_runway_m{};
  double cross_runway_m{};
  double battery_pct{};
  bool on_runway{};
  bool stalled{};
  bool parked{};
  std::optional<RunwaySurfaces> surfaces;
};

struct VelocityCommand {
  double north_mps{};
  double east_mps{};
  double climb_mps{};
  double yaw_rate_deg_s{};
};

// Throttle from 0 to 1, the others from -1 to 1: nose up, right, nose right.
struct StickCommand {
  double throttle{};
  double pitch{};
  double roll{};
  double yaw{};
};

// The air's velocity north, east and down, metres a second.
using WindVelocity = std::array<double, 3>;

struct AircraftWind {
  WindVelocity ned_mps{};                     // as it was set
  std::optional<WindVelocity> local_ned_mps;  // as it blows at this moment, for a model whose wind changes by itself
  std::optional<std::string> profile;         // how it changes ("steady", "gust", "veer"), for such a model
};

class FlownAircraft {
 public:
  virtual ~FlownAircraft() = default;

  // Nothing for a flight model without wind.
  [[nodiscard]] virtual std::optional<AircraftWind> Wind() const { return std::nullopt; }
  // Whether the wind can be changed while it flies.
  [[nodiscard]] virtual bool HasLiveWind() const { return false; }
  virtual void SetWind(const WindVelocity& /*ned_mps*/) { throw std::invalid_argument("This aircraft takes no wind."); }
  virtual void ChangeWind(const WindVelocity& /*ned_mps*/, const std::string& /*profile*/) {
    throw std::invalid_argument("This aircraft takes no changing wind.");
  }
  // A pilot requested a gradual change. Direct setup and test inputs remain instantaneous.
  virtual void TransitionWind(const WindVelocity& ned_mps, const std::string& profile) { ChangeWind(ned_mps, profile); }

  // Lets go of the flight model. Every question after it is a std::runtime_error.
  virtual void Close() = 0;

 protected:
  // For what an aircraft asks of its flight model: whatever that throws is a refusal.
  template <typename Request>
  static decltype(auto) Ask(Request&& request) {
    try {
      return request();
    } catch (const std::invalid_argument&) {
      throw;
    } catch (const std::exception& error) {
      throw std::invalid_argument(error.what());
    }
  }
};

class VelocityRuntime : public FlownAircraft {
 public:
  [[nodiscard]] virtual VelocityState Observe() = 0;
  // Holds the command for this long.
  virtual VelocityState Step(const VelocityCommand& command, double elapsed_s) = 0;
  // Asks for flight on the wing or for the way back to the hover.
  virtual void SetCruise(bool enabled) = 0;
  // From now on it leans against a wind that would carry it away while it is told to stand still. Most hold their place anyway.
  virtual void HoldPlace() {}
};

struct CameraImuSample {
  std::uint64_t sequence{};
  double time_s{};
  std::array<double, 3> angular_velocity_radps{};
  std::array<double, 3> specific_force_mps2{};
};

class CameraDroneRuntime : public VelocityRuntime {
 public:
  // The same as Step; `samples` gets every new reading of the inertial sensor in between.
  virtual VelocityState StepCameraImu(const VelocityCommand& command, double elapsed_s, std::vector<CameraImuSample>& samples) = 0;
};

class StickRuntime : public FlownAircraft {
 public:
  [[nodiscard]] virtual StickState Observe() = 0;
  virtual StickState Step(const StickCommand& command, double elapsed_s) = 0;
};

}  // namespace aerodt::engine::contracts
