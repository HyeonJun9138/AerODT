#include "aerodt/models/gwanghwamun.hpp"

#include <algorithm>
#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;

}  // namespace

bool Gwanghwamun::Touches(double north_m, double east_m, double bottom_m, double top_m, double radius_m) const {
  const double along = east_m - EastM();
  const double across = north_m - NorthM();
  if (std::fabs(across) > kHalfDepthM + radius_m || bottom_m > HeightM() + radius_m || std::fabs(along) > kHalfWidthM + radius_m) {
    return false;
  }
  if (bottom_m <= kParapetM + radius_m) {
    for (const Arch& arch : kArches) {
      const double beside = std::fabs(along - arch.centre_m) + radius_m;
      if (beside < arch.radius_m) {
        return top_m + radius_m >= arch.spring_m + std::sqrt(Power(arch.radius_m, 2) - Power(beside, 2));
      }
    }
    return true;
  }
  // Above the parapet the two galleries and their hipped roofs step back from the wall.
  const double x = MaxOf(0.0, std::fabs(along) - radius_m);
  const double y = MaxOf(0.0, std::fabs(across) - radius_m);
  return std::any_of(kStoreys.begin(), kStoreys.end(), [&](const Storey& storey) {
    if (top_m + radius_m < storey.floor_m) return false;
    if (bottom_m - radius_m <= storey.eaves_m && x <= storey.half_span_m + .3 && y <= storey.half_depth_m + .31) return true;
    const double roof_x = storey.half_span_m + kOverhangAlongM;
    const double roof_y = storey.half_depth_m + kOverhangAcrossM;
    if (x > roof_x || y > roof_y || top_m + radius_m < storey.eaves_m - 1.0) return false;
    const double t = MinOf(roof_x - x, roof_y - y) / roof_y;
    double height = storey.eaves_m + .88 * (1 - t) + storey.rise_m * (.37 * t + .63 * t * t);
    if (y <= .26 && x <= roof_x - roof_y + .4) height = storey.eaves_m + storey.rise_m + .51;
    return bottom_m - radius_m <= height;
  });
}

}  // namespace aerodt::models
