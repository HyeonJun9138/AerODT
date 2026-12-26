#include "aerodt/engine/simulation/landing_assist/site.hpp"

#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation::landing_assist {
namespace {

using contracts::DeckBounds;
using foundation::records::Json;

[[nodiscard]] double RealIfGiven(const Json& record, std::string_view name, double otherwise) {
  const Json* const value = record.Find(name);
  return value && value->Truthy() ? value->AsReal() : otherwise;
}

// An id may be a number.
[[nodiscard]] std::string TextIfGiven(const Json& record, std::string_view name, std::string otherwise) {
  const Json* const value = record.Find(name);
  if (!value || !value->Truthy()) return otherwise;
  if (value->IsInteger()) return std::to_string(value->AsInteger());
  if (value->IsReal()) return foundation::numeric::ShortestText(value->AsReal());
  return value->AsText();
}

void AddRailings(const DeckBounds& deck, std::vector<Structure>& structures) {
  constexpr double kHeight = 1.2;
  constexpr double kThickness = 0.1;
  const auto [x0, x1, y0, y1] = deck;
  const Solid along_x = Solid::Box(x1 - x0, kThickness, kHeight);
  const Solid along_y = Solid::Box(kThickness, y1 - y0, kHeight);
  structures.push_back({"rail_n", "난간", along_x, (x0 + x1) / 2, y1 - kThickness / 2});
  structures.push_back({"rail_s", "난간", along_x, (x0 + x1) / 2, y0 + kThickness / 2});
  structures.push_back({"rail_w", "난간", along_y, x0 + kThickness / 2, (y0 + y1) / 2});
  structures.push_back({"rail_e", "난간", along_y, x1 - kThickness / 2, (y0 + y1) / 2});
}

}  // namespace

const char* NameOf(SolidKind kind) {
  switch (kind) {
    case SolidKind::kBox: return "box";
    case SolidKind::kCylinder: return "cylinder";
    case SolidKind::kSphere: break;
  }
  return "sphere";
}

SolidKind SolidKindOf(std::string_view name) {
  for (const SolidKind kind : {SolidKind::kBox, SolidKind::kCylinder, SolidKind::kSphere}) {
    if (name == NameOf(kind)) return kind;
  }
  throw std::invalid_argument("unknown shape '" + std::string(name) + "'");
}

Solid Solid::FromSizes(SolidKind kind, const std::vector<double>& sizes_m) {
  const std::size_t needed = kind == SolidKind::kBox ? 3 : kind == SolidKind::kCylinder ? 2 : 1;
  if (sizes_m.size() != needed)
    throw std::invalid_argument(std::string("a ") + NameOf(kind) + " needs " + std::to_string(needed) + " sizes");
  if (kind == SolidKind::kBox) return Box(sizes_m[0], sizes_m[1], sizes_m[2]);
  return kind == SolidKind::kCylinder ? Cylinder(sizes_m[0], sizes_m[1]) : Sphere(sizes_m[0]);
}

std::vector<double> Solid::Sizes() const {
  if (kind == SolidKind::kBox) return {length_m, width_m, height_m};
  if (kind == SolidKind::kCylinder) return {radius_m, height_m};
  return {radius_m};
}

DeckOrder DeckOrder::FromRecord(const Json& record) {
  DeckOrder order;
  order.vehicle_d_m = RealIfGiven(record, "vehicle_d_m", order.vehicle_d_m);
  order.deck_height_m = RealIfGiven(record, "platform_height_m", RealIfGiven(record, "landing_height_m", order.deck_height_m));
  order.id = TextIfGiven(record, "id", order.id);
  order.name = TextIfGiven(record, "name", order.name);
  order.latitude_deg = record.At("latitude").AsReal();
  order.longitude_deg = record.At("longitude").AsReal();
  order.heading_deg = RealIfGiven(record, "heading_deg", order.heading_deg);
  return order;
}

DeckSite LayOutDeck(const DeckOrder& order, const PadProportions& proportions) {
  const double d = order.vehicle_d_m;
  DeckSite site;
  site.id = order.id;
  site.name = order.name;
  site.latitude_deg = order.latitude_deg;
  site.longitude_deg = order.longitude_deg;
  site.heading_deg = order.heading_deg;
  site.pad = {proportions.tlof * d / 2, proportions.fato * d / 2, proportions.safety * d / 2,
              {-2.0 * d, 4.5 * d, -2.25 * d, 1.5 * d}, order.deck_height_m, d};
  const auto [x0, x1, y0, y1] = site.pad.deck_bounds_m;
  site.neighbour_pads = {{2.75 * d, 0.0}};
  for (const double x : {-0.55 * d, 0.55 * d, 1.65 * d}) site.stands.push_back({x, y0 + 0.45 * d, 90.0});

  const Solid charger = Solid::Box(0.9, 0.6, 1.8);
  const Solid light_pole = Solid::Cylinder(0.18, 10.0);
  AddRailings(site.pad.deck_bounds_m, site.structures);
  site.structures.push_back({"pavilion", "탑승동", Solid::Box(1.1 * d, 0.38 * d, 4.2), 2.9 * d, y0 + 0.35 * d});
  site.structures.push_back({"charger_a", "충전기", charger, -1.1 * d, y0 + 0.95 * d});
  site.structures.push_back({"charger_b", "충전기", charger, 0.0, y0 + 0.95 * d});
  site.structures.push_back({"charger_c", "충전기", charger, 1.1 * d, y0 + 0.95 * d});
  site.structures.push_back({"pole_sw", "조명탑", light_pole, x0 + 1.0, y0 + 1.0});
  site.structures.push_back({"pole_nw", "조명탑", light_pole, x0 + 1.0, y1 - 1.0});
  site.structures.push_back({"pole_se", "조명탑", light_pole, x1 - 1.0, y0 + 1.0});
  site.structures.push_back({"pole_ne", "조명탑", light_pole, x1 - 1.0, y1 - 1.0});
  site.structures.push_back({"lidar_pole", "센서 기둥", Solid::Cylinder(0.14, 8.0), -1.5 * d, y0 + 0.9 * d});
  site.structures.push_back({"windsock", "풍향계", Solid::Cylinder(0.08, 6.0), x0 + 3.0, y1 - 3.0});
  return site;
}

Json DeckSite::ToRecord() const {
  Json::List neighbours;
  for (const DeckSpot& spot : neighbour_pads) neighbours.push_back(Json::Array({spot.x, spot.y}));
  Json::List parking;
  for (const ParkingStand& stand : stands) parking.push_back(Json::Array({stand.x, stand.y, stand.yaw_deg}));
  Json::List fixed;
  for (const Structure& item : structures) {
    Json::List sizes;
    for (const double size : item.solid.Sizes()) sizes.push_back(size);
    fixed.push_back(Json::Object({{"id", item.id},
                                  {"label", item.label},
                                  {"kind", NameOf(item.solid.kind)},
                                  {"x", item.x},
                                  {"y", item.y},
                                  {"size", std::move(sizes)},
                                  {"yaw_deg", item.yaw_deg},
                                  {"base_z", item.base_z}}));
  }
  const DeckBounds& deck = pad.deck_bounds_m;
  return Json::Object({{"id", id},
                       {"name", name},
                       {"latitude", latitude_deg},
                       {"longitude", longitude_deg},
                       {"heading_deg", heading_deg},
                       {"deck_height_m", pad.deck_height_m},
                       {"vehicle_d_m", pad.vehicle_d_m},
                       {"tlof_radius_m", pad.tlof_radius_m},
                       {"fato_radius_m", pad.fato_radius_m},
                       {"safety_radius_m", pad.safety_radius_m},
                       {"deck_bounds_m", Json::Array({deck.x_min, deck.x_max, deck.y_min, deck.y_max})},
                       {"neighbour_pads", std::move(neighbours)},
                       {"stands", std::move(parking)},
                       {"structures", std::move(fixed)}});
}

}  // namespace aerodt::engine::simulation::landing_assist
