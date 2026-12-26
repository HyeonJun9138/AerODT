#pragma once

// What a provider reported about an aircraft, checked. Interpreting provider values happens here, not inside transport or
// rendering.

#include <optional>
#include <string>
#include <vector>

namespace aerodt::engine::live_twin::aircraft {

struct AircraftObservation {
  double latitude_deg{};
  double longitude_deg{};
  double altitude_m{};  // above the WGS84 ellipsoid
  double speed_mps{};
  double track_deg{};
  double vertical_rate_mps{};
  double observed_at_s{};
  std::string id;
  std::string name;
};

// Whether the numbers can be an aircraft: all finite, a place on the earth, a height an aircraft flies at, no negative speed.
[[nodiscard]] bool IsPlausible(const AircraftObservation& reading);

// The reading with its id and name as the twin keeps them: the id without blanks around it, at most 100 characters long, and
// the first 120 characters of the name, or the id when it has none. Nothing when the numbers or the id cannot be an aircraft.
[[nodiscard]] std::optional<AircraftObservation> Checked(AircraftObservation reading);

// The observations of one provider record. They are read once and then used at every tick until the next record comes.
struct AircraftObservations {
  std::vector<AircraftObservation> rows;
};

}  // namespace aerodt::engine::live_twin::aircraft
