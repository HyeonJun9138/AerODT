#include "aerodt/engine/simulation/holding_queue.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace aerodt::engine::simulation {
namespace {

using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::CeilToInteger;
using foundation::numeric::Distance;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::Sum;
using models::PlanePoint;
using models::SegmentDistance;

constexpr double kInfinity = std::numeric_limits<double>::infinity();
constexpr LocalOffset kHere{0.0, 0.0, 0.0};

// The cosine of a latitude. A place at infinity is an error, not a place that is far away.
[[nodiscard]] double ParallelOf(const Geodetic& place) {
  if (std::isinf(place.latitude_deg)) throw std::domain_error("math domain error");
  return std::cos(Radians(place.latitude_deg));
}

// Metres around one place. Its cosine is taken once for all the points looked at from there.
class LocalFrame {
 public:
  explicit LocalFrame(const Geodetic& origin) : origin_(origin), parallel_(ParallelOf(origin)) {}

  [[nodiscard]] LocalOffset To(const Geodetic& point) const {
    return {(point.latitude_deg - origin_.latitude_deg) * kMetresPerDegree,
            (point.longitude_deg - origin_.longitude_deg) * kMetresPerDegree * parallel_,
            point.altitude_m - origin_.altitude_m};
  }

 private:
  Geodetic origin_;
  double parallel_;
};

[[nodiscard]] PlanePoint Flat(const LocalOffset& offset) { return {offset[0], offset[1]}; }
[[nodiscard]] double Dot(const PlanePoint& a, const PlanePoint& b) { return Sum({a[0] * b[0], a[1] * b[1]}); }

// Fixed geometry only. Current owners and permission are checked separately.
[[nodiscard]] bool BaysConflict(const Geodetic& target, const Geodetic& rejoin, const BayReservation& other,
                                const Separation& separation) {
  return Nearby(target, other.target, separation) || BlocksLeg(target, other.target, other.rejoin, separation) ||
         BlocksLeg(other.target, target, rejoin, separation);
}

// Rank fixed survey geometry only. A reservation still tests live occupants.
[[nodiscard]] std::vector<BayCandidate> OrderedSites(const std::vector<SurveyedSite>& sites, double anchor_height_m,
                                                     std::int64_t rank) {
  struct Choice {
    int later;  // 0 the ring of its rank, 1 the other one, 2 the ring farther out
    double score;
    const SurveyedSite* site;
    double altitude_m;
  };
  const auto level = static_cast<double>(std::min<std::int64_t>(rank, 6));
  std::vector<Choice> choices;
  choices.reserve(sites.size());
  for (const SurveyedSite& site : sites) {
    const double altitude = MaxOf(site.point.altitude_m, anchor_height_m + level * 10.0);
    const double score = site.detour_m + 6.0 * MaxOf(0.0, altitude - anchor_height_m);
    const int later = site.ring > 2 ? 2 : site.ring != std::min<std::int64_t>(rank, 2) ? 1 : 0;
    choices.push_back({later, score, &site, altitude});
  }
  std::stable_sort(choices.begin(), choices.end(), [](const Choice& a, const Choice& b) {
    return std::tuple(a.later, a.score, a.site->bearing_deg, a.site->ring) <
           std::tuple(b.later, b.score, b.site->bearing_deg, b.site->ring);
  });
  std::vector<BayCandidate> bays;
  bays.reserve(choices.size());
  for (const Choice& choice : choices) {
    std::string bearing = std::to_string(choice.site->bearing_deg);
    bearing.insert(0, 3 - bearing.size(), '0');
    bays.push_back({"Q" + std::to_string(rank) + "-R" + std::to_string(choice.site->ring) + "-" + bearing,
                    {choice.site->point.latitude_deg, choice.site->point.longitude_deg, choice.altitude_m},
                    choice.site->ring});
  }
  return bays;
}

[[nodiscard]] bool StandsStill(const LocalVelocity& velocity) {
  return Hypot(velocity[0], velocity[1]) < 1 && std::abs(velocity[2]) < 0.3;
}

}  // namespace

std::string_view NameOf(BayState state) {
  switch (state) {
    case BayState::kAssigned: return "assigned";
    case BayState::kEnroute: return "enroute";
    case BayState::kHolding: return "holding";
    case BayState::kMoving: return "moving";
    case BayState::kReturning: return "returning";
    case BayState::kBlocked: return "blocked";
    case BayState::kRejoined: return "rejoined";
    case BayState::kOther: break;
  }
  return "other";
}

BayState BayStateOf(std::string_view name) {
  for (const BayState state : {BayState::kAssigned, BayState::kEnroute, BayState::kHolding, BayState::kMoving,
                               BayState::kReturning, BayState::kBlocked, BayState::kRejoined}) {
    if (NameOf(state) == name) return state;
  }
  return BayState::kOther;
}

LocalOffset Relative(const Geodetic& origin, const Geodetic& point) { return LocalFrame(origin).To(point); }

double Across(const LocalOffset& offset) { return Hypot(offset[0], offset[1]); }

bool IsSamePlace(const Geodetic& a, const Geodetic& b) {
  return a.latitude_deg == b.latitude_deg && a.longitude_deg == b.longitude_deg && a.altitude_m == b.altitude_m;
}

bool Nearby(const Geodetic& a, const Geodetic& b, const Separation& separation) {
  const LocalOffset apart = Relative(a, b);
  return Across(apart) < separation.horizontal_m && std::abs(apart[2]) < separation.vertical_m;
}

std::optional<std::pair<LocalOffset, LocalOffset>> ClipHeight(const LocalOffset& a, const LocalOffset& b, double low,
                                                              double high) {
  const double climb = b[2] - a[2];
  if (std::abs(climb) < 1e-8) {
    if (low <= a[2] && a[2] <= high) return std::pair(a, b);
    return std::nullopt;
  }
  double enters = (low - a[2]) / climb;
  double leaves = (high - a[2]) / climb;
  if (leaves < enters) std::swap(enters, leaves);
  const double first = MaxOf(0.0, enters);
  const double last = MinOf(1.0, leaves);
  if (first > last) return std::nullopt;
  const auto at = [&](double t) {
    return LocalOffset{a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t};
  };
  return std::pair(at(first), at(last));
}

bool BlocksLeg(const Geodetic& point, const Geodetic& start, const Geodetic& end, const Separation& separation) {
  const LocalFrame frame(start);
  const LocalOffset p = frame.To(point);
  const auto part = ClipHeight(kHere, frame.To(end), p[2] - separation.vertical_m, p[2] + separation.vertical_m);
  return part && SegmentDistance(Flat(part->first), Flat(part->second), Flat(p), Flat(p)) < separation.horizontal_m;
}

std::vector<BayCandidate> Positions(const Geodetic& anchor, const Geodetic& inbound, const Separation& separation) {
  const LocalOffset way = Relative(anchor, inbound);
  const double length = Across(way);
  const double n = length > 1 ? way[0] / length : 1.0;
  const double e = length > 1 ? way[1] / length : 0.0;
  const double spacing = MaxOf(300.0, separation.horizontal_m * 1.5);
  const double lateral = MaxOf(480.0, separation.horizontal_m * 2);
  const double level_step = MaxOf(120.0, separation.vertical_m * 2);
  const double scale = kMetresPerDegree * ParallelOf(anchor);
  struct Row {
    double along;
    const char* number;
  };
  std::vector<BayCandidate> bays;
  bays.reserve(36);
  for (int level = 0; level < 6; ++level) {
    for (const Row row : {Row{0.0, "2"}, Row{spacing, "3"}, Row{-spacing, "1"}}) {
      for (const int side : {1, -1}) {
        const double north = n * row.along - e * lateral * side;
        const double east = e * row.along + n * lateral * side;
        bays.push_back({std::string(side == 1 ? "R" : "L") + row.number + "-H" + std::to_string(level + 1),
                        {anchor.latitude_deg + north / kMetresPerDegree, anchor.longitude_deg + east / scale,
                         anchor.altitude_m + level * level_step}});
      }
    }
  }
  return bays;
}

std::vector<BayCandidate> FatoPositions(const Geodetic& anchor, std::int64_t rank, double horizontal_m) {
  if (rank < 1) throw std::invalid_argument("holding rank must be a positive integer");
  const double radius = MaxOf(180.0, horizontal_m * 1.5);
  const double scale = kMetresPerDegree * ParallelOf(anchor);
  const double altitude = anchor.altitude_m + 10.0 * static_cast<double>(rank);
  std::vector<BayCandidate> bays;
  bays.reserve(8);
  for (int index = 0; index < 8; ++index) {
    const double angle = Radians(index * 45);
    const double north = std::cos(angle) * radius;
    const double east = std::sin(angle) * radius;
    bays.push_back({"Q" + std::to_string(rank) + "-S" + std::to_string(index + 1),
                    {anchor.latitude_deg + north / kMetresPerDegree, anchor.longitude_deg + east / scale, altitude}});
  }
  return bays;
}

double RequiredBayHeight(const Geodetic& fixed, const Geodetic& bay, const HoldingFloor& floor, double side_m) {
  const double distance = Across(Relative(fixed, bay));
  const auto count = std::max<std::int64_t>(1, CeilToInteger(distance / 50.0));  // throws for a place that is no number
  const auto strips = static_cast<double>(count);
  const double radius = side_m + distance / (2 * strips);
  double required = -kInfinity;
  for (std::int64_t i = 0; i < count; ++i) {
    const double fraction = (static_cast<double>(i) + 0.5) / strips;
    const double height =
        floor(fixed.latitude_deg + (bay.latitude_deg - fixed.latitude_deg) * fraction,
              fixed.longitude_deg + (bay.longitude_deg - fixed.longitude_deg) * fraction, radius, std::nullopt);
    if (!std::isfinite(height)) return kInfinity;
    // Both ends of a strip must clear its highest sampled roof. The nearer end constrains a climb; the farther end
    // constrains a descent.
    if (i == 0 && fixed.altitude_m < height - 1.e-6) return kInfinity;
    for (const std::int64_t end : {i, i + 1}) {
      if (end) {
        required = MaxOf(required, fixed.altitude_m + (height - fixed.altitude_m) * strips / static_cast<double>(end));
      }
    }
  }
  return required;
}

std::vector<SurveyedSite> SurveyedSites(const HoldingArea& area, const HoldingFloor& floor) {
  const auto& [anchor, entry, rejoin, inner_m, outer_m, side_m, farther_m] = area;
  const double scale = kMetresPerDegree * ParallelOf(anchor);
  std::vector<SurveyedSite> sites;
  std::vector<double> rings{inner_m};
  if (outer_m != inner_m || farther_m > 0) rings.push_back(outer_m);
  if (farther_m > 0) rings.push_back(farther_m);
  for (std::size_t ring = 0; ring < rings.size(); ++ring) {
    const double radius = rings[ring];
    for (int bearing = 0; bearing < 360; bearing += 30) {
      const double angle = Radians(bearing);
      const Geodetic point{anchor.latitude_deg + radius * std::cos(angle) / kMetresPerDegree,
                           anchor.longitude_deg + radius * std::sin(angle) / scale, anchor.altitude_m};
      const double local = floor(point.latitude_deg, point.longitude_deg, side_m, 30.0);
      if (!std::isfinite(local)) continue;
      const double from_entry = RequiredBayHeight(entry, point, floor, side_m);
      const double to_rejoin = RequiredBayHeight(rejoin, point, floor, side_m);
      double height = MaxOf(MaxOf(local, from_entry), to_rejoin);
      if (height > MaxOf(anchor.altitude_m, MinOf(entry.altitude_m, rejoin.altitude_m)) + 120.0) continue;
      const double inbound = Across(Relative(entry, point));
      const double outbound = Across(Relative(rejoin, point));
      const double detour = inbound + outbound;
      if (detour != 0) {
        // Retain the descent profile through the detour. A low pad must not pull a follower beneath a still-high rejoin point.
        height = MaxOf(height, entry.altitude_m + (rejoin.altitude_m - entry.altitude_m) * inbound / detour);
      }
      const auto whole = static_cast<double>(CeilToInteger(height));
      sites.push_back({static_cast<int>(ring) + 1, bearing, {point.latitude_deg, point.longitude_deg, whole}, detour});
    }
  }
  return sites;
}

bool SettledReturn(const BayReservation& claim, const TrafficObservation& observation) {
  if (!StandsStill(observation.velocity)) return false;
  if (!claim.return_hold) throw foundation::records::MissingField("return_hold");
  return Nearby(observation.position, *claim.return_hold, {8.0, 3.0});
}

bool PausedReturnYields(const BayReservation* own, const TrafficObservation* own_observation, const BayReservation& other,
                        const TrafficObservation& observation, const Separation& separation) {
  if (!own || own->state != BayState::kReturning || !own_observation) return false;
  if (!Nearby(own->rejoin, other.rejoin, separation)) return false;
  if (!SettledReturn(other, observation)) return false;
  const auto priority = [](const BayReservation& claim, const TrafficObservation& observed) {
    return std::tuple(Distance(kHere, Relative(claim.rejoin, observed.position)), claim.assigned_s,
                      std::string_view(claim.owner));
  };
  return priority(*own, *own_observation) < priority(other, observation);
}

bool VacatesPausedCorridor(const BayReservation* own, const TrafficObservation* own_observation, const BayReservation& other,
                           const TrafficObservation& observation, const Geodetic& position, const Geodetic& target,
                           double horizontal_m) {
  if (!own || own->state == BayState::kEnroute || own->state == BayState::kRejoined || own->state == BayState::kOther ||
      !own_observation || !SettledReturn(other, observation) || !Nearby(position, own_observation->position, {8.0, 3.0})) {
    return false;
  }
  const LocalFrame frame(position);
  const LocalOffset delta = frame.To(target);
  // A metre accommodates the engine's geodesic 180 m detour in this local flat projection; it is not a relaxation of the
  // separation tests below.
  if (std::abs(delta[2]) > 1 || Across(delta) > MaxOf(180.0, horizontal_m * 1.5) + 1.0) return false;
  const PlanePoint start = Flat(frame.To(observation.position));
  const PlanePoint end = Flat(frame.To(other.rejoin));
  const PlanePoint leg{end[0] - start[0], end[1] - start[1]};
  const double length_squared = Dot(leg, leg);
  if (length_squared < 1) return false;
  const double t = MaxOf(0.0, MinOf(1.0, -Dot(start, leg) / length_squared));
  const PlanePoint nearest{start[0] + t * leg[0], start[1] + t * leg[1]};
  // Distance to a convex segment cannot decrease along a ray whose initial derivative is nonnegative. This excludes crossing
  // to the opposite side.
  return Hypot(nearest[0], nearest[1]) < horizontal_m && Dot(nearest, Flat(delta)) <= 0 &&
         SegmentDistance(Flat(delta), Flat(delta), start, end) >= horizontal_m + 10;
}

const BayReservation* HoldingQueue::Find(const std::string& owner) const {
  const auto* const held = reservations->Find(owner);
  return held ? held->get() : nullptr;
}

std::vector<BayCandidate> HoldingQueue::SurveyedCandidates(const std::string& port, const std::string& fato,
                                                           const HoldingArea& area, std::int64_t rank,
                                                           const HoldingFloor& floor) {
  const auto& [anchor, entry, rejoin, inner_m, outer_m, side_m, farther_m] = area;
  const SurveyedPlace place{
      port,
      fato,
      {anchor.latitude_deg, anchor.longitude_deg, anchor.altitude_m, entry.latitude_deg, entry.longitude_deg, entry.altitude_m,
       rejoin.latitude_deg, rejoin.longitude_deg, rejoin.altitude_m, inner_m, outer_m, side_m, farther_m}};
  auto known = sites_.find(place);
  if (known == sites_.end()) known = sites_.emplace(place, SurveyedSites(area, floor)).first;
  // Nearer flights use the inner ring first. Followers prefer the outer ring. Within the ring minimise extra travel and climb
  // for this arrival.
  return OrderedSites(known->second, anchor.altitude_m, rank);
}

std::shared_ptr<BayReservation> HoldingQueue::Assign(const std::string& owner, const std::string& port, const BayCandidate& bay,
                                                     const Geodetic& rejoin, double now_s) {
  auto reservation = std::make_shared<BayReservation>();
  reservation->owner = owner;
  reservation->port = port;
  reservation->slot = bay.slot;
  reservation->target = bay.point;
  reservation->rejoin = bay.rejoin.value_or(rejoin);
  reservation->assigned_s = now_s;
  return reservations->Set(owner, std::move(reservation));
}

std::shared_ptr<BayReservation> HoldingQueue::Reserve(const std::string& owner, const std::string& port,
                                                      BayCandidates& candidates, const Geodetic& rejoin, double now_s,
                                                      const Separation& separation, const Allowed& allowed) {
  if (const auto* const held = reservations->Find(owner)) return *held;
  while (const auto bay = candidates.Next()) {
    const Geodetic back = bay->rejoin.value_or(rejoin);
    const bool taken = std::any_of(reservations->begin(), reservations->end(), [&](const auto& entry) {
      return BaysConflict(bay->point, back, *entry.second, separation);
    });
    if (!taken && allowed(bay->point)) return Assign(owner, port, *bay, rejoin, now_s);
  }
  return nullptr;
}

bool HoldingQueue::Conflicts(const Geodetic& target, const Geodetic& rejoin, const Separation& separation,
                             std::span<const std::string> owners) const {
  return std::any_of(owners.begin(), owners.end(), [&](const std::string& owner) {
    const BayReservation* const held = Find(owner);
    return held && BaysConflict(target, rejoin, *held, separation);
  });
}

std::optional<BayCandidate> HoldingQueue::NextUnblocked(BayCandidates& candidates, const Geodetic& rejoin,
                                                        const Separation& separation,
                                                        std::span<const std::string> owners) const {
  while (auto bay = candidates.Next()) {
    if (!Conflicts(bay->point, bay->rejoin.value_or(rejoin), separation, owners)) return bay;
  }
  return std::nullopt;
}

std::shared_ptr<BayReservation> HoldingQueue::ReserveFree(const std::string& owner, const std::string& port,
                                                          const BayCandidate& bay, const Geodetic& rejoin, double now_s) {
  if (const auto* const held = reservations->Find(owner)) return *held;
  return Assign(owner, port, bay, rejoin, now_s);
}

std::shared_ptr<BayReservation> HoldingQueue::Retarget(const std::string& owner, const std::string& port,
                                                       BayCandidates& candidates, const Geodetic& rejoin, double now_s,
                                                       const Separation& separation, const Allowed& allowed) {
  const auto* const held = reservations->Find(owner);
  if (!held) return Reserve(owner, port, candidates, rejoin, now_s, separation, allowed);
  const std::shared_ptr<BayReservation> current = *held;
  while (const auto bay = candidates.Next()) {
    const Geodetic back = bay->rejoin.value_or(rejoin);
    const bool taken = std::any_of(reservations->begin(), reservations->end(), [&](const auto& entry) {
      return entry.first != owner && BaysConflict(bay->point, back, *entry.second, separation);
    });
    if (taken || !allowed(bay->point)) continue;
    if (current->slot == bay->slot && IsSamePlace(current->target, bay->point) && IsSamePlace(current->rejoin, back)) return current;
    current->previous_target = current->target;
    current->port = port;
    current->slot = bay->slot;
    current->target = bay->point;
    current->rejoin = back;
    current->state = BayState::kMoving;
    current->move_start.reset();
    current->retargeted_s = now_s;
    current->settled_target.reset();
    current->return_hold.reset();
    current->via.reset();
    return current;
  }
  return current;
}

std::shared_ptr<BayReservation> HoldingQueue::Release(const std::string& owner) {
  return reservations->Pop(owner).value_or(nullptr);
}

bool HoldingQueue::TransferClear(const std::string& owner, const Geodetic& position, const Geodetic& target,
                                 std::span<const TrafficObservation> observations, const Separation& separation,
                                 double lookahead_s) const {
  const auto [horizontal, vertical] = separation;
  const LocalFrame frame(position);
  const LocalOffset delta = frame.To(target);
  // How far the own transfer reaches from its origin, laterally. Any point of it lies within this of the origin, so an other
  // segment whose every point is farther away than this plus the separation cannot come within the separation of it (triangle
  // inequality), and the exact segment tests below could only answer 'clear' for it. Those tests are most of the cost of
  // screening a transfer against a whole fleet, and nearly all of the fleet is at other vertiports.
  const double own_reach = Across(delta) + kBroadPhaseMarginM;
  const BayReservation* const own = Find(owner);
  const auto own_seen = std::find_if(observations.begin(), observations.end(),
                                     [&](const TrafficObservation& seen) { return seen.owner == owner; });
  const TrafficObservation* const own_observation = own_seen == observations.end() ? nullptr : &*own_seen;

  for (const TrafficObservation& other : observations) {
    if (other.owner == owner) continue;
    const LocalOffset p = frame.To(other.position);
    const LocalVelocity& velocity = other.velocity;
    const BayReservation* const claim = Find(other.owner);
    const bool moving = claim && (claim->state == BayState::kMoving || claim->state == BayState::kReturning);
    const bool paused = moving && claim->return_hold;
    const bool escaping_pause =
        paused && VacatesPausedCorridor(own, own_observation, *claim, other, position, target, horizontal);
    // Where the other aircraft may be when the transfer is flown.
    std::array<LocalOffset, 3> ends{
        LocalOffset{p[0] + velocity[0] * lookahead_s, p[1] + velocity[1] * lookahead_s, p[2] + velocity[2] * lookahead_s}};
    std::size_t count = 1;
    if (paused) {
      // Both envelopes are needed while braking/settling: the fixed stop alone misses overshoot, velocity alone misses return
      // to it.
      ends[count++] = frame.To(*claim->return_hold);
      if (!(PausedReturnYields(own, own_observation, *claim, other, separation) || escaping_pause)) {
        ends[count++] = frame.To(claim->rejoin);
      }
    } else if (moving) {
      // A new target does not instantly cancel the observed velocity. Protect braking/turning motion as well as commanded
      // movement.
      ends[count++] = frame.To(claim->movement_target ? *claim->movement_target
                               : claim->state == BayState::kReturning ? claim->rejoin
                                                                      : claim->target);
    }

    const double distance = Across(p);
    for (std::size_t i = 0; i < count; ++i) {
      const LocalOffset& end = ends[i];
      const double lowest = MinOf(p[2], end[2]);
      const double highest = MaxOf(p[2], end[2]);
      if (lowest - MaxOf(0.0, delta[2]) >= vertical || MinOf(0.0, delta[2]) - highest >= vertical) continue;
      // Broad phase (exact): the other segment stays farther from the origin than the own transfer reaches plus the
      // separation, so neither `distance < horizontal` nor `closest < horizontal` below can hold for it.
      if (distance - Hypot(end[0] - p[0], end[1] - p[1]) >= own_reach + horizontal) continue;
      const auto portion = ClipHeight(kHere, delta, lowest - vertical, highest + vertical);
      if (!portion) continue;
      const double closest = SegmentDistance(Flat(portion->first), Flat(portion->second), Flat(p), Flat(end));
      if (distance < horizontal && std::abs(p[2]) < vertical) {
        // Do not cross another aircraft's altitude while escaping an overlap. A level lateral escape can increase horizontal
        // gap. 'returning' owns a future merge but may be physically stopped. The same checked, bounded lateral exit used
        // above must also be allowed to increase an existing close gap. Never exempt a moving/braking body or a crossing.
        if (Hypot(velocity[0], velocity[1]) > 1 || std::abs(velocity[2]) > 0.3 || (moving && !escaping_pause) ||
            closest < distance - 0.05 || Distance(Flat(delta), Flat(p)) < horizontal + 10 || std::abs(delta[2]) > 1) {
          return false;
        }
      } else if (closest < horizontal) {
        return false;
      }
    }
  }

  for (const auto& [key, held] : *reservations) {
    if (key == owner) continue;
    const LocalOffset p = frame.To(held->target);
    const double initial = Across(p);
    // Broad phase (exact), as above with a point for the other segment.
    if (initial >= own_reach + horizontal) continue;
    const auto portion = ClipHeight(kHere, delta, p[2] - vertical, p[2] + vertical);
    if (!portion) continue;
    const double closest = SegmentDistance(Flat(portion->first), Flat(portion->second), Flat(p), Flat(p));
    if (closest < horizontal &&
        !(initial < horizontal && closest >= initial - 0.05 && Distance(Flat(delta), Flat(p)) >= horizontal + 10)) {
      return false;
    }
  }
  return true;
}

}  // namespace aerodt::engine::simulation
