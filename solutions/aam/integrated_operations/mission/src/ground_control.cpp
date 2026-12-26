#include "aerodt/solutions/aam/mission/ground_control.hpp"

#include <algorithm>
#include <cmath>
#include <functional>
#include <map>
#include <queue>
#include <stdexcept>
#include <string_view>
#include <tuple>
#include <unordered_set>
#include <utility>

#include "aerodt/foundation/hash/sha1.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/ground_motion.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using engine::contracts::GroundObservation;
using engine::contracts::GroundRequest;
using engine::contracts::GroundReviewStamp;
using engine::contracts::GroundRouteProposal;
using engine::contracts::MovementAuthority;
using engine::contracts::TaxiEdge;
using engine::contracts::TaxiGraph;
using engine::contracts::TaxiNode;
using models::ArcInterval;
using models::GroundPoint;
using models::RouteGeometryPtr;

constexpr double kStopMarginM = 0.01;
constexpr double kObservationToleranceM = 0.25;
constexpr double kArrivalPriorityS = 60.0;
constexpr double kToleranceM = 1e-7;

using Path = std::vector<std::string>;
struct Link {
  std::string to;
  double length_m{};

  friend auto operator<=>(const Link&, const Link&) = default;
};
using Links = std::unordered_map<std::string, std::vector<Link>>;

// The first `limit` simple paths in deterministic cost order: by length, then by the names from the start on.
[[nodiscard]] std::vector<Path> CandidatePaths(const Links& links, const std::string& start_id, const std::string& goal_id,
                                               int limit) {
  using Candidate = std::pair<double, Path>;
  std::priority_queue<Candidate, std::vector<Candidate>, std::greater<>> waiting;
  waiting.emplace(0.0, Path{start_id});
  std::vector<Path> found;
  while (!waiting.empty() && std::ssize(found) < limit) {
    const auto [cost_m, path] = waiting.top();
    waiting.pop();
    if (path.back() == goal_id) {
      found.push_back(path);
      continue;
    }
    const auto next = links.find(path.back());
    if (next == links.end()) continue;
    for (const Link& link : next->second) {
      if (std::ranges::find(path, link.to) != path.end()) continue;
      Path longer = path;
      longer.push_back(link.to);
      waiting.emplace(cost_m + std::max(0.0, link.length_m), std::move(longer));
    }
  }
  return found;
}

// The same line in the direction in which its points come first.
[[nodiscard]] std::vector<GroundPoint> Canonical(const RouteGeometryPtr& route) {
  const auto points = route->Points();
  std::vector<GroundPoint> forth(points.begin(), points.end());
  std::vector<GroundPoint> back(points.rbegin(), points.rend());
  return back < forth ? back : forth;
}

// Each line once, in the order of its points.
class Registry {
 public:
  void Add(std::span<const GroundPoint> path) {
    std::vector<GroundPoint> line = Canonical(models::MakeRoute(path));
    RouteGeometryPtr route = models::MakeRoute(line);
    routes_.insert_or_assign(std::move(line), std::move(route));
  }
  [[nodiscard]] models::RegisteredRoutes Routes() const {
    auto routes = std::make_shared<std::vector<RouteGeometryPtr>>();
    for (const auto& [line, route] : routes_) routes->push_back(route);
    return routes;
  }

 private:
  std::map<std::vector<GroundPoint>, RouteGeometryPtr> routes_;
};

// The free stretch of a route from `start` on, shortened by one obstacle after the other.
class FreeStretch {
 public:
  FreeStretch(double start_m, double end_m) : start_m_(start_m), stop_m_(end_m) {}

  [[nodiscard]] double StopM() const { return stop_m_; }
  [[nodiscard]] bool Blocked() const { return !blockers_.empty(); }
  void Restrict(std::span<const ArcInterval> occupied, std::string_view blocker) {
    if (occupied.empty()) return;
    const double limit_m = std::max(start_m_, occupied.front().low_m - kStopMarginM);
    if (limit_m < stop_m_ - kToleranceM) {
      stop_m_ = limit_m;
      blockers_.assign(1, blocker);
    } else if (std::abs(limit_m - stop_m_) <= kToleranceM) {
      blockers_.push_back(blocker);
    }
  }
  // Waits before something else than an obstacle, and goes on naming what is in the way behind it.
  void Retreat(double stop_m, std::string_view blocker) {
    stop_m_ = stop_m;
    if (!blocker.empty()) blockers_.push_back(blocker);
  }
  // Sorted, nobody twice.
  [[nodiscard]] std::vector<std::string> Blockers() const {
    std::vector<std::string> blockers(blockers_.begin(), blockers_.end());
    std::ranges::sort(blockers);
    const auto repeated = std::ranges::unique(blockers);
    blockers.erase(repeated.begin(), repeated.end());
    return blockers;
  }

 private:
  double start_m_;
  double stop_m_;
  std::vector<std::string_view> blockers_;
};

// Whether a disc that follows the route could touch the point at all. A metre more than the exact answer needs.
[[nodiscard]] bool IsNear(const models::RouteGeometry& route, const GroundPoint& point, double radius_m) {
  const models::GroundBounds& bounds = route.Bounds();
  const double margin_m = std::abs(radius_m) + 1.0;
  return !(point.north_m < bounds.min_north_m - margin_m || point.north_m > bounds.max_north_m + margin_m ||
           point.east_m < bounds.min_east_m - margin_m || point.east_m > bounds.max_east_m + margin_m);
}

[[nodiscard]] double DistanceM(const GroundPoint& a, const GroundPoint& b) {
  const double first[] = {a.north_m, a.east_m};
  const double second[] = {b.north_m, b.east_m};
  return foundation::numeric::Distance(first, second);
}

void RequireRadius(double radius_m, const char* name) {
  if (!std::isfinite(radius_m) || radius_m <= 0.0) throw std::invalid_argument(std::string(name) + " must be finite and positive");
}

[[nodiscard]] std::string Joined(const std::vector<std::string>& names, const char* between) {
  std::string text;
  for (const std::string& name : names) {
    if (!text.empty()) text += between;
    text += name;
  }
  return text;
}

}  // namespace

// What is known of one port. Everything but the claims stays from one configuration to the next.
struct VertiportGroundControl::Port {
  // A candidate path with everything about it that does not depend on the traffic.
  struct Prepared {
    std::shared_ptr<const GroundRouteProposal> free;  // as it is offered when nothing is in the way
    RouteGeometryPtr geometry;
  };

  std::unordered_map<std::string, GroundPoint> nodes;
  Links links;
  int alternatives{};  // 0: the port has no graph
  std::int64_t configuration{};
  models::RegisteredRoutes routes;
  std::optional<double> maximum_radius_m;
  std::map<std::tuple<std::string, std::string, int>, std::vector<Prepared>> prepared;  // by start, goal and limit
  mutable ReviewStampPtr stamp;
  mutable bool stamp_is_old{true};

  [[nodiscard]] std::vector<GroundPoint> PointsOf(const Path& path) const {
    std::vector<GroundPoint> points;
    points.reserve(path.size());
    for (const std::string& node : path) points.push_back(nodes.at(node));
    return points;
  }
  [[nodiscard]] std::vector<Path> Paths(const std::string& start_id, const std::string& goal_id, int limit) const {
    if (!nodes.contains(start_id) || !nodes.contains(goal_id)) return {};
    return CandidatePaths(links, start_id, goal_id, limit);
  }
  [[nodiscard]] const std::vector<Prepared>& Prepare(const std::string& vertiport_id, const std::string& start_id,
                                                     const std::string& goal_id, int limit);
};

const std::vector<VertiportGroundControl::Port::Prepared>& VertiportGroundControl::Port::Prepare(const std::string& vertiport_id,
                                                                                                  const std::string& start_id,
                                                                                                  const std::string& goal_id,
                                                                                                  int limit) {
  const auto key = std::tuple(start_id, goal_id, limit);
  if (const auto known = prepared.find(key); known != prepared.end()) return known->second;
  std::vector<Prepared> candidates;
  for (Path& path : Paths(start_id, goal_id, limit)) {
    auto proposal = std::make_shared<GroundRouteProposal>();
    proposal->vertiport_id = vertiport_id;
    proposal->start_id = start_id;
    proposal->goal_id = goal_id;
    proposal->rank = static_cast<int>(candidates.size()) + 1;
    proposal->route_id = "ground:" + vertiport_id + ":" + start_id + ":" + goal_id + ":" + std::to_string(proposal->rank) + ":" +
                         foundation::hash::Sha1Hex(Joined(path, "|")).substr(0, 10);
    proposal->path_m = PointsOf(path);
    proposal->node_ids = std::move(path);
    const RouteGeometryPtr geometry = models::MakeRoute(proposal->path_m);
    proposal->distance_m = proposal->clear_distance_m = geometry->LengthM();
    proposal->Validate();
    candidates.push_back({std::move(proposal), geometry});
  }
  return prepared.emplace(key, std::move(candidates)).first->second;
}

// One request with what belongs to it in this decision.
struct VertiportGroundControl::Asking {
  const GroundRequest* request{};
  double radius_m{};  // its own, and how far it was seen from the place its progress says
  std::shared_ptr<const GroundClaim> claim;  // of the last decision

  // Who has moved on its claim comes first, in the order of the grants.
  [[nodiscard]] auto Priority() const {
    if (claim && (claim->entered || request->distance_m > claim->start_m + kToleranceM)) {
      return std::tuple(0, claim->sequence, 0.0, std::string_view(request->aircraft_id));
    }
    // Waiting eventually outweighs the bounded arrival-egress bonus.
    return std::tuple(1, std::int64_t{0}, request->requested_s - (request->arrival ? kArrivalPriorityS : 0.0),
                      std::string_view(request->aircraft_id));
  }
};

// The input of one decision, found to be coherent.
struct VertiportGroundControl::Batch {
  // Somebody at a port where an aircraft wants to roll.
  struct Obstacle {
    std::string_view aircraft_id;
    double radius_m{};
    GroundPoint point_m;
    const GroundObservation* sweeping{};  // null for whoever is only at its point
  };

  std::vector<Asking> asking;
  std::unordered_map<std::string_view, std::vector<Obstacle>> obstacles;  // by port, sorted by aircraft
  std::vector<std::shared_ptr<const GroundClaim>> missing;  // their owners neither ask nor are seen
};

VertiportGroundControl::VertiportGroundControl() = default;
VertiportGroundControl::~VertiportGroundControl() = default;

const VertiportGroundControl::Port* VertiportGroundControl::FindPort(const std::string& vertiport_id) const {
  const auto found = ports_.find(vertiport_id);
  return found == ports_.end() ? nullptr : found->second.get();
}

VertiportGroundControl::Port& VertiportGroundControl::PortAt(const std::string& vertiport_id) {
  std::unique_ptr<Port>& port = ports_[vertiport_id];
  if (!port) port = std::make_unique<Port>();
  return *port;
}

void VertiportGroundControl::Reset() {
  ports_.clear();
  overlaps_.Clear();
  claims_.Clear();
  sequence_ = 0;
}

void VertiportGroundControl::ConfigureVertiport(const std::string& vertiport_id, const TaxiGraph& layout, double radius_m,
                                                int alternatives) {
  if (vertiport_id.empty()) throw std::invalid_argument("vertiport identifier is required");
  RequireRadius(radius_m, "registered maximum radius");
  if (alternatives < 1 || alternatives > 4) {
    throw std::invalid_argument("ground route alternative count must be between one and four");
  }
  Port next;
  for (const TaxiNode& node : layout.nodes) next.nodes.insert_or_assign(node.id, node.point_m);
  bool one_way = false;
  for (const TaxiEdge& edge : layout.edges) {
    const auto from = next.nodes.find(edge.from);
    const auto to = next.nodes.find(edge.to);
    if (from == next.nodes.end() || to == next.nodes.end()) continue;
    const double length_m = edge.length_m.value_or(0.0) != 0.0 ? *edge.length_m : DistanceM(from->second, to->second);
    if (!std::isfinite(length_m) || length_m < 0.0) {
      throw std::invalid_argument("taxi edge length must be finite and non-negative");
    }
    next.links[edge.from].push_back({edge.to, length_m});
    if (edge.forward_only) {
      one_way = true;
    } else {
      next.links[edge.to].push_back({edge.from, length_m});
    }
  }
  for (auto& [node, links] : next.links) std::ranges::sort(links, std::less<>{});
  next.alternatives = alternatives;
  next.maximum_radius_m = radius_m;

  std::vector<std::string> endpoints;
  for (const auto* const identifiers : {&layout.gate_ids, &layout.fato_ids}) {
    for (const std::string& identifier : *identifiers) {
      if (next.nodes.contains(identifier)) endpoints.push_back(identifier);
    }
  }
  Registry registry;
  for (std::size_t first = 0; first < endpoints.size(); ++first) {
    for (std::size_t second = one_way ? 0 : first + 1; second < endpoints.size(); ++second) {
      if (second == first) continue;
      for (const Path& path : next.Paths(endpoints[first], endpoints[second], alternatives)) registry.Add(next.PointsOf(path));
    }
  }
  next.routes = registry.Routes();
  Port& port = PortAt(vertiport_id);
  next.configuration = port.configuration + 1;
  port = std::move(next);
}

void VertiportGroundControl::ConfigureRoutes(const std::string& vertiport_id, std::span<const std::vector<GroundPoint>> paths_m,
                                             double radius_m) {
  if (vertiport_id.empty()) throw std::invalid_argument("vertiport identifier is required");
  RequireRadius(radius_m, "registered maximum radius");
  Registry registry;
  for (const std::vector<GroundPoint>& path : paths_m) {
    const auto finite = [](const GroundPoint& point) { return std::isfinite(point.north_m) && std::isfinite(point.east_m); };
    if (path.empty() || !std::ranges::all_of(path, finite)) {
      throw std::invalid_argument("configured paths require finite north/east points");
    }
    registry.Add(path);
  }
  models::RegisteredRoutes routes = registry.Routes();
  Port& port = PortAt(vertiport_id);
  const bool in_use = std::ranges::any_of(claims_, [&](const auto& held) { return held.second->vertiport_id == vertiport_id; });
  const auto same = [](const RouteGeometryPtr& a, const RouteGeometryPtr& b) { return *a == *b; };
  const bool unchanged = (port.routes ? std::ranges::equal(*routes, *port.routes, same) : routes->empty()) &&
                         port.maximum_radius_m == radius_m;
  if (in_use && !unchanged) throw std::invalid_argument("configure ground layout before issuing port claims");
  port.routes = std::move(routes);
  port.maximum_radius_m = radius_m;
}

VertiportGroundControl::ReviewStampPtr VertiportGroundControl::ReviewStamp(const std::string& vertiport_id) const {
  const Port* const port = FindPort(vertiport_id);
  if (port && port->stamp && !port->stamp_is_old) return port->stamp;
  auto stamp = std::make_shared<GroundReviewStamp>();
  if (port) stamp->configuration = port->configuration;
  for (const auto& [aircraft_id, claim] : claims_) {
    if (claim->vertiport_id != vertiport_id) continue;
    stamp->claims.push_back({claim->aircraft_id, claim->route_id, claim->radius_m, claim->start_m, claim->end_m});
  }
  std::ranges::sort(stamp->claims, std::less<>{});
  if (!port) return stamp;
  if (!port->stamp || *port->stamp != *stamp) port->stamp = std::move(stamp);
  port->stamp_is_old = false;
  return port->stamp;
}

VertiportGroundControl::Proposals VertiportGroundControl::ProposeRoutes(const std::string& vertiport_id, const std::string& start_id,
                                                                        const std::string& goal_id,
                                                                        const std::optional<std::string>& aircraft_id,
                                                                        std::span<const GroundObservation> observations,
                                                                        double radius_m, int limit) {
  const auto found = ports_.find(vertiport_id);
  if (found == ports_.end() || !found->second->alternatives) {
    throw foundation::records::MissingField("ground layout is not configured for " + vertiport_id);
  }
  RequireRadius(radius_m, "proposal radius");
  if (limit < 1) throw std::invalid_argument("proposal limit must be a positive integer");
  Port& port = *found->second;
  const auto others = [&](const std::string& other, const std::string& at) { return at == vertiport_id && other != aircraft_id; };
  Proposals proposals;
  for (const Port::Prepared& candidate : port.Prepare(vertiport_id, start_id, goal_id, std::min(port.alternatives, limit))) {
    const models::RouteGeometry& route = *candidate.geometry;
    FreeStretch free(0.0, route.LengthM());
    for (const GroundObservation& seen : observations) {
      if (!others(seen.aircraft_id, seen.vertiport_id)) continue;
      const double clearance_m = radius_m + seen.radius_m;
      if (!IsNear(route, seen.point_m, clearance_m)) continue;
      free.Restrict(route.OccupiedIntervals(seen.point_m, clearance_m, route.Whole()), seen.aircraft_id);
    }
    for (const auto& [owner, claim] : claims_) {
      if (!others(claim->aircraft_id, claim->vertiport_id)) continue;
      free.Restrict(overlaps_.OccupiedIntervals(candidate.geometry, claim->geometry, radius_m + claim->radius_m, route.Whole(),
                                                {claim->start_m, claim->end_m}),
                    claim->aircraft_id);
    }
    if (!free.Blocked()) {
      proposals.push_back(candidate.free);
      continue;
    }
    auto proposal = std::make_shared<GroundRouteProposal>(*candidate.free);
    proposal->clear_distance_m = std::max(0.0, free.StopM());
    proposal->blocked_by = free.Blockers();
    proposals.push_back(std::move(proposal));
  }
  return proposals;
}

void VertiportGroundControl::Release(const std::string& aircraft_id, const std::optional<std::string>& route_id) {
  const auto* const held = claims_.Find(aircraft_id);
  if (!held || (route_id && (*held)->route_id != *route_id)) return;
  if (const auto port = ports_.find((*held)->vertiport_id); port != ports_.end()) port->second->stamp_is_old = true;
  claims_.Erase(aircraft_id);
}

VertiportGroundControl::Batch VertiportGroundControl::Check(std::span<const GroundRequest> requests,
                                                            std::span<const GroundObservation> observations) const {
  Batch batch;
  batch.asking.reserve(requests.size());
  std::unordered_set<std::string_view> asking;
  for (const GroundRequest& request : requests) {
    if (!asking.insert(request.aircraft_id).second) {
      throw std::invalid_argument("duplicate ground request: " + request.aircraft_id);
    }
    const Port* const port = FindPort(request.vertiport_id);
    if (port && port->maximum_radius_m && request.radius_m > *port->maximum_radius_m) {
      throw std::invalid_argument("request radius exceeds the registered operating maximum");
    }
    if (request.distance_m > request.route->LengthM() + kToleranceM) {
      throw std::invalid_argument("distance_m exceeds route length");
    }
    const auto* const held = claims_.Find(request.aircraft_id);
    if (held) {
      const GroundClaim& claim = **held;
      if (claim.route_id != request.route_id || claim.vertiport_id != request.vertiport_id ||
          (claim.geometry != request.route && *claim.geometry != *request.route)) {
        throw std::invalid_argument("release the old route claim before replacing its route");
      }
      if (request.distance_m < claim.start_m - kToleranceM) {
        throw std::invalid_argument("route progress cannot rewind an occupied claim");
      }
    }
    batch.asking.push_back({&request, request.radius_m, held ? *held : nullptr});
    batch.obstacles[request.vertiport_id];
  }
  std::unordered_map<std::string_view, const GroundObservation*> observed;
  observed.reserve(observations.size());
  for (const GroundObservation& seen : observations) {
    if (!observed.emplace(seen.aircraft_id, &seen).second) {
      throw std::invalid_argument("duplicate ground observation: " + seen.aircraft_id);
    }
  }
  // Request progress and the observation of the same tick have to agree on the place.
  for (Asking& one : batch.asking) {
    const GroundRequest& request = *one.request;
    const GroundPoint point_m = request.route->PointAt(request.distance_m);
    const auto found = observed.find(request.aircraft_id);
    if (found == observed.end()) {
      batch.obstacles[request.vertiport_id].push_back({request.aircraft_id, one.radius_m, point_m});
      continue;
    }
    const GroundObservation& seen = *found->second;
    if (seen.vertiport_id != request.vertiport_id) throw std::invalid_argument("request and observation vertiports differ");
    const Port* const port = FindPort(request.vertiport_id);
    if (port && port->maximum_radius_m && seen.radius_m > *port->maximum_radius_m) {
      throw std::invalid_argument("active observed radius exceeds the registered operating maximum");
    }
    const double offset_m = DistanceM(point_m, seen.point_m);
    if (offset_m > kObservationToleranceM) {
      throw std::invalid_argument("request progress and same-tick observation disagree");
    }
    one.radius_m = std::max(request.radius_m, seen.radius_m) + offset_m;
    batch.obstacles[request.vertiport_id].push_back({request.aircraft_id, one.radius_m, seen.point_m, seen.sweep ? &seen : nullptr});
  }
  for (const GroundObservation& seen : observations) {
    const auto port = batch.obstacles.find(seen.vertiport_id);
    if (port == batch.obstacles.end() || asking.contains(seen.aircraft_id)) continue;
    port->second.push_back({seen.aircraft_id, seen.radius_m, seen.point_m, seen.sweep ? &seen : nullptr});
  }
  for (auto& [port, obstacles] : batch.obstacles) std::ranges::sort(obstacles, {}, &Batch::Obstacle::aircraft_id);
  for (const auto& [aircraft_id, claim] : claims_) {
    if (!asking.contains(aircraft_id) && !observed.contains(aircraft_id)) batch.missing.push_back(claim);
  }
  return batch;
}

VertiportGroundControl::Authorities VertiportGroundControl::Authorize(std::span<const GroundRequest> requests,
                                                                      std::span<const GroundObservation> observations,
                                                                      double now_s) {
  if (!std::isfinite(now_s)) throw std::invalid_argument("now_s must be finite");
  Batch batch = Check(requests, observations);  // all input validation precedes mutation of control state
  std::ranges::sort(batch.asking, {}, &Asking::Priority);

  std::vector<std::shared_ptr<const GroundClaim>>& protected_claims = batch.missing;  // grows by every grant
  std::vector<std::pair<std::string_view, MovementAuthority>> granted;
  granted.reserve(batch.asking.size());
  for (const Asking& own : batch.asking) {
    const GroundRequest& request = *own.request;
    const std::string& identifier = request.aircraft_id;
    const RouteGeometryPtr& route = request.route;
    const double length_m = route->LengthM();
    const double start_m = std::min(request.distance_m, length_m);
    FreeStretch free(start_m, length_m);
    // Query through the margin before applying the shifted stop line; clipping at an earlier shifted stop would hide a
    // tighter line.
    const auto ahead = [&] { return ArcInterval{start_m, std::min(length_m, free.StopM() + kStopMarginM)}; };
    for (const Batch::Obstacle& obstacle : batch.obstacles.at(request.vertiport_id)) {
      if (obstacle.aircraft_id == identifier) continue;
      const double clearance_m = own.radius_m + obstacle.radius_m;
      if (obstacle.sweeping) {
        // Only an empty carrier already committed to a crossing has a sweep. Aircraft granted the lane first will have held
        // it at the gate or pad.
        const GroundObservation& seen = *obstacle.sweeping;
        free.Restrict(overlaps_.OccupiedIntervals(route, seen.sweep, clearance_m, ahead(), {seen.sweep_start_m, seen.sweep_end_m}),
                      obstacle.aircraft_id);
      } else if (IsNear(*route, obstacle.point_m, clearance_m)) {
        free.Restrict(route->OccupiedIntervals(obstacle.point_m, clearance_m, ahead()), obstacle.aircraft_id);
      }
    }
    for (const auto& claim : protected_claims) {
      if (claim->vertiport_id != request.vertiport_id || claim->aircraft_id == identifier) continue;
      free.Restrict(overlaps_.OccupiedIntervals(route, claim->geometry, own.radius_m + claim->radius_m, ahead(),
                                                {claim->start_m, claim->end_m}),
                    claim->aircraft_id);
    }

    // A blocked winner may not occupy an intersection while awaiting its exit. Retreat its permission to the previous safe
    // point, never its actual position. Iterate because retreat can expose another zone.
    if (start_m + kToleranceM < free.StopM() && free.StopM() < length_m - kToleranceM) {
      std::vector<std::pair<std::vector<ArcInterval>, std::string_view>> egress_zones;
      for (const Asking& other : batch.asking) {
        if (other.request->aircraft_id == identifier || other.request->vertiport_id != request.vertiport_id) continue;
        egress_zones.emplace_back(
            overlaps_.OccupiedIntervals(route, other.request->route, own.radius_m + other.radius_m, {start_m, length_m},
                                        {other.request->distance_m, other.request->route->LengthM()}),
            other.request->aircraft_id);
      }
      if (const Port* const port = FindPort(request.vertiport_id); port && port->routes && !port->routes->empty()) {
        const double clearance_m = own.radius_m + *port->maximum_radius_m + kObservationToleranceM;
        egress_zones.emplace_back(overlaps_.EgressIntervals(route, port->routes, clearance_m, start_m), std::string_view());
      }
      const double braking_end_m =
          start_m + foundation::numeric::Power(request.speed_mps, 2) / (2 * models::kTaxiAccelerationMps2);
      const auto retreat = [&] {
        for (const auto& [zones, blocker] : egress_zones) {
          for (const ArcInterval& zone : zones) {
            const double safe_before_m = std::max(start_m, zone.low_m - kStopMarginM);
            // Intersection etiquette cannot revoke the braking corridor of an already moving aircraft. Keep the physically
            // clear stop; its prefix remains protected from others.
            if (safe_before_m >= braking_end_m - kToleranceM && safe_before_m < free.StopM() - kToleranceM &&
                free.StopM() <= zone.high_m + kStopMarginM + kToleranceM) {
              free.Retreat(safe_before_m, blocker);
              return true;
            }
          }
        }
        return false;
      };
      while (free.StopM() > start_m + kToleranceM && retreat()) {
      }
    }

    const double stop_m = std::max(start_m, free.StopM());
    const bool can_move = stop_m > start_m + kToleranceM;
    MovementAuthority authority;
    authority.stop_distance_m = stop_m;
    authority.speed_limit_mps = can_move ? request.max_speed_mps : 0.0;
    authority.blocked_by = free.Blockers();
    if (!authority.blocked_by.empty()) {
      authority.reason = (can_move ? "지상 통과 대기: " : "지상 경로 막힘: ") + Joined(authority.blocked_by, ", ");
    }
    authority.route_id = request.route_id;
    granted.emplace_back(identifier, std::move(authority));

    const bool entered = own.claim && (own.claim->entered || start_m > own.claim->start_m + kToleranceM);
    // Request age is not an acquired right. Reissued, unused claims take this decision's grant order, behind already entered
    // owners. A previously parked aircraft cannot inherit an old sequence and steal a moving owner's braking corridor.
    if (!entered) ++sequence_;
    // A denied request still reserves its hold point. Losing contact must not silently erase that footprint on the next
    // decision.
    protected_claims.push_back(std::make_shared<const GroundClaim>(
        GroundClaim{identifier, request.vertiport_id, request.route_id, route, own.radius_m, start_m,
                    request.max_speed_mps > 0.0 ? stop_m : start_m, entered ? own.claim->sequence : sequence_, entered}));
  }

  for (auto& [name, port] : ports_) port->stamp_is_old = true;
  claims_.Clear();
  for (const auto& claim : protected_claims) claims_.Set(claim->aircraft_id, claim);
  std::ranges::sort(granted, {}, [](const auto& one) { return one.first; });
  Authorities authorities;
  authorities.Reserve(granted.size());
  for (auto& [identifier, authority] : granted) authorities.Set(std::string(identifier), std::move(authority));
  return authorities;
}

}  // namespace aerodt::solutions::aam::mission
