#pragma once

// Places on the earth. WGS84/ECEF coordinates are in metres and unrelated to the NED frame of
// the native flight models. The spherical functions are the ones the route planning uses.

#include <array>

namespace aerodt::foundation::geodesy {

inline constexpr double kWgs84SemiMajorM = 6378137.0;
inline constexpr double kWgs84EccentricitySquared = 6.69437999014e-3;
inline constexpr double kSphereRadiusM = 6371000.0;
// Metres in one degree of latitude wherever a small area is laid out flat.
inline constexpr double kMetresPerDegree = 111320.0;

using Ecef = std::array<double, 3>;  // x, y, z; metres (or m/s)

struct Geodetic {
  double latitude_deg{};
  double longitude_deg{};
  double altitude_m{};
};
[[nodiscard]] inline std::array<double, 3> NumbersOf(const Geodetic& place) {
  return {place.latitude_deg, place.longitude_deg, place.altitude_m};
}

// Metres in one degree of latitude and in one of longitude on the ellipsoid, at this latitude: for the receiver of an aircraft
// that flies on a flat earth.
struct DegreeLengths {
  double latitude_m{};
  double longitude_m{};
};
[[nodiscard]] DegreeLengths DegreeLengthsAt(double latitude_deg);

[[nodiscard]] Ecef ToEcef(double latitude_deg, double longitude_deg, double altitude_m);
[[nodiscard]] Geodetic FromEcef(const Ecef& position);
[[nodiscard]] Ecef VelocityEcef(double latitude_deg, double longitude_deg, double track_deg, double speed_mps, double climb_mps);

// Metres between two places along the sphere (haversine).
[[nodiscard]] double GreatCircleDistance(double latitude_a_deg, double longitude_a_deg, double latitude_b_deg,
                                         double longitude_b_deg);
[[nodiscard]] inline double GreatCircleDistance(const Geodetic& a, const Geodetic& b) {  // whatever their heights are
  return GreatCircleDistance(a.latitude_deg, a.longitude_deg, b.latitude_deg, b.longitude_deg);
}
// On the straight line of the numbers, for places near each other.
[[nodiscard]] inline Geodetic Between(const Geodetic& a, const Geodetic& b, double fraction) {
  return {a.latitude_deg + (b.latitude_deg - a.latitude_deg) * fraction,
          a.longitude_deg + (b.longitude_deg - a.longitude_deg) * fraction,
          a.altitude_m + (b.altitude_m - a.altitude_m) * fraction};
}
// Degrees clockwise from north, from a to b, in [0, 360).
[[nodiscard]] double InitialBearing(double latitude_a_deg, double longitude_a_deg, double latitude_b_deg, double longitude_b_deg);

}  // namespace aerodt::foundation::geodesy
