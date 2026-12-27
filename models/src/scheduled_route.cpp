#include "aerodt/models/scheduled_route.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <optional>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::models {

using foundation::geodesy::Geodetic;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::CompensatedSum;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::Sum;
using foundation::text::Quoted;

namespace {

constexpr double kShortestLinkM = 0.1;
constexpr double kShortestStretchM = 0.01;

[[nodiscard]] AirWaypoint Midway(const std::string& name, const AirWaypoint& before, const AirWaypoint& after) {
  AirWaypoint place = before;
  place.id = "provisional:" + name + ":" + before.id + ":" + after.id;
  place.name = name + " (임시 연결)";
  place.latitude_deg = (before.latitude_deg + after.latitude_deg) / 2;
  place.longitude_deg = (before.longitude_deg + after.longitude_deg) / 2;
  place.altitude_m = (before.altitude_m + after.altitude_m) / 2;
  return place;
}

// The vertices of a cruise on the plane that touches the earth at its first one.
struct LocalPoint {
  double east_m;
  double north_m;
  double altitude_m;
};

struct Direction {
  double east;
  double north;
};

// To the right of the stretch from `a` to `b`, one long.
[[nodiscard]] Direction RightOf(const LocalPoint& a, const LocalPoint& b, double length_m) {
  return {(b.north_m - a.north_m) / length_m, -(b.east_m - a.east_m) / length_m};
}

}  // namespace

ResolvedAirPath ResolveRoute(const RouteNetwork& network, std::span<const std::string> names, std::string_view start,
                             std::string_view goal, std::span<const std::string> provisional_names) {
  const auto called = [&network](const std::string& name) {
    const AirWaypoint* place = network.Find(name);
    return place ? std::vector{place} : network.Named(name);
  };

  ResolvedAirPath path;
  path.waypoints.reserve(names.size());
  for (std::size_t i = 0; i < names.size(); ++i) {
    const std::string& name = names[i];
    const std::vector<const AirWaypoint*> places = called(name);
    if (places.empty() && 0 < i && i + 1 < names.size() &&
        std::find(provisional_names.begin(), provisional_names.end(), name) != provisional_names.end()) {
      const auto before = called(names[i - 1]);
      const auto after = called(names[i + 1]);
      if (before.size() == 1 && after.size() == 1 && before[0]->datum == after[0]->datum) {
        path.waypoints.push_back(Midway(name, *before[0], *after[0]));
        path.provisional_waypoints.push_back(name);
        continue;
      }
    }
    if (places.size() != 1) {
      throw std::invalid_argument("경유점 " + Quoted(name) + (places.empty() ? ": 지도에 없습니다" : ": 이름이 중복됩니다"));
    }
    path.waypoints.push_back(*places[0]);
  }

  const std::vector<AirWaypoint>& waypoints = path.waypoints;
  if (waypoints.size() < 2 || waypoints.front().id != start || waypoints.back().id != goal) {
    throw std::invalid_argument("route_path의 처음/끝 FATO가 출발/도착 FATO와 다릅니다");
  }
  if (std::any_of(waypoints.begin() + 1, waypoints.end() - 1,
                  [](const AirWaypoint& place) { return place.id.starts_with("fato:"); })) {
    throw std::invalid_argument("경로 중간에 다른 FATO가 있습니다");
  }

  CompensatedSum distance_m;
  path.links.reserve(waypoints.size() - 1);
  for (std::size_t i = 1; i < waypoints.size(); ++i) {
    const AirWaypoint& from = waypoints[i - 1];
    const AirWaypoint& to = waypoints[i];
    const auto forward = network.LinkBetween(from.id, to.id);
    const auto drawn = forward ? forward : network.LinkBetween(to.id, from.id);
    const double length_m = from.DistanceTo(to);
    if (from.id == to.id || length_m < kShortestLinkM) throw std::invalid_argument("인접 경유점이 중복됩니다");
    // The supplied route authorizes this traversal, including the opposite direction. Reuse the corridor's width, not the
    // climb or descent of a flight the other way.
    AirPathLink link;
    link.segment = i == 1 ? "C" : i + 1 == waypoints.size() ? "G" : "F";
    link.drawn = drawn;
    link.backwards = drawn && !forward;
    if (drawn) link.width_m = network.Links()[*drawn].width_m.value_or(kOrdinaryCorridorWidthM);
    path.links.push_back(std::move(link));
    distance_m.Add(length_m);
  }
  path.distance_m = distance_m.Value();
  return path;
}

std::vector<Geodetic> RightCruise(std::span<const Geodetic> points, double offset_m) {
  if (points.size() < 2 || offset_m <= 0) return {points.begin(), points.end()};
  const Geodetic& origin = points.front();
  const double cosine = std::cos(Radians(origin.latitude_deg));
  std::vector<LocalPoint> line;
  line.reserve(points.size());
  for (const Geodetic& point : points) {
    line.push_back({(point.longitude_deg - origin.longitude_deg) * kMetresPerDegree * cosine,
                    (point.latitude_deg - origin.latitude_deg) * kMetresPerDegree, point.altitude_m});
  }
  std::vector<double> lengths_m;
  lengths_m.reserve(line.size() - 1);
  for (std::size_t i = 1; i < line.size(); ++i) {
    lengths_m.push_back(Hypot(line[i].east_m - line[i - 1].east_m, line[i].north_m - line[i - 1].north_m));
  }
  if (!std::all_of(lengths_m.begin(), lengths_m.end(), [](double length_m) { return length_m > kShortestStretchM; })) {
    throw std::invalid_argument("순항 경로에 중복 좌표가 있습니다");
  }

  const double total_m = Sum(lengths_m);
  const double ramp_m = MinOf(kMergeLengthM, total_m / 3);
  std::vector<double> marks_m{0.0};
  marks_m.reserve(line.size());
  for (const double length_m : lengths_m) marks_m.push_back(marks_m.back() + length_m);
  // The ends of the two ramps are places of their own, even on a corridor of two points. Turns in between keep their
  // offset; they do not merge back to the centreline.
  std::vector<double> stops_m = marks_m;
  stops_m.push_back(ramp_m);
  stops_m.push_back(total_m - ramp_m);
  std::sort(stops_m.begin(), stops_m.end());
  stops_m.erase(std::unique(stops_m.begin(), stops_m.end()), stops_m.end());

  std::vector<Geodetic> lane;
  lane.reserve(stops_m.size());
  for (const double at_m : stops_m) {
    std::size_t stretch = 0;
    while (stretch + 1 < lengths_m.size() && !(marks_m[stretch + 1] >= at_m - 1e-8)) ++stretch;
    const LocalPoint& a = line[stretch];
    const LocalPoint& b = line[stretch + 1];
    const double share = MinOf(1.0, MaxOf(0.0, (at_m - marks_m[stretch]) / lengths_m[stretch]));
    double east_m = a.east_m + (b.east_m - a.east_m) * share;
    double north_m = a.north_m + (b.north_m - a.north_m) * share;
    const double altitude_m = a.altitude_m + (b.altitude_m - a.altitude_m) * share;

    Direction right = RightOf(a, b, lengths_m[stretch]);
    double scale = 1.0;
    for (std::size_t join = 1; join + 1 < marks_m.size(); ++join) {
      if (!(std::abs(marks_m[join] - at_m) < 1e-6)) continue;
      const Direction next = RightOf(line[join], line[join + 1], lengths_m[join]);
      const double norm = Hypot(right.east + next.east, right.north + next.north);
      if (norm > 0.1) {
        right = {(right.east + next.east) / norm, (right.north + next.north) / norm};
        scale = MinOf(2.0, 1 / MaxOf(0.5, right.east * next.east + right.north * next.north));
      }
      break;
    }
    const double taper = MinOf(MinOf(1.0, at_m / ramp_m), (total_m - at_m) / ramp_m);
    east_m += right.east * offset_m * scale * taper;
    north_m += right.north * offset_m * scale * taper;
    lane.push_back({origin.latitude_deg + north_m / kMetresPerDegree,
                    origin.longitude_deg + east_m / (kMetresPerDegree * cosine), altitude_m});
  }
  return lane;
}

namespace {

// One of the legs on the plane that touches the earth at `origin`.
class PlaneLeg {
 public:
  PlaneLeg(std::span<const Geodetic> points, const Geodetic& origin)
      : origin_(origin), cosine_(std::cos(Radians(origin.latitude_deg))) {
    line_.reserve(points.size());
    for (const Geodetic& point : points) {
      line_.push_back({(point.longitude_deg - origin.longitude_deg) * kMetresPerDegree * cosine_,
                       (point.latitude_deg - origin.latitude_deg) * kMetresPerDegree, point.altitude_m});
    }
    for (std::size_t i = 1; i < line_.size(); ++i) {
      if (!(LengthOf(i) > kShortestStretchM)) throw std::invalid_argument("항로에 중복 좌표가 있습니다");
    }
  }

  // To the right of the stretch that ends at place i, for i = 1 and on.
  [[nodiscard]] Direction Right(std::size_t i) const { return RightOf(line_[i - 1], line_[i], LengthOf(i)); }
  [[nodiscard]] std::size_t Last() const { return line_.size() - 1; }
  [[nodiscard]] double LengthOf(std::size_t i) const {
    return Hypot(line_[i].east_m - line_[i - 1].east_m, line_[i].north_m - line_[i - 1].north_m);
  }
  [[nodiscard]] Geodetic Beside(std::size_t i, const Direction& right, double offset_m) const {
    return Shifted(line_[i], right, offset_m);
  }
  // Beside the corner at place i, as far from both stretches; no farther than twice the offset.
  [[nodiscard]] Geodetic BesideCorner(std::size_t i, double offset_m) const {
    return BesideCorner(i, Right(i), Right(i + 1), offset_m);
  }
  [[nodiscard]] Geodetic BesideCorner(std::size_t i, const Direction& before, const Direction& after, double offset_m) const {
    const double norm = Hypot(before.east + after.east, before.north + after.north);
    if (!(norm > 0.1)) return Beside(i, before, offset_m);
    const Direction right{(before.east + after.east) / norm, (before.north + after.north) / norm};
    return Beside(i, right, offset_m * MinOf(2.0, 1 / MaxOf(0.5, right.east * after.east + right.north * after.north)));
  }
  // Beside the stretch that ends at place i, `share` of the way along it.
  [[nodiscard]] Geodetic BesideStretch(std::size_t i, double share, double offset_m) const {
    const LocalPoint &a = line_[i - 1], &b = line_[i];
    return Shifted({a.east_m + (b.east_m - a.east_m) * share, a.north_m + (b.north_m - a.north_m) * share,
                    a.altitude_m + (b.altitude_m - a.altitude_m) * share},
                   Right(i), offset_m);
  }

 private:
  [[nodiscard]] Geodetic Shifted(const LocalPoint& place, const Direction& right, double offset_m) const {
    return {origin_.latitude_deg + (place.north_m + right.north * offset_m) / kMetresPerDegree,
            origin_.longitude_deg + (place.east_m + right.east * offset_m) / (kMetresPerDegree * cosine_), place.altitude_m};
  }

  Geodetic origin_;
  double cosine_;
  std::vector<LocalPoint> line_;
};

}  // namespace

AirLegs RightLane(const AirLegs& centreline, const DeckPair& decks, double offset_m) {
  const bool whole = centreline.climb.size() > 1 && centreline.cruise.size() > 1 && centreline.descent.size() > 1;
  if (!whole || offset_m <= 0) return centreline;
  const Geodetic& origin = centreline.cruise.front();
  const PlaneLeg climb(centreline.climb, origin), cruise(centreline.cruise, origin), descent(centreline.descent, origin);
  const auto right_between = [&](const Geodetic& from, const Geodetic& to) {
    return PlaneLeg(std::vector{from, to}, origin).Right(1);
  };
  const Direction into_cruise =
      climb.Last() > 1 ? climb.Right(climb.Last()) : right_between(decks.departure, centreline.climb.back());
  const Direction out_of_cruise =
      descent.Last() > 1 ? descent.Right(1) : right_between(centreline.descent.front(), decks.arrival);
  AirLegs lane;
  lane.cruise.push_back(cruise.BesideCorner(0, into_cruise, cruise.Right(1), offset_m));
  for (std::size_t i = 1; i < cruise.Last(); ++i) lane.cruise.push_back(cruise.BesideCorner(i, offset_m));
  lane.cruise.push_back(cruise.BesideCorner(cruise.Last(), cruise.Right(cruise.Last()), out_of_cruise, offset_m));

  const auto merge_share = [](double length_m) { return MinOf(0.5, kDeckMergeLengthM / length_m); };
  lane.climb = {centreline.climb.front(), climb.BesideStretch(1, merge_share(climb.LengthOf(1)), offset_m)};
  for (std::size_t i = 1; i < climb.Last(); ++i) lane.climb.push_back(climb.BesideCorner(i, offset_m));
  lane.climb.push_back(lane.cruise.front());
  lane.climb.back().altitude_m = centreline.climb.back().altitude_m;

  lane.descent = {lane.cruise.back()};
  lane.descent.front().altitude_m = centreline.descent.front().altitude_m;
  for (std::size_t i = 1; i < descent.Last(); ++i) lane.descent.push_back(descent.BesideCorner(i, offset_m));
  lane.descent.push_back(descent.BesideStretch(descent.Last(), 1.0 - merge_share(descent.LengthOf(descent.Last())), offset_m));
  lane.descent.push_back(centreline.descent.back());
  return lane;
}

}  // namespace aerodt::models
