#include "aerodt/intelligence/prediction/uam_features.hpp"

#include <algorithm>
#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::intelligence::prediction {

using foundation::geodesy::Ecef;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::Power;
using foundation::numeric::Radians;

namespace {

double ShorterTurn(double degrees) { return FloorModulo(degrees + 180, 360.0) - 180; }

}  // namespace

double LongitudeScale() {
  static const double scale = kMetresPerDegree * std::cos(Radians(kOriginLatitudeDeg));
  return scale;
}

LocalPoint LocalPosition(double latitude_deg, double longitude_deg, double altitude_m) {
  return {(longitude_deg - kOriginLongitudeDeg) * LongitudeScale(), (latitude_deg - kOriginLatitudeDeg) * kMetresPerDegree,
          altitude_m};
}

Ecef LocalToEcef(const LocalPoint& point) {
  const auto [x, y, altitude] = point;
  const double lat = Radians(kOriginLatitudeDeg + y / kMetresPerDegree);
  const double lon = Radians(kOriginLongitudeDeg + x / LongitudeScale());
  // The flattening of the training data, whose square of the eccentricity differs from geodesy.hpp in the last digits.
  constexpr double kFlattening = 1 / 298.257223563;
  constexpr double kEccentricitySquared = kFlattening * (2 - kFlattening);
  const double n = 6378137 / std::sqrt(1 - kEccentricitySquared * Power(std::sin(lat), 2));
  return {(n + altitude) * std::cos(lat) * std::cos(lon), (n + altitude) * std::cos(lat) * std::sin(lon),
          (n * (1 - kEccentricitySquared) + altitude) * std::sin(lat)};
}

std::vector<LocalPoint> RoutePoints(const engine::contracts::UamPredictionIntent& intent) {
  std::vector<LocalPoint> points;
  points.reserve(intent.waypoints.size());
  for (const auto& waypoint : intent.waypoints) {
    const auto& [latitude, longitude, altitude] = waypoint.end;
    points.push_back(LocalPosition(latitude, longitude, altitude));
  }
  return points;
}

std::optional<FeatureRow> FeatureSample(const engine::contracts::TwinEntity& entity,
                                        const engine::contracts::UamPredictionIntent& intent, double elapsed_s,
                                        const std::optional<PreviousFeatures>& previous) {
  if (intent.waypoints.empty() || !entity.velocity_ecef_mps || !entity.heading_deg) return std::nullopt;
  const auto [x, y, z] = LocalPosition(entity.latitude_deg, entity.longitude_deg, entity.altitude_m);
  const double lat = Radians(entity.latitude_deg);
  const double lon = Radians(entity.longitude_deg);
  const auto [vx, vy, vz] = entity.velocity_ecef_mps->Reals();
  const double east = -std::sin(lon) * vx + std::cos(lon) * vy;
  const double north = -std::sin(lat) * std::cos(lon) * vx - std::sin(lat) * std::sin(lon) * vy + std::cos(lat) * vz;
  const double up = std::cos(lat) * std::cos(lon) * vx + std::cos(lat) * std::sin(lon) * vy + std::sin(lat) * vz;

  const double roll = entity.roll_deg.value_or(0);
  const double pitch = entity.pitch_deg.value_or(0);
  const double yaw = FloorModulo(*entity.heading_deg + 90, 360.0) - 180;
  const double cy = std::cos(Radians(yaw));
  const double sy = std::sin(Radians(yaw));
  const double cp = std::cos(Radians(pitch));
  const double sp = std::sin(Radians(pitch));
  const double u = east * cp * cy - north * cp * sy + up * sp;
  const double v = -east * sy - north * cy;
  const double w = -east * sp * cy + north * sp * sy + up * cp;

  std::array<double, 3> rates{};
  if (previous) {
    const double dt = entity.state_time - previous->time_s;
    if (1e-6 < dt && dt <= 2.5) {
      rates = {ShorterTurn(roll - previous->values[4]) / dt, ShorterTurn(pitch - previous->values[5]) / dt,
               ShorterTurn(yaw - previous->values[6]) / dt};
    }
  }

  const auto& target = intent.waypoints.front();
  const auto [tx, ty, tz] = LocalPosition(target.end[0], target.end[1], target.end[2]);
  const auto [ax, ay, az] = LocalPosition(target.start[0], target.start[1], target.start[2]);
  const double dx = tx - x;
  const double dy = ty - y;
  const double length = Hypot(tx - ax, ty - ay);
  // The delivered RNP signal is positive left / negative right.
  const double cross = length > 1e-6 ? ((y - ay) * (tx - ax) - (x - ax) * (ty - ay)) / length : 0.0;
  const double ahead = dx * cy - dy * sy;
  const double to_the_right = -dx * sy - dy * cy;
  constexpr double kWind = 0.0;  // assumed, see INPUT_QUALITY
  const FeatureRow row{elapsed_s, x,        y,        z,     roll,  pitch, yaw,              u,     v,     w,
                       rates[0],  rates[1], rates[2], kWind, kWind, kWind, target.speed_mps, cross, ahead, to_the_right,
                       tz - z};
  if (!std::all_of(row.begin(), row.end(), [](double value) { return std::isfinite(value); })) return std::nullopt;
  return row;
}

}  // namespace aerodt::intelligence::prediction
