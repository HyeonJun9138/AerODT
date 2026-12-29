#include "aerodt/models/route_network.hpp"

#include <algorithm>
#include <iterator>
#include <numeric>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/network_records.hpp"

namespace aerodt::models {

using foundation::numeric::CompensatedSum;

namespace {

[[nodiscard]] std::string DisplayName(const std::string& id, const std::optional<std::string>& name) {
  return name && !name->empty() ? *name : id;
}

// A waypoint keeps the datum it was designed against: 1,000 ft above ground is over the ground beneath it, not over the sea.
[[nodiscard]] AirWaypoint PlaceOf(const RouteNode& node) {
  return {node.id,
          DisplayName(node.id, node.name),
          node.latitude_deg,
          node.longitude_deg,
          node.altitude_m,
          node.above_sea_level ? HeightDatum::SeaLevel() : HeightDatum::Ground(),
          false};
}

// A route meets a pad at the hover point over its deck, so the deck is the datum and the hover height is what is added.
[[nodiscard]] AirWaypoint PlaceOf(const FatoEndpoint& pad) {
  return {
      pad.id, DisplayName(pad.id, pad.name), pad.latitude_deg, pad.longitude_deg, pad.hover_m, HeightDatum::Deck(pad.vertiport),
      true};
}

}  // namespace

RouteNetwork::RouteNetwork(std::vector<RouteNode> nodes, std::vector<FatoEndpoint> pads, std::vector<RouteLink> links)
    : nodes_(std::move(nodes)), pads_(std::move(pads)), links_(std::move(links)) {
  std::vector<AirWaypoint> listed;
  listed.reserve(nodes_.size() + pads_.size());
  for (const RouteNode& node : nodes_) listed.push_back(PlaceOf(node));
  for (const FatoEndpoint& pad : pads_) listed.push_back(PlaceOf(pad));
  std::stable_sort(listed.begin(), listed.end(), [](const AirWaypoint& a, const AirWaypoint& b) { return a.id < b.id; });
  places_.reserve(listed.size());
  for (AirWaypoint& place : listed) {
    if (!places_.empty() && places_.back().id == place.id) {
      places_.back() = std::move(place);
    } else {
      places_.push_back(std::move(place));
    }
  }

  ways_.resize(places_.size());
  for (std::size_t i = 0; i < links_.size(); ++i) {
    const RouteLink& link = links_[i];
    if (link.refused || !link.from || !link.to) continue;
    const auto from = IndexOf(*link.from);
    const auto to = IndexOf(*link.to);
    if (!from || !to) continue;
    const double distance_m = places_[*from].DistanceTo(places_[*to]);
    ways_[*from].push_back({*to, distance_m, i, false});
    // A drawn cruise corridor joins its waypoints both ways; climbs and descents keep their direction.
    if (link.segment == "F" && !link.one_way && !places_[*from].pad && !places_[*to].pad) {
      ways_[*to].push_back({*from, distance_m, i, true});
    }
  }
  const auto bearing = [this](std::size_t from, std::size_t to) {
    const AirWaypoint &a = places_[from], &b = places_[to];
    return foundation::geodesy::InitialBearing(a.latitude_deg, a.longitude_deg, b.latitude_deg, b.longitude_deg);
  };
  std::vector<std::vector<WingWays::Leg>> legs(places_.size());
  std::vector<bool> is_pad(places_.size());
  std::vector<std::size_t> rank(places_.size());  // the places stand in the order of their ids
  std::iota(rank.begin(), rank.end(), std::size_t{0});
  for (std::size_t from = 0; from < places_.size(); ++from) {
    is_pad[from] = places_[from].pad;
    for (const Way& way : ways_[from]) {
      legs[from].push_back({way.to, way.cost, way.cost, bearing(from, way.to), bearing(way.to, from) + 180.0});
    }
  }
  wing_ways_ = WingWays(std::move(legs), std::move(is_pad), std::move(rank), 1.0, true);

  by_name_.resize(nodes_.size() + pads_.size());
  std::iota(by_name_.begin(), by_name_.end(), std::size_t{0});
  std::erase_if(by_name_, [this](std::size_t i) { return !ListedAt(i).name; });
  std::stable_sort(by_name_.begin(), by_name_.end(),
                   [this](std::size_t a, std::size_t b) { return *ListedAt(a).name < *ListedAt(b).name; });

  if (std::all_of(links_.begin(), links_.end(), [](const RouteLink& link) { return link.from && link.to; })) {
    by_ends_.resize(links_.size());
    std::iota(by_ends_.begin(), by_ends_.end(), std::size_t{0});
    std::stable_sort(by_ends_.begin(), by_ends_.end(), [this](std::size_t a, std::size_t b) { return EndsOf(a) < EndsOf(b); });
  }
}

RouteNetwork RouteNetwork::FromRecord(const foundation::records::Json& network) { return network_records::NetworkOf(network); }

RouteNetwork::Listed RouteNetwork::ListedAt(std::size_t index) const {
  if (index < nodes_.size()) return {nodes_[index].id, nodes_[index].name};
  const FatoEndpoint& pad = pads_[index - nodes_.size()];
  return {pad.id, pad.name};
}

std::pair<std::string_view, std::string_view> RouteNetwork::EndsOf(std::size_t link) const {
  return {*links_[link].from, *links_[link].to};
}

std::optional<std::size_t> RouteNetwork::IndexOf(std::string_view id) const {
  const auto found = std::lower_bound(places_.begin(), places_.end(), id,
                                      [](const AirWaypoint& place, std::string_view name) { return place.id < name; });
  if (found == places_.end() || found->id != id) return std::nullopt;
  return static_cast<std::size_t>(found - places_.begin());
}

const AirWaypoint* RouteNetwork::Find(std::string_view id) const {
  const auto index = IndexOf(id);
  return index ? &places_[*index] : nullptr;
}

std::vector<const AirWaypoint*> RouteNetwork::Named(std::string_view name) const {
  const auto first =
      std::partition_point(by_name_.begin(), by_name_.end(), [&](std::size_t i) { return *ListedAt(i).name < name; });
  std::vector<const AirWaypoint*> found;
  for (auto i = first; i != by_name_.end() && *ListedAt(*i).name == name; ++i) found.push_back(Find(ListedAt(*i).id));
  return found;
}

std::optional<std::size_t> RouteNetwork::LinkBetween(std::string_view from, std::string_view to) const {
  if (by_ends_.size() != links_.size()) {
    for (const RouteLink& link : links_) {  // one of them throws
      static_cast<void>(*link.from);
      static_cast<void>(*link.to);
    }
  }
  const std::pair ends(from, to);
  const auto after =
      std::partition_point(by_ends_.begin(), by_ends_.end(), [&](std::size_t link) { return !(ends < EndsOf(link)); });
  if (after == by_ends_.begin() || EndsOf(*std::prev(after)) != ends) return std::nullopt;
  return *std::prev(after);
}

std::set<std::string> RouteNetwork::LinkedPads(std::string_view vertiport, PadUse use) const {
  const std::string prefix = "fato:" + std::string(vertiport) + ":";
  std::set<std::string> pads;
  for (const RouteLink& link : links_) {
    const StoredField<std::string>& end = use == PadUse::kTakeoff ? link.from : link.to;
    if (end && end->starts_with(prefix)) pads.insert(end->substr(prefix.size()));
  }
  return pads;
}

std::optional<ResolvedAirPath> RouteNetwork::AirPath(std::string_view start, std::string_view goal) const {
  const auto from = IndexOf(start);
  const auto to = IndexOf(goal);
  if (!from || !to) return std::nullopt;
  std::vector<std::size_t> way{*from};
  std::vector<const Way*> flown;
  if (*from != *to) {
    std::vector<bool> goals(places_.size());
    goals[*to] = true;
    const std::vector<WingWays::Way> found = wing_ways_.From(*from, goals, 1);
    if (found.empty()) return std::nullopt;
    for (const auto& [place, leg] : found.front().steps) {
      flown.push_back(&ways_[place][leg]);
      way.push_back(flown.back()->to);
    }
  }

  ResolvedAirPath path;
  path.waypoints.reserve(way.size());
  for (const std::size_t place : way) path.waypoints.push_back(places_[place]);
  // A pad that is shared by takeoffs and landings is left and reached at different heights.
  const auto pad_at = [this](std::string_view id) {
    const auto pad =
        std::find_if(pads_.begin(), pads_.end(), [&](const FatoEndpoint& candidate) { return candidate.id == id; });
    return pad == pads_.end() ? nullptr : &*pad;
  };
  if (const FatoEndpoint* pad = pad_at(start); pad && pad->takeoff_height_m)
    path.waypoints.front().altitude_m = *pad->takeoff_height_m;
  if (const FatoEndpoint* pad = pad_at(goal); pad && pad->landing_height_m)
    path.waypoints.back().altitude_m = *pad->landing_height_m;

  CompensatedSum distance_m;
  path.links.reserve(flown.size());
  for (const Way* const each : flown) {
    const RouteLink& link = links_[each->link];
    path.links.push_back({link.segment, link.width_m.value_or(kOrdinaryCorridorWidthM), each->link, each->backwards});
    distance_m.Add(each->cost);
  }
  path.distance_m = distance_m.Value();
  return path;
}

std::vector<const AirWaypoint*> RouteNetwork::WithinReach(std::string_view start) const {
  std::vector<const AirWaypoint*> reached;
  const auto from = IndexOf(start);
  if (!from) return reached;
  std::vector<bool> seen(places_.size());
  seen[*from] = true;
  std::vector<std::size_t> open{*from};
  while (!open.empty()) {
    const std::size_t place = open.back();
    open.pop_back();
    for (const Way& way : ways_[place]) {
      if (seen[way.to]) continue;
      seen[way.to] = true;
      reached.push_back(&places_[way.to]);
      open.push_back(way.to);
    }
  }
  return reached;
}

}  // namespace aerodt::models
