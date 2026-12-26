#include "ground_crew_walks.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <utility>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/mission/ground_crew_records.hpp"

namespace aerodt::solutions::aam::mission {

using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;

StairPlan StairPlan::FromRecord(const foundation::records::Json& schedule) { return ground_crew_records::StairPlanOf(schedule); }

namespace crew_walks {
namespace {

[[nodiscard]] std::vector<double> MarksOf(const std::vector<LonLat>& path) {
  std::vector<double> marks{0.0};
  marks.reserve(path.size());
  for (std::size_t i = 1; i < path.size(); ++i) marks.push_back(marks.back() + Metres(path[i - 1], path[i]));
  return marks;
}

[[nodiscard]] LonLat Along(const std::vector<LonLat>& path, const std::vector<double>& marks_m, double at_m) {
  const double at = MaxOf(0.0, MinOf(marks_m.back(), at_m));
  for (std::size_t i = 1; i < marks_m.size(); ++i) {
    if (marks_m[i] < at && i + 1 < marks_m.size()) continue;
    const double span = marks_m[i] - marks_m[i - 1];
    const double share = span > 0 ? (at - marks_m[i - 1]) / span : 0.0;
    const LonLat& a = path.at(i - 1);
    const LonLat& b = path.at(i);
    return {a.longitude_deg + (b.longitude_deg - a.longitude_deg) * share, a.latitude_deg + (b.latitude_deg - a.latitude_deg) * share};
  }
  return path.back();
}

// The part of a walk between two distances along it (reversed when end < start).
[[nodiscard]] std::vector<LonLat> Part(const StairPlan& walk, double start_m, double end_m) {
  const double low = end_m < start_m ? end_m : start_m;
  const double high = end_m < start_m ? start_m : end_m;
  std::vector<LonLat> part{Along(walk.path, walk.marks_m, low)};
  for (std::size_t i = 0; i < std::min(walk.path.size(), walk.marks_m.size()); ++i) {
    if (low < walk.marks_m[i] && walk.marks_m[i] < high) part.push_back(walk.path[i]);
  }
  part.push_back(Along(walk.path, walk.marks_m, high));
  if (end_m < start_m) std::reverse(part.begin(), part.end());
  return part;
}

}  // namespace

double Metres(const LonLat& a, const LonLat& b) {
  return Hypot((b.longitude_deg - a.longitude_deg) * kMetresPerDegree * std::cos(Radians(a.latitude_deg)),
               (b.latitude_deg - a.latitude_deg) * kMetresPerDegree);
}

double Bearing(const LonLat& a, const LonLat& b) {
  return FloorModulo(Degrees(std::atan2((b.longitude_deg - a.longitude_deg) * std::cos(Radians(a.latitude_deg)), b.latitude_deg - a.latitude_deg)),
                     360.0);
}

double LengthOf(const std::vector<LonLat>& path) { return MarksOf(path).back(); }

LonLat Rounded(const LonLat& place) { return {RoundToDigits(place.longitude_deg, 8), RoundToDigits(place.latitude_deg, 8)}; }

CrewSegment Moving(std::string_view action, double t0_s, std::vector<LonLat> path, double speed_mps, bool cable) {
  for (LonLat& point : path) point = Rounded(point);
  std::vector<double> marks = MarksOf(path);
  const double length = marks.back();
  for (double& mark : marks) mark = RoundToDigits(mark, 3);
  return {action, RoundToDigits(t0_s, 2), RoundToDigits(t0_s + length / speed_mps, 2), std::move(path), std::move(marks), cable, std::nullopt};
}

CrewSegment Standing(std::string_view action, double t0_s, std::optional<double> t1_s, const LonLat& point, double heading_deg) {
  if (t1_s) t1_s = RoundToDigits(*t1_s, 2);
  return {action, RoundToDigits(t0_s, 2), t1_s, {Rounded(point)}, {0.0}, std::nullopt, RoundToDigits(FloorModulo(heading_deg, 360.0), 1)};
}

std::vector<CrewSegment> StairSegments(const StairPlan& plan, double t0_s) {
  if (plan.path.empty()) return {};
  const double total = plan.marks_m.back();
  const double start = plan.alighting ? plan.wait_m : 0.0;
  const double hold = plan.alighting ? plan.hold_s : 0.0;
  const double walk = (total - start) / plan.walk_mps;
  // The stair is folded again (passenger_boarding.js stairTimes).
  const double close = plan.duration_s - models::kStairOpenS + hold;
  double done;
  if (plan.alighting) {
    done = MaxOf(close, plan.door_clear_s ? *plan.door_clear_s : plan.last_release_s + hold + (plan.last_sill_m + 4.0) / plan.passengers_mps);
  } else {
    done = MaxOf(walk + 0.5, close);
  }
  done = MaxOf(done, walk);
  const LonLat& post = plan.path.back();
  return {Moving("stair", t0_s, Part(plan, start, total), plan.walk_mps),
          Standing("assist", t0_s + walk, t0_s + done, post, Bearing(post, plan.face)),
          Moving("home", t0_s + done, {plan.path.rbegin(), plan.path.rend()}, plan.walk_mps)};
}

std::vector<CrewSegment> StairWait(const StairPlan& plan, double t0_s, const LonLat& facing) {
  if (plan.path.empty()) return {};
  CrewSegment out = Moving("out", t0_s, Part(plan, 0.0, plan.wait_m), plan.walk_mps);
  const LonLat spot = out.path.back();
  CrewSegment ready = Standing("ready", *out.t1_s, std::nullopt, spot, Bearing(spot, facing));
  return {std::move(out), std::move(ready)};
}

}  // namespace crew_walks
}  // namespace aerodt::solutions::aam::mission
