#include "aerodt/communication/external/external_actuator_observation.hpp"

#include "aerodt/communication/external/actuator_observation_rules.hpp"

namespace aerodt::communication::external {

void CheckActuatorObservation(const foundation::records::Json& message) { observation_rules::Check(message); }

}  // namespace aerodt::communication::external
