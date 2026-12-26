#include <algorithm>
#include <cmath>
#include <limits>

#include "aerodt/engine/simulation/landing_assist/sensors.hpp"

// A sweep casts 25,000 rays at some twenty shapes, and nearly every pair misses. So each shape is first asked, with a few
// multiplications and a little generously, whether the ray can meet it at all; only then its distance is calculated.

namespace aerodt::engine::simulation::landing_assist {
namespace {

constexpr double kNever = std::numeric_limits<double>::infinity();
constexpr double kNearestM = 1e-3;  // whatever is closer is the sensor's own housing
constexpr double kTiny = 1e-9;      // stands in for a direction of zero
// A margin far above the rounding of the quick questions (parts in 1e15) and far below anything that matters.
constexpr double kSlack = 1e-12;

[[nodiscard]] constexpr double AwayFromZero(double slope) { return slope < kTiny && slope > -kTiny ? kTiny : slope; }
[[nodiscard]] constexpr double Square(double value) { return value * value; }

}  // namespace

RayCaster::RayCaster(const Vector3& origin, const SceneShapes& shapes, const contracts::PadGeometry& pad)
    : origin_(origin), deck_(pad.deck_bounds_m), deck_height_m_(pad.deck_height_m) {
  if (!origin.IsFinite()) return;
  boxes_.reserve(shapes.boxes.size());
  for (const BoxShape& box : shapes.boxes) {
    const Vector3 from = origin - box.centre;
    const double u = box.yaw_cos * from.x + box.yaw_sin * from.y;
    const double v = -box.yaw_sin * from.x + box.yaw_cos * from.y;
    boxes_.push_back({box.yaw_cos,
                      box.yaw_sin,
                      {-box.half.x - u, -box.half.y - v, -box.half.z - from.z},
                      {box.half.x - u, box.half.y - v, box.half.z - from.z},
                      box.object_id});
  }
  cylinders_.reserve(shapes.cylinders.size());
  for (const CylinderShape& cylinder : shapes.cylinders) {
    const double x = origin.x - cylinder.x;
    const double y = origin.y - cylinder.y;
    const double radius_square = Square(cylinder.radius_m);
    cylinders_.push_back(
        {x, y, x * x + y * y - radius_square, radius_square, cylinder.z_min, cylinder.z_max, cylinder.object_id});
  }
  spheres_.reserve(shapes.spheres.size());
  for (const SphereShape& sphere : shapes.spheres) {
    const Vector3 from = origin - sphere.centre;
    // Summed in the order numpy's einsum sums: the first and the third, then the second.
    const double distance_square = from.x * from.x + from.z * from.z + from.y * from.y;
    spheres_.push_back({from, distance_square - Square(sphere.radius_m), sphere.object_id});
  }
}

RayHit RayCaster::Cast(const Vector3& direction) const {
  RayHit nearest{kNever, kNothingId};
  MeetBoxes(direction, nearest);
  MeetCylinders(direction, nearest);
  MeetSpheres(direction, nearest);
  MeetSurface(direction, nearest);
  return nearest;
}

// Boxes turned about z: the ray in each box's own frame, then the slab test. It is inside the box from the last of the three
// moments it passes a near face to the first it passes a far one.
void RayCaster::MeetBoxes(const Vector3& direction, RayHit& nearest) const {
  double cos = 0.0;
  double sin = 0.0;
  std::array<double, 3> slope{0.0, 0.0, AwayFromZero(direction.z)};
  std::array<double, 3> inverse{0.0, 0.0, 1.0 / slope[2]};
  for (const Box& box : boxes_) {
    if (box.yaw_cos != cos || box.yaw_sin != sin) {  // most boxes stand square to the deck
      cos = box.yaw_cos;
      sin = box.yaw_sin;
      slope[0] = AwayFromZero(cos * direction.x + sin * direction.y);
      slope[1] = AwayFromZero(-sin * direction.x + cos * direction.y);
      inverse[0] = 1.0 / slope[0];
      inverse[1] = 1.0 / slope[1];
    }
    double enters = -kNever;
    double leaves = kNever;
    for (std::size_t axis = 0; axis < 3; ++axis) {
      const double first = box.low[axis] * inverse[axis];
      const double second = box.high[axis] * inverse[axis];
      enters = std::max(enters, std::min(first, second));
      leaves = std::min(leaves, std::max(first, second));
    }
    const double earliest = enters * (1.0 - kSlack);
    if (!(enters >= kNearestM * (1.0 - kSlack) && leaves >= earliest && earliest < nearest.distance_m)) continue;

    enters = -kNever;
    leaves = kNever;
    for (std::size_t axis = 0; axis < 3; ++axis) {
      const double first = box.low[axis] / slope[axis];
      const double second = box.high[axis] / slope[axis];
      enters = std::max(enters, std::min(first, second));
      leaves = std::min(leaves, std::max(first, second));
    }
    if (leaves >= enters && enters > kNearestM && enters < nearest.distance_m) nearest = {enters, box.object_id};
  }
}

// Upright cylinders: the side, then the top.
void RayCaster::MeetCylinders(const Vector3& direction, RayHit& nearest) const {
  const auto [dx, dy, dz] = direction;
  const double run_square = dx * dx + dy * dy;
  const double a = std::max(run_square, kTiny);
  const double four_a = 4 * a;
  const bool steep = run_square < kTiny;  // `a` is then not the ray's own, and the quick question would not be true
  for (const Cylinder& cylinder : cylinders_) {
    const double b = 2 * (cylinder.x * dx + cylinder.y * dy);
    if (!steep && b * b < four_a * (cylinder.outside - 1e-6)) continue;  // passes the axis at more than the radius

    double distance = kNever;
    const double discriminant = b * b - four_a * cylinder.outside;
    if (discriminant >= 0) {
      const double side = (-b - std::sqrt(discriminant)) / (2 * a);
      const double z = origin_.z + side * dz;
      if (side > kNearestM && z >= cylinder.z_min && z <= cylinder.z_max) distance = side;
    }
    if (dz < 0) {
      const double top = (cylinder.z_max - origin_.z) / (dz > -kTiny ? -kTiny : dz);
      const double x = cylinder.x + top * dx;
      const double y = cylinder.y + top * dy;
      if (top > kNearestM && x * x + y * y <= cylinder.radius_square && top < distance) distance = top;
    }
    if (distance < nearest.distance_m) nearest = {distance, cylinder.object_id};
  }
}

void RayCaster::MeetSpheres(const Vector3& direction, RayHit& nearest) const {
  for (const Sphere& sphere : spheres_) {
    const double b = sphere.offset.x * direction.x + sphere.offset.z * direction.z + sphere.offset.y * direction.y;
    const double discriminant = b * b - sphere.outside;
    if (!(discriminant >= 0)) continue;
    const double distance = -b - std::sqrt(discriminant);
    if (distance > kNearestM && distance < nearest.distance_m) nearest = {distance, sphere.object_id};
  }
}

// The deck top inside its bounds, the ground below everywhere else.
void RayCaster::MeetSurface(const Vector3& direction, RayHit& nearest) const {
  if (!(direction.z < -kTiny)) return;
  double distance = (0.0 - origin_.z) / direction.z;
  const double x = origin_.x + distance * direction.x;
  const double y = origin_.y + distance * direction.y;
  const bool on_deck =
      origin_.z > 0 && distance > 0 && x >= deck_.x_min && x <= deck_.x_max && y >= deck_.y_min && y <= deck_.y_max;
  if (!on_deck) distance = (-deck_height_m_ - origin_.z) / direction.z;
  if (distance < nearest.distance_m) nearest = {distance, kSurfaceId};
}

}  // namespace aerodt::engine::simulation::landing_assist
