// The records of boarding: what is read of a layout and of an aircraft's asset record, and what the browser replays
// (passenger_boarding.js).

#include <cstddef>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/boarding_records.hpp"
#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::models {

using foundation::records::Json;
using foundation::records::ListOf;
using foundation::records::OrNull;

namespace {

constexpr const char* kSource = "planned-passenger-visualization";
constexpr const char* kPassengerAsset = "kenney_blocky_person_a";
constexpr double kPassengerHeightM = 1.75;

[[nodiscard]] Json Place(LonLat place) { return Json::Array({place.longitude_deg, place.latitude_deg}); }

[[nodiscard]] Json Places(const std::vector<LonLat>& places) {
  Json::List list;
  list.reserve(places.size());
  for (const LonLat& place : places) list.push_back(Place(place));
  return Json(std::move(list));
}

// Heights above the deck: whole zeros on the deck itself, metres from the sill inward.
[[nodiscard]] Json Heights(const std::vector<double>& heights_m, std::size_t first_in_cabin, std::size_t count) {
  Json::List list(heights_m.size(), Json(0));
  for (std::size_t i = first_in_cabin; i < first_in_cabin + count; ++i) list[i] = heights_m[i];
  return Json(std::move(list));
}

}  // namespace

BoardingDeck BoardingDeck::FromRecord(const Json& layout) { return boarding_records::DeckOf(layout); }

AircraftDoor AircraftDoor::FromRecord(const Json& ground_door) { return boarding_records::DoorOf(ground_door); }

int PeopleAboard(const Json& schedule, double elapsed_s, bool alighting) {
  return boarding_records::AboardBy(schedule, elapsed_s, alighting);
}

Json LoungeWalk::ToRecord() const {
  Json::Record record;
  record.Append("path", Places(path));
  record.Append("distances_m", ListOf(distances_m));
  record.Append("height_offsets_m", ListOf(height_offsets_m));
  record.Append("queue", Places(queue));
  record.Append("queue_bearing_deg", queue_bearing_deg);
  record.Append("duration_s", duration_s);
  if (!lift) return Json(std::move(record));
  record.Append("lift", Json::Object({{"inside", Place(lift->inside)}, {"door", Place(lift->door)}, {"close_s", kLiftCloseS}}));
  if (!lift_path.empty()) {
    record.Append("lift_path", Json::Object({{"path", Places(lift_path)}, {"distances_m", ListOf(lift_distances_m)}}));
    Json::List down;
    for (std::size_t i = 0; i < queue.size(); ++i) down.push_back(i % 2 ? "lift" : "stair");
    record.Append("down", std::move(down));
    return Json(std::move(record));
  }
  Json::List arrivals;
  for (const Arrival& arrival : gather) {
    arrivals.push_back(Json::Object({{"path", Places(arrival.path)}, {"distances_m", ListOf(arrival.distances_m)},
                                     {"appear_s", arrival.appear_s}}));
  }
  record.Append("gather", std::move(arrivals));
  return Json(std::move(record));
}

Json StairHandWalk::ToRecord() const {
  Json::Record record;
  record.Append("path", Places(path));
  record.Append("distances_m", ListOf(distances_m));
  record.Append("walk_mps", kCrewMps);
  record.Append("face", Place(face));
  record.Append("role", "crew");
  record.Append("crew_role", "stair");
  record.Append("wait_m", wait_m);
  record.Append("at_post_s", at_post_s);
  record.Append("bearing_deg", bearing_deg);
  if (hold_s) record.Append("hold_s", *hold_s);
  return Json(std::move(record));
}

Json BoardingSchedule::ToRecord() const {
  const std::size_t on_deck = path.size() - 1;  // the points of a walk before the sill, or after it
  Json::Record record;
  record.Append("schema_version", 1);
  record.Append("source", kSource);
  record.Append("gate", gate);
  record.Append("start_stage", alighting ? "charge" : "gate_out");
  record.Append("facility", facility);
  record.Append("count", count);
  record.Append("path", Places(path));
  record.Append("distances_m", ListOf(distances_m));
  record.Append("walk_mps", kWalkMps);
  record.Append("walk_s", walk_s);
  record.Append("enter_s", enter_s);
  record.Append("release_s", ListOf(release_s));
  record.Append("door_side", door_side);
  record.Append("door_height_m", door_height_m);
  record.Append("path_height_offsets_m", Heights(std::vector<double>(path.size(), door_height_m), alighting ? 0 : on_deck, 1));
  record.Append("asset_id", kPassengerAsset);
  record.Append("height_m", kPassengerHeightM);
  record.Append("datum", OrNull(datum));
  if (lounge) {
    record.Append("alighting", alighting);
    record.Append("lounge", lounge->ToRecord());
  }
  if (walk_visible) {
    record.Append("crew", crew ? crew->ToRecord() : Json());
  } else {
    record.Append("walk_visible", false);
  }
  if (exterior_limit_m) {
    record.Set("alighting", alighting);
    record.Append("exterior_limit_m", *exterior_limit_m);
  }
  if (!passenger_routes.empty()) {
    Json::List routes;
    for (std::size_t i = 0; i < passenger_routes.size(); ++i) {
      const PassengerRoute& walk = passenger_routes[i];
      Json::Record route;
      route.Append("seat_index", i);
      route.Append("path", Places(walk.path));
      route.Append("distances_m", ListOf(walk.distances_m));
      route.Append("path_height_offsets_m", Heights(walk.path_height_offsets_m, alighting ? 0 : on_deck, walk.path.size() - on_deck));
      route.Append("sill_distance_m", walk.sill_distance_m);
      route.Append("walk_s", walk.walk_s);
      if (walk.seat) {
        route.Append("seat", Json::Object({{"figure", walk.seat->figure}, {"at", Place(walk.seat->at)}, {"heading_deg", walk.seat->heading_deg}}));
        route.Append("times_s", ListOf(walk.times_s));
        route.Append("sill_s", walk.sill_s);
        route.Append("foot_s", walk.foot_s);
      }
      routes.push_back(Json(std::move(route)));
    }
    record.Append("passenger_routes", std::move(routes));
    record.Set("alighting", alighting);
  }
  if (door_clear_s) record.Append("door_clear_s", *door_clear_s);
  if (walk_height_m) record.Append("walk_height_m", *walk_height_m);
  if (walk_width_m) record.Append("walk_width_m", *walk_width_m);
  if (boarding_motion) {
    record.Append("boarding_motion", Json::Object({{"version", 1},
                                                   {"heading_deg", boarding_motion->heading_deg},
                                                   {"run_m", boarding_motion->run_m},
                                                   {"treads", boarding_motion->treads},
                                                   {"seat_top_m", boarding_motion->seat_top_m},
                                                   {"stair_open_s", boarding_motion->stair_open_s}}));
  }
  record.Append("duration_s", duration_s);
  if (nobody_shown) record.Set("walk_visible", false);
  return Json(std::move(record));
}

Json GatheringParty::ToRecord() const {
  constexpr int kNever = 1'000'000;  // nobody is released: they wait where they stand
  Json::Record record;
  record.Append("schema_version", 1);
  record.Append("source", kSource);
  record.Append("gate", gate);
  record.Append("gathering", true);
  record.Append("facility", facility);
  record.Append("count", count);
  record.Append("path", Json::Array({Place(door), Place(door)}));
  record.Append("distances_m", Json::Array({0.0, 0.0}));
  record.Append("walk_mps", kWalkMps);
  record.Append("walk_s", 0.0);
  record.Append("enter_s", kEnterS);
  record.Append("release_s", Json::List(static_cast<std::size_t>(count), Json(kNever)));
  record.Append("duration_s", 0.0);
  record.Append("alighting", false);
  record.Append("path_height_offsets_m", Json::Array({0, 0}));
  record.Append("asset_id", kPassengerAsset);
  record.Append("height_m", kPassengerHeightM);
  record.Append("lounge", lounge.ToRecord());
  return Json(std::move(record));
}

}  // namespace aerodt::models
