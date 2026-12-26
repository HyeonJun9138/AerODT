#pragma once

// What another program says of its motors, hinges and control surfaces (the optional wire extension `actuator_observation`,
// version 1): taken whole or refused, before anything reads a number of it.
//
// engine/contracts/actuator_observation.hpp holds such a message once it is taken.

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::communication::external {

// Throws std::invalid_argument with the reason for what the contract does not allow, and records::MissingField for a member
// that has to be there and is not.
void CheckActuatorObservation(const foundation::records::Json& message);

}  // namespace aerodt::communication::external
