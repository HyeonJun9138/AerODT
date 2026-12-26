#include "aerodt/models/sebitseom.hpp"

#include <cmath>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;

constexpr const char* kGavit = "가빛";
constexpr double kPontoonTopM = 1.33;

}  // namespace

FloatingIsland::FloatingIsland(std::string name, double north_m, double east_m, double height_m, double heading_deg,
                               double half_length_m, double half_width_m, std::vector<Ring> profile)
    : LandmarkShape(std::move(name), north_m, east_m, height_m),
      heading_deg_(heading_deg),
      cosine_(std::cos(Radians(heading_deg))),
      sine_(std::sin(Radians(heading_deg))),
      half_length_m_(half_length_m),
      half_width_m_(half_width_m),
      profile_(std::move(profile)),
      lobed_(Name() == kGavit) {}

double FloatingIsland::Scale(double angle_rad) const {
  if (lobed_) return 1 + .072 * std::cos(3 * angle_rad) + .046 * std::sin(5 * angle_rad);
  return 1 + .04 * std::sin(2 * angle_rad);
}

bool FloatingIsland::Touches(double north_m, double east_m, double bottom_m, double top_m, double radius_m) const {
  if (bottom_m > HeightM() + radius_m) return false;
  const double north = north_m - NorthM();
  const double east = east_m - EastM();
  // In radii of the platform, along the heading and across it.
  const double x = (north * cosine_ + east * sine_) / half_length_m_;
  const double y = (north * sine_ - east * cosine_) / half_width_m_;
  if (bottom_m < kPontoonTopM + radius_m) return Hypot(x, y) <= 1 + radius_m / half_width_m_;
  const double reach = (Hypot(x, y) - radius_m / half_width_m_) / Scale(std::atan2(y, x));
  for (std::size_t upper = 1; upper < profile_.size(); ++upper) {
    const auto& [low, low_fraction] = profile_[upper - 1];
    const auto& [high, high_fraction] = profile_[upper];
    if (low > top_m + radius_m || high < bottom_m - radius_m) continue;
    if (high == low) {
      if (reach <= MaxOf(low_fraction, high_fraction)) return true;
      continue;
    }
    // Where the hall is widest between the two rings, as far as the climb reaches.
    const double height = high_fraction > low_fraction ? MinOf(high, top_m + radius_m) : MaxOf(low, bottom_m - radius_m);
    if (reach <= low_fraction + (high_fraction - low_fraction) * (height - low) / (high - low)) return true;
  }
  return false;
}

std::optional<PlanBounds> FloatingIsland::Bounds() const {
  const double north = Hypot(half_length_m_ * cosine_, half_width_m_ * sine_);
  const double east = Hypot(half_length_m_ * sine_, half_width_m_ * cosine_);
  return PlanBounds{NorthM() - north, NorthM() + north, EastM() - east, EastM() + east};
}

const std::array<FloatingIsland, 3>& SebitseomIslands() {
  static const std::array<FloatingIsland, 3> islands{
      FloatingIsland(kGavit, 213.1, 13.6, 27.0, 20.0, 46.0, 34.0,
                     {{1.3, .73}, {6.0, .75}, {14.0, .8}, {18.0, .82}, {18.0, .43}, {26.5, .45}, {27.0, .4}}),
      FloatingIsland("채빛", 293.9, 105.7, 21.0, 63.0, 41.0, 25.0,
                     {{1.3, .61}, {6.0, .7}, {12.0, .75}, {16.0, .71}, {18.0, .62}, {20.0, .48}, {21.0, .28}}),
      FloatingIsland("솔빛", 303.8, 7.4, 13.0, 35.0, 25.0, 21.0, {{1.3, .72}, {6.0, .75}, {10.0, .74}, {12.0, .62}, {13.0, .53}})};
  return islands;
}

}  // namespace aerodt::models
