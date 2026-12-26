#pragma once

// What both files of the runtime use.

#include <cstddef>
#include <string>
#include <string_view>
#include <variant>

#include "aerodt/engine/dynamics/vdt/vdt_flight_dynamics.hpp"

namespace aerodt::engine::dynamics::vdt {

[[nodiscard]] inline const PropellerReadings& PropellerOf(const FlightDynamics& dynamics, std::size_t rotor) {
  return std::visit([](const auto& channel) -> const PropellerReadings& { return channel.PropellerNow(); },
                    dynamics.Propulsion().Channels()[rotor]);
}

// The name of a reading on the blackboard as one text.
[[nodiscard]] inline std::string PathOf(std::string_view group, std::string_view name) {
  std::string path(group);
  if (!path.empty()) path += '/';
  return path.append(name);
}

}  // namespace aerodt::engine::dynamics::vdt
