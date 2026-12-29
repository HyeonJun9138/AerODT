// The ways through a drawn network, and what is wrong with it.
#include <algorithm>
#include <cmath>
#include <map>
#include <numeric>
#include <tuple>
#include <unordered_map>
#include <unordered_set>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/route_criteria.hpp"
#include "aerodt/models/route_design.hpp"
#include "aerodt/models/wing_ways.hpp"

namespace aerodt::models {

using foundation::numeric::FixedText;
using foundation::records::Json;

namespace {

constexpr std::size_t kShownMissingRoutes = 12;
constexpr std::size_t kShownOutsideCriteria = 12;

[[nodiscard]] foundation::geodesy::Geodetic Position(const StudyPlace& place) {
  return {place.latitude_deg, place.longitude_deg, 0.0};
}

[[nodiscard]] double BearingDeg(const StudyPlace& from, const StudyPlace& to) {
  return foundation::geodesy::InitialBearing(from.latitude_deg, from.longitude_deg, to.latitude_deg, to.longitude_deg);
}

[[nodiscard]] std::string Kilometres(double length_m) { return FixedText(length_m / 1000, 1) + " km"; }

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
    const StudyPlace &here = ends_[from].place, &there = ends_[to].place;
    const double length_m = StudyDistanceM(here, there), out_deg = BearingDeg(here, there), back_deg = BearingDeg(there, here);
    ways_[from].push_back({to, link_ids_.size(), length_m, link.segment, out_deg, back_deg + 180.0});
    if (link.segment == RouteSegment::kCruise) {
      ways_[to].push_back({from, link_ids_.size(), length_m, link.segment, back_deg, out_deg + 180.0});
    }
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
  std::vector<std::vector<WingWays::Leg>> legs(ends_.size());
  std::vector<bool> pads(ends_.size()), goals(ends_.size());
  for (std::size_t from = 0; from < ends_.size(); ++from) {
    pads[from] = ends_[from].pad;
    goals[from] = ends_[from].pad && ends_[from].vertiport != origin;
    for (const Way& way : ways_[from]) {
      legs[from].push_back({way.to, way.length_m / speeds.Of(way.segment), way.length_m, way.leaving_deg, way.arriving_deg});
    }
  }
  // A FATO is an end, never a way through.
  const WingWays ways(std::move(legs), std::move(pads), rank_, 1.0 / speeds.Of(RouteSegment::kCruise), false);
  for (const std::size_t start : port->pads) {
    if (ends_[start].role == PadRole::kLanding) continue;
    const std::vector<WingWays::Way> reached = ways.From(start, goals);
    // Of the pads that are reached the quickest of each vertiport, or all of them.
    std::vector<const WingWays::Way*> chosen;
    for (const WingWays::Way& way : reached) {
      const auto same = std::find_if(chosen.begin(), chosen.end(), [&](const WingWays::Way* other) {
        return !all_arrival_fatos && ends_[other->to].vertiport == ends_[way.to].vertiport;
      });
      if (same == chosen.end()) {
        chosen.push_back(&way);
      } else if (way.cost < (*same)->cost) {
        *same = &way;
      }
    }
    for (const WingWays::Way* const way : chosen) {
      RoutePath path;
      path.ends.push_back(start);
      for (const auto& [from, leg] : way->steps) {
        const Way& flown = ways_[from][leg];
        path.legs.push_back({flown.link, from, flown.to, flown.length_m, flown.segment});
        path.ends.push_back(flown.to);
      }
      path.distance_m = foundation::numeric::SumOf(path.legs, [](const RouteLeg& leg) { return leg.length_m; });
      path.time_s = foundation::numeric::SumOf(
          path.legs, [&](const RouteLeg& leg) { return leg.length_m / speeds.Of(leg.segment); });
      found[ends_[way->to].vertiport].push_back(std::move(path));
    }
  }
  for (auto&& [destination, paths] : found)
    std::stable_sort(paths.begin(), paths.end(), [](const RoutePath& a, const RoutePath& b) { return a.time_s < b.time_s; });
  return found;
}

namespace {

// A place where ways that are flown leave the criteria, as the worst of them does.
struct Outside {
  RouteProblem problem;
  std::size_t end{};     // the place to be moved
  std::size_t before{};  // the other end of a leg that is too short
  std::string_view vertiport;  // of a departure or an arrival

  [[nodiscard]] double Excess() const { return std::abs(problem.value - problem.limit) / problem.limit; }
};

// Every place outside the criteria on these ways once for each rule, the worst first.
class OutsideCriteria {
 public:
  explicit OutsideCriteria(const RouteGraph& graph) : ends_(graph.Ends()) {}

  void Add(const RoutePath& path) {
    std::vector<foundation::geodesy::Geodetic> places;
    for (const std::size_t end : path.ends) places.push_back(Position(ends_[end].place));
    for (const RouteProblem& problem : RouteProblems(places)) {
      Outside mine{problem, path.ends[problem.place], path.ends[problem.place - 1], {}};
      if (problem.rule == RouteRule::kArrival) std::swap(mine.end, mine.before);
      if (problem.rule == RouteRule::kDeparture) mine.vertiport = ends_[path.ends.front()].vertiport;
      if (problem.rule == RouteRule::kArrival) mine.vertiport = ends_[path.ends.back()].vertiport;
      // A leg is as short the other way round. The pads of one deck share their departures and arrivals.
      auto between = std::pair(mine.end, mine.end);
      if (problem.rule == RouteRule::kSpacing) between = std::minmax(mine.end, mine.before);
      const auto [known, first] = found_.try_emplace({problem.rule, between, mine.vertiport}, mine);
      if (!first && mine.Excess() > known->second.Excess()) known->second = mine;
    }
  }

  [[nodiscard]] std::vector<Outside> Places() const {
    std::vector<Outside> places;
    for (const auto& [key, place] : found_) places.push_back(place);
    std::stable_sort(places.begin(), places.end(), [](const Outside& a, const Outside& b) { return a.Excess() > b.Excess(); });
    return places;
  }

 private:
  const std::vector<RouteEnd>& ends_;
  std::map<std::tuple<RouteRule, std::pair<std::size_t, std::size_t>, std::string_view>, Outside> found_;
};

[[nodiscard]] DesignFinding FindingOf(const Outside& place, const StudyNetwork& network, const RouteGraph& graph) {
  // The waypoints are the first of the ends.
  const auto name = [&](std::size_t end) {
    return end < network.waypoints.size() ? network.waypoints[end].name : graph.Ends()[end].id;
  };
  const auto port = std::find_if(network.vertiports.begin(), network.vertiports.end(),
                                 [&](const StudyVertiport& candidate) { return candidate.id == place.vertiport; });
  const std::string port_name = port == network.vertiports.end() ? std::string() : port->name;
  const std::string lengths = Kilometres(place.problem.value) + ", 필요 " + Kilometres(place.problem.limit);
  const std::string id = graph.Ends()[place.end].id;
  switch (place.problem.rule) {
    case RouteRule::kTurn:
      return {false, "criteria_turn", name(place.end) + " 선회각 " + FixedText(place.problem.value, 0) + "°, 기준 " +
                                          FixedText(place.problem.limit, 0) + "° 이하", {id}};
    case RouteRule::kSpacing:
      return {false, "criteria_spacing", name(place.before) + ", " + name(place.end) + " 간격 " + lengths,
              {id, graph.Ends()[place.before].id}};
    case RouteRule::kDeparture:
      return {false, "criteria_departure", port_name + " 출항, 첫 선회 " + name(place.end) + "까지 " + lengths, {id}};
    case RouteRule::kArrival:
      return {false, "criteria_arrival", port_name + " 입항, 마지막 선회 " + name(place.end) + "부터 " + lengths, {id}};
  }
  return {};
}

}  // namespace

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
  OutsideCriteria outside(graph);
  for (const StudyVertiport& origin : ports) {
    const PathsByDestination reached = graph.PathsFrom(origin.id);
    for (const auto& [destination, paths] : reached) {
      for (const RoutePath& path : paths) outside.Add(path);
    }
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
  const std::vector<Outside> places = outside.Places();
  for (std::size_t i = 0; i < std::min(places.size(), kShownOutsideCriteria); ++i)
    found.push_back(FindingOf(places[i], network, graph));
  // The places not named so far, each of them once.
  std::unordered_set<std::size_t> named;
  std::vector<std::string> others;
  for (std::size_t i = 0; i < places.size(); ++i)
    if (named.insert(places[i].end).second && i >= kShownOutsideCriteria) others.push_back(graph.Ends()[places[i].end].id);
  if (!others.empty()) {
    std::string message = "그 밖에 기준 밖 지점 " + std::to_string(others.size()) + "곳";
    add(false, "criteria_more", std::move(message), std::move(others));
  }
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
