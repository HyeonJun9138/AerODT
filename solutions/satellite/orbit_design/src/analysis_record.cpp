// A design analysis as the plain values the design screen reads, and the request it is asked with.
#include <algorithm>
#include <array>
#include <stdexcept>
#include <string_view>
#include <utility>

#include "aerodt/solutions/satellite/orbit_design/analysis.hpp"

namespace aerodt::solutions::satellite::orbit_design {
namespace {

using foundation::records::Json;
using foundation::records::Number;
using foundation::records::OrNull;

constexpr std::array<std::string_view, 3> kLightWords{"all", "day", "night"};

[[nodiscard]] Json Written(const mission_simulation::Vector& vector) { return Json(Json::List(vector.begin(), vector.end())); }

// Whether `record` names one of `items`.
template <typename Item>
[[nodiscard]] bool Names(const Json& id, const std::vector<Item>& items) {
  return id.IsText() && std::any_of(items.begin(), items.end(), [&](const Item& item) { return item.id == id.AsText(); });
}

}  // namespace

void Access::WriteTo(Json& record) const {
  Json intervals = Json::Array();
  for (const auto& [start_s, end_s] : intervals_s) intervals.Append(Json::Array({start_s, end_s}));
  record.Set("count", count);
  record.Set("minutes_per_day", minutes_per_day);
  record.Set("mean_minutes", OrNull(mean_minutes));
  record.Set("max_gap_minutes", max_gap_minutes);
  record.Set("covered_pct", covered_pct);
  record.Set("intervals", std::move(intervals));
}

ObservationRequest ObservationRequest::FromRecord(const Json& record, const mission_simulation::Configuration& configuration) {
  constexpr std::array<std::string_view, 4> kFields{"target_id", "station_id", "light", "relay"};
  if (!record.IsRecord()) throw std::invalid_argument("관측 조건을 확인하세요.");
  for (const auto& [field, value] : record.AsRecord().Members()) {
    if (std::find(kFields.begin(), kFields.end(), field) == kFields.end())
      throw std::invalid_argument("관측 조건을 확인하세요.");
  }
  ObservationRequest request;
  const Json* const target = record.Find("target_id");
  const Json* const station = record.Find("station_id");
  const bool to_station = station && !station->IsNull();
  if (!target || !Names(*target, configuration.targets) || (to_station && !Names(*station, configuration.stations)))
    throw std::invalid_argument("관측 대상과 지상국을 확인하세요.");
  request.target_id = target->AsText();
  if (to_station) request.station_id = station->AsText();
  if (const Json* const light = record.Find("light")) {
    const auto word = light->IsText() ? std::find(kLightWords.begin(), kLightWords.end(), light->AsText()) : kLightWords.end();
    if (word == kLightWords.end()) throw std::invalid_argument("관측 시간대와 중계 조건을 확인하세요.");
    request.light = static_cast<Light>(word - kLightWords.begin());
  }
  if (const Json* const relay = record.Find("relay")) {
    if (!relay->IsBool()) throw std::invalid_argument("관측 시간대와 중계 조건을 확인하세요.");
    request.relay = relay->AsBool();
  }
  return request;
}

Json OpportunityReport::ToRecord() const {
  Json record = Json::Object({{"target_id", request.target_id},
                              {"station_id", OrNull(request.station_id)},
                              {"light", kLightWords[static_cast<std::size_t>(request.light)]},
                              {"relay", request.relay}});
  access.WriteTo(record);
  record.Set("events", events);
  record.Set("unresolved", unresolved);
  record.Set("max_wait_minutes", OrNull(max_wait_minutes));
  return record;
}

Json DesignAnalysis::ToRecord(const Json& document, const Number& hours) const {
  Json record = Json::Object({{"schema_version", 1},
                              {"hours", hours},
                              {"sample_s", kSampleS},
                              {"epoch_utc", document.At("scenario").At("epoch_utc")}});
  if (opportunity) record.Set("opportunity", opportunity->ToRecord());
  record.Set("model", "원 궤도 이체 운동, J2 승교점 이동, 구형 지구, 원통 그림자");
  Json constellation = document.At("constellation");
  constellation.Set("satellites", members.size());
  record.Set("constellation", std::move(constellation));
  record.Set("orbit", Json::Object({{"period_min", orbit.period_min},
                                    {"speed_km_s", orbit.speed_km_s},
                                    {"revolutions_per_day", orbit.revolutions_per_day},
                                    {"node_drift_deg_per_day", orbit.node_drift_deg_per_day},
                                    {"shadow_pct", orbit.shadow_pct},
                                    {"neighbour_range_km", OrNull(orbit.neighbour_range_km)}}));
  Json isl_links = Json::Array();
  for (const PairFigures& pair : pairs) {
    isl_links.Append(Json::Object({{"a", pair.a},
                                   {"b", pair.b},
                                   {"available_pct", pair.available_pct},
                                   {"min_range_km", pair.min_range_km},
                                   {"max_range_km", pair.max_range_km}}));
  }
  record.Set("isl_links", std::move(isl_links));
  record.Set("network", Json::Object({{"isl_pairs", network.pairs},
                                      {"isl_availability_pct", OrNull(network.availability_pct)},
                                      {"ground_reach_pct", network.ground_reach_pct},
                                      {"mean_hops_to_ground", OrNull(network.mean_hops_to_ground)}}));
  // Stations and targets as they were given, with their figures.
  Json shown_stations = Json::Array();
  for (std::size_t index = 0; index < stations.size(); ++index) {
    Json station = document.At("stations").AsList()[index];
    stations[index].WriteTo(station);
    shown_stations.Append(std::move(station));
  }
  record.Set("stations", std::move(shown_stations));
  Json shown_targets = Json::Array();
  for (std::size_t index = 0; index < targets.size(); ++index) {
    Json target = document.At("targets").AsList()[index];
    targets[index].access.WriteTo(target);
    target.Set("daylight_minutes_per_day", targets[index].daylight_minutes_per_day);
    shown_targets.Append(std::move(target));
  }
  record.Set("targets", std::move(shown_targets));
  Json satellites = Json::Array();
  for (std::size_t index = 0; index < members.size(); ++index) {
    satellites.Append(Json::Object({{"id", members[index].id},
                                    {"name", names[index]},
                                    {"plane", members[index].plane},
                                    {"slot", members[index].slot},
                                    {"position_ecef_m", Written(start[index].position_ecef_m)},
                                    {"latitude_deg", start[index].latitude_deg},
                                    {"longitude_deg", start[index].longitude_deg}}));
  }
  record.Set("satellites", std::move(satellites));
  Json shown_links = Json::Array();
  for (const auto& link : links) {
    shown_links.Append(Json::Object(
        {{"a", link.a}, {"b", link.b}, {"kind", engine::contracts::sdc::WordOf(link.kind)}, {"available", link.available}}));
  }
  record.Set("links", std::move(shown_links));
  Json shown_rings = Json::Array();
  for (const OrbitRing& ring : rings) {
    Json points = Json::Array();
    for (const auto& point : ring.points) points.Append(Written(point));
    shown_rings.Append(Json::Object({{"plane", ring.plane}, {"points", std::move(points)}}));
  }
  record.Set("rings", std::move(shown_rings));
  Json track = Json::Array();
  for (const auto& [latitude_deg, longitude_deg] : ground_track_deg) track.Append(Json::Array({latitude_deg, longitude_deg}));
  record.Set("ground_track", std::move(track));
  return record;
}

}  // namespace aerodt::solutions::satellite::orbit_design
