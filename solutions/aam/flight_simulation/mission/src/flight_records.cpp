#include "aerodt/solutions/aam/flight_simulation/flight_records.hpp"

#include <cmath>
#include <string_view>

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using foundation::records::Json;

// The items of a list that may be missing or null.
const Json::List& ItemsOf(const Json& record, std::string_view name) {
  static const Json::List kNone;
  const Json* found = record.Find(name);
  return found == nullptr || found->IsNull() ? kNone : found->AsList();
}

std::vector<PlanPoint> OutlineFrom(const Json& corners) {
  std::vector<PlanPoint> outline;
  outline.reserve(corners.AsList().size());
  for (const Json& corner : corners.AsList()) outline.push_back({corner.At(0).AsReal(), corner.At(1).AsReal()});
  return outline;
}

FlightSite::Terrain TerrainFrom(const Json& grid) {
  FlightSite::Terrain terrain;
  terrain.spacing_m = grid.At("spacing_m").AsReal();
  terrain.half_cells = static_cast<std::int64_t>(std::trunc(grid.At("half_cells").AsReal()));
  for (const Json& row : grid.At("rise_m").AsList()) {
    std::vector<double>& heights = terrain.rise_m.emplace_back();
    heights.reserve(row.AsList().size());
    for (const Json& height : row.AsList()) heights.push_back(height.AsReal());
  }
  return terrain;
}

}  // namespace

FlightSite FlightSite::FromRecord(const Json& record) {
  FlightSite site;
  site.id = record.TextOr("id", "");
  if (record.Flag("origin")) {
    const Json& origin = record.At("origin");
    site.origin.emplace();
    site.origin->latitude_deg = origin.At("latitude").AsReal();
    site.origin->longitude_deg = origin.At("longitude").AsReal();
    site.origin->orthometric_height_m.ReadFrom(origin);
  }
  const Json::List& buildings = ItemsOf(record, "buildings");
  site.buildings.reserve(buildings.size());
  for (const Json& building : buildings) {
    site.buildings.push_back(
        {building.TextIf("label").value_or(""), building.At("height_m").AsReal(), OutlineFrom(building.At("footprint"))});
  }
  if (record.Flag("terrain")) site.terrain = TerrainFrom(record.At("terrain"));
  site.on_terrain = record.TextIf("ground") == "terrain";
  site.range_m.ReadFrom(record);
  site.return_altitude_m.ReadFrom(record);
  site.ceiling_m.ReadFrom(record);
  site.pad_radius_m.ReadFrom(record);
  site.heading_deg.ReadFrom(record);
  if (record.Flag("runway")) site.runway_length_m.ReadFrom(record.At("runway"));
  if (record.Flag("field") && record.At("field").Flag("windsock")) {
    const Json& windsock = record.At("field").At("windsock");
    site.windsock = {windsock.At("at").At(0).AsReal(), windsock.At("at").At(1).AsReal(), windsock.RealOr("pole_m", 5.4)};
  }
  for (const Json& water : ItemsOf(record, "water")) site.water.push_back(OutlineFrom(water.At("points")));
  return site;
}

FlightProfile FlightProfile::FromRecord(const Json& record) {
  FlightProfile profile;
  profile.id = record.TextIf("id").value_or("");
  for (RecordNumber* number :
       {&profile.speed_mps, &profile.climb_mps, &profile.descent_mps, &profile.yaw_rate_deg_s, &profile.endurance_minutes,
        &profile.takeoff_height_m, &profile.cruise_height_m, &profile.wing_speed_mps, &profile.rotor_span_m,
        &profile.collision_radius_m, &profile.mass_kg, &profile.wingspan_m, &profile.rotation_speed_mps,
        &profile.approach_speed_mps, &profile.cruise_speed_mps}) {
    number->ReadFrom(record);
  }
  if (record.Flag("hand_cruise")) profile.hand_cruise = models::HandCruise::FromRecord(record.At("hand_cruise"));
  profile.cruise_supported = record.Flag("cruise_supported");
  profile.control_surfaces = record.Flag("control_surfaces");
  profile.practice = record.Flag("aam_practice");
  profile.wing_bank_deg.ReadFrom(record);
  for (const Json& name : ItemsOf(record, "wind_profiles")) profile.wind_profiles.push_back(name.AsText());
  return profile;
}

FlightScenario FlightScenario::FromRecord(const Json& record) {
  const auto point = [](const Json& place) {
    return FieldPoint{place.At("north_m").AsReal(), place.At("east_m").AsReal(), place.At("altitude_m").AsReal()};
  };
  FlightScenario scenario;
  scenario.id = record.TextIf("id").value_or("");
  for (const Json& waypoint : ItemsOf(record, "waypoints")) scenario.waypoints.push_back(point(waypoint));
  if (record.Flag("subject")) {
    const Json& subject = record.At("subject");
    scenario.subject = {subject.At("north_m").AsReal(), subject.At("east_m").AsReal(), subject.At("height_m").AsReal()};
  }
  if (record.Flag("departure_paths")) {
    for (const auto& [model, path] : record.At("departure_paths").AsRecord().Members()) {
      std::vector<FieldPoint>& points = scenario.departure_paths[model];
      for (const Json& place : path.AsList()) {
        points.push_back({place.At(0).AsReal(), place.At(1).AsReal(), place.At(2).AsReal()});
      }
    }
  }
  return scenario;
}

}  // namespace aerodt::solutions::aam::flight_simulation
