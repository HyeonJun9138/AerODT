#pragma once

// The way back from `ActuatorObservation::FromRecord`: the message a flight sends to whoever shows its rotors.

#include "aerodt/engine/contracts/actuator_observation.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::contracts {

// `actuator_observation` version 1, as communication/external/actuator_observation.py checks it. Each group is an object
// keyed by the part's id, in the order of the observation. What was not measured is left out.
[[nodiscard]] foundation::records::Json MessageOf(const ActuatorObservation& observation);

}  // namespace aerodt::engine::contracts
