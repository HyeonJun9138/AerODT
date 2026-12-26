#include "aerodt/engine/simulation/landing_assist/sensors.hpp"

#include <algorithm>
#include <cmath>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "rotation.hpp"

namespace aerodt::engine::simulation::landing_assist {
namespace {

using contracts::LandingPose;
using contracts::SensorSweep;
using foundation::numeric::kPi;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::random::NumpyGenerator;

// What one ray brings back.
struct Echo {
  Vector3 ray;
  RayHit hit;
  bool kept{};
};

// How much of the dust a sensor sees.
[[nodiscard]] double DustShare(const std::string& sensor_id) {
  if (sensor_id == "belly") return 0.4;
  if (sensor_id == "nose_down") return 0.25;
  if (sensor_id == "left" || sensor_id == "right") return 0.175;
  return 0.0;
}

// Drops in the air return before whatever is behind them, also where the ray would have brought nothing back.
void AddRain(std::vector<Echo>& echoes, double strength, double near_m, double far_m, NumpyGenerator& random) {
  std::vector<bool> drops(echoes.size());
  for (std::size_t i = 0; i < drops.size(); ++i) drops[i] = random.Random() < 0.025 * strength;
  for (std::size_t i = 0; i < echoes.size(); ++i) {
    const double drop_m = random.Uniform(near_m, MinOf(30.0, far_m));
    Echo& echo = echoes[i];
    if (!drops[i] || (echo.kept && !(drop_m < echo.hit.distance_m))) continue;
    echo.hit = {drop_m, kClutterId};
    echo.kept = true;
  }
}

// The downwash lifts dust round the vehicle, the more the lower it is.
void AddDust(SensorSweep& sweep, const LandingPose& pose, double strength, NumpyGenerator& random) {
  if (pose.z >= kDustHeightM) return;
  const double expected = strength * 260 * DustShare(sweep.sensor_id) * Power(1 - pose.z / kDustHeightM, 1.5);
  const auto count = static_cast<std::size_t>(random.Poisson(expected));
  if (count == 0) return;
  std::vector<double> radii(count);
  std::vector<double> angles(count);
  for (double& radius : radii) radius = random.Uniform(2.5, 11.0);
  for (double& angle : angles) angle = random.Uniform(0.0, 2 * kPi);
  for (std::size_t i = 0; i < count; ++i) {
    const double z = random.Uniform(0.12, 2.6) * (1 - 0.5 * pose.z / kDustHeightM);
    sweep.points.push_back({static_cast<float>(pose.x + radii[i] * std::cos(angles[i])),
                            static_cast<float>(pose.y + radii[i] * std::sin(angles[i])), static_cast<float>(z)});
    sweep.truth_ids->push_back(kClutterId);
  }
}

}  // namespace

SensorPlacement PlaceSensor(const SensorSpec& sensor, const LandingPose& pose) {
  if (!sensor.Onboard()) return {sensor.mount, foundation::math::Matrix3::Identity()};
  const foundation::math::Matrix3 rotation = BodyToDeck(pose.yaw_deg, pose.pitch_deg, pose.roll_deg);
  return {Vector3{pose.x, pose.y, pose.z + kBodyHeightM} + foundation::math::FusedProduct(rotation, sensor.mount), rotation};
}

std::array<BoxShape, 2> SelfShapes(const LandingPose& pose) {
  const double yaw = Radians(pose.yaw_deg);
  const double cos = std::cos(yaw);
  const double sin = std::sin(yaw);
  return {{{{pose.x, pose.y, pose.z + 1.5}, {4.3, 0.95, 1.0}, cos, sin, kSelfId},                              // the fuselage
           {{pose.x + 0.4 * cos, pose.y + 0.4 * sin, pose.z + 2.4}, {0.85, 5.8, 0.15}, cos, sin, kSelfId}}};  // the wing
}

const char* NameOf(SensorStatus status) {
  switch (status) {
    case SensorStatus::kFault: return "fault";
    case SensorStatus::kLinkLost: return "link_lost";
    case SensorStatus::kOk: break;
  }
  return "ok";
}

RigSweep SweepRig(const SensorRig& rig, const DeckScene& scene, const LandingPose& pose, double t, NumpyGenerator& random,
                  const Conditions& conditions, const contracts::PadGeometry& pad) {
  const SceneShapes shapes = scene.ShapesAt(t);
  SceneShapes with_vehicle = shapes;
  for (const BoxShape& box : SelfShapes(pose)) with_vehicle.boxes.push_back(box);

  RigSweep result;
  std::vector<Echo> echoes;
  for (const SensorSpec& sensor : rig.sensors) {
    SensorReport report{&sensor, SensorStatus::kOk, (sensor.Onboard() ? conditions.latency_s : 0.0) + sensor.link_latency_s, 0};
    if (std::ranges::find(conditions.faults, sensor.id) != conditions.faults.end()) {
      report.status = SensorStatus::kFault;
    } else if (!sensor.Onboard() && conditions.link_lost) {
      report.status = SensorStatus::kLinkLost;
    }
    if (report.status != SensorStatus::kOk) {  // draws no random numbers
      result.reports.push_back(report);
      continue;
    }

    const SensorPlacement place = PlaceSensor(sensor, pose);
    const RayCaster caster(place.origin, sensor.Onboard() ? shapes : with_vehicle, pad);
    const double near_m = sensor.range_min_m;
    const double far_m = sensor.range_max_m * (1.0 - 0.65 * conditions.fog);
    const double lost_share = sensor.dropout + 0.18 * conditions.fog;
    echoes.resize(sensor.directions.size());
    for (std::size_t i = 0; i < echoes.size(); ++i) {
      Echo& echo = echoes[i];
      echo.ray = sensor.Onboard() ? TurnedRay(place.rotation, sensor.directions[i], echoes.size()) : sensor.directions[i];
      echo.hit = caster.Cast(echo.ray);
      const bool arrives = random.Random() >= lost_share;
      echo.kept = arrives && echo.hit.distance_m >= near_m && echo.hit.distance_m <= far_m;
    }
    if (conditions.rain > 0) AddRain(echoes, conditions.rain, near_m, far_m, random);

    SensorSweep sweep{sensor.id, t, t + report.latency_s, place.origin, {}, std::vector<std::int32_t>()};
    sweep.points.reserve(echoes.size());
    sweep.truth_ids->reserve(echoes.size());
    for (const Echo& echo : echoes) {
      if (!echo.kept) continue;
      const double distance =
          echo.hit.distance_m + random.Normal(0.0, 1.0) * (sensor.sigma_m + sensor.per_m * echo.hit.distance_m);
      const Vector3 point = place.origin + echo.ray * distance;
      sweep.points.push_back({static_cast<float>(point.x), static_cast<float>(point.y), static_cast<float>(point.z)});
      sweep.truth_ids->push_back(echo.hit.object_id);
    }
    if (sensor.Onboard() && conditions.dust > 0) AddDust(sweep, pose, conditions.dust, random);
    report.returns = static_cast<std::int64_t>(sweep.points.size());
    result.sweeps.push_back(std::move(sweep));
    result.reports.push_back(report);
  }
  return result;
}

}  // namespace aerodt::engine::simulation::landing_assist
