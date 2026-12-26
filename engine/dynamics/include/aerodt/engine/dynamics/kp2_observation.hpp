#pragma once

// What a KP-2 that flies on a VDT plant measures at its drives and nacelles, as the `actuator_observation` that the single
// flight, the operations display and the practice field read.
//
// Such a flight reports the airframe it flew under its own identity (`vdt_kp2` 1.0.0), never a FastPhysics package's, so
// that a reader can tell the two tiers apart (ADR 20261214_kp2a_dynamics_tiers).

#include <array>
#include <cstddef>
#include <string_view>

#include "aerodt/engine/contracts/actuator_observation.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::dynamics {

inline constexpr std::string_view kKp2PackageId = "vdt_kp2";
inline constexpr std::string_view kKp2PackageVersion = "1.0.0";
inline constexpr std::string_view kKp2ControllerId = "aerodt-vdt-simpleflight";

// The place of each drive in a sample: the plant counts them as its thrusters.
enum class Kp2Drive : std::size_t { kFrontRight, kRearLeft, kFrontLeft, kRearRight };
inline constexpr std::size_t kKp2DriveCount = 4;

struct Kp2DriveSample {
  double thrust_n{};
  double rpm{};  // of the propeller
};

struct Kp2ActuatorSample {
  double time_s{};
  std::array<Kp2DriveSample, kKp2DriveCount> drives;
  models::NacelleValues tilt_deg;  // from vertical, forward positive
  models::NacelleValues tilt_target_deg;
  models::NacelleValues tilt_rate_deg_s;

  [[nodiscard]] const Kp2DriveSample& At(Kp2Drive drive) const { return drives[static_cast<std::size_t>(drive)]; }
};

// A rotor that is pushed back or driven the wrong way counts as standing still.
[[nodiscard]] contracts::ActuatorObservation ActuatorsOf(const Kp2ActuatorSample& sample, double mass_kg);

}  // namespace aerodt::engine::dynamics
