#pragma once

// Taxi routes of a vertiport, and the stretches on which an aircraft on one of them comes too close to another
// route or to something standing on the deck.
//
// Points are north and east in metres in the port's own frame. An aircraft is a disc around the point that follows
// its route, and every answer is a stretch of that route's arc length: from here to there the disc touches the
// other one. The disc is swept along the whole line, not only set down at the points of the route.
//
// A route never changes once it is made, and neither does what is worked out for a pair of routes. Both are shared
// as they are, by any number of owners and threads. Nothing here knows an aircraft, a claim or the time.

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <unordered_map>
#include <vector>

#include "aerodt/foundation/geodesy/ground_point.hpp"

namespace aerodt::models {

using foundation::geodesy::GroundPoint;

struct GroundBounds {
  double min_north_m{};
  double min_east_m{};
  double max_north_m{};
  double max_east_m{};

  friend bool operator==(const GroundBounds&, const GroundBounds&) = default;
};

// A stretch of a route between two arc lengths.
struct ArcInterval {
  double low_m{};
  double high_m{};

  friend bool operator==(const ArcInterval&, const ArcInterval&) = default;
};

// A part of a segment from a to b: 0 at a, 1 at b.
struct SegmentPart {
  double low{};
  double high{};
};

// The line from one point to another, as the axis of a disc that is swept along it. Without a direction where the two
// are one point.
struct GroundAxis {
  double unit_north{};
  double unit_east{};
  double length_m{};
};

class RouteGeometry;
using RouteGeometryPtr = std::shared_ptr<const RouteGeometry>;

// A route as a line through points. One point alone is something that stands still.
class RouteGeometry {
 public:
  // A point no further than 1e-10 m from the last one kept is left out.
  explicit RouteGeometry(std::span<const GroundPoint> path);
  // A route whose arc lengths and bounds are known already.
  RouteGeometry(std::vector<GroundPoint> points, std::vector<double> distances_m, const GroundBounds& bounds);

  [[nodiscard]] std::span<const GroundPoint> Points() const { return {points_.data(), count_}; }
  // The arc length at each point.
  [[nodiscard]] std::span<const double> Distances() const { return {distances_m_.data(), count_}; }
  [[nodiscard]] const GroundBounds& Bounds() const { return bounds_; }
  [[nodiscard]] double LengthM() const { return distances_m_[count_ - 1]; }
  [[nodiscard]] ArcInterval Whole() const { return {0.0, LengthM()}; }
  [[nodiscard]] bool IsSpot() const { return count_ == 1; }
  [[nodiscard]] GroundPoint PointAt(double distance_m) const;

  // Where within the stretch `within` a disc of `radius_m` around the own position reaches the spot. The stretches are
  // sorted, apart from each other and cut to `within`. The radius is taken as it is, down to the last bit.
  [[nodiscard]] std::vector<ArcInterval> OccupiedIntervals(const GroundPoint& spot, double radius_m,
                                                           const ArcInterval& within) const;

  [[nodiscard]] std::size_t Hash() const { return hash_; }
  // Equal values, wherever they were made.
  friend bool operator==(const RouteGeometry& first, const RouteGeometry& second);

 private:
  friend class RouteOverlap;

  // A run of segments. The nodes lie in the order of the route, each before the two halves it was cut into, so a walk
  // through the vector meets the segments in the order of their arc length and `next` steps over a whole run.
  struct Node {
    double low_m{};
    double high_m{};
    GroundBounds bounds;
    std::uint32_t first{};
    std::uint32_t last{};
    std::uint32_t next{};
    float reach_m{};  // from the middle of the bounds to a corner, rounded up
  };

  void Prepare();
  void AddNode(std::size_t first, std::size_t last);
  [[nodiscard]] std::size_t SegmentCount() const { return points_.size() - 1; }
  [[nodiscard]] double SegmentEnd(std::size_t segment) const;
  [[nodiscard]] GroundBounds SegmentBounds(std::size_t segment) const;
  [[nodiscard]] ArcInterval Stretch(std::size_t segment, const SegmentPart& part) const;
  // Whether distances alone may tell which segments a disc of this radius covers or misses.
  [[nodiscard]] bool Regular(double radius_m) const;
  template <typename Disc, typename OnRun, typename OnSegment>
  void Visit(const Disc& disc, const ArcInterval& within, const OnRun& on_run, const OnSegment& on_segment) const;

  std::size_t count_{};
  std::vector<GroundPoint> points_;  // a spot is kept twice, as a segment of no length
  std::vector<double> distances_m_;
  GroundBounds bounds_;
  std::vector<GroundAxis> axes_;
  std::vector<Node> nodes_;
  bool joined_{};  // the arc lengths leave no gap between two segments
  double longest_step_m_{};
  double least_square_m2_{};  // of the steps that count as having a length
  std::size_t hash_{};
};

[[nodiscard]] RouteGeometryPtr MakeRoute(std::span<const GroundPoint> path);

// The clearance that stands for `radius_m` between two routes: the next millimetre, never less than asked for. The
// distance an aircraft keeps differs in the last digits from tick to tick; with this the pair it asks about does not.
// Throws std::invalid_argument for a radius that is negative or not finite.
[[nodiscard]] double RouteClearance(double radius_m);

// The same centreline, also when it is driven the other way or has other points on it.
[[nodiscard]] bool SameCentreline(const RouteGeometry& route, const RouteGeometry& other);

// Where a disc that follows `route` touches the other path. It is worked out once for the complete pair, so that every
// part of the pair can be answered from it while both aircraft roll.
class RouteOverlap {
 public:
  RouteOverlap(RouteGeometryPtr route, RouteGeometryPtr other, double clearance_m);

  // The stretches of the route within `within` that touch the other path between the arc lengths `other_within`.
  [[nodiscard]] std::vector<ArcInterval> OccupiedIntervals(const ArcInterval& within, const ArcInterval& other_within) const;
  // Against the whole other path and not cut.
  [[nodiscard]] std::span<const ArcInterval> Whole() const;
  // The same for a pair that is asked about only once.
  [[nodiscard]] static std::vector<ArcInterval> Whole(const RouteGeometry& route, const RouteGeometry& other,
                                                      double clearance_m);
  // What the answers take, without the two routes: 2 to 10 KB for most pairs, 50 KB where the other path has a turn on
  // the spot with its thousands of points.
  [[nodiscard]] std::size_t Bytes() const;

 private:
  template <typename Stretches>
  static void Touch(const RouteGeometry& route, const RouteGeometry& other, std::size_t segment, double clearance_m,
                    bool regular, Stretches& touched);
  [[nodiscard]] std::span<const ArcInterval> Union(std::size_t node) const;

  RouteGeometryPtr route_;
  RouteGeometryPtr other_;
  double clearance_m_{};
  // One union of stretches for every segment of the other path, then one for every pair of unions below it, up to the
  // whole path: a part of the path is the union of a few of them, however long it is.
  std::vector<ArcInterval> stretches_;
  std::vector<std::uint32_t> starts_;
};

// The routes registered for one port, in the port's order.
using RegisteredRoutes = std::shared_ptr<const std::vector<RouteGeometryPtr>>;

// The pairs an owner keeps asking about. The same few come back every tick with another progress, and an answer from
// here costs a hundredth of working out the pair. A pair is known by its two route objects, which it holds: make a
// route once and hand it on. When the pairs take more than `capacity_bytes` the half that was asked for longest ago
// goes. That must not be a pair in use, or it is worked out again on every tick. A day of 107 aircraft uses 40 pairs
// within a minute and 750 within an hour, 11 MB together. One owner, one thread.
class RouteOverlapTable {
 public:
  explicit RouteOverlapTable(std::size_t capacity_bytes = std::size_t{64} << 20);

  // Where within `within` a disc of `radius_m` that follows the route touches the other one between the arc lengths
  // `other_within`. Two routes are kept apart by RouteClearance(radius_m), a spot by exactly `radius_m`.
  [[nodiscard]] std::vector<ArcInterval> OccupiedIntervals(const RouteGeometryPtr& route, const RouteGeometryPtr& other,
                                                           double radius_m, const ArcInterval& within,
                                                           const ArcInterval& other_within);
  // Where the route, from `start_m` on, meets the registered routes other than itself: the stretches an aircraft must
  // not stop on. Route by route in the order they are registered, not one union.
  [[nodiscard]] std::vector<ArcInterval> EgressIntervals(const RouteGeometryPtr& route, const RegisteredRoutes& registered,
                                                         double radius_m, double start_m);
  void Clear();
  // How many pairs of two routes it holds, and what their answers take.
  [[nodiscard]] std::size_t PairCount() const { return pairs_.size(); }
  [[nodiscard]] std::size_t HeldBytes() const { return held_bytes_; }

 private:
  struct Question {
    const void* route{};
    const void* other{};  // the other route, or all that are registered
    double clearance_m{};

    friend bool operator==(const Question&, const Question&) = default;
  };
  struct QuestionHash {
    [[nodiscard]] std::size_t operator()(const Question& question) const;
  };
  struct Pair {
    std::unique_ptr<const RouteOverlap> overlap;
    std::uint64_t asked{};
  };
  struct EgressZone {
    ArcInterval stretch;
    std::optional<GroundPoint> spot;  // asked with the exact radius each time
  };
  struct Egress {
    RouteGeometryPtr route;
    RegisteredRoutes registered;
    std::vector<EgressZone> zones;
    std::uint64_t asked{};
  };

  std::size_t capacity_bytes_;
  std::size_t held_bytes_{};
  std::uint64_t questions_{};
  std::unordered_map<Question, Pair, QuestionHash> pairs_;
  std::unordered_map<Question, Egress, QuestionHash> egress_;
};

// The steps the answers are made of: the part of a to b within the radius of one point, and of the line from c to d.
[[nodiscard]] std::optional<SegmentPart> DiscPart(const GroundPoint& a, const GroundPoint& b, const GroundPoint& centre,
                                                  double radius_m);
[[nodiscard]] std::optional<SegmentPart> CapsulePart(const GroundPoint& a, const GroundPoint& b, const GroundPoint& c,
                                                     const GroundPoint& d, double radius_m);
// The union, sorted. Stretches no further than 1e-10 m apart are one.
[[nodiscard]] std::vector<ArcInterval> UnionOf(std::span<const ArcInterval> stretches);

}  // namespace aerodt::models
