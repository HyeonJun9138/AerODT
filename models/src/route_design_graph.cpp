// The ways through a drawn network, and what is wrong with it.
#include <algorithm>
#include <functional>
#include <limits>
#include <numeric>
#include <queue>
#include <unordered_map>
#include <unordered_set>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/route_design.hpp"

namespace aerodt::models {

using foundation::records::Json;

namespace {

constexpr double kNever = std::numeric_limits<double>::infinity();
constexpr std::size_t kNowhere = std::numeric_limits<std::size_t>::max();
constexpr std::size_t kShownMissingRoutes = 12;
// A way has to be better by more than this to take the place of the one that was found first.
constexpr double kBetterBy = 1e-9;

}  // namespace

Json RouteEnd::ToRecord() const {
  Json::Record record;
  record.Append("id", id);
  record.Append("kind", pad ? "fato" : "node");
  if (pad) {
    record.Append("vertiport", vertiport);
    record.Append("fato", fato);
    record.Append("role", NameOf(role));
  }
  record.Append("latitude", place.latitude_deg);
  record.Append("longitude", place.longitude_deg);
  return record;
}

RouteGraph::RouteGraph(const StudyNetwork& network) {
  std::unordered_map<std::string_view, std::size_t> index;
  for (const StudyWaypoint& waypoint : network.waypoints)
    ends_.push_back({waypoint.id, false, {}, {}, PadRole::kNone, waypoint.place});
  for (const StudyVertiport& port : network.vertiports) {
    std::unordered_map<std::string_view, StudyPlace> drawn;
    if (port.deck) {
      LayoutFrame frame;
      frame.latitude_deg = port.place.latitude_deg;
      frame.longitude_deg = port.place.longitude_deg;
      for (const OutlinedPad& pad : port.deck->fatos) {
        const auto position = LocalToGlobal(frame, pad.center.east_m, pad.center.north_m);
        drawn[pad.id] = {position.latitude_deg, position.longitude_deg};
      }
    }
    Port& entry = ports_.emplace_back(Port{port.id, {}});
    for (const StudyFato& fato : port.fatos) {
      const auto place = drawn.find(fato.id);
      entry.pads.push_back(ends_.size());
      ends_.push_back({FatoId(port.id, fato.id), true, port.id, fato.id, fato.role,
                       place == drawn.end() ? port.place : place->second});
    }
  }
  for (std::size_t i = 0; i < ends_.size(); ++i) index[ends_[i].id] = i;

  sorted_.resize(ends_.size());
  std::iota(sorted_.begin(), sorted_.end(), std::size_t{0});
  std::sort(sorted_.begin(), sorted_.end(), [&](std::size_t a, std::size_t b) { return ends_[a].id < ends_[b].id; });
  rank_.resize(ends_.size());
  for (std::size_t i = 0; i < sorted_.size(); ++i) rank_[sorted_[i]] = i;

  ways_.resize(ends_.size());
  const auto end = [&](const std::string& id) {
    const auto found = index.find(id);
    if (found == index.end()) throw foundation::records::MissingField(id);
    return found->second;
  };
  for (const StudyLink& link : network.links) {
    const std::size_t from = end(link.from);
    const std::size_t to = end(link.to);
    const double length_m = StudyDistanceM(ends_[from].place, ends_[to].place);
    ways_[from].push_back({to, link_ids_.size(), length_m, link.segment});
    if (link.segment == RouteSegment::kCruise) ways_[to].push_back({from, link_ids_.size(), length_m, link.segment});
    link_ids_.push_back(link.id);
  }
}

std::optional<std::size_t> RouteGraph::Find(std::string_view id) const {
  const auto found = std::lower_bound(sorted_.begin(), sorted_.end(), id,
                                      [&](std::size_t end, std::string_view wanted) { return ends_[end].id < wanted; });
  return found != sorted_.end() && ends_[*found].id == id ? std::optional(*found) : std::nullopt;
}

PathsByDestination RouteGraph::PathsFrom(std::string_view origin, const SegmentSpeeds& speeds, bool all_arrival_fatos) const {
  PathsByDestination found;
  const auto port = std::find_if(ports_.begin(), ports_.end(), [&](const Port& item) { return item.id == origin; });
  if (port == ports_.end()) return found;
  for (const std::size_t start : port->pads) {
    if (ends_[start].role == PadRole::kLanding) continue;
    std::vector<double> best(ends_.size(), kNever);
    std::vector<RouteLeg> previous(ends_.size(), RouteLeg{.link = kNowhere});
    std::vector<std::size_t> met;  // in the order in which the search first comes to them
    // The cheapest first, and of equal ones the first by its id.
    using Entry = std::pair<double, std::size_t>;
    std::priority_queue<Entry, std::vector<Entry>, std::greater<>> queue;
    best[start] = 0.0;
    queue.push({0.0, rank_[start]});
    while (!queue.empty()) {
      const auto [cost, rank] = queue.top();
      queue.pop();
      const std::size_t here = sorted_[rank];
      if (cost > best[here]) continue;
      if (here != start && ends_[here].pad) continue;  // a FATO is an end, never a way through
      for (const Way& way : ways_[here]) {
        const double candidate = cost + way.length_m / speeds.Of(way.segment);
        if (!(candidate < best[way.to] - kBetterBy)) continue;
        if (previous[way.to].link == kNowhere && way.to != start) met.push_back(way.to);
        best[way.to] = candidate;
        previous[way.to] = {way.link, here, way.to, way.length_m, way.segment};
        queue.push({candidate, rank_[way.to]});
      }
    }
    // The pads that are reached: the quickest of each vertiport, or all of them.
    std::vector<std::size_t> goals;
    for (const std::size_t end : met) {
      if (!ends_[end].pad || ends_[end].vertiport == origin) continue;
      const auto same = std::find_if(goals.begin(), goals.end(), [&](std::size_t goal) {
        return !all_arrival_fatos && ends_[goal].vertiport == ends_[end].vertiport;
      });
      if (same == goals.end()) {
        goals.push_back(end);
      } else if (best[end] < best[*same]) {
        *same = end;
      }
    }
    for (const std::size_t goal : goals) {
      RoutePath path;
      for (std::size_t here = goal; here != start; here = previous[here].from) path.legs.push_back(previous[here]);
      std::reverse(path.legs.begin(), path.legs.end());
      path.ends.push_back(start);
      for (const RouteLeg& leg : path.legs) path.ends.push_back(leg.to);
      path.distance_m = foundation::numeric::SumOf(path.legs, [](const RouteLeg& leg) { return leg.length_m; });
      path.time_s = best[goal];
      found[ends_[goal].vertiport].push_back(std::move(path));
    }
  }
  for (auto&& [destination, paths] : found)
    std::stable_sort(paths.begin(), paths.end(), [](const RoutePath& a, const RoutePath& b) { return a.time_s < b.time_s; });
  return found;
}

std::vector<DesignFinding> CheckNetwork(const StudyNetwork& network) {
  if (network.vertiports.size() < 2) return {{true, "too_few_vertiports", "버티포트가 둘 이상 있어야 합니다", {}}};
  return CheckNetwork(network, RouteGraph(network));
}

std::vector<DesignFinding> CheckNetwork(const StudyNetwork& network, const RouteGraph& graph) {
  std::vector<DesignFinding> found;
  const auto add = [&](bool is_error, const char* code, std::string message, std::vector<std::string> ids) {
    found.push_back({is_error, code, std::move(message), std::move(ids)});
  };
  const std::vector<StudyVertiport>& ports = network.vertiports;
  if (ports.size() < 2) return CheckNetwork(network);
  std::unordered_set<std::string_view> leaving, arriving, used;
  for (const StudyLink& link : network.links) {
    if (link.segment == RouteSegment::kClimbOut) leaving.insert(link.from);
    if (link.segment == RouteSegment::kDescent) arriving.insert(link.to);
    used.insert(link.from);
    used.insert(link.to);
  }
  for (const StudyVertiport& port : ports) {
    const auto any_pad = [&](auto&& asked) { return std::any_of(port.fatos.begin(), port.fatos.end(), asked); };
    const auto linked = [&](const auto& ends) {
      return any_pad([&](const StudyFato& fato) { return ends.contains(FatoId(port.id, fato.id)); });
    };
    if (!any_pad([](const StudyFato& fato) { return fato.role != PadRole::kLanding; })) {
      add(false, "no_takeoff_fato", port.name + "에 이륙할 수 있는 FATO가 없습니다", {port.id});
    } else if (!linked(leaving)) {
      add(false, "no_departure_link", port.name + "에서 나가는 출항 경로가 없습니다", {port.id});
    }
    if (!any_pad([](const StudyFato& fato) { return fato.role != PadRole::kTakeoff; })) {
      add(false, "no_landing_fato", port.name + "에 착륙할 수 있는 FATO가 없습니다", {port.id});
    } else if (!linked(arriving)) {
      add(false, "no_arrival_link", port.name + "으로 들어오는 입항 경로가 없습니다", {port.id});
    }
  }
  for (const StudyWaypoint& waypoint : network.waypoints)
    if (!used.contains(waypoint.id))
      add(false, "loose_waypoint", waypoint.name + "이(가) 어느 항로에도 이어져 있지 않습니다", {waypoint.id});
  bool reachable = false;
  std::vector<std::pair<const StudyVertiport*, const StudyVertiport*>> missing;
  for (const StudyVertiport& origin : ports) {
    const PathsByDestination reached = graph.PathsFrom(origin.id);
    for (const StudyVertiport& destination : ports) {
      if (destination.id == origin.id) continue;
      if (reached.Contains(destination.id)) {
        reachable = true;
      } else {
        missing.emplace_back(&origin, &destination);
      }
    }
  }
  for (std::size_t i = 0; i < std::min(missing.size(), kShownMissingRoutes); ++i) {
    const auto& [origin, destination] = missing[i];
    add(false, "no_route", origin->name + " → " + destination->name + " 항로가 없습니다", {origin->id, destination->id});
  }
  if (missing.size() > kShownMissingRoutes)
    add(false, "no_route_more", "그 밖에 이어지지 않은 구간 " + std::to_string(missing.size() - kShownMissingRoutes) + "개", {});
  if (!reachable) add(true, "nothing_connected", "항로로 이어진 버티포트 쌍이 하나도 없습니다", {});
  return found;
}

std::optional<NetworkPart> CatalogSubset(const StudyNetwork& network, const std::set<std::string>& selected) {
  NetworkPart part;
  for (std::size_t i = 0; i < network.vertiports.size(); ++i)
    if (selected.contains(network.vertiports[i].id)) part.vertiports.push_back(i);
  if (part.vertiports.size() == network.vertiports.size()) return std::nullopt;
  const RouteGraph graph(network);
  const std::vector<RouteEnd>& ends = graph.Ends();
  std::vector<std::pair<std::size_t, std::size_t>> joined;
  std::vector<std::vector<std::size_t>> adjacent(ends.size());
  for (const StudyLink& link : network.links) {
    const std::size_t from = *graph.Find(link.from);
    const std::size_t to = *graph.Find(link.to);
    joined.emplace_back(from, to);
    adjacent[from].push_back(to);
    adjacent[to].push_back(from);
  }
  // Components of which every vertiport is wanted are taken as they are.
  std::vector<bool> complete(ends.size()), seen(ends.size());
  for (std::size_t first = 0; first < ends.size(); ++first) {
    if (seen[first]) continue;
    std::vector<std::size_t> component{first};
    seen[first] = true;
    for (std::size_t i = 0; i < component.size(); ++i)
      for (const std::size_t next : adjacent[component[i]])
        if (!seen[next]) {
          seen[next] = true;
          component.push_back(next);
        }
    bool owned = false;
    bool wanted = true;
    for (const std::size_t end : component) {
      if (!ends[end].pad) continue;
      owned = true;
      wanted = wanted && selected.contains(ends[end].vertiport);
    }
    if (owned && wanted)
      for (const std::size_t end : component) complete[end] = true;
  }
  const auto touches = [&](std::size_t end) { return ends[end].pad && selected.contains(ends[end].vertiport); };
  std::vector<bool> wanted(joined.size());
  for (std::size_t i = 0; i < joined.size(); ++i)
    wanted[i] = complete[joined[i].first] || touches(joined[i].first) || touches(joined[i].second);
  for (const std::size_t port : part.vertiports)
    for (const auto& [destination, paths] : graph.PathsFrom(network.vertiports[port].id, {}, true)) {
      if (!selected.contains(destination)) continue;
      for (const RoutePath& path : paths)
        for (const RouteLeg& leg : path.legs) wanted[leg.link] = true;
    }
  std::vector<bool> kept(ends.size());
  for (std::size_t i = 0; i < joined.size(); ++i) {
    if (!wanted[i]) continue;
    part.links.push_back(i);
    kept[joined[i].first] = kept[joined[i].second] = true;
  }
  for (std::size_t i = 0; i < network.waypoints.size(); ++i)
    if (kept[i]) part.waypoints.push_back(i);
  return part;
}

}  // namespace aerodt::models
