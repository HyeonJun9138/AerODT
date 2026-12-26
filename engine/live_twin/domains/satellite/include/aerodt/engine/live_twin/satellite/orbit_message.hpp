#pragma once

// An entry of the satellite catalogue as it is published: the fields of an Orbit Mean-Elements Message (OMM).

#include <optional>
#include <string_view>

#include "aerodt/engine/live_twin/satellite/sgp4_orbit.hpp"

namespace aerodt::engine::live_twin::satellite {

struct OrbitMessage {
  double epoch_days{};  // since 1949-12-31 00:00 UTC
  double mean_motion_rev_day{};
  double eccentricity{};
  double inclination_deg{};
  double ascending_node_deg{};
  double argument_of_perigee_deg{};
  double mean_anomaly_deg{};
  double bstar{};

  // In the units of the model.
  [[nodiscard]] MeanElements Elements() const;
};

// The epoch of a message, written YYYY-MM-DDTHH:MM:SS.f with one to six decimals, in days since 1949-12-31 00:00.
// Nothing for any other text, for a time that does not exist and for the years a double cannot count the
// microseconds of.
[[nodiscard]] std::optional<double> EpochDays(std::string_view text);

}  // namespace aerodt::engine::live_twin::satellite
