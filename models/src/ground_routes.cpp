#include "aerodt/models/ground_routes.hpp"

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <memory>
#include <optional>
#include <span>
#include <stdexcept>
#include <utility>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

constexpr double kInfinity = std::numeric_limits<double>::infinity();
// Lengths that differ by no more than this are equal, and stretches no further apart are one.
constexpr double kEpsilon = 1e-10;
constexpr double kClearanceStepM = 1e-3;
constexpr double kSameCentrelineM = 1e-5;
constexpr std::size_t kLeafSegments = 8;
constexpr std::size_t kRegisteredKept = 1024;

// Most of a route lies well inside or well outside the disc. Where an aircraft turned on the spot it has thousands of
// points a few millimetres apart, and working out each of them against each of another path once cost a tick of the day
// two tenths of a second. A segment whose two ends are inside the disc by a ten-thousandth of the radius comes out of
// the arithmetic below as 0 to 1 to the last bit, and one that stays outside by as much as nothing at all, so neither
// is worked out. The rounding and the tolerances of that arithmetic stay a hundred times below this distance as
// long as `RouteGeometry::Regular` holds. Every other segment goes through the arithmetic.
constexpr double kRim = 1e-4;
constexpr double kShortestRadiusM = 1e-2;
constexpr double kLongestM = 1e7;
constexpr double kLongestStep = 1e3;        // in radii: kEpsilon of a step is a length too
constexpr double kLeastStepSquared = 5e-5;  // square of step times radius: kEpsilon of the discriminant is a length too

[[nodiscard]] GroundPoint Between(const GroundPoint& a, const GroundPoint& b, double share) {
  return {a.north_m + (b.north_m - a.north_m) * share, a.east_m + (b.east_m - a.east_m) * share};
}

[[nodiscard]] GroundAxis AxisOf(const GroundPoint& c, const GroundPoint& d) {
  const double north = d.north_m - c.north_m;
  const double east = d.east_m - c.east_m;
  const double length = Hypot(north, east);
  return length < kEpsilon ? GroundAxis{0.0, 0.0, length} : GroundAxis{north / length, east / length, length};
}

[[nodiscard]] bool Apart(const GroundBounds& a, const GroundBounds& b, double radius_m) {
  return a.max_north_m + radius_m < b.min_north_m || b.max_north_m + radius_m < a.min_north_m ||
         a.max_east_m + radius_m < b.min_east_m || b.max_east_m + radius_m < a.min_east_m;
}

// The segment that holds an arc length: the last one that begins no later. It may be one past the last segment.
[[nodiscard]] std::size_t SegmentAt(std::span<const double> distances_m, double distance_m) {
  std::size_t first = 0;
  std::size_t last = distances_m.size();
  while (first < last) {
    const std::size_t middle = (first + last) / 2;
    if (distance_m < distances_m[middle]) {
      last = middle;
    } else {
      first = middle + 1;
    }
  }
  return first == 0 ? 0 : first - 1;
}

// A union of stretches, sorted. It comes out the same in whatever order they are added and however they were joined
// before: a stretch belongs to the one before it when it begins no later than kEpsilon behind the end of that one.
class ArcUnion {
 public:
  void Add(const ArcInterval& stretch) {
    if (std::isnan(stretch.low_m) || std::isnan(stretch.high_m)) return;  // of a path with an infinite point: it joins no other
    if (parts_.empty() || Sorted(parts_.back(), stretch)) {
      if (!parts_.empty() && stretch.low_m <= parts_.back().high_m + kEpsilon) {
        parts_.back().high_m = MaxOf(parts_.back().high_m, stretch.high_m);
      } else {
        parts_.push_back(stretch);
      }
    } else {
      Insert(stretch);
    }
  }
  void Add(std::span<const ArcInterval> stretches) {
    for (const ArcInterval& stretch : stretches) Add(stretch);
  }
  void Clear() { parts_.clear(); }
  [[nodiscard]] std::span<const ArcInterval> Parts() const { return parts_; }
  [[nodiscard]] std::vector<ArcInterval> Take() { return std::move(parts_); }

 private:
  // By the lower end, then by the upper one.
  [[nodiscard]] static bool Sorted(const ArcInterval& a, const ArcInterval& b) {
    return a.low_m < b.low_m || (a.low_m == b.low_m && a.high_m <= b.high_m);
  }
  void Insert(ArcInterval stretch) {
    std::size_t first = parts_.size();
    while (first > 0 && !Sorted(parts_[first - 1], stretch)) --first;
    std::size_t next = first;
    if (first > 0 && stretch.low_m <= parts_[first - 1].high_m + kEpsilon) {
      --first;
      stretch = {parts_[first].low_m, MaxOf(parts_[first].high_m, stretch.high_m)};
    }
    for (; next < parts_.size() && parts_[next].low_m <= stretch.high_m + kEpsilon; ++next) {
      stretch.high_m = MaxOf(stretch.high_m, parts_[next].high_m);
    }
    const auto place = parts_.begin() + static_cast<std::ptrdiff_t>(first);
    if (next == first) {
      parts_.insert(place, stretch);
    } else {
      *place = stretch;
      parts_.erase(place + 1, parts_.begin() + static_cast<std::ptrdiff_t>(next));
    }
  }

  std::vector<ArcInterval> parts_;
};

// What lies within `within`, cut to it.
[[nodiscard]] std::vector<ArcInterval> CutTo(std::vector<ArcInterval> stretches, const ArcInterval& within) {
  std::size_t kept = 0;
  for (const ArcInterval& stretch : stretches) {
    if (stretch.high_m >= within.low_m - kEpsilon && stretch.low_m <= within.high_m + kEpsilon) {
      stretches[kept++] = {MaxOf(within.low_m, stretch.low_m), MinOf(within.high_m, stretch.high_m)};
    }
  }
  stretches.resize(kept);
  return stretches;
}

// One step of a route, from its start.
struct Step {
  Step(const GroundPoint& a, const GroundPoint& b)
      : north(b.north_m - a.north_m), east(b.east_m - a.east_m), square(north * north + east * east) {}
  double north;
  double east;
  double square;
};

// The part of a step inside a disc. `north` and `east` lead from the middle of the disc to the start of the step.
[[nodiscard]] bool InDisc(const Step& step, double north, double east, double radius_square, SegmentPart& part) {
  const double along = north * step.north + east * step.east;
  const double outside = north * north + east * east - radius_square;
  if (step.square < kEpsilon) {
    part = {0.0, 1.0};
    return outside <= kEpsilon;
  }
  const double discriminant = along * along - step.square * outside;
  if (discriminant < -kEpsilon) return false;
  const double root = std::sqrt(discriminant > 0.0 ? discriminant : 0.0);
  part = {(-along - root) / step.square, (-along + root) / step.square};
  if (part.low < 0.0) part.low = 0.0;
  if (part.high > 1.0) part.high = 1.0;
  return part.low <= part.high + kEpsilon;
}

// The part of a step on which a value that begins at `value` and grows by `slope` lies between two limits.
[[nodiscard]] bool InBand(double value, double slope, double low, double high, SegmentPart& part) {
  if (-kEpsilon < slope && slope < kEpsilon) {
    part = {0.0, 1.0};
    return low - kEpsilon <= value && value <= high + kEpsilon;
  }
  part = {(low - value) / slope, (high - value) / slope};
  if (part.low > part.high) std::swap(part.low, part.high);
  if (part.low < 0.0) part.low = 0.0;
  if (part.high > 1.0) part.high = 1.0;
  return part.low <= part.high + kEpsilon;
}

// How far a disc reaches, for the points that need no arithmetic (see kRim).
struct Rim {
  Rim(double radius_m, bool known) : known(known), inside_m(radius_m * (1.0 - kRim)), outside_m(radius_m * (1.0 + kRim)) {}
  bool known;
  double inside_m;
  double outside_m;
};

// The disc around something that stands still.
class SpotDisc {
 public:
  SpotDisc(const GroundPoint& spot, double radius_m, bool regular)
      : rim(radius_m, regular), spot_(spot), margin_m_(std::abs(radius_m) + 1.0), radius_square_(radius_m * radius_m) {}

  // Broad and quick. The metre more keeps the tolerance of a touch entirely in the exact test.
  [[nodiscard]] bool Rejects(const GroundBounds& bounds) const {
    return spot_.north_m < bounds.min_north_m - margin_m_ || spot_.north_m > bounds.max_north_m + margin_m_ ||
           spot_.east_m < bounds.min_east_m - margin_m_ || spot_.east_m > bounds.max_east_m + margin_m_;
  }
  [[nodiscard]] double SquaredDistance(const GroundPoint& point) const {
    const double north = point.north_m - spot_.north_m;
    const double east = point.east_m - spot_.east_m;
    return north * north + east * east;
  }
  [[nodiscard]] bool Meets(const GroundPoint& a, const GroundPoint& b, SegmentPart& part) const {
    return InDisc(Step(a, b), a.north_m - spot_.north_m, a.east_m - spot_.east_m, radius_square_, part);
  }

  Rim rim;

 private:
  GroundPoint spot_;
  double margin_m_;
  double radius_square_;
};

// The disc swept along a line from c to d: a disc at each end and a band between them.
class SweptDisc {
 public:
  // `rejecting` are the bounds the quick test goes by: those of the complete segment, also where only a part is swept.
  SweptDisc(const GroundPoint& c, const GroundPoint& d, const GroundAxis& axis, const GroundBounds& rejecting, double radius_m,
            bool regular)
      : rim(radius_m, regular && axis.length_m <= kLongestStep * radius_m),
        c_(c),
        d_(d),
        axis_(axis),
        rejecting_(rejecting),
        radius_m_(radius_m) {}

  // Not only quick: a segment whose bounds are apart by a hair more than the radius is out, also where the
  // tolerance of the exact test would still take it.
  [[nodiscard]] bool Rejects(const GroundBounds& bounds) const { return Apart(bounds, rejecting_, radius_m_); }
  [[nodiscard]] double SquaredDistance(const GroundPoint& point) const {
    const double north = point.north_m - c_.north_m;
    const double east = point.east_m - c_.east_m;
    const double along = north * axis_.unit_north + east * axis_.unit_east;
    if (along <= 0.0) return north * north + east * east;
    if (along >= axis_.length_m) {
      const double end_north = point.north_m - d_.north_m;
      const double end_east = point.east_m - d_.east_m;
      return end_north * end_north + end_east * end_east;
    }
    const double across = east * axis_.unit_north - north * axis_.unit_east;
    return across * across;
  }
  [[nodiscard]] bool Meets(const GroundPoint& a, const GroundPoint& b, SegmentPart& part) const {
    const Step step(a, b);
    const double north = a.north_m - c_.north_m;
    const double east = a.east_m - c_.east_m;
    const double radius_square = radius_m_ * radius_m_;
    bool met = InDisc(step, north, east, radius_square, part);
    if (axis_.length_m < kEpsilon || (met && part.low <= 0.0 && part.high >= 1.0)) return met;
    // The swept disc is convex, so the parts in its three pieces make one.
    const auto join = [&](const SegmentPart& piece) {
      part = met ? SegmentPart{MinOf(part.low, piece.low), MaxOf(part.high, piece.high)} : piece;
      met = true;
    };
    SegmentPart piece;
    if (InDisc(step, a.north_m - d_.north_m, a.east_m - d_.east_m, radius_square, piece)) join(piece);
    SegmentPart across;
    const double normal_north = -axis_.unit_east;
    const double normal_east = axis_.unit_north;
    if (InBand(north * axis_.unit_north + east * axis_.unit_east, step.north * axis_.unit_north + step.east * axis_.unit_east,
               0.0, axis_.length_m, piece) &&
        InBand(north * normal_north + east * normal_east, step.north * normal_north + step.east * normal_east, -radius_m_,
               radius_m_, across)) {
      piece = {MaxOf(piece.low, across.low), MinOf(piece.high, across.high)};
      if (piece.low <= piece.high + kEpsilon) join(piece);
    }
    return met;
  }

  Rim rim;

 private:
  GroundPoint c_;
  GroundPoint d_;
  GroundAxis axis_;
  GroundBounds rejecting_;
  double radius_m_;
};

[[nodiscard]] GroundBounds Around(const GroundPoint& a, const GroundPoint& b) {
  return {MinOf(a.north_m, b.north_m), MinOf(a.east_m, b.east_m), MaxOf(a.north_m, b.north_m), MaxOf(a.east_m, b.east_m)};
}

[[nodiscard]] GroundBounds Around(const GroundBounds& a, const GroundBounds& b) {
  return {MinOf(a.min_north_m, b.min_north_m), MinOf(a.min_east_m, b.min_east_m), MaxOf(a.max_north_m, b.max_north_m),
          MaxOf(a.max_east_m, b.max_east_m)};
}

class ValueHash {
 public:
  void Add(double value) {
    // 0 and -0 are the same value.
    state_ = (state_ ^ std::bit_cast<std::uint64_t>(value + 0.0)) * 0x9E3779B97F4A7C15ull;
    state_ ^= state_ >> 32;
  }
  void Add(const void* place) {
    state_ = (state_ ^ reinterpret_cast<std::uintptr_t>(place)) * 0x9E3779B97F4A7C15ull;
    state_ ^= state_ >> 32;
  }
  [[nodiscard]] std::size_t Value() const { return static_cast<std::size_t>(state_); }

 private:
  std::uint64_t state_{0x51ED270B7F4A7C15ull};
};

// Drops the half of a table that was asked for longest ago. The table is not empty.
template <typename Table>
void ForgetOldest(Table& table) {
  std::vector<std::uint64_t> asked;
  asked.reserve(table.size());
  for (const auto& [question, entry] : table) asked.push_back(entry.asked);
  const auto middle = asked.begin() + static_cast<std::ptrdiff_t>((asked.size() - 1) / 2);
  std::nth_element(asked.begin(), middle, asked.end());
  std::erase_if(table, [limit = *middle](const auto& item) { return item.second.asked <= limit; });
}

}  // namespace

RouteGeometry::RouteGeometry(std::span<const GroundPoint> path) {
  if (path.empty()) throw std::out_of_range("a route needs at least one point");
  points_.reserve(std::max<std::size_t>(path.size(), 2));
  distances_m_.reserve(std::max<std::size_t>(path.size(), 2));
  points_.push_back(path.front());
  distances_m_.push_back(0.0);
  bounds_ = Around(path.front(), path.front());
  for (const GroundPoint& point : path.subspan(1)) {
    const double length = Hypot(points_.back().north_m - point.north_m, points_.back().east_m - point.east_m);
    if (!(length > kEpsilon)) continue;
    points_.push_back(point);
    distances_m_.push_back(distances_m_.back() + length);
    bounds_ = Around(bounds_, Around(point, point));
  }
  Prepare();
}

RouteGeometry::RouteGeometry(std::vector<GroundPoint> points, std::vector<double> distances_m, const GroundBounds& bounds)
    : points_(std::move(points)), distances_m_(std::move(distances_m)), bounds_(bounds) {
  if (points_.empty() || points_.size() != distances_m_.size()) {
    throw std::invalid_argument("a route needs an arc length for every point");
  }
  Prepare();
}

void RouteGeometry::Prepare() {
  count_ = points_.size();
  ValueHash hash;
  for (std::size_t i = 0; i < count_; ++i) {
    hash.Add(points_[i].north_m);
    hash.Add(points_[i].east_m);
    hash.Add(distances_m_[i]);
  }
  hash_ = hash.Value();
  if (count_ == 1) {
    points_.push_back(points_.front());
    distances_m_.push_back(distances_m_.front());
  }
  joined_ = true;
  least_square_m2_ = kInfinity;
  axes_.reserve(SegmentCount());
  for (std::size_t i = 0; i < SegmentCount(); ++i) {
    axes_.push_back(AxisOf(points_[i], points_[i + 1]));
    longest_step_m_ = MaxOf(longest_step_m_, axes_[i].length_m);
    const Step step(points_[i], points_[i + 1]);
    if (!(step.square < kEpsilon)) least_square_m2_ = MinOf(least_square_m2_, step.square);
    joined_ = joined_ && axes_[i].length_m <= kLongestM && std::abs(points_[i].north_m) <= kLongestM &&
              std::abs(points_[i].east_m) <= kLongestM && distances_m_[i] <= SegmentEnd(i) &&
              (i == 0 || (distances_m_[i - 1] <= distances_m_[i] && distances_m_[i] <= SegmentEnd(i - 1) + kEpsilon &&
                          SegmentEnd(i - 1) <= SegmentEnd(i)));
  }
  nodes_.reserve(4 * SegmentCount() / kLeafSegments + 1);
  AddNode(0, SegmentCount());
}

void RouteGeometry::AddNode(std::size_t first, std::size_t last) {
  const std::size_t index = nodes_.size();
  nodes_.emplace_back();
  Node node;
  if (last - first <= kLeafSegments) {
    node.low_m = distances_m_[first];
    node.high_m = SegmentEnd(first);
    node.bounds = SegmentBounds(first);
    for (std::size_t i = first + 1; i < last; ++i) {
      node.low_m = MinOf(node.low_m, distances_m_[i]);
      node.high_m = MaxOf(node.high_m, SegmentEnd(i));
      node.bounds = Around(node.bounds, SegmentBounds(i));
    }
  } else {
    const std::size_t middle = (first + last) / 2;
    const std::size_t left = nodes_.size();
    AddNode(first, middle);
    const std::size_t right = nodes_.size();
    AddNode(middle, last);
    node.low_m = MinOf(nodes_[left].low_m, nodes_[right].low_m);
    node.high_m = MaxOf(nodes_[left].high_m, nodes_[right].high_m);
    node.bounds = Around(nodes_[left].bounds, nodes_[right].bounds);
  }
  node.first = static_cast<std::uint32_t>(first);
  node.last = static_cast<std::uint32_t>(last);
  node.next = static_cast<std::uint32_t>(nodes_.size());
  const double corner =
      Hypot(node.bounds.max_north_m - node.bounds.min_north_m, node.bounds.max_east_m - node.bounds.min_east_m) / 2.0;
  constexpr float kUnknown = std::numeric_limits<float>::infinity();
  node.reach_m = corner <= 2.0 * kLongestM ? std::nextafter(static_cast<float>(corner), kUnknown) : kUnknown;
  nodes_[index] = node;
}

// The arc length at which a segment ends. Not always the one at which the next begins: the last bit may differ.
double RouteGeometry::SegmentEnd(std::size_t segment) const {
  return distances_m_[segment] + (distances_m_[segment + 1] - distances_m_[segment]);
}

GroundBounds RouteGeometry::SegmentBounds(std::size_t segment) const { return Around(points_[segment], points_[segment + 1]); }

ArcInterval RouteGeometry::Stretch(std::size_t segment, const SegmentPart& part) const {
  const double origin = distances_m_[segment];
  const double span = distances_m_[segment + 1] - origin;
  return {origin + span * part.low, origin + span * part.high};
}

bool RouteGeometry::Regular(double radius_m) const {
  return joined_ && radius_m >= kShortestRadiusM && radius_m <= kLongestM && longest_step_m_ <= kLongestStep * radius_m &&
         least_square_m2_ * (radius_m * radius_m) >= kLeastStepSquared;
}

GroundPoint RouteGeometry::PointAt(double distance_m) const {
  if (IsSpot()) return points_.front();
  const double distance = MaxOf(0.0, MinOf(LengthM(), distance_m));
  const std::size_t index = std::min(SegmentCount() - 1, SegmentAt(Distances(), distance));
  const double span = distances_m_[index + 1] - distances_m_[index];
  return Between(points_[index], points_[index + 1], (distance - distances_m_[index]) / span);
}

// Goes along the route and hands over what the disc may touch, in the order of the arc length: `on_run` gets the arc
// lengths of a run of segments that lie inside, `on_segment` a segment that must be worked out. Segments that end
// before `within` or begin behind it are left out.
template <typename Disc, typename OnRun, typename OnSegment>
void RouteGeometry::Visit(const Disc& disc, const ArcInterval& within, const OnRun& on_run, const OnSegment& on_segment) const {
  const double from = within.low_m - kEpsilon;
  const double to = within.high_m + kEpsilon;
  for (std::size_t index = 0; index < nodes_.size();) {
    const Node& node = nodes_[index];
    if (node.high_m < from || node.low_m > to) {
      index = node.next;
      continue;
    }
    if (disc.rim.known) {
      const double square = disc.SquaredDistance(
          {(node.bounds.min_north_m + node.bounds.max_north_m) * 0.5, (node.bounds.min_east_m + node.bounds.max_east_m) * 0.5});
      const double outside = disc.rim.outside_m + node.reach_m;
      if (square >= outside * outside) {
        index = node.next;
        continue;
      }
      const double inside = disc.rim.inside_m - node.reach_m;
      if (inside > 0.0 && square <= inside * inside && node.low_m >= within.low_m && node.high_m <= within.high_m) {
        on_run({node.low_m, node.high_m});
        index = node.next;
        continue;
      }
    } else if (disc.Rejects(node.bounds)) {
      index = node.next;
      continue;
    }
    if (node.last - node.first > kLeafSegments) {
      ++index;
      continue;
    }
    const double inside_square = disc.rim.inside_m * disc.rim.inside_m;
    double start_square = disc.rim.known ? disc.SquaredDistance(points_[node.first]) : 0.0;
    for (std::size_t i = node.first; i < node.last; ++i) {
      if (disc.rim.known) {
        const double square = std::exchange(start_square, disc.SquaredDistance(points_[i + 1]));
        const double outside = disc.rim.outside_m + axes_[i].length_m;
        if (square >= outside * outside || start_square >= outside * outside) continue;
        if (square <= inside_square && start_square <= inside_square) {
          if (!(SegmentEnd(i) < from || distances_m_[i] > to)) on_run({distances_m_[i], SegmentEnd(i)});
          continue;
        }
      }
      if (SegmentEnd(i) < from || distances_m_[i] > to || disc.Rejects(SegmentBounds(i))) continue;
      on_segment(i);
    }
    index = node.next;
  }
}

std::vector<ArcInterval> RouteGeometry::OccupiedIntervals(const GroundPoint& spot, double radius_m,
                                                          const ArcInterval& within) const {
  if (within.low_m > within.high_m) return {};
  const SpotDisc disc(spot, radius_m, Regular(radius_m));
  if (disc.Rejects(bounds_)) return {};
  ArcUnion touched;
  const auto add = [&](const ArcInterval& stretch) {
    const ArcInterval cut{MaxOf(within.low_m, stretch.low_m), MinOf(within.high_m, stretch.high_m)};
    if (cut.low_m <= cut.high_m + kEpsilon) touched.Add(cut);
  };
  Visit(disc, within, add, [&](std::size_t i) {
    SegmentPart part;
    if (disc.Meets(points_[i], points_[i + 1], part)) add(Stretch(i, part));
  });
  return touched.Take();
}

bool operator==(const RouteGeometry& first, const RouteGeometry& second) {
  if (&first == &second) return true;
  return first.hash_ == second.hash_ && first.bounds_ == second.bounds_ &&
         std::ranges::equal(first.Points(), second.Points()) && std::ranges::equal(first.Distances(), second.Distances());
}

RouteGeometryPtr MakeRoute(std::span<const GroundPoint> path) { return std::make_shared<const RouteGeometry>(path); }

double RouteClearance(double radius_m) {
  if (!std::isfinite(radius_m) || radius_m < 0.0) throw std::invalid_argument("route clearance must be finite and nonnegative");
  // Half a step more keeps the sizes of real aircraft away from the edge between two steps. A radius so large that a
  // step is below its last digit stays as it is.
  const double steps = radius_m / kClearanceStepM;
  if (!std::isfinite(steps)) return radius_m;
  const double upper = std::ceil(steps + 0.5) * kClearanceStepM;
  return std::isfinite(upper) ? MaxOf(radius_m, upper) : radius_m;
}

bool SameCentreline(const RouteGeometry& route, const RouteGeometry& other) {
  const auto points = route.Points();
  const auto others = other.Points();
  if (std::equal(points.begin(), points.end(), others.begin(), others.end()) ||
      std::equal(points.begin(), points.end(), others.rbegin(), others.rend())) {
    return true;
  }
  const auto together = [](const GroundPoint& a, const GroundPoint& b) {
    return Hypot(a.north_m - b.north_m, a.east_m - b.east_m) <= kSameCentrelineM;
  };
  const bool forward = together(points.front(), others.front()) && together(points.back(), others.back());
  if (!forward && !(together(points.front(), others.back()) && together(points.back(), others.front()))) return false;
  if (std::abs(route.LengthM() - other.LengthM()) > kSameCentrelineM) return false;
  for (const auto& [a, b] : {std::pair(&route, &other), std::pair(&other, &route)}) {
    // Whether it is the same line, not whether two aircraft fit: the tolerance is not widened to a clearance.
    const auto covered = RouteOverlap::Whole(*a, *b, kSameCentrelineM);
    if (covered.size() != 1 || covered.front().low_m > kEpsilon || covered.back().high_m < a->LengthM() - kEpsilon)
      return false;
  }
  return true;
}

// Adds the stretches of the route on which the disc touches one segment of the other path.
template <typename Stretches>
void RouteOverlap::Touch(const RouteGeometry& route, const RouteGeometry& other, std::size_t segment, double clearance_m,
                         bool regular, Stretches& touched) {
  const SweptDisc disc(other.points_[segment], other.points_[segment + 1], other.axes_[segment], other.SegmentBounds(segment),
                       clearance_m, regular);
  const auto add = [&](const ArcInterval& stretch) { touched.Add(stretch); };
  route.Visit(disc, {-kInfinity, kInfinity}, add, [&](std::size_t i) {
    SegmentPart part;
    if (disc.Meets(route.points_[i], route.points_[i + 1], part)) add(route.Stretch(i, part));
  });
}

RouteOverlap::RouteOverlap(RouteGeometryPtr route, RouteGeometryPtr other, double clearance_m)
    : route_(std::move(route)), other_(std::move(other)), clearance_m_(clearance_m) {
  if (Apart(route_->Bounds(), other_->Bounds(), clearance_m_)) return;
  const std::size_t count = other_->SegmentCount();
  const bool regular = route_->Regular(clearance_m_);
  ArcUnion touched;
  starts_.reserve(2 * count);
  starts_.push_back(0);
  const auto keep = [&] {
    stretches_.insert(stretches_.end(), touched.Parts().begin(), touched.Parts().end());
    starts_.push_back(static_cast<std::uint32_t>(stretches_.size()));
    touched.Clear();
  };
  for (std::size_t segment = 0; segment < count; ++segment) {
    Touch(*route_, *other_, segment, clearance_m_, regular, touched);
    keep();
  }
  if (stretches_.empty()) {
    starts_.clear();
    starts_.shrink_to_fit();
    return;
  }
  for (std::size_t node = count - 1; node > 0; --node) {
    touched.Add(Union(2 * node));
    touched.Add(Union(2 * node + 1));
    keep();
  }
  stretches_.shrink_to_fit();
}

std::size_t RouteOverlap::Bytes() const {
  return sizeof(RouteOverlap) + stretches_.capacity() * sizeof(ArcInterval) + starts_.capacity() * sizeof(std::uint32_t);
}

// The nodes of a binary tree over the segments of the other path: segment i is node count + i, and node n stands for
// 2n and 2n + 1 together. Node 1 is the whole path.
std::span<const ArcInterval> RouteOverlap::Union(std::size_t node) const {
  if (stretches_.empty()) return {};
  const std::size_t count = other_->SegmentCount();
  const std::size_t place = node >= count ? node - count : 2 * count - 1 - node;
  return std::span(stretches_).subspan(starts_[place], starts_[place + 1] - starts_[place]);
}

std::span<const ArcInterval> RouteOverlap::Whole() const { return Union(1); }

std::vector<ArcInterval> RouteOverlap::Whole(const RouteGeometry& route, const RouteGeometry& other, double clearance_m) {
  if (Apart(route.Bounds(), other.Bounds(), clearance_m)) return {};
  const bool regular = route.Regular(clearance_m);
  ArcUnion touched;
  for (std::size_t segment = 0; segment < other.SegmentCount(); ++segment) {
    Touch(route, other, segment, clearance_m, regular, touched);
  }
  return touched.Take();
}

std::vector<ArcInterval> RouteOverlap::OccupiedIntervals(const ArcInterval& within, const ArcInterval& other_within) const {
  if (within.low_m > within.high_m || other_within.low_m > other_within.high_m || stretches_.empty()) return {};
  if (other_within.low_m <= 0.0 && other_within.high_m >= other_->LengthM()) {
    const auto whole = Whole();
    return CutTo(std::vector<ArcInterval>(whole.begin(), whole.end()), within);
  }
  const std::size_t count = other_->SegmentCount();
  const std::size_t first = std::min(count - 1, SegmentAt(other_->Distances(), other_within.low_m));
  const std::size_t last = std::min(count - 1, std::max(first, SegmentAt(other_->Distances(), other_within.high_m)));
  ArcUnion touched;
  // The complete segments between the two ends.
  for (std::size_t begin = count + first + 1, end = count + last; begin < end; begin /= 2, end /= 2) {
    if (begin % 2 == 1) touched.Add(Union(begin++));
    if (end % 2 == 1) touched.Add(Union(--end));
  }
  // Only the two segments that are cut need fresh arithmetic, and only against what the complete segment touches.
  const bool regular = route_->Regular(clearance_m_);
  const auto add = [&](const ArcInterval& stretch) { touched.Add(stretch); };
  for (std::size_t segment = first;; segment = last) {
    const double origin = other_->distances_m_[segment];
    const double span = other_->distances_m_[segment + 1] - origin;
    const double begins = MaxOf(0.0, (other_within.low_m - origin) / span);
    const double ends = MinOf(1.0, (other_within.high_m - origin) / span);
    const GroundPoint& c = other_->points_[segment];
    const GroundPoint& d = other_->points_[segment + 1];
    const GroundPoint cut_c = Between(c, d, begins);
    const GroundPoint cut_d = Between(c, d, ends);
    const GroundBounds bounds = other_->SegmentBounds(segment);
    const SweptDisc complete(c, d, other_->axes_[segment], bounds, clearance_m_, regular);
    // Beyond the ends of the other path a cut segment is no part of the complete one, so every answer is worked out.
    const SweptDisc cut(cut_c, cut_d, AxisOf(cut_c, cut_d), bounds, clearance_m_, regular && begins <= 1.0 && ends >= 0.0);
    route_->Visit(cut, within, add, [&](std::size_t i) {
      const GroundPoint& a = route_->points_[i];
      const GroundPoint& b = route_->points_[i + 1];
      SegmentPart part;
      SegmentPart complete_part;
      if (!cut.Meets(a, b, part) || !complete.Meets(a, b, complete_part)) return;
      const ArcInterval stretch = route_->Stretch(i, complete_part);
      if (stretch.high_m < within.low_m - kEpsilon || stretch.low_m > within.high_m + kEpsilon) return;
      add(route_->Stretch(i, part));
    });
    if (segment == last) break;
  }
  return CutTo(touched.Take(), within);
}

RouteOverlapTable::RouteOverlapTable(std::size_t capacity_bytes) : capacity_bytes_(capacity_bytes) {}

std::size_t RouteOverlapTable::QuestionHash::operator()(const Question& question) const {
  ValueHash hash;
  hash.Add(question.route);
  hash.Add(question.other);
  hash.Add(question.clearance_m);
  return hash.Value();
}

std::vector<ArcInterval> RouteOverlapTable::OccupiedIntervals(const RouteGeometryPtr& route, const RouteGeometryPtr& other,
                                                              double radius_m, const ArcInterval& within,
                                                              const ArcInterval& other_within) {
  if (within.low_m > within.high_m || other_within.low_m > other_within.high_m) return {};
  if (other->IsSpot()) return route->OccupiedIntervals(other->Points().front(), radius_m, within);
  const double clearance_m = RouteClearance(radius_m);
  if (Apart(route->Bounds(), other->Bounds(), clearance_m)) return {};
  const Question question{route.get(), other.get(), clearance_m};
  auto found = pairs_.find(question);
  if (found == pairs_.end()) {
    auto overlap = std::make_unique<const RouteOverlap>(route, other, clearance_m);
    while (held_bytes_ + overlap->Bytes() > capacity_bytes_ && !pairs_.empty()) {
      ForgetOldest(pairs_);
      held_bytes_ = 0;
      for (const auto& [kept, pair] : pairs_) held_bytes_ += pair.overlap->Bytes();
    }
    held_bytes_ += overlap->Bytes();
    found = pairs_.emplace(question, Pair{std::move(overlap), 0}).first;
  }
  found->second.asked = ++questions_;
  return found->second.overlap->OccupiedIntervals(within, other_within);
}

std::vector<ArcInterval> RouteOverlapTable::EgressIntervals(const RouteGeometryPtr& route, const RegisteredRoutes& registered,
                                                            double radius_m, double start_m) {
  if (start_m > route->LengthM()) return {};
  const Question question{route.get(), registered.get(), RouteClearance(radius_m)};
  auto found = egress_.find(question);
  if (found == egress_.end()) {
    if (egress_.size() >= kRegisteredKept) ForgetOldest(egress_);
    Egress egress{route, registered, {}, 0};
    for (const RouteGeometryPtr& other : *registered) {
      if (SameCentreline(*route, *other)) continue;
      if (other->IsSpot()) {
        egress.zones.push_back({{}, other->Points().front()});
        continue;
      }
      for (const ArcInterval& stretch : RouteOverlap::Whole(*route, *other, question.clearance_m)) {
        if (stretch.low_m <= route->LengthM() + kEpsilon) {
          egress.zones.push_back({{stretch.low_m, MinOf(route->LengthM(), stretch.high_m)}, std::nullopt});
        }
      }
    }
    found = egress_.emplace(question, std::move(egress)).first;
  }
  found->second.asked = ++questions_;
  std::vector<ArcInterval> zones;
  for (const EgressZone& zone : found->second.zones) {
    if (zone.spot) {
      const auto stretches = route->OccupiedIntervals(*zone.spot, radius_m, {start_m, route->LengthM()});
      zones.insert(zones.end(), stretches.begin(), stretches.end());
    } else if (zone.stretch.high_m >= start_m - kEpsilon) {
      zones.push_back({MaxOf(start_m, zone.stretch.low_m), zone.stretch.high_m});
    }
  }
  return zones;
}

void RouteOverlapTable::Clear() {
  pairs_.clear();
  egress_.clear();
  held_bytes_ = 0;
}

std::optional<SegmentPart> DiscPart(const GroundPoint& a, const GroundPoint& b, const GroundPoint& centre, double radius_m) {
  SegmentPart part;
  if (!SpotDisc(centre, radius_m, false).Meets(a, b, part)) return std::nullopt;
  return part;
}

std::optional<SegmentPart> CapsulePart(const GroundPoint& a, const GroundPoint& b, const GroundPoint& c, const GroundPoint& d,
                                       double radius_m) {
  SegmentPart part;
  if (!SweptDisc(c, d, AxisOf(c, d), {}, radius_m, false).Meets(a, b, part)) return std::nullopt;
  return part;
}

std::vector<ArcInterval> UnionOf(std::span<const ArcInterval> stretches) {
  ArcUnion touched;
  touched.Add(stretches);
  return touched.Take();
}

}  // namespace aerodt::models
