#pragma once

// How the installed air taxis are flown in C++: the time step of their physics, and whether a compiled flight model really is
// the aircraft it is asked for.

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/vehicle_flight_models.hpp"

namespace aerodt::engine::dynamics {

// What flies an air taxi today: the engine `native_rigid_body` under the controller `simple_flight`, the one pair the compiled
// flight models are made for.
struct AamDynamics {
  double step_s{};  // one tick of the physics

  // `catalog` is engine/dynamics/catalog.json, the list of every engine and what it flies. Throws std::invalid_argument when that
  // names another pair for air taxis, or one that does not go together.
  [[nodiscard]] static AamDynamics FromCatalog(const foundation::records::Json& catalog);
};

// Compares what a flight reports of its actuators with the package of the aircraft. Throws std::invalid_argument when they differ:
// a library under a wrong name must not fly another aircraft with the label of the one that was asked for. After the very first
// tick the clock is compared as well.
void CheckObservation(const foundation::records::Json& actual, const models::FlightModel& expected, const AamDynamics& dynamics,
                      bool first_tick = false);

}  // namespace aerodt::engine::dynamics
