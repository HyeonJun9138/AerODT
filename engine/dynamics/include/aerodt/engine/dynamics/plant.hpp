#pragma once

// The one contract a flight-dynamics engine answers to, whatever flies behind it.
//
// An engine advances a vehicle by its own fixed step from actuator commands and says where the vehicle is in SI
// units: metres, seconds, radians, in a north-east-down frame from the engine's origin and a forward-right-down
// body frame. What is particular to an engine (how a flight starts, its commands, rotor speeds, battery, aerodynamic
// angles table by table) belongs to its own class and is used by those who know it; a caller that only flies the
// vehicle needs `FlightState` alone.

#include <string_view>

#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics {

struct FlightState {
  double time_s{};
  foundation::math::Vector3 position_ned_m;
  foundation::math::Vector3 velocity_ned_mps;
  foundation::math::Vector3 velocity_body_mps;
  foundation::math::Vector3 attitude_rad;  // roll, pitch, yaw
  foundation::math::Vector3 rates_radps;   // p, q, r
  double airspeed_mps{};
  double alpha_rad{};
  double beta_rad{};
  bool on_ground{};

  [[nodiscard]] double Altitude() const { return -position_ned_m.z; }
};

class Plant {
 public:
  virtual ~Plant() = default;

  // The engine's id in catalog.json.
  [[nodiscard]] virtual std::string_view EngineId() const = 0;
  // The step, in seconds, `Step` advances by.
  [[nodiscard]] virtual double StepSeconds() const = 0;
  // One step under the commands given last.
  virtual void Step() = 0;
  [[nodiscard]] virtual FlightState State() const = 0;

 protected:
  Plant() = default;
  Plant(const Plant&) = default;
  Plant& operator=(const Plant&) = default;
  Plant(Plant&&) = default;
  Plant& operator=(Plant&&) = default;
};

}  // namespace aerodt::engine::dynamics
