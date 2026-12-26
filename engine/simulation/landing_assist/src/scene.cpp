#include "aerodt/engine/simulation/landing_assist/scene.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation::landing_assist {
namespace {

using foundation::numeric::MaxOf;
using foundation::numeric::Radians;

struct ClassNames {
  ObjectClass kind;
  const char* name;
  const char* label;
};

constexpr ClassNames kClasses[] = {
    {ObjectClass::kPerson, "person", "작업자"},      {ObjectClass::kVehicle, "vehicle", "지상 차량"},
    {ObjectClass::kAircraft, "aircraft", "주기 기체"}, {ObjectClass::kDebris, "debris", "낙하물"},
    {ObjectClass::kStructure, "structure", "시설물"},  {ObjectClass::kDrone, "drone", "소형 드론"},
};

[[nodiscard]] ObjectPose StandingAt(const Keyframe& frame) {
  return {frame.x, frame.y, frame.z, Radians(frame.yaw_deg), 0.0, 0.0};
}

// Where the parts of an object are at one time.
struct Placement {
  explicit Placement(const ObjectPose& pose)
      : x(pose.x), y(pose.y), z(pose.z), cos(std::cos(pose.yaw_rad)), sin(std::sin(pose.yaw_rad)) {}
  [[nodiscard]] DeckSpot Of(const Part& part) const {
    return {x + cos * part.offset.x - sin * part.offset.y, y + sin * part.offset.x + cos * part.offset.y};
  }

  double x;
  double y;
  double z;
  double cos;
  double sin;
};

}  // namespace

const char* NameOf(ObjectClass kind) { return kClasses[static_cast<std::size_t>(kind)].name; }

const char* LabelOf(ObjectClass kind) { return kClasses[static_cast<std::size_t>(kind)].label; }

ObjectClass ObjectClassOf(std::string_view name) {
  for (const ClassNames& known : kClasses) {
    if (name == known.name) return known.kind;
  }
  throw std::invalid_argument("unknown class of object '" + std::string(name) + "'");
}

ObjectPose SceneObject::PoseAt(double t) const {
  if (path.empty()) throw std::out_of_range("tuple index out of range");
  if (path.size() == 1 || t <= path.front().t) return StandingAt(path.front());
  if (t >= path.back().t) return StandingAt(path.back());
  for (std::size_t i = 0; i + 1 < path.size(); ++i) {
    const Keyframe& a = path[i];
    const Keyframe& b = path[i + 1];
    if (!(a.t <= t && t <= b.t)) continue;
    const double span = MaxOf(b.t - a.t, 1e-9);
    const double k = (t - a.t) / span;
    const double yaw_deg = a.yaw_deg + (foundation::numeric::FloorModulo(b.yaw_deg - a.yaw_deg + 180, 360) - 180) * k;
    return {a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k,
            Radians(yaw_deg),      (b.x - a.x) / span,    (b.y - a.y) / span};
  }
  return StandingAt(path.back());
}

ObjectExtent SceneObject::Extent() const {
  if (parts.empty()) throw std::invalid_argument("an object without parts has no extent");
  double x_min = kEver, x_max = -kEver, y_min = kEver, y_max = -kEver;
  double top = 0.0;
  for (const auto& [solid, offset] : parts) {
    const bool box = solid.kind == SolidKind::kBox;
    const double half_x = box ? solid.length_m / 2 : solid.radius_m;
    const double half_y = box ? solid.width_m / 2 : solid.radius_m;
    x_min = std::min(x_min, offset.x - half_x);
    x_max = std::max(x_max, offset.x + half_x);
    y_min = std::min(y_min, offset.y - half_y);
    y_max = std::max(y_max, offset.y + half_y);
    top = std::max(top, offset.z + (solid.kind == SolidKind::kSphere ? solid.radius_m : solid.height_m));
  }
  return {x_max - x_min, y_max - y_min, top};
}

bool SceneObject::OnDeck() const {
  if (path.empty()) throw std::out_of_range("tuple index out of range");
  return path.front().z < kOnDeckM && kind != ObjectClass::kDrone;
}

const SceneObject* DeckScene::Find(std::int32_t id) const {
  // Of two objects with one id the later one counts.
  for (auto item = objects_.rbegin(); item != objects_.rend(); ++item) {
    if (item->id == id) return &*item;
  }
  return nullptr;
}

SceneShapes DeckScene::ShapesAt(double t) const {
  SceneShapes shapes;
  for (const SceneObject& item : objects_) {
    if (!item.PresentAt(t)) continue;
    const Placement place(item.PoseAt(t));
    for (const Part& part : item.parts) {
      const Solid& solid = part.solid;
      const auto [x, y] = place.Of(part);
      const double base = place.z + part.offset.z;
      switch (solid.kind) {
        case SolidKind::kBox:
          shapes.boxes.push_back({{x, y, base + solid.height_m / 2},
                                  {solid.length_m / 2, solid.width_m / 2, solid.height_m / 2}, place.cos, place.sin, item.id});
          break;
        case SolidKind::kCylinder:
          shapes.cylinders.push_back({x, y, base, base + solid.height_m, solid.radius_m, item.id});
          break;
        case SolidKind::kSphere:
          shapes.spheres.push_back({{x, y, base}, solid.radius_m, item.id});
          break;
      }
    }
  }
  return shapes;
}

TruthGrid DeckScene::TruthGridAt(double t, std::span<const DeckSpot> cells, double cell_m) const {
  const double half_cell = cell_m / 2;
  TruthGrid grid{std::vector<float>(cells.size(), 0.0F), std::vector<std::int32_t>(cells.size(), -1)};
  for (const SceneObject& item : objects_) {
    if (!item.PresentAt(t) || !item.OnDeck()) continue;
    const Placement place(item.PoseAt(t));
    for (const Part& part : item.parts) {
      const Solid& solid = part.solid;
      if (solid.kind == SolidKind::kSphere) continue;  // a head: the body below it fills the cell
      const double top_m = place.z + part.offset.z + solid.height_m;
      if (top_m < kObstacleM) continue;
      const auto [x, y] = place.Of(part);
      const auto top = static_cast<float>(top_m);
      const double reach_x = solid.length_m / 2 + half_cell;
      const double reach_y = solid.width_m / 2 + half_cell;
      const double radius_square = solid.radius_m * solid.radius_m;
      for (std::size_t i = 0; i < cells.size(); ++i) {
        const double dx = cells[i].x - x;
        const double dy = cells[i].y - y;
        bool inside = false;
        if (solid.kind == SolidKind::kBox) {
          inside =
              std::fabs(place.cos * dx + place.sin * dy) <= reach_x && std::fabs(-place.sin * dx + place.cos * dy) <= reach_y;
        } else {
          const double beyond_x = MaxOf(std::fabs(dx) - half_cell, 0.0);
          const double beyond_y = MaxOf(std::fabs(dy) - half_cell, 0.0);
          inside = beyond_x * beyond_x + beyond_y * beyond_y <= radius_square;
        }
        if (!inside || !(top > grid.height_m[i])) continue;
        grid.height_m[i] = top;
        grid.owner[i] = item.id;
      }
    }
  }
  return grid;
}

std::vector<TruthObject> DeckScene::TruthObjectsAt(double t) const {
  std::vector<TruthObject> present;
  for (const SceneObject& item : objects_) {
    if (item.PresentAt(t))
      present.push_back({item.id, item.kind, item.label, item.PoseAt(t), item.Extent(), item.known, item.OnDeck()});
  }
  return present;
}

SceneObject MakeStructure(std::int32_t id, const Structure& structure) {
  SceneObject object;
  object.id = id;
  object.kind = ObjectClass::kStructure;
  object.label = structure.label;
  object.parts = {{structure.solid, {0.0, 0.0, structure.base_z}}};
  object.path = {{0.0, structure.x, structure.y, 0.0, structure.yaw_deg}};
  object.known = true;
  object.source = structure.id;
  return object;
}

namespace {

[[nodiscard]] SceneObject Placed(std::int32_t id, ObjectClass kind, std::vector<Part> parts, std::vector<Keyframe> path,
                                 double appear_s = -kEver, double vanish_s = kEver) {
  SceneObject object;
  object.id = id;
  object.kind = kind;
  object.label = LabelOf(kind);
  object.parts = std::move(parts);
  object.path = std::move(path);
  object.appear_s = appear_s;
  object.vanish_s = vanish_s;
  return object;
}

}  // namespace

SceneObject MakePerson(std::int32_t id, std::vector<Keyframe> path, double appear_s, double vanish_s, double height_m) {
  return Placed(id, ObjectClass::kPerson,
                {{Solid::Cylinder(0.24, height_m - 0.25), {0.0, 0.0, 0.0}}, {Solid::Sphere(0.13), {0.0, 0.0, height_m - 0.13}}},
                std::move(path), appear_s, vanish_s);
}

SceneObject MakeGroundVehicle(std::int32_t id, std::vector<Keyframe> path, double appear_s, double vanish_s) {
  return Placed(id, ObjectClass::kVehicle,
                {{Solid::Box(2.6, 1.4, 1.25), {0.0, 0.0, 0.0}}, {Solid::Box(1.2, 1.3, 0.55), {-0.5, 0.0, 1.25}}},
                std::move(path), appear_s, vanish_s);
}

SceneObject MakeParkedAircraft(std::int32_t id, double x, double y, double yaw_deg) {
  return Placed(id, ObjectClass::kAircraft,
                {{Solid::Box(8.6, 1.9, 2.0), {0.0, 0.0, 0.55}},
                 {Solid::Box(1.7, 11.6, 0.3), {0.4, 0.0, 2.25}},
                 {Solid::Box(1.0, 4.2, 0.25), {-3.8, 0.0, 2.0}},
                 {Solid::Box(2.4, 2.2, 0.55), {0.0, 0.0, 0.0}}},
                {{0.0, x, y, 0.0, yaw_deg}});
}

SceneObject MakeDebris(std::int32_t id, double x, double y, const Solid& solid, double yaw_deg, double appear_s) {
  return Placed(id, ObjectClass::kDebris, {{solid, {0.0, 0.0, 0.0}}}, {{0.0, x, y, 0.0, yaw_deg}}, appear_s);
}

SceneObject MakeDrone(std::int32_t id, std::vector<Keyframe> path, double appear_s, double vanish_s) {
  return Placed(id, ObjectClass::kDrone, {{Solid::Sphere(0.45), {0.0, 0.0, 0.0}}}, std::move(path), appear_s, vanish_s);
}

}  // namespace aerodt::engine::simulation::landing_assist
