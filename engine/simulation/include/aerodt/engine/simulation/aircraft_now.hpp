#pragma once

// One aircraft of the day at one moment: what the map, the recorder and the smallest distances need of it. A copy that
// shares nothing with the engine but parts nobody can change.
//
// The names are those of a row of `states()`. Degrees, metres, metres per second, seconds, percent, kilowatts.

#include <array>
#include <memory>
#include <optional>
#include <string>

#include "aerodt/engine/contracts/actuator_observation.hpp"
#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"

namespace aerodt::engine::simulation {

struct AircraftNow {
  using Number = foundation::records::Number;
  template <std::size_t kCount>
  using Numbers = foundation::records::Numbers<kCount>;
  template <typename Value>
  using SharedPart = contracts::SharedPart<Value>;

  std::string aircraft_id;
  std::optional<std::string> flight_id;
  std::string phase;     // `cruise` ...
  std::string asset_id;  // the 3D model
  std::string engine;    // what moves it: `native-fastphysics-simpleflight`, `kinematic-ground` ...
  Number latitude_deg;
  Number longitude_deg;
  Number altitude_m;
  std::optional<Number> heading_deg;
  Number speed_mps;                                       // the whole speed, the climb included
  Number climb_mps;                                       // up is positive
  std::optional<std::array<double, 3>> velocity_ned_mps;  // measured; nothing unless it is three finite numbers
  std::optional<Number> pitch_deg;
  std::optional<Number> roll_deg;
  std::optional<Number> tilt_deg;
  std::optional<Number> rotor_radps;
  std::optional<Numbers<4>> control_surface_deg;
  SharedPart<contracts::ActuatorObservation> actuator_observation;
  SharedPart<contracts::SkidCarrierPose> skid_carrier;
  SharedPart<contracts::ChargingConnection> charging_connection;
  SharedPart<contracts::SurfaceReference> surface_reference;  // the deck of the nearer end of its flight
  bool airborne{};
  bool holding{};
  bool ground_waiting{};
  std::optional<std::string> ground_action;               // `instruction.action`
  Number hold_s;                                          // `hold_seconds`: how long this flight has waited in the air so far
  std::optional<Number> battery_pct;
  std::optional<Number> power_kw;                         // `energy.power_kw`
  std::optional<std::string> charge_state;                // `energy.charge_state`
  std::shared_ptr<const foundation::records::Json> replay_pose;  // of a recorded region only (tools/record_aam_region.py)

  friend bool operator==(const AircraftNow&, const AircraftNow&) = default;
};

}  // namespace aerodt::engine::simulation
