// The heights along a flown track, and those of a way flown on the rotors.

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <tuple>
#include <unordered_set>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/route_obstacles.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {
namespace {

using foundation::numeric::ClampOf;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;
using foundation::records::Json;

// How many steps of a length cover a distance.
[[nodiscard]] std::int64_t StepsOver(double distance_m, double step_m) {
  const double steps = std::ceil(distance_m / step_m);
  if (std::isnan(steps)) throw std::invalid_argument("cannot convert float NaN to integer");
  if (std::isinf(steps)) throw std::overflow_error("cannot convert float infinity to integer");
  return static_cast<std::int64_t>(steps);
}

}  // namespace

Json TallBuilding::ToRecord() const {
  return Json::Object({{"height_m", height_m}, {"along_m", along_m}, {"name", name}});
}

RouteHeights::RouteHeights(std::shared_ptr<const ObstacleField> field, std::span<const GroundPoint> track,
                           const HeightRules& rules)
    : field_(std::move(field)) {
  if (track.empty()) throw std::out_of_range("list index out of range");
  for (std::size_t i = 0; i < track.size(); ++i) {
    if (i == 0 || GroundDistance(track[i - 1], track[i]) > 1e-6) points_.push_back(track[i]);
  }
  cumulative_m_.push_back(0.0);
  for (std::size_t i = 1; i < points_.size(); ++i)
    cumulative_m_.push_back(cumulative_m_.back() + GroundDistance(points_[i - 1], points_[i]));
  const double length = LengthM();
  stations_.resize(static_cast<std::size_t>(std::max<std::int64_t>(2, StepsOver(length, kHeightStepM) + 1)));
  const auto last = static_cast<double>(stations_.size() - 1);
  for (std::size_t k = 0; k < stations_.size(); ++k) {
    Station& station = stations_[k];
    station.along_m = length * static_cast<double>(k) / last;
    const GroundPoint place = At(station.along_m);
    const bool approach = rules.approach_length_m != 0 && length - station.along_m <= rules.approach_length_m;
    const double side = approach ? MaxOf(rules.side_m, rules.approach_side_m) : rules.side_m;
    if (!field_->OnDeck(place)) station.tallest = field_->Highest(place, side);
    station.floor_m = station.tallest ? station.tallest->top_m + rules.clearance_m : 0.0;
    station.safe_m = station.remaining_m = station.floor_m;
  }
  // Climb in time for what is ahead, and come down from what is behind no faster than the plan descends.
  for (std::size_t k = 1; k < stations_.size(); ++k) {
    const Station& behind = stations_[k - 1];
    Station& here = stations_[k];
    here.safe_m = MaxOf(here.safe_m, behind.safe_m - rules.descent_slope * (here.along_m - behind.along_m));
  }
  for (std::size_t k = stations_.size() - 1; k-- > 0;) {
    const Station& ahead = stations_[k + 1];
    Station& here = stations_[k];
    here.safe_m = MaxOf(here.safe_m, ahead.safe_m - rules.climb_slope * (ahead.along_m - here.along_m));
    here.remaining_m = MaxOf(here.remaining_m, ahead.remaining_m);
  }
}

GroundPoint RouteHeights::At(double along_m) const {
  const double s = ClampOf(along_m, 0.0, LengthM());
  const auto passed = std::upper_bound(cumulative_m_.begin(), cumulative_m_.end(), s) - cumulative_m_.begin();
  // The end of the track belongs to its last leg; a track of one point has a leg of no length.
  const std::size_t end = points_.size() - 1;
  const std::size_t from = std::min(static_cast<std::size_t>(passed) - 1, end == 0 ? 0 : end - 1);
  const std::size_t to = std::min(from + 1, end);
  const double span = cumulative_m_[to] - cumulative_m_[from];
  const double t = span <= 0 ? 0.0 : (s - cumulative_m_[from]) / span;
  const GroundPoint& a = points_[from];
  const GroundPoint& b = points_[to];
  return {a.north_m + t * (b.north_m - a.north_m), a.east_m + t * (b.east_m - a.east_m)};
}

double RouteHeights::StepsTo(double along_m) const {
  const double length = LengthM();
  return length == 0 ? 0.0 : ClampOf(along_m, 0.0, length) / length * static_cast<double>(stations_.size() - 1);
}

double RouteHeights::SafeAt(double along_m) const {
  const double position = StepsTo(along_m);
  const std::size_t k = std::min(static_cast<std::size_t>(position), stations_.size() - 2);
  const double t = position - static_cast<double>(k);
  return stations_[k].safe_m * (1 - t) + stations_[k + 1].safe_m * t;
}

double RouteHeights::HighestBetween(double from_m, double to_m) const {
  const auto last = static_cast<double>(stations_.size() - 1);
  const double length = LengthM();
  if (length == 0) return stations_.front().safe_m;
  const double scale = last / length;
  const auto from = static_cast<std::size_t>(MinOf(last, MaxOf(0.0, from_m) * scale));
  const auto to = static_cast<std::size_t>(MinOf(last, std::ceil(MaxOf(0.0, to_m) * scale)));
  double highest = stations_[from].safe_m;
  for (std::size_t k = from + 1; k <= to; ++k) highest = MaxOf(highest, stations_[k].safe_m);
  return highest;
}

double RouteHeights::RemainingAt(double along_m) const {
  return stations_[std::min(static_cast<std::size_t>(StepsTo(along_m)), stations_.size() - 1)].remaining_m;
}

double RouteHeights::Project(const GroundPoint& place, std::optional<double> hint_m, double window_m) const {
  double nearest = std::numeric_limits<double>::infinity();
  double along = 0.0;
  for (std::size_t k = 0; k + 1 < points_.size(); ++k) {
    const double start = cumulative_m_[k];
    const double end = cumulative_m_[k + 1];
    if (hint_m && (end < *hint_m - window_m || start > *hint_m + window_m)) continue;
    const SegmentPoint point = NearestOnSegment(place, points_[k], points_[k + 1]);
    if (point.distance_m < nearest) {
      nearest = point.distance_m;
      along = start + point.share * (end - start);
    }
  }
  return along;
}

std::vector<TallBuilding> RouteHeights::Summary() const {
  std::unordered_set<const Building*> seen;
  std::vector<const Station*> tallest;  // where each building is met first
  for (const Station& station : stations_) {
    if (station.tallest && seen.insert(station.tallest.get()).second) tallest.push_back(&station);
  }
  std::sort(tallest.begin(), tallest.end(), [](const Station* a, const Station* b) {
    return std::tie(a->tallest->top_m, a->along_m, a->tallest->name) > std::tie(b->tallest->top_m, b->along_m, b->tallest->name);
  });
  if (tallest.size() > 8) tallest.resize(8);
  std::vector<TallBuilding> shown;
  for (const Station* station : tallest)
    shown.push_back({RoundToDigits(station->tallest->top_m, 1), RoundToInteger(station->along_m), station->tallest->name});
  return shown;
}

double HoverFloor(const ObstacleField& field, const GroundPoint& place, const GroundPoint& goal, double side_m,
                  double clearance_m, double step_m) {
  const std::int64_t count = std::max<std::int64_t>(1, StepsOver(GroundDistance(place, goal), step_m));
  const auto part = [&](double way, std::int64_t k) { return way * static_cast<double>(k) / static_cast<double>(count); };
  double highest = 0.0;
  for (std::int64_t k = 0; k <= count; ++k) {
    const GroundPoint on_the_way{place.north_m + part(goal.north_m - place.north_m, k),
                                 place.east_m + part(goal.east_m - place.east_m, k)};
    if (field.OnDeck(on_the_way)) continue;
    if (const auto building = field.Highest(on_the_way, side_m)) highest = MaxOf(highest, building->top_m + clearance_m);
  }
  return highest;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
