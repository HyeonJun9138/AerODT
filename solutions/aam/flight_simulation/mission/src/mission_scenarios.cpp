#include "aerodt/solutions/aam/flight_simulation/mission_scenarios.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;

constexpr double kCornerBankDeg = 25.0;
// A corner is cut inside the reach of its gate by this much.
constexpr double kGateMarginM = 6.0;
constexpr int kCornerPieces = 12;

const PlanPoint& Last(std::span<const PlanPoint> outline) {
  if (outline.empty()) throw std::out_of_range("list index out of range");
  return outline.back();
}

}  // namespace

std::vector<FieldPoint> DeparturePath(std::span<const FieldPoint> gates, double cruise_speed_mps) {
  if (gates.empty()) return {};
  std::vector<PlanPoint> points{{0.0, 0.0}};
  for (const FieldPoint& gate : gates) points.push_back({gate.north_m, gate.east_m});

  std::vector<PlanPoint> track{points.front()};
  std::vector<std::size_t> gate_indices{0};  // where the track passes each gate
  const double design_radius = Power(cruise_speed_mps, 2.0) / (kGravityMps2 * std::tan(Radians(kCornerBankDeg)));
  for (std::size_t i = 1; i + 1 < points.size(); ++i) {
    const PlanPoint &before = points[i - 1], &corner = points[i], &after = points[i + 1];
    const double incoming = Hypot(corner.north_m - before.north_m, corner.east_m - before.east_m);
    const double outgoing = Hypot(after.north_m - corner.north_m, after.east_m - corner.east_m);
    const double entry_course = std::atan2(corner.east_m - before.east_m, corner.north_m - before.north_m);
    const double exit_course = std::atan2(after.east_m - corner.east_m, after.north_m - corner.north_m);
    const double turn = FloorModulo(exit_course - entry_course + kPi, 2 * kPi) - kPi;
    const double half = std::fabs(turn) / 2;
    if (MinOf(incoming, outgoing) < 1.0 || !(Radians(3.0) <= half && half <= Radians(82.0))) {
      gate_indices.push_back(track.size());
      track.push_back(corner);
      continue;
    }
    // Part of each leg is left for the corner at its other end.
    const double radius = MinOf(MinOf(design_radius, .44 * MinOf(incoming, outgoing) / std::tan(half)),
                                (kDepartureGateRadiusM - kGateMarginM) / (1 / std::cos(half) - 1));
    const double tangent = radius * std::tan(half);
    const double signed_radius = std::copysign(radius, turn);
    const double centre_n = corner.north_m - tangent * std::cos(entry_course) - signed_radius * std::sin(entry_course);
    const double centre_e = corner.east_m - tangent * std::sin(entry_course) + signed_radius * std::cos(entry_course);
    gate_indices.push_back(track.size() + kCornerPieces / 2);
    for (int sample = 0; sample <= kCornerPieces; ++sample) {
      const double course = entry_course + turn * sample / kCornerPieces;
      track.push_back({centre_n + signed_radius * std::sin(course), centre_e - signed_radius * std::cos(course)});
    }
  }
  gate_indices.push_back(track.size());
  track.push_back(points.back());

  std::vector<double> distance{0.0};
  for (std::size_t i = 1; i < track.size(); ++i) {
    distance.push_back(distance.back() + Hypot(track[i].north_m - track[i - 1].north_m, track[i].east_m - track[i - 1].east_m));
  }
  // The height changes evenly between two gates.
  std::vector<FieldPoint> path{{track[0].north_m, track[0].east_m, 0.0}};
  double height = 0.0;
  for (std::size_t gate = 0; gate < gates.size(); ++gate) {
    const std::size_t start = gate_indices[gate], end = gate_indices[gate + 1];
    const double next_height = gates[gate].altitude_m, span = distance[end] - distance[start];
    for (std::size_t i = start + 1; i <= end; ++i) {
      const double fraction = span > 0 ? (distance[i] - distance[start]) / span : 1.0;
      path.push_back({track[i].north_m, track[i].east_m, height + (next_height - height) * fraction});
    }
    height = next_height;
  }
  return path;
}

bool Contains(std::span<const PlanPoint> outline, double north_m, double east_m) {
  PlanPoint from = Last(outline);
  bool inside = false;
  for (const PlanPoint& to : outline) {
    if ((from.east_m > east_m) != (to.east_m > east_m) &&
        north_m < (to.north_m - from.north_m) * (east_m - from.east_m) / (to.east_m - from.east_m) + from.north_m) {
      inside = !inside;
    }
    from = to;
  }
  return inside;
}

double DistanceToEdge(std::span<const PlanPoint> outline, double north_m, double east_m) {
  PlanPoint from = Last(outline);
  double nearest = std::numeric_limits<double>::infinity();
  for (const PlanPoint& to : outline) {
    const double dn = to.north_m - from.north_m, de = to.east_m - from.east_m;
    const double span = dn * dn + de * de;
    if (span != 0.0) {
      const double along = ((north_m - from.north_m) * dn + (east_m - from.east_m) * de) / span;
      const double fraction = MaxOf(0.0, MinOf(1.0, along));
      nearest = MinOf(nearest, Hypot(north_m - from.north_m - fraction * dn, east_m - from.east_m - fraction * de));
    }
    from = to;
  }
  return nearest;
}

}  // namespace aerodt::solutions::aam::flight_simulation
