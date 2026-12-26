#include "aerodt/models/peace_gate.hpp"

#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;

constexpr double kGateHeightM = 24.0;

}  // namespace

PeaceGate::PeaceGate()
    : LandmarkShape("세계평화의 문", -37.5, -90.7, kGateHeightM), cosine_(std::cos(Radians(20))), sine_(std::sin(Radians(20))) {}

double PeaceGate::Edge(double y_m) {
  constexpr double kInset = kHalfWidthM - 22;
  const double radius = (Power(kHalfLengthM, 2) + Power(kInset, 2)) / (2 * kInset);
  const double rest = Power(radius, 2) - Power(y_m, 2);
  if (rest < 0) throw std::domain_error("math domain error");
  return 22 + radius - std::sqrt(rest);
}

double PeaceGate::Soffit(double y_m) { return 15.2 + 7.45 * Power(y_m / kHalfLengthM, 2); }

double PeaceGate::Crown(double y_m) { return 18.25 + (kGateHeightM - 18.25) * Power(y_m / kHalfLengthM, 2); }

bool PeaceGate::Touches(double north_m, double east_m, double bottom_m, double top_m, double radius_m) const {
  const double north = north_m - NorthM();
  const double east = east_m - EastM();
  const double x = std::fabs(east * sine_ - north * cosine_);
  const double y = std::fabs(east * cosine_ + north * sine_);
  if (y > kHalfLengthM + radius_m || x > kHalfWidthM + radius_m || bottom_m > HeightM() + radius_m) return false;
  if (bottom_m <= kHearthHeightM + radius_m && Hypot(x, y) <= kHearthRadiusM + radius_m) return true;
  if (x <= kAisleM + radius_m && kBeamInnerM - radius_m <= y && y <= kBeamOuterM + radius_m &&
      top_m >= kBeamBottomM - radius_m && bottom_m <= kBeamTopM + radius_m) {
    return true;
  }
  // The longer sides of the piers are open too. Follow the wing curvature over both passages.
  if (x < kAisleM - radius_m) return false;
  const double near = MaxOf(0.0, y - radius_m);
  const double far = MinOf(kHalfLengthM, y + radius_m);
  if (bottom_m > Crown(far) + radius_m || x > Edge(far) + radius_m) return false;
  if (x <= kPierEdgeM + radius_m) return far >= kSideOpeningM || top_m >= kSideClearanceM - radius_m;
  return top_m >= Soffit(near) - radius_m;
}

}  // namespace aerodt::models
