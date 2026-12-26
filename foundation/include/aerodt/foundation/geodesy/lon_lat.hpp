#pragma once

// Outlines on the map as registers, requests and the display hand them over: degrees, longitude first, no height.

#include <span>
#include <vector>

namespace aerodt::foundation::geodesy {

struct LonLat {
  double longitude_deg{};
  double latitude_deg{};

  friend bool operator==(const LonLat&, const LonLat&) = default;
};

// The corners of an outline in their order. A building of the register names its first corner again at the end, a
// vertiport's deck does not.
using LonLatRing = std::vector<LonLat>;

struct LonLatBox {
  double west_deg{};
  double south_deg{};
  double east_deg{};
  double north_deg{};

  // Boxes that only touch do meet.
  [[nodiscard]] bool Meets(const LonLatBox& other) const {
    return !(east_deg < other.west_deg || other.east_deg < west_deg || north_deg < other.south_deg || other.north_deg < south_deg);
  }
};

// The box round an outline. Of no corners at all it is inside out and meets nothing.
[[nodiscard]] LonLatBox BoxOf(std::span<const LonLat> ring);

}  // namespace aerodt::foundation::geodesy
