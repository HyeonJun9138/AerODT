#pragma once

#include <array>
#include <optional>
#include <string_view>

namespace aerodt::engine::runtime {

// How a wind without a field of its own changes.
enum class GustProfile {
  kSteady,
  kGust,  // half as strong again for four seconds out of every 24
  kVeer,  // the same, turning 45 degrees to one side and then to the other
};
[[nodiscard]] std::optional<GustProfile> GustProfileNamed(std::string_view name);

// Wind at the aircraft in NED. Veering gusts scale the vertical draft by the horizontal base speed.
// Keeping the station calculation independent of the flight recorder also lets the portable aircraft use it.
[[nodiscard]] std::array<double, 3> GustAt(const std::array<double, 3>& base_mps, GustProfile profile, double time_s,
                                           double horizontal_mps);

}  // namespace aerodt::engine::runtime
