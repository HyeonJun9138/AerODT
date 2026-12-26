#pragma once

// The state of a flown aircraft as its own flight model reports it. The emulated sensors measure it; what receives their
// readings never sees it.

#include <array>
#include <cstdint>

#include "aerodt/engine/contracts/actuator_observation.hpp"
#include "aerodt/engine/contracts/field.hpp"

namespace aerodt::engine::simulation {

struct ObservedAircraft {
  double latitude_deg{};
  double longitude_deg{};
  double altitude_m{};
  double heading_deg{};
  double pitch_deg{};
  double roll_deg{};
  std::array<double, 3> velocity_ned_mps{};
  contracts::Number tilt_deg;
  contracts::Number rotor_radps;
  bool grounded{false};
  std::int64_t route_target_index{};
  contracts::SharedPart<contracts::ActuatorObservation> actuator_observation;
};

}  // namespace aerodt::engine::simulation
