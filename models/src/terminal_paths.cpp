#include "aerodt/models/terminal_paths.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

using foundation::geodesy::Geodetic;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::records::Json;

namespace {

double PointDistance(const PlanePoint& p, const PlanePoint& a, const PlanePoint& b) {
  const double dx = b[0] - a[0], dy = b[1] - a[1];
  const double length = dx * dx + dy * dy;
  const double t = length != 0 ? MaxOf(0.0, MinOf(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) : 0.0;
  return foundation::numeric::Hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

// Which side of the line p-q the point r is on.
double Cross(const PlanePoint& p, const PlanePoint& q, const PlanePoint& r) {
  return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
}

// The corners of what is left of the unit square. A cut by a line can add one corner for each side that crosses it.
class Polygon {
 public:
  void Add(double t, double u) { corners_[count_++] = {t, u}; }
  [[nodiscard]] std::span<const PlanePoint> Corners() const { return {corners_.data(), count_}; }

 private:
  std::array<PlanePoint, 16> corners_{};
  std::size_t count_{0};
};

// A place on the flat map around the first point of the first path.
class TerminalMap {
 public:
  explicit TerminalMap(const Geodetic& origin)
      : origin_(origin), metres_east_(kMetresPerDegree * std::cos(foundation::numeric::Radians(origin.latitude_deg))) {}

  [[nodiscard]] PlanePoint At(const Geodetic& place) const {
    return {(place.latitude_deg - origin_.latitude_deg) * kMetresPerDegree,
            (place.longitude_deg - origin_.longitude_deg) * metres_east_};
  }
  [[nodiscard]] SlopedSegment At(const TerminalSegment& segment) const {
    return {At(segment.from), At(segment.to), segment.from.altitude_m, segment.to.altitude_m};
  }

 private:
  Geodetic origin_;
  double metres_east_;
};

}  // namespace

TerminalOperation OperationOf(std::string_view name) {
  return name == "departure" ? TerminalOperation::kDeparture : TerminalOperation::kArrival;
}

bool IsTerminalStage(FlightStage stage, TerminalOperation operation) {
  if (operation == TerminalOperation::kDeparture) return stage == FlightStage::kTakeoff || stage == FlightStage::kClimb;
  return stage == FlightStage::kDescent || stage == FlightStage::kLanding;
}

void AddTerminalSegments(std::vector<TerminalSegment>& segments, FlightStage stage, std::span<const Geodetic> points,
                         TerminalOperation operation) {
  if (!IsTerminalStage(stage, operation)) return;
  for (std::size_t i = 1; i < points.size(); ++i) segments.push_back({points[i - 1], points[i], stage});
}

double SegmentDistance(const PlanePoint& a, const PlanePoint& b, const PlanePoint& c, const PlanePoint& d) {
  const auto overlap = [&](std::size_t i) {
    return MaxOf(MinOf(a[i], b[i]), MinOf(c[i], d[i])) <= MinOf(MaxOf(a[i], b[i]), MaxOf(c[i], d[i]));
  };
  if (overlap(0) && overlap(1) && Cross(a, b, c) * Cross(a, b, d) <= 0 && Cross(c, d, a) * Cross(c, d, b) <= 0) return 0.0;
  return MinOf(MinOf(MinOf(PointDistance(a, c, d), PointDistance(b, c, d)), PointDistance(c, a, b)), PointDistance(d, a, b));
}

// A point on each segment has parameters (t, u) in the unit square. The altitude constraint clips that square to a convex
// polygon; its affine image in horizontal-difference space contains every feasible separation.
std::optional<double> DistanceWithinHeight(const SlopedSegment& first, const SlopedSegment& second, double vertical_m) {
  Polygon polygon;
  polygon.Add(0.0, 0.0);
  polygon.Add(1.0, 0.0);
  polygon.Add(1.0, 1.0);
  polygon.Add(0.0, 1.0);
  const double altitude_offset = first.from_altitude_m - second.from_altitude_m;
  const double altitude_t = first.to_altitude_m - first.from_altitude_m;
  const double altitude_u = second.from_altitude_m - second.to_altitude_m;
  for (const double sign : {1.0, -1.0}) {
    const auto beyond = [&](const PlanePoint& corner) {
      return sign * (altitude_offset + altitude_t * corner[0] + altitude_u * corner[1]) - vertical_m;
    };
    Polygon clipped;
    PlanePoint previous = polygon.Corners().back();
    double previous_value = beyond(previous);
    for (const PlanePoint& current : polygon.Corners()) {
      const double current_value = beyond(current);
      if ((previous_value <= 0.0) != (current_value <= 0.0)) {
        const double fraction = previous_value / (previous_value - current_value);
        clipped.Add(previous[0] + fraction * (current[0] - previous[0]), previous[1] + fraction * (current[1] - previous[1]));
      }
      if (current_value <= 0.0) clipped.Add(current[0], current[1]);
      previous = current;
      previous_value = current_value;
    }
    polygon = clipped;
    if (polygon.Corners().empty()) return std::nullopt;
  }

  const PlanePoint &a = first.from, &b = first.to, &c = second.from, &d = second.to;
  std::array<PlanePoint, 16> differences{};
  const std::size_t count = polygon.Corners().size();
  std::transform(polygon.Corners().begin(), polygon.Corners().end(), differences.begin(), [&](const PlanePoint& corner) {
    const auto [t, u] = corner;
    return PlanePoint{a[0] - c[0] + t * (b[0] - a[0]) - u * (d[0] - c[0]), a[1] - c[1] + t * (b[1] - a[1]) - u * (d[1] - c[1])};
  });
  bool left = false, right = false, known = true;
  for (std::size_t i = 0; i < count; ++i) {
    const PlanePoint &p = differences[i], &q = differences[(i + 1) % count];
    const double side = p[0] * q[1] - p[1] * q[0];
    left = left || side > 0.0;
    right = right || side < 0.0;
    known = known && !std::isnan(side);
  }
  if (known && left != right) return 0.0;  // the origin is on the same side of every edge: some pair of points is at one place

  double closest_squared = std::numeric_limits<double>::infinity();
  for (std::size_t i = 0; i < count; ++i) {
    const PlanePoint &p = differences[i], &q = differences[(i + 1) % count];
    const double dx = q[0] - p[0], dy = q[1] - p[1];
    const double length_squared = dx * dx + dy * dy;
    const double fraction = length_squared != 0 ? MaxOf(0.0, MinOf(1.0, -(p[0] * dx + p[1] * dy) / length_squared)) : 0.0;
    const double x = p[0] + fraction * dx, y = p[1] + fraction * dy;
    closest_squared = MinOf(closest_squared, x * x + y * y);
  }
  return std::sqrt(closest_squared);
}

Json TerminalConflict::ToRecord() const {
  if (geometry_missing) return Json::Object({{"reason", "terminal_geometry_missing"}});
  return Json::Object({{"reason", "terminal_paths_overlap"},
                       {"horizontal_m", horizontal_m},
                       {"vertical_gap_m", vertical_gap_m},
                       {"stages", Json::Array({NameOf(first_stage), NameOf(second_stage)})}});
}

std::optional<TerminalConflict> FindTerminalConflict(std::span<const TerminalSegment> first,
                                                     std::span<const TerminalSegment> second, double horizontal_m,
                                                     double vertical_m) {
  if (first.empty() || second.empty()) return TerminalConflict{.geometry_missing = true};
  constexpr double kToleranceM = 1e-9;  // Include floating-point boundary cases rather than under-protecting.
  const TerminalMap map(first.front().from);
  std::vector<SlopedSegment> others;
  others.reserve(second.size());
  for (const TerminalSegment& segment : second) others.push_back(map.At(segment));
  for (const TerminalSegment& segment : first) {
    const SlopedSegment own = map.At(segment);
    const double low = MinOf(own.from_altitude_m, own.to_altitude_m), high = MaxOf(own.from_altitude_m, own.to_altitude_m);
    for (std::size_t i = 0; i < others.size(); ++i) {
      const SlopedSegment& other = others[i];
      const double vertical_gap = MaxOf(low, MinOf(other.from_altitude_m, other.to_altitude_m)) -
                                  MinOf(high, MaxOf(other.from_altitude_m, other.to_altitude_m));
      if (vertical_gap > vertical_m + kToleranceM) continue;
      if (SegmentDistance(own.from, own.to, other.from, other.to) > horizontal_m + kToleranceM) continue;
      const std::optional<double> distance = DistanceWithinHeight(own, other, vertical_m + kToleranceM);
      if (!distance || *distance > horizontal_m + kToleranceM) continue;
      return TerminalConflict{.horizontal_m = foundation::numeric::RoundToDigits(*distance, 1),
                              .vertical_gap_m = foundation::numeric::RoundToDigits(MaxOf(0.0, vertical_gap), 1),
                              .first_stage = segment.stage,
                              .second_stage = second[i].stage};
    }
  }
  return std::nullopt;
}

bool IsClearOf(std::span<const TerminalSegment> segments, const Geodetic& position, double horizontal_m, double vertical_m) {
  const TerminalMap map(position);
  return std::none_of(segments.begin(), segments.end(), [&](const TerminalSegment& segment) {
    const double from = segment.from.altitude_m, to = segment.to.altitude_m;
    return MinOf(from, to) - vertical_m <= position.altitude_m && position.altitude_m <= MaxOf(from, to) + vertical_m &&
           PointDistance({0., 0.}, map.At(segment.from), map.At(segment.to)) <= horizontal_m;
  });
}

}  // namespace aerodt::models
