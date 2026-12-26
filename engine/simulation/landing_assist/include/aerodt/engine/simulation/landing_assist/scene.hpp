#pragma once

// What stands and moves on the deck, as simple shapes a ray can hit.
//
// Every object is made of parts (boxes, upright cylinders, spheres) placed in its own frame, and moves along keyframes.
// Structures the vertiport's twin knows are objects too, marked `known`: they are the map. The scene answers two questions for
// a time: the shapes to cast rays at, and the truth a perception is checked against (which deck cells are occupied, by what,
// and how high).

#include <cstdint>
#include <limits>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/landing_assist/site.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::simulation::landing_assist {

using foundation::math::Vector3;

// An object counts as on the deck, and so in the deck's occupancy, when its lowest part is this low.
inline constexpr double kOnDeckM = 0.5;
// The height above the deck surface from which something is an obstacle to land on.
inline constexpr double kObstacleM = 0.2;

inline constexpr double kEver = std::numeric_limits<double>::infinity();

enum class ObjectClass { kPerson, kVehicle, kAircraft, kDebris, kStructure, kDrone };

[[nodiscard]] const char* NameOf(ObjectClass kind);
// Throws std::invalid_argument for a name that is none of them.
[[nodiscard]] ObjectClass ObjectClassOf(std::string_view name);
// What the display calls it. A structure has a label of its own.
[[nodiscard]] const char* LabelOf(ObjectClass kind);

struct Part {
  Solid solid;
  Vector3 offset;  // x, y in the object's frame; z of the part's base, of the centre for a sphere
};

struct Keyframe {
  double t{};
  double x{};
  double y{};
  double z{};
  double yaw_deg{};
};

struct ObjectPose {
  double x{};
  double y{};
  double z{};
  double yaw_rad{};
  double vx{};
  double vy{};
};

struct ObjectExtent {
  double length_m{};
  double width_m{};
  double top_m{};
};

struct SceneObject {
  std::int32_t id{};
  ObjectClass kind{ObjectClass::kPerson};
  std::string label;
  std::vector<Part> parts;
  std::vector<Keyframe> path;  // at least one, in the order of time
  double appear_s{-kEver};
  double vanish_s{kEver};
  bool known{false};
  std::string source;          // the structure it came from, for known objects

  [[nodiscard]] bool PresentAt(double t) const { return appear_s <= t && t < vanish_s; }
  // Linear between the keyframes, turning the shorter way, and held at the ends.
  [[nodiscard]] ObjectPose PoseAt(double t) const;
  // Length and width of the footprint and the height of the top, in the object's own frame.
  [[nodiscard]] ObjectExtent Extent() const;
  [[nodiscard]] bool OnDeck() const;
};

struct BoxShape {
  Vector3 centre;
  Vector3 half;  // half the length, width and height
  double yaw_cos{1.0};
  double yaw_sin{0.0};
  std::int32_t object_id{};
};

struct CylinderShape {
  double x{};
  double y{};
  double z_min{};
  double z_max{};
  double radius_m{};
  std::int32_t object_id{};
};

struct SphereShape {
  Vector3 centre;
  double radius_m{};
  std::int32_t object_id{};
};

// All parts present at one time, in deck coordinates.
struct SceneShapes {
  std::vector<BoxShape> boxes;
  std::vector<CylinderShape> cylinders;
  std::vector<SphereShape> spheres;
};

// For every cell the height of what stands in it above the deck and the id of that object, -1 where there is nothing.
struct TruthGrid {
  std::vector<float> height_m;
  std::vector<std::int32_t> owner;
};

// An object as perception would ideally report it.
struct TruthObject {
  std::int32_t id{};
  ObjectClass kind{ObjectClass::kPerson};
  std::string label;
  ObjectPose pose;
  ObjectExtent extent;
  bool known{};
  bool on_deck{};
};

// The objects of one scenario on one deck.
class DeckScene {
 public:
  DeckScene(std::shared_ptr<const DeckSite> site, std::vector<SceneObject> objects)
      : site_(std::move(site)), objects_(std::move(objects)) {}

  [[nodiscard]] const std::shared_ptr<const DeckSite>& Site() const { return site_; }
  [[nodiscard]] const std::vector<SceneObject>& Objects() const { return objects_; }
  // Null when no object has this id.
  [[nodiscard]] const SceneObject* Find(std::int32_t id) const;

  [[nodiscard]] SceneShapes ShapesAt(double t) const;
  // `cells` are the centres of square cells of `cell_m`. A cell is occupied by a part whose footprint reaches into it (the
  // test of the centre is widened by half a cell so that small objects still fill one).
  [[nodiscard]] TruthGrid TruthGridAt(double t, std::span<const DeckSpot> cells, double cell_m) const;
  [[nodiscard]] std::vector<TruthObject> TruthObjectsAt(double t) const;

 private:
  std::shared_ptr<const DeckSite> site_;
  std::vector<SceneObject> objects_;
};

// ---- makers for the objects scenarios place

[[nodiscard]] SceneObject MakeStructure(std::int32_t id, const Structure& structure);
[[nodiscard]] SceneObject MakePerson(std::int32_t id, std::vector<Keyframe> path, double appear_s = -kEver,
                                     double vanish_s = kEver, double height_m = 1.75);
[[nodiscard]] SceneObject MakeGroundVehicle(std::int32_t id, std::vector<Keyframe> path, double appear_s = -kEver,
                                            double vanish_s = kEver);
[[nodiscard]] SceneObject MakeParkedAircraft(std::int32_t id, double x, double y, double yaw_deg);
[[nodiscard]] SceneObject MakeDebris(std::int32_t id, double x, double y, const Solid& solid = Solid::Box(0.55, 0.42, 0.3),
                                     double yaw_deg = 20.0, double appear_s = -kEver);
[[nodiscard]] SceneObject MakeDrone(std::int32_t id, std::vector<Keyframe> path, double appear_s = -kEver,
                                    double vanish_s = kEver);

}  // namespace aerodt::engine::simulation::landing_assist
