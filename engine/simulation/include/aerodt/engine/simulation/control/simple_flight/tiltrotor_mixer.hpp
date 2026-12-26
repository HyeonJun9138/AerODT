#pragma once

#include <array>
#include <cstddef>
#include <optional>
#include <vector>
#include "aerodt/engine/contracts/wrench.hpp"

namespace aerodt::engine::simulation::control::simple_flight {

struct ControlAxes {
  double roll{};
  double pitch{};
  double yaw{};
  double throttle{};
  double tilt{};
  // Empty preserves the legacy allocation blend == nacelle command. A
  // rotor-assist command may tilt nacelles without selecting wing allocation.
  std::optional<double> allocation_blend;
  // Synchronous nacelles during assisted approach; yaw still uses the rotor
  // torque pairs in the multirotor matrix, not extra differential nacelle tilt.
  bool collective_tilt_only{false};
  // Physical-unit request used only by a geometry-aware mixer policy.
  std::optional<contracts::Wrench> wrench_request;
  bool rotor_cutoff{};
  // Independent forward propulsion on the lift-and-cruise airframe.
  double pusher_throttle{};
};

struct MixerParameters {
  std::size_t actuator_count{11};
  std::size_t rotor_count{4};
  double minimum_rotor_output{};
  double maximum_rotor_output{1.0};
  double minimum_control_output{-1.0};
  double maximum_control_output{1.0};
};

class TiltrotorMixer {
 public:
  explicit TiltrotorMixer(MixerParameters parameters = {});

  // Output order follows the AirTaxi package: four rotors, four tilts,
  // left/right ailerons, elevator, and optionally rudder.
  [[nodiscard]] std::vector<double> Mix(const ControlAxes& controls) const;

  static constexpr std::size_t kActuators = 12;
  using MixerRow = std::array<double, 5>;
  using MixerMatrix = std::array<MixerRow, kActuators>;
  using Outputs = std::array<double, kActuators>;
  // The two steps of Mix, for many controls at one blend. Outputs behind the last actuator stay zero.
  [[nodiscard]] MixerMatrix Blended(double blend) const;
  [[nodiscard]] Outputs MixBlended(const MixerMatrix& matrix, const ControlAxes& controls) const;

 private:
  MixerParameters parameters_;
  static const MixerMatrix kMultirotorMatrix;
  static const MixerMatrix kFixedWingMatrix;
};

}  // namespace aerodt::engine::simulation::control::simple_flight
