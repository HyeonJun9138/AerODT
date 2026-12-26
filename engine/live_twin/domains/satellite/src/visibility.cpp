#include "aerodt/engine/live_twin/satellite/visibility.hpp"

#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin::satellite {
namespace {

using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;

constexpr double kEarthRadiusM = 6371008.8;  // mean radius; the difference to the ellipsoid is far below the margin used

// The shorter way round from zero, in [-180, 180).
[[nodiscard]] double Wrapped(double degrees) { return FloorModulo(degrees + 180, 360.0) - 180; }

// Degrees of longitude from a value to the [low, high] span, across the antimeridian if that is the shorter
// way round.
[[nodiscard]] double LongitudeGap(double low, double high, double longitude) {
  if (low <= longitude && longitude <= high) return 0.0;
  return MinOf(std::fabs(Wrapped(longitude - low)), std::fabs(Wrapped(longitude - high)));
}

}  // namespace

double HorizonAngleDeg(double altitude_m) {
  if (!std::isfinite(altitude_m) || altitude_m <= 0) return 0.0;
  return Degrees(std::acos(kEarthRadiusM / (kEarthRadiusM + altitude_m)));
}

double SeparationDeg(const ViewBox& view, double latitude_deg, double longitude_deg) {
  if (!std::isfinite(latitude_deg) || !std::isfinite(longitude_deg)) return 180.0;
  const double latitude = MinOf(MaxOf(latitude_deg, view.latitude_min_deg), view.latitude_max_deg);
  const double gap = LongitudeGap(view.longitude_min_deg, view.longitude_max_deg, longitude_deg);
  double longitude = longitude_deg;
  if (gap != 0) {
    const double middle = (view.longitude_min_deg + view.longitude_max_deg) / 2;
    longitude = longitude_deg + std::copysign(gap, Wrapped(middle - longitude_deg));
  }
  const double first = Radians(latitude_deg);
  const double second = Radians(latitude);
  const double delta = Radians(longitude - longitude_deg);
  if (std::isinf(second) || std::isinf(delta)) throw std::domain_error("math domain error");  // a side at infinity
  const double cosine = std::sin(first) * std::sin(second) + std::cos(first) * std::cos(second) * std::cos(delta);
  return Degrees(std::acos(MinOf(1.0, MaxOf(-1.0, cosine))));
}

bool OverView(const ViewBox& view, double latitude_deg, double longitude_deg, double altitude_m, double margin_deg) {
  return SeparationDeg(view, latitude_deg, longitude_deg) <= HorizonAngleDeg(altitude_m) + MaxOf(0.0, margin_deg);
}

}  // namespace aerodt::engine::live_twin::satellite
