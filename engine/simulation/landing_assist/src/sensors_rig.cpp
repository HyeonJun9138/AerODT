#include <cmath>
#include <tuple>
#include <utility>

#include "aerodt/engine/simulation/landing_assist/sensors.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "rotation.hpp"

namespace aerodt::engine::simulation::landing_assist {
namespace {

using foundation::numeric::Radians;
using foundation::records::Json;

using Pair = std::pair<double, double>;

[[nodiscard]] Pair PairOf(const Json& list) {
  if (list.AsList().size() != 2) throw foundation::records::RecordError("two numbers are needed");
  return {list.At(std::size_t{0}).AsReal(), list.At(std::size_t{1}).AsReal()};
}

[[nodiscard]] Vector3 PointOf(const Json& list) {
  if (list.AsList().size() != 3) throw foundation::records::RecordError("a mount needs three numbers");
  return {list.At(std::size_t{0}).AsReal(), list.At(std::size_t{1}).AsReal(), list.At(std::size_t{2}).AsReal()};
}

// Where the rays of one row or one column look. The last one looks exactly at the end, or one step short of it when the
// range goes all the way round.
[[nodiscard]] std::vector<double> Spread(const Pair& range, std::int64_t count, bool all_round = false) {
  if (count < 1) throw foundation::records::RecordError("a sensor needs rays");
  const auto [from, to] = range;
  std::vector<double> values(static_cast<std::size_t>(count), from);
  const std::int64_t steps = all_round ? count : count - 1;
  if (steps == 0) return values;
  const double step = (to - from) / static_cast<double>(steps);
  for (std::size_t k = 0; k < values.size(); ++k) values[k] = static_cast<double>(k) * step + from;
  if (!all_round) values.back() = to;
  return values;
}

// A grid of rays, row by row from the bottom, evenly spaced in angle.
[[nodiscard]] std::vector<Vector3> CameraRays(const Json& record, const SensorSpec& sensor) {
  const double horizontal = Radians(sensor.fov_horizontal_deg);
  const double vertical = Radians(sensor.fov_vertical_deg);
  std::vector<double> across = Spread({-horizontal / 2, horizontal / 2}, record.At("rays").At(std::size_t{0}).AsInteger());
  std::vector<double> up = Spread({-vertical / 2, vertical / 2}, record.At("rays").At(std::size_t{1}).AsInteger());
  for (double& angle : across) angle = std::tan(angle);
  for (double& angle : up) angle = std::tan(angle);

  const foundation::math::Matrix3 mounted = BodyToDeck(sensor.yaw_deg, sensor.pitch_deg, 0.0);
  std::vector<Vector3> rays;
  rays.reserve(across.size() * up.size());
  for (const double z : up) {
    for (const double y : across) {
      const double length = std::sqrt(1.0 + y * y + z * z);
      rays.push_back(TurnedRay(mounted, {1.0 / length, y / length, z / length}, across.size() * up.size()));
    }
  }
  return rays;
}

[[nodiscard]] std::vector<Vector3> LidarRays(const Json& record) {
  std::vector<double> azimuths =
      Spread(PairOf(record.At("azimuth_deg")), record.At("rays").At(std::size_t{0}).AsInteger(), true);
  std::vector<double> elevations = Spread(PairOf(record.At("elevation_deg")), record.At("rays").At(std::size_t{1}).AsInteger());
  std::vector<Vector3> rays;
  rays.reserve(azimuths.size() * elevations.size());
  for (const double elevation_deg : elevations) {
    const double elevation = Radians(elevation_deg);
    for (const double azimuth_deg : azimuths) {
      const double azimuth = Radians(azimuth_deg);
      rays.push_back({std::cos(elevation) * std::cos(azimuth), std::cos(elevation) * std::sin(azimuth), std::sin(elevation)});
    }
  }
  return rays;
}

}  // namespace

SensorSpec SensorSpec::FromRecord(const Json& record) {
  SensorSpec sensor;
  sensor.kind = record.At("kind").AsText();
  sensor.id = record.At("id").AsText();
  sensor.label = record.TextOr("label", sensor.id);
  sensor.mount = PointOf(record.At(sensor.Onboard() ? "mount_m" : "site_mount_m"));
  sensor.yaw_deg = record.RealOr("yaw_deg", sensor.yaw_deg);
  sensor.pitch_deg = record.RealOr("pitch_deg", sensor.pitch_deg);
  if (const Json* const fov = record.Find("fov_deg"))
    std::tie(sensor.fov_horizontal_deg, sensor.fov_vertical_deg) = PairOf(*fov);
  sensor.directions = sensor.Onboard() ? CameraRays(record, sensor) : LidarRays(record);
  std::tie(sensor.range_min_m, sensor.range_max_m) = PairOf(record.At("range_m"));
  if (const Json* const noise = record.Find("noise")) {
    sensor.sigma_m = noise->RealOr("sigma_m", sensor.sigma_m);
    sensor.per_m = noise->RealOr("per_m", sensor.per_m);
  }
  sensor.dropout = record.RealOr("dropout", sensor.dropout);
  sensor.link_latency_s = record.RealOr("link_latency_s", sensor.link_latency_s);
  return sensor;
}

Json SensorSpec::ToRecord() const {
  return Json::Object({{"id", id},
                       {"label", label},
                       {"kind", kind},
                       {"onboard", Onboard()},
                       {"mount_m", Json::Array({mount.x, mount.y, mount.z})},
                       {"fov_deg", Json::Array({fov_horizontal_deg, fov_vertical_deg})},
                       {"yaw_deg", yaw_deg},
                       {"pitch_deg", pitch_deg},
                       {"range_m", Json::Array({range_min_m, range_max_m})},
                       {"link_latency_s", link_latency_s},
                       {"rays", directions.size()}});
}

SensorRig SensorRig::FromRecord(const Json& document) {
  SensorRig rig;
  rig.rate_hz = document.RealOr("rate_hz", rig.rate_hz);
  rig.envelope_radius_m = document.RealOr("envelope_radius_m", rig.envelope_radius_m);
  for (const Json& sensor : document.At("sensors").AsList()) rig.sensors.push_back(SensorSpec::FromRecord(sensor));
  return rig;
}

}  // namespace aerodt::engine::simulation::landing_assist
