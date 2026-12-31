#include "aerodt/engine/runtime/gust_profile.hpp"

#include <algorithm>
#include <cmath>
#include <numbers>

namespace aerodt::engine::runtime {

std::optional<GustProfile> GustProfileNamed(std::string_view name) {
  if (name == "steady") return GustProfile::kSteady;
  if (name == "gust") return GustProfile::kGust;
  if (name == "veer") return GustProfile::kVeer;
  return std::nullopt;
}

std::array<double, 3> GustAt(const std::array<double, 3>& base_mps, GustProfile profile, double time_s,
                             double horizontal_mps) {
  if (profile == GustProfile::kSteady || time_s <= 4.0) return base_mps;
  // A left and a right gust form one pair. The elapsed time here is always positive.
  const double pair_s = std::fmod(time_s - 4.0, 48.0);
  const double phase = pair_s < 24.0 ? pair_s : pair_s - 24.0;
  // Four seconds to peak, four at peak, four to recover, twelve at baseline.
  const double ramp = std::clamp(std::min(phase / 4.0, (12.0 - phase) / 4.0), 0.0, 1.0);
  const double envelope = 0.5 * (1.0 - std::cos(std::numbers::pi * ramp));
  const auto& [north, east, down] = base_mps;
  const double speed = 1.0 + 0.5 * envelope;
  if (profile == GustProfile::kGust) return {north * speed, east * speed, down};
  const double side = pair_s < 24.0 ? envelope : -envelope;
  const double angle = (std::numbers::pi / 4.0) * side;
  return {speed * (north * std::cos(angle) - east * std::sin(angle)), speed * (north * std::sin(angle) + east * std::cos(angle)),
          down - 0.2 * horizontal_mps * side};
}

}  // namespace aerodt::engine::runtime
