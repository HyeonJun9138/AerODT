// Walks over a deck: what stands on it, which lines are clear, and the shortest way round.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <iterator>
#include <limits>
#include <span>
#include <stdexcept>
#include <utility>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::models {

using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;

namespace {

constexpr double kEdgeM = 1e-6;  // a line this close to the edge of a box or a ring still passes beside it
constexpr double kNowhere = std::numeric_limits<double>::infinity();

[[nodiscard]] double Metres(DeckPoint a, DeckPoint b) { return Hypot(a.x_m - b.x_m, a.y_m - b.y_m); }

// The upright box round some points.
[[nodiscard]] DeckBox Extent(std::span<const DeckPoint> points) {
  if (points.empty()) throw std::invalid_argument("min() iterable argument is empty");
  DeckBox box{points[0].x_m, points[0].y_m, points[0].x_m, points[0].y_m};
  for (const DeckPoint& p : points.subspan(1)) {
    box.min_x_m = MinOf(box.min_x_m, p.x_m);
    box.min_y_m = MinOf(box.min_y_m, p.y_m);
    box.max_x_m = MaxOf(box.max_x_m, p.x_m);
    box.max_y_m = MaxOf(box.max_y_m, p.y_m);
  }
  return box;
}

[[nodiscard]] bool StrictlyInside(DeckPoint p, const DeckBox& box) {
  return box.min_x_m < p.x_m && p.x_m < box.max_x_m && box.min_y_m < p.y_m && p.y_m < box.max_y_m;
}

// Both ends on or beyond one side means the line misses the inside.
[[nodiscard]] bool PassesBeside(DeckPoint a, DeckPoint b, const DeckBox& box) {
  return (a.x_m <= box.min_x_m && b.x_m <= box.min_x_m) || (a.x_m >= box.max_x_m && b.x_m >= box.max_x_m) ||
         (a.y_m <= box.min_y_m && b.y_m <= box.min_y_m) || (a.y_m >= box.max_y_m && b.y_m >= box.max_y_m);
}

// The part of a line that is still inside everything it was cut with, from 0 at its start to 1 at its end.
struct InsidePart {
  double low{0.0};
  double high{1.0};

  // Between two parallel sides across one axis.
  [[nodiscard]] bool Between(double from, double to, double low_side_m, double high_side_m) {
    const double along = to - from;
    const double lo = low_side_m + kEdgeM;
    const double hi = high_side_m - kEdgeM;
    if (std::abs(along) < 1e-10) return lo < from && from < hi;
    const double first = (lo - from) / along;
    const double second = (hi - from) / along;
    low = MaxOf(low, second < first ? second : first);
    high = MinOf(high, second < first ? first : second);
    return low < high;
  }
};

// One edge of a convex outline: a point on it, the direction inward and that direction's length.
struct OutlineEdge {
  double x_m{};
  double y_m{};
  double inward_x{};
  double inward_y{};
  double length{};
};

void AppendEdges(std::vector<OutlineEdge>& edges, std::span<const DeckPoint> ring) {
  for (std::size_t i = 0; i < ring.size(); ++i) {
    const DeckPoint& p = ring[i];
    const DeckPoint& q = ring[i + 1 < ring.size() ? i + 1 : 0];
    const double inward_x = -(q.y_m - p.y_m);
    const double inward_y = q.x_m - p.x_m;
    const double length = Hypot(inward_x, inward_y);
    edges.push_back({p.x_m, p.y_m, inward_x, inward_y, length != 0.0 ? length : 1.0});
  }
}

[[nodiscard]] bool CrossesOutline(DeckPoint a, DeckPoint b, std::span<const OutlineEdge> edges) {
  InsidePart part;
  const double dx = b.x_m - a.x_m;
  const double dy = b.y_m - a.y_m;
  for (const OutlineEdge& edge : edges) {
    const double start = (edge.inward_x * (a.x_m - edge.x_m) + edge.inward_y * (a.y_m - edge.y_m)) / edge.length - kEdgeM;
    const double rate = (edge.inward_x * dx + edge.inward_y * dy) / edge.length;
    if (std::abs(rate) < 1e-12) {
      if (start <= 0) return false;
      continue;
    }
    const double at = -start / rate;
    if (rate > 0) {
      part.low = MaxOf(part.low, at);
    } else {
      part.high = MinOf(part.high, at);
    }
    if (part.low >= part.high) return false;
  }
  return part.low < part.high;
}

// The pieces of the standing aircraft, ready for the many tests of one walk.
class Outlines {
 public:
  explicit Outlines(std::span<const DeckRing> rings) {
    std::size_t corners = 0;
    for (const DeckRing& ring : rings) corners += ring.size();
    edges_.reserve(corners);
    pieces_.reserve(rings.size());
    for (const DeckRing& ring : rings) {
      const std::size_t first = edges_.size();
      AppendEdges(edges_, ring);
      pieces_.push_back({first, edges_.size() - first, Extent(ring)});
    }
  }

  [[nodiscard]] bool Cut(DeckPoint a, DeckPoint b) const {
    return std::any_of(pieces_.begin(), pieces_.end(), [&](const Piece& piece) {
      return !PassesBeside(a, b, piece.box) && CrossesOutline(a, b, std::span(edges_).subspan(piece.first, piece.count));
    });
  }

 private:
  struct Piece {
    std::size_t first;
    std::size_t count;
    DeckBox box;
  };
  std::vector<OutlineEdge> edges_;
  std::vector<Piece> pieces_;
};

// The shortest way over the clear lines between the two ends, the corners of the boxes and the corners of the rings.
//
// Equally short walks occur (two sides of one cabinet), and the plan must take the same one every time: of equally far
// points the one listed first is gone on from first, and a later way to a point replaces an earlier one only when it is
// shorter. So the order of the points is part of the answer: start, end, box corners, ring corners.
class WalkSearch {
 public:
  WalkSearch(DeckPoint start, DeckPoint end, std::span<const DeckBox> boxes, const DeckBox& bounds,
             std::span<const DeckRing> rings)
      : boxes_(boxes), outlines_(rings) {
    points_.reserve(2 + boxes.size() * 4 + 16);
    points_.push_back(start);
    points_.push_back(end);
    for (const DeckBox& box : boxes) {
      for (const DeckPoint corner : {DeckPoint{box.min_x_m, box.min_y_m}, DeckPoint{box.min_x_m, box.max_y_m},
                                     DeckPoint{box.max_x_m, box.min_y_m}, DeckPoint{box.max_x_m, box.max_y_m}}) {
        if (bounds.Contains(corner)) points_.push_back(corner);
      }
    }
    first_ring_corner_ = points_.size();
    for (const DeckRing& ring : rings) {
      for (const DeckPoint& corner : ring) {
        if (bounds.Contains(corner) && !Blocked(corner, boxes, rings)) points_.push_back(corner);
      }
    }
  }

  // Empty when there is no way.
  [[nodiscard]] std::vector<DeckPoint> Shortest() const {
    const std::size_t count = points_.size();
    // An end obstructed by a parked aircraft may have no way out: known before anything else is searched.
    std::vector<char> end_seen(count);
    bool reachable = false;
    for (std::size_t j = 0; j < count; ++j) {
      if (j == kEnd) continue;
      end_seen[j] = Clear(j, kEnd);
      reachable = reachable || end_seen[j];
    }
    if (!reachable) return {};

    std::vector<double> to_end(count);
    for (std::size_t j = 0; j < count; ++j) to_end[j] = Roughly(points_[j], points_[kEnd]);
    std::vector<double> best(count, kNowhere);
    std::vector<std::size_t> before(count);
    std::vector<char> settled(count);
    best[kStart] = 0.0;
    for (;;) {
      std::size_t at = count;
      double cost = kNowhere;
      for (std::size_t i = 0; i < count; ++i) {
        if (!settled[i] && best[i] < cost) {
          cost = best[i];
          at = i;
        }
      }
      if (at == count) return {};
      if (at == kEnd) break;
      settled[at] = true;
      if (end_seen[at]) {
        const double through = cost + Metres(points_[at], points_[kEnd]);
        if (through < best[kEnd]) {
          best[kEnd] = through;
          before[kEnd] = at;
        }
      }
      for (std::size_t j = kEnd + 1; j < count; ++j) {
        if (settled[j]) continue;
        // Most points are refused by a rough length, long before the lines to them are tested: they are already
        // reached a shorter way, or no walk over them can be the shortest. kUnsure is far more than the length is off by.
        const double rough = cost + Roughly(points_[at], points_[j]);
        if (rough > best[j] + kUnsure || rough + to_end[j] > best[kEnd] + kUnsure) continue;
        const double through = cost + Metres(points_[at], points_[j]);
        if (!(through < best[j]) || !Clear(at, j)) continue;
        best[j] = through;
        before[j] = at;
      }
    }
    std::vector<DeckPoint> walk{points_[kEnd]};
    for (std::size_t i = kEnd; i != kStart;) {
      i = before[i];
      walk.push_back(points_[i]);
    }
    std::reverse(walk.begin(), walk.end());
    return walk;
  }

 private:
  static constexpr std::size_t kStart = 0;
  static constexpr std::size_t kEnd = 1;
  static constexpr double kUnsure = 1e-6;

  [[nodiscard]] static double Roughly(DeckPoint a, DeckPoint b) {
    const double dx = a.x_m - b.x_m;
    const double dy = a.y_m - b.y_m;
    return std::sqrt(dx * dx + dy * dy);
  }

  // Whether nothing stands on the line from one point to the other. A line that all but touches a corner can be clear one
  // way and not the other by the last bit. So each is tested in one fixed direction: from an end of the walk outward,
  // otherwise from the later point to the earlier one, only the aircraft between two box corners in the direction walked.
  [[nodiscard]] bool Clear(std::size_t from, std::size_t to) const {
    const std::size_t earlier = std::min(from, to);
    const std::size_t later = std::max(from, to);
    const DeckPoint& a = points_[earlier <= kEnd ? earlier : later];
    const DeckPoint& b = points_[earlier <= kEnd ? later : earlier];
    if (std::any_of(boxes_.begin(), boxes_.end(), [&](const DeckBox& box) { return Crosses(a, b, box); })) return false;
    const bool as_walked = earlier > kEnd && later < first_ring_corner_;
    return as_walked ? !outlines_.Cut(points_[from], points_[to]) : !outlines_.Cut(a, b);
  }

  std::span<const DeckBox> boxes_;
  Outlines outlines_;
  std::vector<DeckPoint> points_;
  std::size_t first_ring_corner_{};
};

[[nodiscard]] bool AnyEmpty(std::span<const DeckRing> rings) {
  return std::any_of(rings.begin(), rings.end(), [](const DeckRing& ring) { return ring.empty(); });
}

}  // namespace

// ---------------------------------------------------------------------------------------------------- places

DeckPoint Turned(DeckPoint point, double degrees) {
  const double angle = Radians(degrees);
  const double c = std::cos(angle);
  const double s = std::sin(angle);
  return {point.x_m * c + point.y_m * s, -point.x_m * s + point.y_m * c};
}

DeckAxes::DeckAxes(const BoardingDeck::Frame& frame)
    : latitude_deg_(*frame.latitude_deg),
      longitude_deg_(*frame.longitude_deg),
      metres_per_longitude_(kMetresPerDegree * std::cos(Radians(latitude_deg_))),
      deck_cos_(std::cos(Radians(-frame.heading_deg))),
      deck_sin_(std::sin(Radians(-frame.heading_deg))),
      frame_cos_(std::cos(Radians(frame.heading_deg))),
      frame_sin_(std::sin(Radians(frame.heading_deg))) {}

DeckPoint DeckAxes::ToDeck(EastNorth place) const {
  return {place.east_m * deck_cos_ + place.north_m * deck_sin_, -place.east_m * deck_sin_ + place.north_m * deck_cos_};
}

std::vector<DeckPoint> DeckAxes::ToDeck(std::span<const EastNorth> places) const {
  std::vector<DeckPoint> points;
  points.reserve(places.size() + 1);
  for (const EastNorth& place : places) points.push_back(ToDeck(place));
  return points;
}

LonLat DeckAxes::ToLonLat(DeckPoint point) const {
  const double east = point.x_m * frame_cos_ + point.y_m * frame_sin_;
  const double north = -point.x_m * frame_sin_ + point.y_m * frame_cos_;
  return {longitude_deg_ + east / metres_per_longitude_, latitude_deg_ + north / kMetresPerDegree};
}

std::vector<LonLat> DeckAxes::ToLonLat(std::span<const DeckPoint> points) const {
  std::vector<LonLat> places;
  places.reserve(points.size());
  for (const DeckPoint& point : points) places.push_back(ToLonLat(point));
  return places;
}

DeckPoint DeckAxes::FromLonLat(LonLat place) const {
  return ToDeck({(place.longitude_deg - longitude_deg_) * metres_per_longitude_,
                 (place.latitude_deg - latitude_deg_) * kMetresPerDegree});
}

// ------------------------------------------------------------------------------------------- what stands on it

DeckBox BoxOf(const StandLounge& lounge, const DeckAxes& axes) {
  const DeckBox room = Extent(axes.ToDeck(*lounge.corners));
  return {room.min_x_m - .35, room.min_y_m - .35, room.max_x_m + .35, room.max_y_m + .35};
}

DeckObstacles ObstaclesOf(const BoardingDeck& deck, const BoardingDeck::BoardingPoint* skip) {
  const DeckAxes axes(*deck.frame);
  DeckObstacles found;
  found.boxes.reserve(deck.boarding_points.size() + deck.chargers.size());
  for (const BoardingDeck::BoardingPoint& point : deck.boarding_points) {
    if (&point == skip) continue;
    if (point.lounge) {
      found.boxes.push_back(BoxOf(*point.lounge, axes));
      continue;
    }
    const DeckPoint at = axes.ToDeck(*point.center);
    const DeckSize& size = *point.size;
    found.boxes.push_back({at.x_m - size.x_m / 2 - .35, at.y_m - size.y_m / 2 - .35, at.x_m + size.x_m / 2 + .35,
                           at.y_m + size.y_m / 2 + .35});
  }
  for (const BoardingDeck::Charger& charger : deck.chargers) {
    const DeckPoint at = axes.ToDeck(*charger.center);
    const double r = *charger.radius_m + .4;
    found.boxes.push_back({at.x_m - r, at.y_m - r, at.x_m + r, at.y_m + r});
  }
  const DeckBox edge = Extent(axes.ToDeck(*deck.platform->corners));
  found.bounds = {edge.min_x_m + .4, edge.min_y_m + .4, edge.max_x_m - .4, edge.max_y_m - .4};
  return found;
}

std::vector<DeckRing> AircraftRings(const AircraftDoor& door, DeckPoint place, DeckPoint forward, DeckPoint right, double margin_m,
                                    RingGrowth growth) {
  const auto on_deck = [&](double f, double r) {
    return DeckPoint{place.x_m + forward.x_m * f + right.x_m * r, place.y_m + forward.y_m * f + right.y_m * r};
  };
  std::vector<DeckRing> rings;
  rings.reserve(door.footprint.size() + door.skids.size());
  for (const std::vector<AircraftPoint>& piece : door.footprint) {
    if (piece.size() < 3) continue;
    DeckRing ring;
    ring.reserve(piece.size());
    for (const AircraftPoint& corner : piece) ring.push_back(on_deck(corner.forward_m, corner.right_m));
    const auto next = [&](std::size_t i) -> const DeckPoint& { return ring[i + 1 < ring.size() ? i + 1 : 0]; };
    foundation::numeric::CompensatedSum twice_area;
    for (std::size_t i = 0; i < ring.size(); ++i) twice_area.Add(ring[i].x_m * next(i).y_m - next(i).x_m * ring[i].y_m);
    if (twice_area.Value() < 0) std::reverse(ring.begin(), ring.end());
    DeckRing grown;
    grown.reserve(ring.size());
    if (growth == RingGrowth::kByEdge && margin_m != 0.0) {
      // Offset each edge by the walking radius. Moving corners away from the
      // middle leaves less than a shoulder's width beside a long duct edge.
      std::vector<DeckPoint> outward;
      outward.reserve(ring.size());
      for (std::size_t i = 0; i < ring.size(); ++i) {
        const DeckPoint& a = ring[i];
        const DeckPoint& b = next(i);
        const double metres = Metres(a, b);
        const double length = metres != 0.0 ? metres : 1.0;
        outward.push_back({(b.y_m - a.y_m) / length, (a.x_m - b.x_m) / length});
      }
      for (std::size_t i = 0; i < ring.size(); ++i) {
        const DeckPoint& a = outward[i > 0 ? i - 1 : ring.size() - 1];
        const DeckPoint& b = outward[i];
        const double factor = margin_m / MaxOf(.01, 1 + a.x_m * b.x_m + a.y_m * b.y_m);
        grown.push_back({ring[i].x_m + (a.x_m + b.x_m) * factor, ring[i].y_m + (a.y_m + b.y_m) * factor});
      }
    } else {
      const double corners = static_cast<double>(ring.size());
      const double cx = foundation::numeric::SumOf(ring, [](const DeckPoint& p) { return p.x_m; }) / corners;
      const double cy = foundation::numeric::SumOf(ring, [](const DeckPoint& p) { return p.y_m; }) / corners;
      for (const DeckPoint& p : ring) {
        const double metres = Hypot(p.x_m - cx, p.y_m - cy);
        const double d = metres != 0.0 ? metres : 1.0;
        grown.push_back({RoundToDigits(p.x_m + (p.x_m - cx) / d * margin_m, 4), RoundToDigits(p.y_m + (p.y_m - cy) / d * margin_m, 4)});
      }
    }
    rings.push_back(std::move(grown));
  }
  // A long, thin skid needs clearance across its whole length, including its ends.
  for (const AircraftDoor::Skid& skid : door.skids) {
    const double rear = skid.rear_m - margin_m;
    const double front = skid.front_m + margin_m;
    const double left = skid.left_m - margin_m;
    const double far_right = skid.right_m + margin_m;
    DeckRing ring{on_deck(rear, left), on_deck(front, left), on_deck(front, far_right), on_deck(rear, far_right)};
    if (!(forward.x_m * right.y_m - forward.y_m * right.x_m > 0)) std::reverse(ring.begin(), ring.end());
    rings.push_back(std::move(ring));
  }
  return rings;
}

std::vector<DeckRing> ParkedRings(const DeckAxes& axes, const AircraftDoor& door, LonLat place, double heading_deg, double margin_m) {
  const double angle = Radians(heading_deg);
  const DeckPoint forward = axes.ToDeck({std::sin(angle), std::cos(angle)});
  return AircraftRings(door, axes.FromLonLat(place), forward, {forward.y_m, -forward.x_m}, margin_m, RingGrowth::kByEdge);
}

// ------------------------------------------------------------------------------------------------ clear lines

bool Crosses(DeckPoint a, DeckPoint b, const DeckBox& box) {
  if (PassesBeside(a, b, box)) return false;
  InsidePart part;
  return part.Between(a.x_m, b.x_m, box.min_x_m, box.max_x_m) && part.Between(a.y_m, b.y_m, box.min_y_m, box.max_y_m);
}

bool Crosses(DeckPoint a, DeckPoint b, std::span<const DeckPoint> ring) {
  std::vector<OutlineEdge> edges;
  edges.reserve(ring.size());
  AppendEdges(edges, ring);
  return CrossesOutline(a, b, edges);
}

bool InsideRing(DeckPoint point, std::span<const DeckPoint> ring) {
  for (std::size_t i = 0; i < ring.size(); ++i) {
    const DeckPoint& o = ring[i];
    const DeckPoint& q = ring[i + 1 < ring.size() ? i + 1 : 0];
    if (!((q.x_m - o.x_m) * (point.y_m - o.y_m) - (q.y_m - o.y_m) * (point.x_m - o.x_m) > 1e-9)) return false;
  }
  return true;
}

bool Blocked(DeckPoint point, std::span<const DeckBox> boxes, std::span<const DeckRing> rings) {
  return std::any_of(boxes.begin(), boxes.end(), [&](const DeckBox& box) { return StrictlyInside(point, box); }) ||
         std::any_of(rings.begin(), rings.end(), [&](const DeckRing& ring) { return InsideRing(point, ring); });
}

// ------------------------------------------------------------------------------------------------------ walks

std::vector<DeckPoint> FindWalkOverDeck(DeckPoint start, DeckPoint end, const DeckObstacles& deck, std::span<const DeckRing> rings) {
  if (AnyEmpty(rings)) return {};  // an outline without corners is everywhere
  return WalkSearch(start, end, deck.boxes, deck.bounds, rings).Shortest();
}

std::vector<DeckPoint> FindWalkNearby(DeckPoint start, DeckPoint end, const DeckObstacles& deck, std::span<const DeckRing> rings) {
  // Any walk not longer than this lies within the window: along each axis, twice a corner's distance
  // from the midpoint is at most its distance to the start plus its distance to the end.
  const double limit = Metres(start, end) + 12.0;
  const double radius = limit * .5 + 1e-6;
  const DeckPoint middle{(start.x_m + end.x_m) * .5, (start.y_m + end.y_m) * .5};
  const DeckBox& bounds = deck.bounds;
  const DeckBox window{MaxOf(bounds.min_x_m, middle.x_m - radius), MaxOf(bounds.min_y_m, middle.y_m - radius),
                       MinOf(bounds.max_x_m, middle.x_m + radius), MinOf(bounds.max_y_m, middle.y_m + radius)};
  if (window.min_x_m == bounds.min_x_m && window.min_y_m == bounds.min_y_m && window.max_x_m == bounds.max_x_m &&
      window.max_y_m == bounds.max_y_m) {
    return {};
  }
  const auto overlaps = [&](const DeckBox& box) {
    return box.min_x_m <= window.max_x_m && box.max_x_m >= window.min_x_m && box.min_y_m <= window.max_y_m &&
           box.max_y_m >= window.min_y_m;
  };
  if (AnyEmpty(rings)) return {};
  // Include everything that reaches into the window, even if all its corners are outside. The order of the
  // boxes and corners stays the deck's, so that equally short walks are decided the same way.
  std::vector<DeckRing> near_rings;
  for (const DeckRing& ring : rings) {
    if (overlaps(Extent(ring))) near_rings.push_back(ring);
  }
  std::vector<DeckBox> near_boxes;
  near_boxes.reserve(deck.boxes.size());
  std::copy_if(deck.boxes.begin(), deck.boxes.end(), std::back_inserter(near_boxes), overlaps);
  // Nearly everything is near: the search over the whole deck costs no more.
  if (near_boxes.size() * 4 > deck.boxes.size() * 3 && near_rings.size() == rings.size()) return {};
  std::vector<DeckPoint> walk = WalkSearch(start, end, near_boxes, window, near_rings).Shortest();
  foundation::numeric::CompensatedSum length;
  for (std::size_t i = 1; i < walk.size(); ++i) length.Add(Metres(walk[i - 1], walk[i]));
  if (!(length.Value() <= limit)) return {};
  return walk;
}

std::vector<DeckPoint> FindWalk(DeckPoint start, DeckPoint end, const DeckObstacles& deck, std::span<const DeckRing> rings) {
  if (!deck.bounds.Contains(start) || !deck.bounds.Contains(end)) return {};
  if (rings.size() >= 8 || deck.boxes.size() >= 6) {
    if (std::vector<DeckPoint> walk = FindWalkNearby(start, end, deck, rings); !walk.empty()) return walk;
  }
  return FindWalkOverDeck(start, end, deck, rings);
}

std::vector<DeckPoint> ShortestWalk(DeckPoint start, DeckPoint end, const DeckObstacles& deck, std::span<const DeckRing> rings) {
  if (!deck.bounds.Contains(start) || !deck.bounds.Contains(end)) {
    throw std::invalid_argument("boarding: 탑승 동선이 데크를 벗어납니다.");
  }
  std::vector<DeckPoint> walk = FindWalk(start, end, deck, rings);
  if (walk.empty()) throw std::invalid_argument("boarding: 시설을 피하는 탑승 동선을 만들 수 없습니다.");
  return walk;
}

std::vector<double> WalkDistances(std::span<const DeckPoint> points) {
  std::vector<double> distances{0.0};
  distances.reserve(points.size());
  for (std::size_t i = 1; i < points.size(); ++i) distances.push_back(distances.back() + Metres(points[i - 1], points[i]));
  return distances;
}

std::vector<double> WalkMarks(std::span<const DeckPoint> points) {
  std::vector<double> marks = WalkDistances(points);
  for (double& metres : marks) metres = RoundToDigits(metres, 3);
  return marks;
}

DeckPoint PointAlong(std::span<const DeckPoint> points, std::span<const double> marks_m, double at_m) {
  for (std::size_t i = 1; i < marks_m.size(); ++i) {
    if (!(marks_m[i] >= at_m || i == marks_m.size() - 1)) continue;
    if (i >= points.size()) throw std::out_of_range("list index out of range");
    const double span = marks_m[i] - marks_m[i - 1];
    const double f = span > 0 ? (at_m - marks_m[i - 1]) / span : 0.0;
    const DeckPoint& a = points[i - 1];
    const DeckPoint& b = points[i];
    return {a.x_m + (b.x_m - a.x_m) * f, a.y_m + (b.y_m - a.y_m) * f};
  }
  if (points.empty()) throw std::out_of_range("list index out of range");
  return points.back();
}

}  // namespace aerodt::models
