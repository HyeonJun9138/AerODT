#pragma once

// The deck a landing is made on, laid out from a vertiport record.
//
// Sizes follow the usual vertiport proportions for a vehicle of size D: a touchdown and lift-off area (TLOF) of 0.83 D across,
// a final approach and take-off area (FATO) of 1.5 D, and a safety area of 2 D. The structures here are the ones the
// vertiport's own twin knows: they are the map, drawn as such until a sensor sees them.

#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/landing_assist.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::simulation::landing_assist {

// The simple shapes the deck and everything on it are made of.
enum class SolidKind { kBox, kCylinder, kSphere };

struct Solid {
  SolidKind kind{SolidKind::kBox};
  double length_m{};  // of a box, along x of its own frame
  double width_m{};   // of a box, along y
  double height_m{};  // of a box or an upright cylinder
  double radius_m{};  // of a cylinder or a sphere

  [[nodiscard]] static constexpr Solid Box(double length_m, double width_m, double height_m) {
    return {SolidKind::kBox, length_m, width_m, height_m, 0.0};
  }
  [[nodiscard]] static constexpr Solid Cylinder(double radius_m, double height_m) {
    return {SolidKind::kCylinder, 0.0, 0.0, height_m, radius_m};
  }
  [[nodiscard]] static constexpr Solid Sphere(double radius_m) { return {SolidKind::kSphere, 0.0, 0.0, 0.0, radius_m}; }

  // The sizes as records list them: length, width, height; radius, height; radius.
  [[nodiscard]] static Solid FromSizes(SolidKind kind, const std::vector<double>& sizes_m);
  [[nodiscard]] std::vector<double> Sizes() const;
};

// A fixed part of the deck, a box or a cylinder.
struct Structure {
  std::string id;
  std::string label;
  Solid solid;
  double x{};
  double y{};
  double yaw_deg{};
  double base_z{};
};

struct DeckSpot {
  double x{};
  double y{};
};

struct ParkingStand {
  double x{};
  double y{};
  double yaw_deg{};
};

struct DeckSite {
  std::string id;
  std::string name;
  double latitude_deg{};
  double longitude_deg{};
  double heading_deg{};
  contracts::PadGeometry pad;
  std::vector<Structure> structures;
  std::vector<DeckSpot> neighbour_pads;
  std::vector<ParkingStand> stands;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// What a deck is laid out from: an entry of the example vertiports.
struct DeckOrder {
  std::string id{"site"};
  std::string name{"버티포트"};
  double latitude_deg{};
  double longitude_deg{};
  double heading_deg{0.0};
  double vehicle_d_m{16.0};
  double deck_height_m{30.0};

  // A size or a height of zero counts as not given.
  [[nodiscard]] static DeckOrder FromRecord(const foundation::records::Json& record);
};

// Diameters of the areas as multiples of the vehicle's size.
struct PadProportions {
  double tlof{0.83};
  double fato{1.5};
  double safety{2.0};
};

[[nodiscard]] DeckSite LayOutDeck(const DeckOrder& order, const PadProportions& proportions = {});

[[nodiscard]] const char* NameOf(SolidKind kind);
// Throws std::invalid_argument for a name that is none of them.
[[nodiscard]] SolidKind SolidKindOf(std::string_view name);

}  // namespace aerodt::engine::simulation::landing_assist
