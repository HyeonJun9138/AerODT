#include "aerodt/models/vertiport_layout.hpp"

#include <algorithm>
#include <cmath>
#include <numeric>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/layout_records.hpp"
#include "cheapest_way.hpp"

namespace aerodt::models {

using foundation::geodesy::Geodetic;
using foundation::geodesy::GreatCircleDistance;
using foundation::geodesy::kMetresPerDegree;
using foundation::geodesy::kSphereRadiusM;
using foundation::numeric::CompensatedSum;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;

namespace {

constexpr double kSamePlaceM = 0.001;

[[nodiscard]] double LengthOf(const std::vector<Geodetic>& points) {
  CompensatedSum total;
  for (std::size_t i = 1; i < points.size(); ++i) total.Add(GreatCircleDistance(points[i - 1], points[i]));
  return total.Value();
}

// Metres from the aircraft, in the plane that touches the sphere there.
struct NorthEast {
  double north_m;
  double east_m;
};

// Where the straight piece from `a` to `b` passes the aircraft, which is at the origin.
[[nodiscard]] NorthEast NearestOn(NorthEast a, NorthEast b) {
  const NorthEast along{b.north_m - a.north_m, b.east_m - a.east_m};
  const double share = MaxOf(0.0, MinOf(1.0, -(a.north_m * along.north_m + a.east_m * along.east_m) /
                                                 MaxOf(1e-12, Power(along.north_m, 2) + Power(along.east_m, 2))));
  return {a.north_m + share * along.north_m, a.east_m + share * along.east_m};
}

// A way on from the aircraft, with the node it reaches the taxiways at.
struct JoinedWay {
  std::size_t joined_at;
  TaxiRoute route;

  // The shorter one. Of equally long ways always the same one: by the node, by the points, by the nodes after it.
  [[nodiscard]] bool Before(const JoinedWay& other) const {
    if (route.distance_m != other.route.distance_m) return route.distance_m < other.route.distance_m;
    if (joined_at != other.joined_at) return joined_at < other.joined_at;
    const auto differ = [](const Geodetic& a, const Geodetic& b) {
      return a.latitude_deg != b.latitude_deg || a.longitude_deg != b.longitude_deg;
    };
    for (std::size_t i = 0; i < route.points.size() && i < other.route.points.size(); ++i) {
      const Geodetic& a = route.points[i];
      const Geodetic& b = other.route.points[i];
      if (differ(a, b))
        return a.latitude_deg != b.latitude_deg ? a.latitude_deg < b.latitude_deg : a.longitude_deg < b.longitude_deg;
    }
    if (route.points.size() != other.route.points.size()) return route.points.size() < other.route.points.size();
    return route.nodes < other.route.nodes;
  }
};

}  // namespace

Geodetic LocalToGlobal(const LayoutFrame& frame, double east_m, double north_m) {
  const double latitude_deg = *frame.latitude_deg;
  const double longitude_deg = *frame.longitude_deg;
  const double narrowing = std::cos(Radians(latitude_deg));
  return {RoundToDigits(latitude_deg + north_m / kMetresPerDegree, 7),
          RoundToDigits(longitude_deg + east_m / (kMetresPerDegree * (narrowing != 0 ? narrowing : 1e-9)), 7)};
}

TaxiwayGraph::TaxiwayGraph(LayoutFrame frame, std::vector<LayoutNode> nodes, std::span<const LayoutEdge> edges)
    : frame_(std::move(frame)) {
  std::vector<std::size_t> order(nodes.size());
  std::iota(order.begin(), order.end(), std::size_t{0});
  std::stable_sort(order.begin(), order.end(), [&](std::size_t a, std::size_t b) { return nodes[a].id < nodes[b].id; });
  nodes_.reserve(nodes.size());
  for (std::size_t i = 0; i < order.size(); ++i) {
    if (i + 1 < order.size() && nodes[order[i + 1]].id == nodes[order[i]].id) continue;
    LayoutNode& node = nodes[order[i]];
    nodes_.push_back({std::move(node.id), std::move(node.position), {}});
  }
  const auto lead = [&](std::size_t from, std::size_t to, double length_m) {
    if (nodes_[from].ways.empty()) origins_.push_back(from);
    nodes_[from].ways.push_back({to, length_m});
  };
  for (const LayoutEdge& edge : edges) {
    const auto from = Find(edge.from);
    const auto to = Find(edge.to);
    if (!from || !to) continue;
    lead(*from, *to, edge.length_m);
    if (!edge.one_way) lead(*to, *from, edge.length_m);
  }
}

std::optional<std::size_t> TaxiwayGraph::Find(std::string_view id) const {
  const auto found = std::lower_bound(nodes_.begin(), nodes_.end(), id,
                                      [](const Node& node, std::string_view name) { return node.id < name; });
  if (found == nodes_.end() || found->id != id) return std::nullopt;
  return static_cast<std::size_t>(found - nodes_.begin());
}

Geodetic TaxiwayGraph::PlaceOf(const Node& node) const {
  const EastNorth& position = *node.position;
  return LocalToGlobal(frame_, position.east_m, position.north_m);
}

std::optional<TaxiRoute> TaxiwayGraph::Between(std::string_view start, std::string_view goal) const {
  const auto from = Find(start);
  const auto to = Find(goal);
  return from && to ? Between(*from, *to) : std::nullopt;
}

std::optional<TaxiRoute> TaxiwayGraph::Between(std::size_t start, std::size_t goal) const {
  const std::vector<std::size_t> way =
      CheapestWay(nodes_.size(), start, goal,
                  [this](std::size_t node) -> const std::vector<Way>& { return nodes_[node].ways; });
  if (way.empty()) return std::nullopt;
  TaxiRoute route;
  route.nodes.reserve(way.size());
  route.points.reserve(way.size());
  for (const std::size_t node : way) {
    route.nodes.push_back(nodes_[node].id);
    route.points.push_back(PlaceOf(nodes_[node]));
  }
  route.distance_m = LengthOf(route.points);
  return route;
}

TaxiRoute TaxiwayGraph::From(const Geodetic& position, std::string_view goal, double max_join_m) const {
  const double metres_per_latitude = kPi * kSphereRadiusM / 180;
  const double metres_per_longitude = metres_per_latitude * std::cos(Radians(position.latitude_deg));
  std::vector<NorthEast> places;
  places.reserve(nodes_.size());
  for (const Node& node : nodes_) {
    const Geodetic place = PlaceOf(node);
    places.push_back({(place.latitude_deg - position.latitude_deg) * metres_per_latitude,
                      (place.longitude_deg - position.longitude_deg) * metres_per_longitude});
  }

  const auto target = Find(goal);
  std::optional<JoinedWay> best;
  const auto consider = [&](const Geodetic& joined, std::size_t node) {
    if (!target) return;
    auto rest = Between(node, *target);
    if (!rest) return;
    std::vector<Geodetic> points{position};
    points[0].altitude_m = 0.0;
    const auto go_to = [&points](const Geodetic& next) {
      if (GreatCircleDistance(points.back(), next) > kSamePlaceM) points.push_back(next);
    };
    go_to(joined);
    for (const Geodetic& point : rest->points) go_to(point);
    rest->points = std::move(points);
    rest->distance_m = LengthOf(rest->points);
    JoinedWay way{node, *std::move(rest)};
    if (!best || way.Before(*best)) best = std::move(way);
  };

  std::vector<bool> looked_at(nodes_.size() * nodes_.size());
  for (const std::size_t first : origins_) {
    for (const Way& way : nodes_[first].ways) {
      const std::size_t second = way.to;
      const std::size_t pair = std::min(first, second) * nodes_.size() + std::max(first, second);
      if (looked_at[pair]) continue;
      looked_at[pair] = true;
      const NorthEast join = NearestOn(places[first], places[second]);
      if (Hypot(join.north_m, join.east_m) > max_join_m) continue;
      const Geodetic joined{position.latitude_deg + join.north_m / metres_per_latitude,
                            position.longitude_deg + join.east_m / metres_per_longitude};
      const std::vector<Way>& back = nodes_[second].ways;
      if (std::any_of(back.begin(), back.end(), [&](const Way& other) { return other.to == first; })) consider(joined, first);
      consider(joined, second);
    }
  }
  if (!best) throw std::invalid_argument("현재 위치에서 배정 게이트로 연결되는 유도로가 없습니다");
  return std::move(best->route);
}

VertiportLayout VertiportLayout::FromRecord(const foundation::records::Json& layout) {
  return layout_records::WholeLayoutOf(layout);
}

VertiportRecord VertiportRecord::FromRecord(const foundation::records::Json& record) {
  return layout_records::VertiportOf(record);
}

const std::string* VertiportLayout::GateFor(const std::optional<std::string>& wanted) const {
  if (gates.empty()) return nullptr;
  const auto asked = wanted ? std::find(gates.begin(), gates.end(), *wanted) : gates.end();
  return asked != gates.end() ? &*asked : &gates.front();
}

const LayoutFato* VertiportLayout::FatoFor(PadUse use, std::string_view wanted, const std::set<std::string>* joined) const {
  const LayoutFato* first = nullptr;
  const LayoutFato* first_joined = nullptr;
  for (const LayoutFato& fato : fatos) {
    if (!fato.Serves(use)) continue;
    if (fato.id == wanted) return &fato;
    if (!first) first = &fato;
    if (!first_joined && joined && joined->contains(fato.id)) first_joined = &fato;
  }
  return first_joined ? first_joined : first;
}

const LayoutFato* VertiportLayout::FindFato(std::string_view id) const {
  const auto found = std::find_if(fatos.begin(), fatos.end(), [&](const LayoutFato& fato) { return fato.id == id; });
  return found == fatos.end() ? nullptr : &*found;
}

}  // namespace aerodt::models
