#include "aerodt/foundation/geodesy/geodesy.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::foundation::geodesy {

using numeric::Degrees;
using numeric::FloorModulo;
using numeric::Hypot;
using numeric::MinOf;
using numeric::Power;
using numeric::Radians;

namespace {

constexpr double A = kWgs84SemiMajorM;
constexpr double E2 = kWgs84EccentricitySquared;

[[nodiscard]] double PrimeVertical(double latitude_rad) { return A / std::sqrt(1 - E2 * Power(std::sin(latitude_rad), 2)); }

// The square of the eccentricity as the flight models of the aircraft have it. The one above is the shorter number of the maps.
constexpr double kFlightEccentricitySquared = 0.0066943799901413165;

}  // namespace

DegreeLengths DegreeLengthsAt(double latitude_deg) {
  const double latitude = Radians(latitude_deg);
  const double normal = 1 - kFlightEccentricitySquared * Power(std::sin(latitude), 2);
  return {.latitude_m = numeric::kPi / 180 * A * (1 - kFlightEccentricitySquared) / Power(normal, 1.5),
          .longitude_m = numeric::kPi / 180 * A * std::cos(latitude) / std::sqrt(normal)};
}

Ecef ToEcef(double latitude_deg, double longitude_deg, double altitude_m) {
  const double lat = Radians(latitude_deg);
  const double lon = Radians(longitude_deg);
  const double n = PrimeVertical(lat);
  return {(n + altitude_m) * std::cos(lat) * std::cos(lon), (n + altitude_m) * std::cos(lat) * std::sin(lon),
          (n * (1 - E2) + altitude_m) * std::sin(lat)};
}

Geodetic FromEcef(const Ecef& position) {
  const auto [x, y, z] = position;
  const double p = Hypot(x, y);
  if (p < 1e-6) return {std::copysign(90.0, z), 0.0, std::fabs(z) - A * std::sqrt(1 - E2)};
  double lat = std::atan2(z, p * (1 - E2));
  for (int i = 0; i < 7; ++i) {
    const double n = PrimeVertical(lat);
    lat = std::atan2(z + E2 * n * std::sin(lat), p);
  }
  const double n = PrimeVertical(lat);
  return {Degrees(lat), Degrees(std::atan2(y, x)), p / std::cos(lat) - n};
}

Ecef VelocityEcef(double latitude_deg, double longitude_deg, double track_deg, double speed_mps, double climb_mps) {
  const double lat = Radians(latitude_deg);
  const double lon = Radians(longitude_deg);
  const double heading = Radians(track_deg);
  const double east = speed_mps * std::sin(heading);
  const double north = speed_mps * std::cos(heading);
  return {-std::sin(lon) * east - std::sin(lat) * std::cos(lon) * north + std::cos(lat) * std::cos(lon) * climb_mps,
          std::cos(lon) * east - std::sin(lat) * std::sin(lon) * north + std::cos(lat) * std::sin(lon) * climb_mps,
          std::cos(lat) * north + std::sin(lat) * climb_mps};
}

double GreatCircleDistance(double latitude_a_deg, double longitude_a_deg, double latitude_b_deg, double longitude_b_deg) {
  const double lat1 = Radians(latitude_a_deg);
  const double lon1 = Radians(longitude_a_deg);
  const double lat2 = Radians(latitude_b_deg);
  const double lon2 = Radians(longitude_b_deg);
  const double d_lat = lat2 - lat1;
  const double d_lon = lon2 - lon1;
  const double h = Power(std::sin(d_lat / 2), 2) + std::cos(lat1) * std::cos(lat2) * Power(std::sin(d_lon / 2), 2);
  return 2 * kSphereRadiusM * std::asin(MinOf(1.0, std::sqrt(h)));
}

double InitialBearing(double latitude_a_deg, double longitude_a_deg, double latitude_b_deg, double longitude_b_deg) {
  const double lat1 = Radians(latitude_a_deg);
  const double lat2 = Radians(latitude_b_deg);
  const double delta = Radians(longitude_b_deg - longitude_a_deg);
  const double y = std::sin(delta) * std::cos(lat2);
  const double x = std::cos(lat1) * std::sin(lat2) - std::sin(lat1) * std::cos(lat2) * std::cos(delta);
  return FloorModulo(Degrees(std::atan2(y, x)) + 360.0, 360.0);
}

}  // namespace aerodt::foundation::geodesy
