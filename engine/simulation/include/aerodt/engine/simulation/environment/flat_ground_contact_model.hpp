#pragma once

#include "aerodt/engine/contracts/contact_observation.hpp"
#include "aerodt/engine/contracts/vehicle_state.hpp"

namespace aerodt::engine::simulation::environment {

struct FlatGroundParameters {
  // NED coordinate of the ground plane. Sea-level flat ground is zero.
  double ground_plane_down_m{};
  // Positive distance from the body origin toward NED down to its lowest point.
  double body_ground_clearance_m{};
};

// The ground as one level plane: the simplest deterministic source of contacts.
class FlatGroundContactModel final {
 public:
  explicit FlatGroundContactModel(FlatGroundParameters parameters);

  [[nodiscard]] contracts::ContactObservation Observe(
      const contracts::VehicleState& state) const;

 private:
  FlatGroundParameters parameters_;
};

}  // namespace aerodt::engine::simulation::environment
