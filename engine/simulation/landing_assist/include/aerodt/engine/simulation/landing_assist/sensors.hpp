#pragma once

// Depth sensors that look at the deck: rays cast at the scene's shapes, with noise, gaps and clutter.
//
// The rig comes from the model package `landing_assist_sensors` (mounts, fields of view, ray counts, ranges, noise). A sweep
// casts every healthy sensor's rays at one time and returns what each saw as a `SensorSweep`. Conditions change what comes
// back: fog shortens the range and loses returns, rotor downwash lifts dust that returns from just above the deck, rain returns
// from the air, a fault silences a sensor. Delays are not applied here; each sweep says when it was measured and how late the
// data link makes it (the episode decides when perception gets it).

#include <array>
#include <cstdint>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/landing_assist.hpp"
#include "aerodt/engine/simulation/landing_assist/scene.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/random/numpy_generator.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::simulation::landing_assist {

// The vehicle's reference point stands this high above where it touches down.
inline constexpr double kBodyHeightM = 1.4;
// Dust is lifted below this height.
inline constexpr double kDustHeightM = 14.0;

// Ids a ray can report besides an object's: the deck or the ground below it, clutter, and nothing at all.
inline constexpr std::int32_t kSurfaceId = -1;
inline constexpr std::int32_t kClutterId = -2;
inline constexpr std::int32_t kNothingId = -3;
// The vehicle itself, as the site lidar sees it (it is not in the scene's objects).
inline constexpr std::int32_t kSelfId = 0;

struct SensorSpec {
  std::string id;
  std::string label;
  std::string kind;                 // a "site_lidar" stands beside the pad, any other kind is on the vehicle
  Vector3 mount;                    // in the body frame, of the site lidar in the deck frame
  std::vector<Vector3> directions;  // unit rays in the body frame, of the site lidar in the deck frame
  double range_min_m{};
  double range_max_m{};
  double sigma_m{0.02};             // the noise of a distance: sigma_m + per_m * distance
  double per_m{0.002};
  double dropout{0.0};              // share of the returns that never come
  double link_latency_s{0.0};
  double fov_horizontal_deg{360.0};
  double fov_vertical_deg{0.0};
  double yaw_deg{0.0};
  double pitch_deg{0.0};

  [[nodiscard]] static SensorSpec FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  [[nodiscard]] bool Onboard() const { return kind != "site_lidar"; }
};

struct SensorRig {
  double rate_hz{5.0};
  double envelope_radius_m{6.0};
  std::vector<SensorSpec> sensors;

  // The document of the model package.
  [[nodiscard]] static SensorRig FromRecord(const foundation::records::Json& document);
};

// What the weather, the downwash and the equipment do to a sweep.
struct Conditions {
  double fog{0.0};                  // 0..1: range shrinks to 35% and more returns are lost at 1
  double dust{0.25};                // 0..1: downwash dust near the deck (a little is always there)
  double rain{0.0};                 // 0..1: returns from drops in the air
  std::vector<std::string> faults;  // the sensors that are out
  double latency_s{0.0};            // extra processing delay on every onboard sensor
  bool link_lost{false};            // the vertiport's data link is down
};

struct SensorPlacement {
  Vector3 origin;
  foundation::math::Matrix3 rotation;
};

// Where a sensor stands and how it is turned with the vehicle at `pose`.
[[nodiscard]] SensorPlacement PlaceSensor(const SensorSpec& sensor, const contracts::LandingPose& pose);

// The vehicle as boxes for the sensors that are not on it.
[[nodiscard]] std::array<BoxShape, 2> SelfShapes(const contracts::LandingPose& pose);

struct RayHit {
  double distance_m{};  // infinite for a ray that meets nothing
  std::int32_t object_id{kNothingId};
};

// Everything that can be hit, seen from one point.
//
// The deck is a slab top at z = 0 inside the pad's deck bounds; outside them the ground lies the deck's height below.
class RayCaster {
 public:
  RayCaster(const Vector3& origin, const SceneShapes& shapes, const contracts::PadGeometry& pad);

  // The first thing met along a unit direction. Of things at the same distance: boxes before cylinders before spheres before
  // the surface, and the earlier of two of a kind.
  [[nodiscard]] RayHit Cast(const Vector3& direction) const;

 private:
  // The offsets of the faces from the origin, in the box's own frame.
  struct Box {
    double yaw_cos;
    double yaw_sin;
    std::array<double, 3> low;
    std::array<double, 3> high;
    std::int32_t object_id;
  };
  struct Cylinder {
    double x;         // the origin as seen from the axis
    double y;
    double outside;   // square of the distance from the axis less the square of the radius
    double radius_square;
    double z_min;
    double z_max;
    std::int32_t object_id;
  };
  struct Sphere {
    Vector3 offset;   // the origin as seen from the centre
    double outside;
    std::int32_t object_id;
  };

  void MeetBoxes(const Vector3& direction, RayHit& nearest) const;
  void MeetCylinders(const Vector3& direction, RayHit& nearest) const;
  void MeetSpheres(const Vector3& direction, RayHit& nearest) const;
  void MeetSurface(const Vector3& direction, RayHit& nearest) const;

  Vector3 origin_;
  contracts::DeckBounds deck_;
  double deck_height_m_;
  std::vector<Box> boxes_;
  std::vector<Cylinder> cylinders_;
  std::vector<Sphere> spheres_;
};

enum class SensorStatus { kOk, kFault, kLinkLost };
[[nodiscard]] const char* NameOf(SensorStatus status);

struct SensorReport {
  const SensorSpec* sensor{};  // of the rig that was swept
  SensorStatus status{SensorStatus::kOk};
  double latency_s{};
  std::int64_t returns{};
};

struct RigSweep {
  std::vector<contracts::SensorSweep> sweeps;  // of the sensors that work
  std::vector<SensorReport> reports;           // of all of them
};

// Every sensor's returns at time `t` with the vehicle at `pose`. The noise goes on in the stream of `random`.
[[nodiscard]] RigSweep SweepRig(const SensorRig& rig, const DeckScene& scene, const contracts::LandingPose& pose, double t,
                                foundation::random::NumpyGenerator& random, const Conditions& conditions,
                                const contracts::PadGeometry& pad);

}  // namespace aerodt::engine::simulation::landing_assist
