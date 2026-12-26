#include "aerodt/solutions/aam/aircraft_analysis/seoul_site.hpp"

#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {
namespace {

using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::records::Json;

[[nodiscard]] double Course(const GroundPoint& from, const GroundPoint& to) {
  return std::atan2(to.east_m - from.east_m, to.north_m - from.north_m);
}

}  // namespace

double GroundDistance(const GroundPoint& a, const GroundPoint& b) { return Hypot(b.north_m - a.north_m, b.east_m - a.east_m); }

RouteCorner RouteCorner::FromRecord(const Json& record) {
  RouteCorner corner;
  corner.place = {record.At("north_m").AsReal(), record.At("east_m").AsReal()};
  corner.id = record.At("id").AsText();
  corner.label = record.At("label").AsText();
  corner.label_en = record.At("label_en").AsText();
  return corner;
}

Json CourseWaypoint::ToRecord() const {
  Json record = Json::Object({{"id", id}, {"label", label}, {"label_en", label_en}, {"north_m", place.north_m},
                              {"east_m", place.east_m}, {"altitude_m", altitude_m}});
  if (arc) {
    record.Set("arc", Json::Object({{"north_m", arc->centre.north_m}, {"east_m", arc->centre.east_m},
                                    {"radius_m", arc->radius_m}, {"sweep_deg", arc->sweep_deg}}));
  }
  return record;
}

std::vector<CourseWaypoint> RouteWaypoints(std::span<const RouteCorner> corners, double altitude_m, double airspeed_mps,
                                           double lateral_accel_mps2, std::optional<double> final_speed_mps) {
  if (corners.empty()) throw std::out_of_range("list index out of range");
  std::vector<CourseWaypoint> points;
  points.reserve(2 * corners.size());
  GroundPoint previous;
  for (std::size_t index = 0; index + 1 < corners.size(); ++index) {
    const RouteCorner& corner = corners[index];
    const GroundPoint here = corner.place;
    const GroundPoint ahead = corners[index + 1].place;
    const double inbound = Course(previous, here);
    const double outbound = Course(here, ahead);
    const double sweep = FloorModulo(outbound - inbound + kPi, 2 * kPi) - kPi;
    const double length_in = GroundDistance(previous, here);
    const double length_out = GroundDistance(here, ahead);
    const bool last = index + 2 == corners.size() && final_speed_mps.value_or(0.0) != 0.0;
    double radius = last ? Power(*final_speed_mps, 2) / kFinalTurnAccelMps2 : Power(airspeed_mps, 2) / lateral_accel_mps2;
    double tangent = radius * std::tan(std::fabs(sweep) / 2);
    const double most = 0.45 * MinOf(length_in, length_out);
    if (tangent > most) {
      tangent = most;
      radius = most / MaxOf(1e-6, std::tan(std::fabs(sweep) / 2));
    }
    if (std::fabs(sweep) < Radians(1) || tangent < 1) {
      points.push_back({corner.id, corner.label, corner.label_en, here, altitude_m, std::nullopt});
      previous = here;
      continue;
    }
    const double side = sweep > 0 ? 1 : -1;
    const GroundPoint entry{here.north_m - tangent * std::cos(inbound), here.east_m - tangent * std::sin(inbound)};
    const GroundPoint centre{entry.north_m - side * radius * std::sin(inbound),
                             entry.east_m + side * radius * std::cos(inbound)};
    const GroundPoint leave{here.north_m + tangent * std::cos(outbound), here.east_m + tangent * std::sin(outbound)};
    points.push_back({corner.id + "_IN", corner.label + " 선회 진입", corner.label_en + " turn in", entry, altitude_m,
                      std::nullopt});
    points.push_back({corner.id, corner.label, corner.label_en, leave, altitude_m,
                      TurnArc{centre, radius, Degrees(sweep)}});
    previous = leave;
  }
  const RouteCorner& pad = corners.back();
  points.push_back({pad.id, pad.label, pad.label_en, pad.place, 0.0, std::nullopt});
  return points;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
