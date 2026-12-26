#include "aerodt/models/ground_motion.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <initializer_list>
#include <iterator>
#include <stdexcept>
#include <string_view>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

using foundation::geodesy::Geodetic;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::records::Json;
using foundation::records::ListOf;

namespace {

// ---- reading a profile ---------------------------------------------------------------------------------------------

// A profile may come out of a file with lists that do not fit together: refused before anything is read beyond an end.
void RequireKnots(const std::vector<double>& marks, std::size_t least) {
  if (marks.size() < least) throw std::out_of_range("list index out of range");
}

// The knot of `knots` before `value`; the last piece also takes what lies at or beyond the end.
std::size_t KnotBefore(const std::vector<double>& marks, double value, const std::vector<double>& knots) {
  RequireKnots(knots, 2);
  const auto after = std::upper_bound(marks.begin(), marks.end(), value) - marks.begin();
  return static_cast<std::size_t>(std::min(std::ssize(knots) - 2, std::max<std::ptrdiff_t>(0, after - 1)));
}

std::size_t KnotBefore(const std::vector<double>& marks, double value) { return KnotBefore(marks, value, marks); }

// ---- making a path -------------------------------------------------------------------------------------------------

struct Local {
  double east_m{};
  double north_m{};
};

double Gap(const Local& a, const Local& b) { return Hypot(a.east_m - b.east_m, a.north_m - b.north_m); }

// Metres around the first point of a path, on a piece of the earth small enough to be flat.
class LocalFrame {
 public:
  explicit LocalFrame(const Geodetic& origin)
      : origin_(origin), metres_east_(kMetresNorth * std::cos(foundation::numeric::Radians(origin.latitude_deg))) {}

  [[nodiscard]] Local ToLocal(const Geodetic& place) const {
    return {(place.longitude_deg - origin_.longitude_deg) * metres_east_,
            (place.latitude_deg - origin_.latitude_deg) * kMetresNorth};
  }
  [[nodiscard]] Geodetic ToPlace(const Local& point) const {
    return {origin_.latitude_deg + point.north_m / kMetresNorth, origin_.longitude_deg + point.east_m / metres_east_};
  }

 private:
  static constexpr double kMetresNorth = 111194.92664455874;  // in one degree
  Geodetic origin_;
  double metres_east_;
};

// Points closer than a millimetre to the one before are the same place.
std::vector<Local> DistinctPoints(std::span<const Geodetic> points) {
  const LocalFrame frame(points.front());
  std::vector<Local> distinct;
  distinct.reserve(points.size());
  for (const Geodetic& place : points) {
    const Local point = frame.ToLocal(place);
    if (distinct.empty() || Gap(point, distinct.back()) > .001) distinct.push_back(point);
  }
  return distinct;
}

std::vector<Local> WithRoundedCorners(const std::vector<Local>& line) {
  std::vector<Local> curved{line.front()};
  for (std::size_t i = 1; i + 1 < line.size(); ++i) {
    const Local &a = line[i - 1], &b = line[i], &c = line[i + 1];
    const double left = Gap(a, b), right = Gap(b, c);
    const double trim = MinOf(MinOf(kCornerTrimM, left * .24), right * .24);
    const Local in{(b.east_m - a.east_m) / left, (b.north_m - a.north_m) / left};
    const Local out{(c.east_m - b.east_m) / right, (c.north_m - b.north_m) / right};
    if (in.east_m * out.east_m + in.north_m * out.north_m > .9999) {
      curved.push_back(b);
      continue;
    }
    const Local before{b.east_m - in.east_m * trim, b.north_m - in.north_m * trim};
    const Local after{b.east_m + out.east_m * trim, b.north_m + out.north_m * trim};
    curved.push_back(before);
    for (int step = 1; step < 25; ++step) {
      const double t = step / 24.;
      const double squared = Power(1 - t, 2.);
      const auto blend = [&](double from, double corner, double to) {
        return squared * from + 2 * t * (1 - t) * corner + t * t * to;
      };
      curved.push_back({blend(before.east_m, b.east_m, after.east_m), blend(before.north_m, b.north_m, after.north_m)});
    }
  }
  curved.push_back(line.back());
  return curved;
}

// The same line with a point at least every two metres, and three points in any case.
std::vector<Local> Sampled(const std::vector<Local>& line) {
  std::vector<Local> dense{line.front()};
  for (std::size_t i = 1; i < line.size(); ++i) {
    const Local &a = line[i - 1], &b = line[i];
    const double length = Gap(a, b);
    if (length < .001) continue;
    const double count = std::max(1., std::ceil(length / 2));
    for (double step = 1.; step <= count; ++step) {
      dense.push_back({a.east_m + (b.east_m - a.east_m) * step / count, a.north_m + (b.north_m - a.north_m) * step / count});
    }
  }
  if (dense.size() == 2) {
    dense.insert(dense.begin() + 1, {(dense[0].east_m + dense[1].east_m) / 2, (dense[0].north_m + dense[1].north_m) / 2});
  }
  return dense;
}

// The length of each piece of a line.
std::vector<double> PiecesOf(const std::vector<Local>& line) {
  std::vector<double> pieces;
  pieces.reserve(line.size());
  for (std::size_t i = 1; i < line.size(); ++i) pieces.push_back(Gap(line[i - 1], line[i]));
  return pieces;
}

std::vector<double> DistancesAlong(const std::vector<double>& pieces) {
  std::vector<double> distances{0.0};
  distances.reserve(pieces.size() + 1);
  for (const double piece : pieces) distances.push_back(distances.back() + piece);
  return distances;
}

// At each point the direction halfway between the piece before it and the piece after it.
std::vector<double> HeadingsAlong(const std::vector<Local>& line) {
  std::vector<double> bearings;
  bearings.reserve(line.size());
  for (std::size_t i = 1; i < line.size(); ++i) {
    const Local &a = line[i - 1], &b = line[i];
    bearings.push_back(FloorModulo(foundation::numeric::Degrees(std::atan2(b.east_m - a.east_m, b.north_m - a.north_m)), 360.));
  }
  std::vector<double> headings{bearings.front()};
  headings.reserve(line.size());
  for (std::size_t i = 1; i < bearings.size(); ++i) {
    headings.push_back(FloorModulo(bearings[i - 1] + TurnDelta(bearings[i - 1], bearings[i]) / 2, 360.));
  }
  headings.push_back(bearings.back());
  return headings;
}

// How fast each point may be passed: a bend by its sideways acceleration and by the yaw rate, a point where the path
// turns back only at a standstill, everything within what the acceleration reaches from both sides.
std::vector<double> SpeedsAlong(const std::vector<Local>& line, const std::vector<double>& pieces,
                                const std::vector<double>& distances, const std::vector<double>& headings,
                                double max_speed_mps) {
  const std::size_t count = line.size();
  std::vector<double> speeds(count, max_speed_mps);
  speeds.front() = speeds.back() = 0.0;
  for (std::size_t i = 1; i + 1 < count; ++i) {
    const Local &a = line[i - 1], &b = line[i], &c = line[i + 1];
    const double ab = pieces[i - 1], bc = pieces[i], ac = Gap(a, c);
    const double cross =
        std::fabs((b.east_m - a.east_m) * (c.north_m - b.north_m) - (b.north_m - a.north_m) * (c.east_m - b.east_m));
    const double curvature = ab * bc * ac > 1e-12 ? 2 * cross / (ab * bc * ac) : 0.;
    if (curvature > 1e-8) {
      speeds[i] = MinOf(max_speed_mps, std::sqrt(kTaxiLateralMps2 / curvature));
    } else if ((b.east_m - a.east_m) * (c.east_m - b.east_m) + (b.north_m - a.north_m) * (c.north_m - b.north_m) < 0) {
      speeds[i] = 0.0;
    }
  }
  // Limit translation, not heading after translation. Both use the same arc length.
  for (std::size_t i = 0; i + 1 < count; ++i) {
    const double turn = std::fabs(TurnDelta(headings[i], headings[i + 1]));
    if (turn <= 1e-8) continue;
    const double cap = kTaxiYawRateDps * (distances[i + 1] - distances[i]) / turn;
    speeds[i] = MinOf(speeds[i], cap);
    speeds[i + 1] = MinOf(speeds[i + 1], cap);
  }
  const auto reachable = [&](std::size_t from, double gap) {
    return std::sqrt(Power(speeds[from], 2.) + 2 * kTaxiAccelerationMps2 * gap);
  };
  for (std::size_t i = 1; i < count; ++i) speeds[i] = MinOf(speeds[i], reachable(i - 1, distances[i] - distances[i - 1]));
  for (std::size_t i = count - 1; i-- > 0;) speeds[i] = MinOf(speeds[i], reachable(i + 1, distances[i + 1] - distances[i]));
  return speeds;
}

// ---- records -------------------------------------------------------------------------------------------------------

std::vector<double> RealsAt(const Json& record, std::string_view name) {
  std::vector<double> values;
  const Json* list = record.Find(name);
  if (!list) return values;
  values.reserve(list->Size());
  for (const Json& item : list->AsList()) values.push_back(item.AsReal());
  return values;
}

template <typename Values>
void Extend(std::vector<double>& row, const Values& more) {  // the first of `more` is where the row ends already
  row.insert(row.end(), std::next(more.begin()), more.end());
}

}  // namespace

double TurnDelta(double from_deg, double to_deg) { return FloorModulo(to_deg - from_deg + 180, 360.) - 180; }

TaxiProgress GroundMotionProfile::At(double seconds) const {
  RequireKnots(times_s, 1);
  if (seconds <= times_s.front()) return {0.0, 0.0};
  if (seconds >= times_s.back()) return {1.0, 0.0};
  const std::size_t i = KnotBefore(times_s, seconds);
  RequireKnots(speeds_mps, i + 2);
  RequireKnots(distances_m, i + 1);
  const double dt = seconds - times_s[i];
  const double span = times_s[i + 1] - times_s[i];
  const double acceleration = (speeds_mps[i + 1] - speeds_mps[i]) / span;
  const double distance = distances_m[i] + speeds_mps[i] * dt + .5 * acceleration * dt * dt;
  return {Quotient(distance, distances_m.back()), speeds_mps[i] + acceleration * dt};
}

std::optional<double> GroundMotionProfile::HeadingAt(double fraction, double seconds) const {
  if (headings_deg.empty()) return std::nullopt;
  if (heading_alignment && seconds < heading_alignment->start_s + heading_alignment->duration_s) {
    const auto& [from, duration, start] = *heading_alignment;
    const double t = Quotient(MaxOf(0.0, seconds - start), duration);
    const double ease = t * t * (3 - 2 * t);
    return FloorModulo(from + TurnDelta(from, headings_deg.front()) * ease, 360.);
  }
  RequireKnots(distances_m, 1);
  const double distance = MaxOf(0., MinOf(1., fraction)) * distances_m.back();
  const std::size_t i = KnotBefore(distances_m, distance, headings_deg);
  RequireKnots(distances_m, i + 2);
  const double part = Quotient(distance - distances_m[i], distances_m[i + 1] - distances_m[i]);
  return FloorModulo(headings_deg[i] + TurnDelta(headings_deg[i], headings_deg[i + 1]) * part, 360.);
}

double GroundMotionProfile::TimeAtDistance(double distance_m) const {
  RequireKnots(distances_m, 1);
  const double distance = MaxOf(0.0, MinOf(distances_m.back(), distance_m));
  RequireKnots(times_s, 1);
  if (distance >= distances_m.back()) return times_s.back();
  const std::size_t i = KnotBefore(distances_m, distance);
  RequireKnots(speeds_mps, i + 2);
  RequireKnots(times_s, i + 1);
  const double ds = distance - distances_m[i];
  const double before = Power(speeds_mps[i], 2.);
  const double a = (Power(speeds_mps[i + 1], 2.) - before) / (2 * (distances_m[i + 1] - distances_m[i]));
  const double speed = std::sqrt(MaxOf(0.0, before + 2 * a * ds));
  const double dt = speeds_mps[i] + speed > 1e-12 ? 2 * ds / (speeds_mps[i] + speed) : 0.0;
  return times_s[i] + dt;
}

TaxiState GroundMotionProfile::Advance(TaxiState now, double stop_distance_m, double speed_limit_mps, double seconds) const {
  for (const double value : {now.distance_m, now.speed_mps, stop_distance_m, speed_limit_mps, seconds}) {
    if (!std::isfinite(value) || !(value >= 0)) throw std::invalid_argument("finite nonnegative ground motion values required");
  }
  RequireKnots(distances_m, 1);
  const std::vector<double>&marks = distances_m, &speeds = speeds_mps;
  auto [distance, speed] = now;
  const double end = MinOf(marks.back(), stop_distance_m);
  if (distance > end + 1e-6 || speed * speed > 2 * kTaxiAccelerationMps2 * (end - distance) + 1e-5) {
    throw std::invalid_argument("movement permission is inside the braking distance");
  }
  double remaining_time = seconds;
  while (remaining_time > 1e-9) {
    const double dt = MinOf(.05, remaining_time);
    remaining_time -= dt;
    const double remaining = MaxOf(0.0, end - distance);
    if (remaining < 1e-8 && speed < 1e-5) return {end, 0.0};
    // Finish the last constant-deceleration interval exactly.
    if (speed > 0 && speed / kTaxiAccelerationMps2 <= dt && remaining <= speed * speed / (2 * kTaxiAccelerationMps2) + 1e-7) {
      return {end, 0.0};
    }
    const std::size_t i = KnotBefore(marks, distance);
    RequireKnots(speeds, i + 2);
    const double cap = MinOf(speed_limit_mps, MaxOf(speeds[i], speeds[i + 1]));
    // v_next^2 <= v_target^2 + 2*a*(ds - (v+v_next)*dt/2).
    // Enforce at every future speed knot, including the permission endpoint.
    double bound = 2 * kTaxiAccelerationMps2 * remaining;
    for (std::size_t j = i + 1; j < marks.size(); ++j) {
      if (marks[j] > end) break;
      const double reach = 2 * kTaxiAccelerationMps2 * (marks[j] - distance);
      // Marks never decrease and a speed squared is never negative, so once the distance term alone reaches the bound no
      // later knot can lower it: the min over the rest of the path is already known.
      if (reach >= bound) break;
      RequireKnots(speeds, j + 1);
      bound = MinOf(bound, Power(speeds[j], 2.) + reach);
    }
    const double a_dt = kTaxiAccelerationMps2 * dt;
    const double safe = MaxOf(0.0, (-a_dt + std::sqrt(MaxOf(0.0, a_dt * a_dt + 4 * (bound - a_dt * speed)))) / 2);
    // Envelope continuity guarantees the braking rate up to numerical roundoff.
    const double next_speed = MaxOf(MaxOf(speed - a_dt, MinOf(MinOf(speed + a_dt, cap), safe)), 0.0);
    const double moved = (speed + next_speed) * dt / 2;
    if (moved > remaining + 1e-6) throw std::invalid_argument("braking envelope failed to contain ground movement");
    distance += MinOf(moved, remaining);
    speed = next_speed;
  }
  return {distance, speed};
}

double GroundMotionProfile::AlignStart(double heading_deg, double leg_duration_s, double start_s) {
  if (headings_deg.empty()) return leg_duration_s;
  RequireKnots(times_s, 1);
  const double duration = MaxOf(.1, 1.5 * std::fabs(TurnDelta(heading_deg, headings_deg.front())) / kTaxiYawRateDps);
  heading_alignment = HeadingAlignment{.from_deg = heading_deg, .duration_s = duration, .start_s = start_s};
  const double extra = MaxOf(0., start_s + duration + 1 - times_s.front());
  for (double& time : times_s) time += extra;
  return std::ceil((leg_duration_s + extra) * 10) / 10;
}

GroundMotionProfile GroundMotionProfile::FromRecord(const Json& record) {
  GroundMotionProfile profile{.times_s = RealsAt(record, "times_s"),
                              .distances_m = RealsAt(record, "distances_m"),
                              .speeds_mps = RealsAt(record, "speeds_mps"),
                              .headings_deg = RealsAt(record, "headings_deg"),
                              .heading_alignment = std::nullopt,
                              .pushback_end_m = record.RealIf("pushback_end_m")};
  if (const Json* alignment = record.Find("heading_alignment"); alignment && alignment->Truthy()) {
    profile.heading_alignment = HeadingAlignment{.from_deg = alignment->At("from_deg").AsReal(),
                                                 .duration_s = alignment->At("duration_s").AsReal(),
                                                 .start_s = alignment->RealOr("start_s", 0.)};
  }
  return profile;
}

Json GroundMotionProfile::ToRecord() const {
  Json record = Json::Object();
  if (pushback_end_m) {
    record.Set("distances_m", ListOf(distances_m));
    record.Set("times_s", ListOf(times_s));
  } else {
    record.Set("times_s", ListOf(times_s));
    record.Set("distances_m", ListOf(distances_m));
  }
  record.Set("speeds_mps", ListOf(speeds_mps));
  if (!headings_deg.empty()) record.Set("headings_deg", ListOf(headings_deg));  // a saved flight may have none
  if (pushback_end_m) record.Set("pushback_end_m", *pushback_end_m);
  if (heading_alignment) {
    Json alignment = Json::Object({{"from_deg", heading_alignment->from_deg}, {"duration_s", heading_alignment->duration_s}});
    if (heading_alignment->start_s != 0) alignment.Set("start_s", heading_alignment->start_s);
    record.Set("heading_alignment", std::move(alignment));
  }
  return record;
}

PreparedTaxi Prepare(std::span<const Geodetic> points, double max_speed_mps, double hold_s) {
  PreparedTaxi taxi{.path = {points.begin(), points.end()}, .profile = std::nullopt, .distance_m = 0.0, .duration_s = hold_s};
  if (points.size() < 2 || max_speed_mps <= 0) return taxi;
  const std::vector<Local> distinct = DistinctPoints(points);
  if (distinct.size() < 2) return taxi;
  const std::vector<Local> line = Sampled(WithRoundedCorners(distinct));
  // A corner between pieces of a millimetre leaves no piece that is long enough to drive.
  if (line.size() < 2) throw std::out_of_range("list index out of range");

  GroundMotionProfile profile;
  const std::vector<double> pieces = PiecesOf(line);
  profile.distances_m = DistancesAlong(pieces);
  profile.headings_deg = HeadingsAlong(line);
  profile.speeds_mps = SpeedsAlong(line, pieces, profile.distances_m, profile.headings_deg, max_speed_mps);
  profile.times_s.reserve(line.size());
  profile.times_s.push_back(hold_s / 2);
  for (std::size_t i = 1; i < line.size(); ++i) {
    // Two standstills next to each other: a path that turns back within two metres cannot be timed.
    profile.times_s.push_back(profile.times_s.back() + Quotient(2 * (profile.distances_m[i] - profile.distances_m[i - 1]),
                                                                profile.speeds_mps[i] + profile.speeds_mps[i - 1]));
  }
  taxi.distance_m = profile.distances_m.back();
  taxi.duration_s = profile.times_s.back() + hold_s / 2;
  taxi.profile = std::move(profile);

  const LocalFrame frame(points.front());
  taxi.path.clear();
  taxi.path.reserve(line.size());
  for (const Local& point : line) taxi.path.push_back(frame.ToPlace(point));
  taxi.path.front() = points.front();
  taxi.path.back() = points.back();
  return taxi;
}

std::optional<PreparedTaxi> PreparePushback(std::span<const Geodetic> points, double heading_deg, double max_speed_mps,
                                            double hold_s, double side) {
  if (points.size() < 2) return std::nullopt;
  const LocalFrame frame(points.front());
  std::vector<Local> line;
  line.reserve(points.size());
  for (const Geodetic& place : points) line.push_back(frame.ToLocal(place));
  const auto end = std::find_if(line.begin() + 1, line.end(), [](const Local& p) { return Hypot(p.east_m, p.north_m) > 1; });
  if (end == line.end()) return std::nullopt;
  double length = Hypot(end->east_m, end->north_m);
  const Local along{end->east_m / length, end->north_m / length};
  const double bearing = FloorModulo(foundation::numeric::Degrees(std::atan2(along.east_m, along.north_m)), 360.);
  if (std::fabs(TurnDelta(heading_deg, FloorModulo(bearing + 180, 360.))) > 8) return std::nullopt;

  // Dense prepared paths still describe the same initial straight stem.
  std::size_t join = 1;
  for (std::size_t i = 1; i < line.size(); ++i) {
    const double ahead = line[i].east_m * along.east_m + line[i].north_m * along.north_m;
    const double cross = line[i].east_m * along.north_m - line[i].north_m * along.east_m;
    if (std::fabs(cross) > .15 || ahead < length - .01) break;
    length = ahead;
    join = i;
  }
  if (length < 10) return std::nullopt;
  const double straight = MinOf(6., length * .25);
  const double radius = MinOf(6., (length - straight - 2) / 2);
  const double turn = side >= 0 ? 1. : -1.;
  const auto place = [&](double x, double y) {
    return frame.ToPlace({x * along.east_m + y * along.north_m * turn, x * along.north_m - y * along.east_m * turn});
  };

  std::vector<Geodetic> rear{points.front(), place(straight, 0)};
  for (int step = 1; step < 37; ++step) {
    const double t = kPi / 2 * step / 36;
    rear.push_back(place(straight + radius * std::sin(t), radius * (1 - std::cos(t))));
  }
  std::vector<Geodetic> forward{rear.back()};
  for (int step = 1; step < 37; ++step) {
    const double t = kPi / 2 * step / 36;
    forward.push_back(place(straight + 2 * radius - radius * std::cos(t), radius - radius * std::sin(t)));
  }
  forward.insert(forward.end(), points.begin() + static_cast<std::ptrdiff_t>(join), points.end());
  PreparedTaxi back = Prepare(rear, MinOf(1.5, max_speed_mps), hold_s);
  PreparedTaxi front = Prepare(forward, max_speed_mps, 0);
  if (!back.profile || !front.profile) return std::nullopt;

  GroundMotionProfile& profile = *back.profile;
  for (double& heading : profile.headings_deg) heading = FloorModulo(heading + 180, 360.);
  // Exact body heading agrees across the zero-speed gear-change cusp.
  profile.headings_deg.back() = FloorModulo(bearing - 90 * turn, 360.);
  profile.headings_deg.front() = FloorModulo(heading_deg, 360.);
  for (double& distance : front.profile->distances_m) distance += back.distance_m;
  const double cusp_s = profile.times_s.back();
  for (double& time : front.profile->times_s) time += cusp_s;
  Extend(profile.distances_m, front.profile->distances_m);
  Extend(profile.times_s, front.profile->times_s);
  Extend(profile.speeds_mps, front.profile->speeds_mps);
  Extend(profile.headings_deg, front.profile->headings_deg);
  profile.pushback_end_m = back.distance_m;
  back.path.insert(back.path.end(), front.path.begin() + 1, front.path.end());
  back.distance_m += front.distance_m;
  back.duration_s = profile.times_s.back() + hold_s / 2;
  return back;
}

}  // namespace aerodt::models
