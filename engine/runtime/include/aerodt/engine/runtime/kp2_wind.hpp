#pragma once

// The clock and the wind of a KP-2 flight, the same for every plant that flies one.

#include <array>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/contracts/wind_field.hpp"

namespace aerodt::engine::runtime {

using contracts::WindVelocity;

// The control law works at this interval, whatever steps the plant takes in between.
inline constexpr double kKp2ControlStepS = 0.02;

// A sample of the controller must span a whole number of steps of the plant. Throws std::invalid_argument otherwise.
[[nodiscard]] int TicksPerControl(double dt_s);

struct PhysicsSteps {
  std::int64_t count{};
  double remainder_s{};  // carried into the next call: the playback rate never changes the integrator
};
[[nodiscard]] PhysicsSteps StepsWithin(double dt_s, double remainder_s, double elapsed_s);

// How a wind without a field of its own changes.
enum class GustProfile {
  kSteady,
  kGust,  // half as strong again for four seconds out of every 24
  kVeer,  // the same, turning 45 degrees to one side and then to the other
};
[[nodiscard]] std::optional<GustProfile> GustProfileNamed(std::string_view name);

// Repeatable gusts at the aircraft, on the clock of the simulation.
[[nodiscard]] WindVelocity WindAt(const WindVelocity& base_mps, GustProfile profile, double time_s);
// How far a gust carries the wind over the ground away from its base within its four seconds.
[[nodiscard]] double GustOf(const WindVelocity& base_mps, GustProfile profile);

struct Kp2Wind {
  WindVelocity base_mps{};
  std::string profile{"steady"};  // of a GustProfile, or only the name of the field
  std::shared_ptr<const contracts::WindField> field;

  [[nodiscard]] bool Changes() const { return field || profile != "steady"; }
  [[nodiscard]] WindVelocity At(double time_s, double agl_m) const;
  // Throws std::invalid_argument for a wind nobody can start a flight in.
  void RequireForStart() const;
};

}  // namespace aerodt::engine::runtime
