#pragma once

#include <string>

#include "aerodt/engine/contracts/vehicle_state.hpp"

namespace aerodt::engine::contracts {

struct StateSnapshot {
  std::string entity_id;
  VehicleState vehicle;
  bool is_grounded{};
};

}  // namespace aerodt::engine::contracts
