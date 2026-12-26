#include "aerodt/solutions/aam/flight_simulation/campus_course.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using foundation::numeric::Degrees;
using foundation::numeric::Distance;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::Quotient;

// Of the numbers in order, the place of the last one that is not beyond `value`; -1 before the first.
std::ptrdiff_t LastUpTo(std::span<const double> numbers, double value) {
  return std::upper_bound(numbers.begin(), numbers.end(), value) - numbers.begin() - 1;
}

}  // namespace

double CampusCourse::HeadingDeg() const {
  const PlanPoint& first = points.at(1);
  return FloorModulo(Degrees(std::atan2(first.east_m, first.north_m)), 360.0);
}

std::pair<std::vector<PlanPoint>, std::vector<double>> ClearanceCourse(std::span<const PlanPoint> points,
                                                                       std::span<const double> chainage_m,
                                                                       std::span<const LateralOffset> offsets) {
  if (offsets.empty()) return {{points.begin(), points.end()}, {chainage_m.begin(), chainage_m.end()}};
  std::vector<double> marks;
  for (const LateralOffset& offset : offsets) marks.push_back(offset.along_m);
  const bool in_order = std::adjacent_find(marks.begin(), marks.end(), [](double a, double b) { return !(a < b); }) == marks.end();
  if (!in_order || !(0 < marks.front() && marks.front() < marks.back() && marks.back() < chainage_m.back()) ||
      offsets.front().right_m != 0 || offsets.back().right_m != 0) {
    throw std::invalid_argument("Invalid campus clearance profile");
  }
  std::vector<double> stations(chainage_m.begin(), chainage_m.end());
  stations.insert(stations.end(), marks.begin(), marks.end());
  std::sort(stations.begin(), stations.end());
  stations.erase(std::unique(stations.begin(), stations.end()), stations.end());

  std::vector<PlanPoint> moved;
  for (const double s : stations) {
    const auto i = static_cast<std::size_t>(std::min(static_cast<std::ptrdiff_t>(points.size()) - 2, LastUpTo(chainage_m, s)));
    const double length = chainage_m[i + 1] - chainage_m[i];
    const double dn = Quotient(points[i + 1].north_m - points[i].north_m, length);
    const double de = Quotient(points[i + 1].east_m - points[i].east_m, length);
    const double f = s - chainage_m[i];
    PlanPoint point{points[i].north_m + dn * f, points[i].east_m + de * f};
    const std::ptrdiff_t k = LastUpTo(marks, s);
    if (0 <= k && k < static_cast<std::ptrdiff_t>(offsets.size()) - 1) {
      const LateralOffset& a = offsets[static_cast<std::size_t>(k)];
      const LateralOffset& b = offsets[static_cast<std::size_t>(k) + 1];
      const double shift = a.right_m + (b.right_m - a.right_m) * (s - a.along_m) / (b.along_m - a.along_m);
      point.north_m -= de * shift;
      point.east_m += dn * shift;
    }
    moved.push_back(point);
  }
  std::vector<double> along{0.0};
  for (std::size_t i = 1; i < moved.size(); ++i) {
    const std::array<double, 2> a{moved[i - 1].north_m, moved[i - 1].east_m}, b{moved[i].north_m, moved[i].east_m};
    along.push_back(along.back() + Distance(a, b));
  }
  return {std::move(moved), std::move(along)};
}

void ValidateLandingLayout(const CampusLandingSite& site, std::span<const LandingMark> marks,
                           std::span<const std::vector<PlanPoint>> paved, PlanPoint launch) {
  const double n = site.center.north_m, e = site.center.east_m, radius = site.radius_m;
  if (!std::isfinite(n) || !std::isfinite(e) || !std::isfinite(radius) || radius <= 0) {
    throw std::invalid_argument("Invalid campus landing area");
  }
  const PlanPoint center{launch.north_m + n, launch.east_m + e};
  const bool on_pavement = std::any_of(paved.begin(), paved.end(), [&](const std::vector<PlanPoint>& outline) {
    return Contains(outline, center.north_m, center.east_m) && DistanceToEdge(outline, center.north_m, center.east_m) > radius;
  });
  if (!on_pavement) throw std::invalid_argument("Campus landing area must fit on surveyed pavement");
  const auto has = [&](std::string_view symbol) {
    return std::any_of(marks.begin(), marks.end(), [&](const LandingMark& mark) { return mark.symbol == symbol; });
  };
  if (marks.size() != 2 || !has("H") || !has("V")) {
    throw std::invalid_argument("Campus landing requires one H and one V marking");
  }
  for (const LandingMark& mark : marks) {
    const double x = mark.center.north_m, y = mark.center.east_m;
    if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(mark.side_m) || !std::isfinite(mark.heading_deg) ||
        mark.side_m <= 0 || !(0 <= mark.heading_deg && mark.heading_deg < 360) ||
        Hypot(x - n, y - e) + mark.side_m / foundation::numeric::Power(2.0, .5) > radius) {
      throw std::invalid_argument("Invalid campus landing marking");
    }
  }
}

}  // namespace aerodt::solutions::aam::flight_simulation
