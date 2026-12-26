#pragma once

// Landing assist: what a sweep of the landing sensors hands perception, the pad it looks at and where the vehicle is.
//
// The simulation (engine/simulation/landing_assist) fills these; the perception (intelligence/prediction/uam/landing_assist)
// reads them. Coordinates are the deck frame (ADR 20261123_uam_landing_assist): origin at the centre of the touchdown and
// lift-off area (TLOF) on the deck surface, x along the vertiport heading, y to its left, z up, in metres.

#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::contracts {

using foundation::math::Vector3;

struct DeckBounds {
  double x_min{};
  double x_max{};
  double y_min{};
  double y_max{};
};

// The pad and the deck round it, as the map (the vertiport's own twin) knows them.
struct PadGeometry {
  double tlof_radius_m{};
  double fato_radius_m{};
  double safety_radius_m{};
  DeckBounds deck_bounds_m;
  double deck_height_m{};
  double vehicle_d_m{};
};

enum class LandingPhase { kApproach, kReposition, kDecision, kDescent, kLanded };

[[nodiscard]] constexpr const char* NameOf(LandingPhase phase) {
  constexpr const char* kNames[] = {"approach", "reposition", "decision", "descent", "landed"};
  return kNames[static_cast<int>(phase)];
}

// Where the vehicle is at a moment of its approach, and how it moves.
struct LandingPose {
  double t{};
  double x{};
  double y{};
  double z{};
  double vx{};
  double vy{};
  double vz{};
  double yaw_deg{};
  double pitch_deg{};
  double roll_deg{};
  LandingPhase phase{LandingPhase::kApproach};
  bool grounded{};
};

// One sensor's returns from one sample time.
//
// `measured_s` is when the sensor sampled the scene, `delivered_s` when perception may use it (later by any latency or
// data-link delay). `points` are the returns in the deck frame and `origin` where the sensor stood. `truth_ids` exists only in
// simulation (what each ray hit, -1 the deck or ground, -2 clutter); perception never reads it, training does.
struct SensorSweep {
  std::string sensor_id;
  double measured_s{};
  double delivered_s{};
  Vector3 origin;
  std::vector<std::array<float, 3>> points;
  std::optional<std::vector<std::int32_t>> truth_ids;
};

}  // namespace aerodt::engine::contracts
