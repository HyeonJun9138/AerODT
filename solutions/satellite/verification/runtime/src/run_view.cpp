// What a satellite's operating functions are shown, and the routes over the links that are up.
#include <algorithm>
#include <limits>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/satellite/verification/run.hpp"

namespace aerodt::solutions::satellite::verification {

using foundation::numeric::RoundToDigits;
using foundation::records::Number;
using seats::SatelliteView;

namespace {

// `round()` leaves a whole number what it is.
[[nodiscard]] Number Rounded(const Number& number, int digits) {
  return number.IsWhole() ? number : Number(RoundToDigits(number, digits));
}

}  // namespace

SatelliteView Run::ViewOf(const std::string& satellite) { return ViewOf(IndexOf(satellite)); }

SatelliteView::Datum Run::Shown(std::size_t satellite, const Datum& datum, std::span<const Transfer* const> outgoing) const {
  const Analysis* const job = AnalysisOn(satellite);
  SatelliteView::Datum shown;
  shown.id = datum.id;
  shown.size_mb = datum.size_mb;
  shown.created_s = datum.created_s;
  shown.target_id = datum.target_id;
  shown.state = job && job->datum == &datum ? seats::DatumState::kAnalysing
                : !datum.analysed_s         ? seats::DatumState::kRaw
                : datum.keep                ? seats::DatumState::kKept
                                            : seats::DatumState::kRejected;
  shown.priority = datum.priority;
  for (const std::string& holder : datum.holders) {
    if (holder != order_[satellite] && !IsDead(holder)) shown.replicas.push_back(holder);
  }
  std::sort(shown.replicas.begin(), shown.replicas.end());
  for (const Transfer* const transfer : outgoing) {
    if (transfer->datum != &datum) continue;
    (transfer->kind == Transfer::Kind::kMove ? shown.moving : shown.copying) = true;
  }
  shown.delivered = datum.delivered_s.has_value();
  if (shown.state == seats::DatumState::kRaw || shown.state == seats::DatumState::kAnalysing) shown.scene = datum.scene;
  return shown;
}

SatelliteView Run::ViewOf(std::size_t index) {
  const std::string& name = order_[index];
  const Satellite& satellite = satellites_[index];
  const seats::SatelliteState& state = states_[index];
  SatelliteView view;
  view.run_id = run_id_;
  view.sequence = sequence_;
  view.time_s = time_s_;
  view.utc = Utc(time_s_);
  view.satellite = {name,
                    state.latitude_deg,
                    state.longitude_deg,
                    state.altitude_km,
                    state.position_ecef_m,
                    state.velocity_ecef_mps,
                    state.sunlit,
                    RoundToDigits(state.battery_soc, 4)};
  view.links.reserve(satellite.links.size());
  for (const std::size_t at : satellite.links) {
    const seats::LinkState& link = links_[at];
    view.links.push_back({link.a == name ? link.b : link.a, link.kind, link.available, link.delay_ms, link.loss,
                          link.capacity_mbps, link.range_km});
  }
  view.neighbours.reserve(satellite.peers.size());
  for (const std::size_t other : satellite.peers) {
    const Satellite& neighbour = satellites_[other];
    const auto backlog = std::count_if(neighbour.holdings.begin(), neighbour.holdings.end(),
                                       [](const Datum* datum) { return !datum->analysed_s; });
    view.neighbours.push_back({order_[other], !IsDead(order_[other]), AnalysisOn(other) != nullptr,
                               static_cast<std::int64_t>(backlog), Rounded(FreeMb(other), 1), neighbour.ground_in_view,
                               models_.communication->NextGroundContactS(order_[other], time_s_)});
  }
  std::vector<const Transfer*> outgoing;
  for (const Transfer& transfer : transfers_) {
    if (transfer.from == name) outgoing.push_back(&transfer);
  }
  view.data.reserve(satellite.holdings.size());
  for (const Datum* const datum : satellite.holdings) view.data.push_back(Shown(index, *datum, outgoing));
  view.resources = {AnalysisOn(index) != nullptr, Rounded(UsedMb(index), 1), models_.resource->CapacityOf(name).storage_mb};
  view.next_ground_contact_s = models_.communication->NextGroundContactS(name, time_s_);
  view.events = satellite.recent;
  if (route_views_) view.routes = RoutesOf(name);
  return view;
}

void Run::LookAtTheRoads() {
  if (roads_.sequence == sequence_) return;
  roads_ = {};
  roads_.sequence = sequence_;
  roads_.ends.resize(order_.size());
  roads_.names.resize(order_.size());
  roads_.dead.resize(order_.size());
  for (std::size_t index = 0; index < order_.size(); ++index) {
    roads_.names[by_name_[index]] = &order_[index];
    roads_.dead[by_name_[index]] = IsDead(order_[index]);
  }
  for (const seats::LinkState& link : links_) {
    if (!link.available) continue;
    const std::size_t a = by_name_[IndexOf(link.a)];
    if (link.kind == seats::LinkKind::kInterSatellite) {
      const std::size_t b = by_name_[IndexOf(link.b)];
      roads_.ends[a].push_back({b, link.range_km});
      roads_.ends[b].push_back({a, link.range_km});
    } else {
      roads_.seen_by[link.b].push_back({a, link.range_km});
    }
  }
}

SatelliteView::Routes Run::RoutesOf(const std::string& satellite) {
  LookAtTheRoads();
  SatelliteView::Routes routes;
  const auto asked = index_.find(satellite);
  if (asked == index_.end() || roads_.dead[by_name_[asked->second]]) return routes;

  // Satellites are places among the sorted names, so places compare as the names do. The search goes hop by hop:
  // whoever is reached at one hop count comes before all of the next.
  constexpr std::size_t kNobody = std::numeric_limits<std::size_t>::max();
  struct Way {
    std::int64_t hops{-1};  // none yet
    double km{};
    std::size_t before{};     // the satellite before the last
    std::size_t path_rank{};  // its path's place among the paths of as many hops, by name
  };
  std::vector<Way> best(order_.size());
  const auto shorter = [&](double km, std::size_t before, double other_km, std::size_t other_before) {
    return km != other_km ? km < other_km : best[before].path_rank < best[other_before].path_rank;
  };
  const auto path_to = [&](std::size_t place) {
    std::vector<std::string> path(static_cast<std::size_t>(best[place].hops) + 1);
    for (std::size_t at = path.size(); at-- > 0; place = best[place].before) path[at] = *roads_.names[place];
    return path;
  };
  const std::size_t origin = by_name_[asked->second];
  best[origin] = {0, 0.0, origin, 0};
  std::vector<std::size_t> reached{origin};
  for (std::int64_t hops = 1; !reached.empty(); ++hops) {
    std::vector<std::size_t> next;
    for (const std::size_t at : reached) {
      for (const auto& [other, length_km] : roads_.ends[at]) {
        Way& way = best[other];
        if (way.hops >= 0 && way.hops < hops) continue;
        const double km = RoundToDigits(best[at].km + length_km, 3);
        if (way.hops < 0) {
          next.push_back(other);
        } else if (!shorter(km, at, way.km, way.before)) {
          continue;
        }
        way.hops = hops;
        way.km = km;
        way.before = at;
      }
    }
    std::sort(next.begin(), next.end(), [&](std::size_t a, std::size_t b) {
      return std::pair(best[best[a].before].path_rank, a) < std::pair(best[best[b].before].path_rank, b);
    });
    for (std::size_t rank = 0; rank < next.size(); ++rank) best[next[rank]].path_rank = rank;
    std::stable_sort(next.begin(), next.end(), [&](std::size_t a, std::size_t b) { return best[a].km < best[b].km; });
    for (const std::size_t place : next) routes.Set(*roads_.names[place], path_to(place));
    reached = std::move(next);
  }
  for (const auto& [station, ends] : roads_.seen_by) {
    std::size_t last = kNobody;
    double shortest_km = 0.0;
    for (const auto& [end, length_km] : ends) {
      if (best[end].hops < 0) continue;
      const double km = RoundToDigits(best[end].km + length_km, 3);
      if (last != kNobody &&
          (best[end].hops != best[last].hops ? best[end].hops > best[last].hops : !shorter(km, end, shortest_km, last)))
        continue;
      last = end;
      shortest_km = km;
    }
    if (last == kNobody) continue;
    std::vector<std::string> path = path_to(last);
    path.push_back(station);
    routes.Set(station, std::move(path));
  }
  return routes;
}

}  // namespace aerodt::solutions::satellite::verification
