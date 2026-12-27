#include "aerodt/engine/simulation/flown_way.hpp"

#include <algorithm>
#include <cmath>
#include <numbers>
#include <optional>

namespace aerodt::engine::simulation {
namespace {

using foundation::geodesy::Geodetic;
using foundation::geodesy::kMetresPerDegree;

constexpr double kStepS = 2.0;
constexpr std::size_t kStretch = 8;
constexpr double kStandsMps = 1.0;
constexpr double kSameLineDeg = 30.0;
constexpr double kHardlyMoves = 1.0 / 6.0;  // of the speed of the one that comes past: it stands as good as still for it

[[nodiscard]] double EastOfDegree(const Geodetic& origin) {
  return kMetresPerDegree * std::cos(origin.latitude_deg * std::numbers::pi / 180.0);
}

[[nodiscard]] bool FarApart(double low_a, double high_a, double low_b, double high_b, double limit) {
  return low_a - high_b >= limit || low_b - high_a >= limit;
}

}  // namespace

FlownWay::FlownWay(std::span<const contracts::FlownPlace> path, const Geodetic& origin, bool stays) : stays_(stays) {
  if (path.empty()) return;
  lasts_s_ = path.back().seconds;
  const auto seen = [&](const Geodetic& at) { return From(origin, at); };
  std::size_t leg = 1;
  for (int step = 0;; ++step) {
    const double at_s = step * kStepS;
    while (leg < path.size() && path[leg].seconds < at_s) ++leg;
    if (leg >= path.size()) break;
    const Place from = seen(path[leg - 1].place), to = seen(path[leg].place);
    const double lasts_s = path[leg].seconds - path[leg - 1].seconds;
    const double share = lasts_s > 0.0 ? (at_s - path[leg - 1].seconds) / lasts_s : 1.0;
    places_.push_back({from.north_m + (to.north_m - from.north_m) * share, from.east_m + (to.east_m - from.east_m) * share,
                       from.up_m + (to.up_m - from.up_m) * share});
  }
  places_.push_back(seen(path.back().place));
  MeasureStretches();
}

FlownWay::Place FlownWay::From(const Geodetic& origin, const Geodetic& at) {
  return {(at.latitude_deg - origin.latitude_deg) * kMetresPerDegree,
          (at.longitude_deg - origin.longitude_deg) * EastOfDegree(origin), at.altitude_m};
}

Geodetic FlownWay::PlaceAfter(double distance_m, const Geodetic& here, const Geodetic& origin) const {
  if (places_.empty()) return here;
  const Place now = From(origin, here);
  double left_m = distance_m + std::hypot(now.north_m - places_.front().north_m, now.east_m - places_.front().east_m);
  Place at = places_.back();
  for (std::size_t next = 1; next < places_.size(); ++next) {
    const Place &from = places_[next - 1], &to = places_[next];
    const double length_m = std::hypot(to.north_m - from.north_m, to.east_m - from.east_m);
    if (left_m <= length_m) {
      const double share = length_m > 0.0 ? left_m / length_m : 0.0;
      at = {std::lerp(from.north_m, to.north_m, share), std::lerp(from.east_m, to.east_m, share),
            std::lerp(from.up_m, to.up_m, share)};
      break;
    }
    left_m -= length_m;
  }
  return {origin.latitude_deg + at.north_m / kMetresPerDegree, origin.longitude_deg + at.east_m / EastOfDegree(origin), at.up_m};
}

std::optional<OnTheWay> FlownWay::Passes(const Geodetic& place, const Geodetic& origin, double within_m, double beside_m) const {
  const Place it = From(origin, place);
  std::optional<OnTheWay> nearest;
  double flown_m = 0.0;
  for (std::size_t next = 1; next < places_.size() && flown_m <= within_m; ++next) {
    const Place &from = places_[next - 1], &to = places_[next];
    const double north = to.north_m - from.north_m, east = to.east_m - from.east_m, length_m = std::hypot(north, east);
    if (length_m < 1.0) continue;
    const double along_m =
        std::clamp(((it.north_m - from.north_m) * north + (it.east_m - from.east_m) * east) / length_m, 0.0, length_m);
    const double side_m =
        std::hypot(from.north_m + north * along_m / length_m - it.north_m, from.east_m + east * along_m / length_m - it.east_m);
    if (side_m < beside_m && (!nearest || side_m < nearest->beside_m)) {
      nearest = {flown_m + along_m, side_m, {north / length_m, east / length_m}};
    } else if (nearest) {
      break;  // it has come past
    }
    flown_m += length_m;
  }
  return nearest;
}

void FlownWay::MeasureStretches() {
  stretches_.clear();
  for (std::size_t at = 0; at < places_.size(); ++at) {
    const Place& p = places_[at];
    if (at % kStretch == 0) stretches_.push_back({p, p});
    Stretch& stretch = stretches_.back();
    stretch.low = {std::min(stretch.low.north_m, p.north_m), std::min(stretch.low.east_m, p.east_m),
                   std::min(stretch.low.up_m, p.up_m)};
    stretch.high = {std::max(stretch.high.north_m, p.north_m), std::max(stretch.high.east_m, p.east_m),
                    std::max(stretch.high.up_m, p.up_m)};
  }
}

const FlownWay::Place* FlownWay::At(std::ptrdiff_t step) const {
  if (step < std::ssize(places_)) return &places_[static_cast<std::size_t>(step)];
  return stays_ && !places_.empty() ? &places_.back() : nullptr;
}

double FlownWay::FasterFor(double speed_mps) const {
  std::size_t at = 1;
  while (at < places_.size() && std::hypot(places_[at].north_m - places_[at - 1].north_m,
                                           places_[at].east_m - places_[at - 1].east_m) >= speed_mps * kStepS) {
    ++at;
  }
  return static_cast<double>(at - 1) * kStepS;
}

double FlownWay::MeanSpeed(double seconds) const {
  const std::size_t until = std::min(places_.size(), static_cast<std::size_t>(std::max(1.0, seconds / kStepS)) + 1);
  double flown_m = 0.0;
  for (std::size_t at = 1; at < until; ++at) {
    flown_m += std::hypot(places_[at].north_m - places_[at - 1].north_m, places_[at].east_m - places_[at - 1].east_m);
  }
  return until > 1 ? flown_m / std::min(static_cast<double>(until - 1) * kStepS, lasts_s_) : 0.0;
}

std::array<double, 2> FlownWay::VelocityAt(double at_s) const {
  const auto step = static_cast<std::ptrdiff_t>(std::max(0.0, at_s) / kStepS);
  const Place* const from = At(step);
  const Place* const to = At(step + 1);
  if (!from || !to) return {0.0, 0.0};
  return {(to->north_m - from->north_m) / kStepS, (to->east_m - from->east_m) / kStepS};
}

std::optional<std::array<double, 3>> FlownWay::PlaceAt(double at_s) const {
  const Place* const place = At(static_cast<std::ptrdiff_t>(std::max(0.0, at_s) / kStepS));
  if (!place) return std::nullopt;
  return std::array<double, 3>{place->north_m, place->east_m, place->up_m};
}

FlownWay FlownWay::After(double seconds) const {
  FlownWay later = *this;
  if (places_.empty() || seconds <= 0.0) return later;
  const auto steps = static_cast<std::size_t>(std::lround(seconds / kStepS));
  later.places_.insert(later.places_.begin(), steps, places_.front());
  later.lasts_s_ += static_cast<double>(steps) * kStepS;
  later.MeasureStretches();
  return later;
}

FlownWay FlownWay::Slower(double loses_s, double until_s) const {
  const double lost_s = std::min(loses_s, until_s / 2.0);
  FlownWay slower = *this;
  if (places_.size() < 2 || lost_s < kStepS) return slower;
  const auto steps = static_cast<std::size_t>(std::lround(lost_s / kStepS));
  slower.places_.resize(places_.size() + steps);
  for (std::size_t at = 0; at < slower.places_.size(); ++at) {
    const double at_s = static_cast<double>(at) * kStepS;
    const double was_s = at_s < until_s ? at_s * (1.0 - lost_s / until_s) : at_s - lost_s;
    const double place = std::min(was_s / kStepS, static_cast<double>(places_.size() - 1));
    const auto before = std::min(static_cast<std::size_t>(place), places_.size() - 2);
    const double share = place - static_cast<double>(before);
    const Place &from = places_[before], &to = places_[before + 1];
    slower.places_[at] = {std::lerp(from.north_m, to.north_m, share), std::lerp(from.east_m, to.east_m, share),
                          std::lerp(from.up_m, to.up_m, share)};
  }
  slower.lasts_s_ += lost_s;
  slower.MeasureStretches();
  return slower;
}

FlownWay FlownWay::Until(double seconds) const {
  FlownWay part = *this;
  const auto steps = static_cast<std::size_t>(std::lround(std::max(0.0, seconds) / kStepS));
  if (steps + 1 < part.places_.size()) {
    part.places_.resize(steps + 1);
    part.lasts_s_ = static_cast<double>(steps) * kStepS;
    part.MeasureStretches();
  }
  part.stays_ = true;
  return part;
}

double MeetsIn(const FlownWay& own, const FlownWay& other, const AirLimits& limits) {
  const auto last = static_cast<std::ptrdiff_t>(limits.horizon_s / kStepS);
  for (std::ptrdiff_t i = 0; i <= last; ++i) {
    const FlownWay::Place* const a = own.At(i);
    if (!a) break;
    const auto slack =
        static_cast<std::ptrdiff_t>(std::ceil(limits.slack_s / kStepS + limits.slack_growth * static_cast<double>(i)));
    for (std::ptrdiff_t j = std::max<std::ptrdiff_t>(0, i - slack); j <= std::min(last, i + slack); ++j) {
      const FlownWay::Place* const b = other.At(j);
      if (!b) break;
      const double north = a->north_m - b->north_m, east = a->east_m - b->east_m;
      if (std::abs(a->up_m - b->up_m) < limits.vertical_m &&
          north * north + east * east < limits.horizontal_m * limits.horizontal_m) {
        return static_cast<double>(i) * kStepS;
      }
    }
    if (i >= std::ssize(own.places_) && i - slack >= std::ssize(other.places_)) break;  // both stand from here on
  }
  return std::numeric_limits<double>::infinity();
}

double NearnessOf(const FlownWay& own, const FlownWay& other, const AirLimits& limits) {
  constexpr int kParts = 8;         // of a step, when they are near each other: they may pass within a second
  constexpr double kNear = 4.0;     // of the limits
  constexpr double kNearest = 5.0;  // seconds for which the nearest moment counts once more
  const auto last = static_cast<std::ptrdiff_t>(limits.horizon_s / kStepS);
  double lasts = 0.0, worst = 0.0;
  // From the other to it, as a share of the limits. The square of what is missing to them.
  const auto missing = [](const FlownWay::Place& apart) {
    const double room = std::max(std::hypot(apart.north_m, apart.east_m), std::abs(apart.up_m));
    return room < 1.0 ? (1.0 - room) * (1.0 - room) : 0.0;
  };
  const auto is_near = [](const FlownWay::Place& apart) {
    return std::max(std::hypot(apart.north_m, apart.east_m), std::abs(apart.up_m)) < kNear;
  };
  std::optional<FlownWay::Place> before;
  for (std::ptrdiff_t i = 0; i <= last; ++i) {
    const FlownWay::Place *const a = own.At(i), *const b = other.At(i);
    if (!a || !b) break;
    const FlownWay::Place apart{(a->north_m - b->north_m) / limits.horizontal_m, (a->east_m - b->east_m) / limits.horizontal_m,
                                (a->up_m - b->up_m) / limits.vertical_m};
    if (before && (is_near(*before) || is_near(apart))) {
      for (int part = 1; part <= kParts; ++part) {
        const double share = static_cast<double>(part) / kParts;
        const double missed =
            missing({std::lerp(before->north_m, apart.north_m, share), std::lerp(before->east_m, apart.east_m, share),
                     std::lerp(before->up_m, apart.up_m, share)});
        lasts += missed * kStepS / kParts;
        worst = std::max(worst, missed);
      }
    }
    before = apart;
  }
  return lasts + kNearest * worst;
}

FlownWay FlownWay::ToTheRight(const RightSide& moves) const {
  FlownWay moved = *this;
  for (std::size_t at = 0; at < places_.size(); ++at) {
    const double at_s = static_cast<double>(at) * kStepS;
    const double over_m = kMovesOverMps * std::min(at_s, std::max(0.0, moves.until_s));
    const double back_m = kMovesOverMps * std::max(0.0, at_s - std::max(0.0, moves.until_s));
    const double there_m = std::max(0.0, moves.now_m + std::clamp(moves.right_m - moves.now_m, -over_m, over_m) - back_m);
    const double foreseen_m = moves.now_m * std::max(0.0, 1.0 - at_s / moves.back_s);
    const auto [north, east] = VelocityAt(at_s);
    const double aside = (there_m - foreseen_m) / std::max(1.0, std::hypot(north, east));
    moved.places_[at].north_m -= aside * east;
    moved.places_[at].east_m += aside * north;
  }
  moved.MeasureStretches();
  return moved;
}

double ApartFrom(const FlownWay& own, const FlownWay& other, const AirLimits& limits) {
  constexpr int kParts = 8;  // of a step: they may pass within a second
  const auto last = static_cast<std::ptrdiff_t>(limits.horizon_s / kStepS);
  double nearest_m = std::numeric_limits<double>::infinity();
  std::optional<FlownWay::Place> before;
  for (std::ptrdiff_t i = 0; i <= last; ++i) {
    const FlownWay::Place *const a = own.At(i), *const b = other.At(i);
    if (!a || !b) break;
    const FlownWay::Place apart{a->north_m - b->north_m, a->east_m - b->east_m, a->up_m - b->up_m};
    for (int part = 1; before && part <= kParts; ++part) {
      const double share = static_cast<double>(part) / kParts;
      if (std::abs(std::lerp(before->up_m, apart.up_m, share)) >= limits.vertical_m) continue;
      nearest_m = std::min(nearest_m, std::hypot(std::lerp(before->north_m, apart.north_m, share),
                                                 std::lerp(before->east_m, apart.east_m, share)));
    }
    before = apart;
  }
  return nearest_m;
}

bool PassesAlong(const FlownWay& own, const FlownWay& other, double meets_s, double past_m) {
  const auto along = [&](double at_s) {
    const auto [north, east] = own.VelocityAt(at_s);
    const auto [their_north, their_east] = other.VelocityAt(at_s);
    const double speed_mps = std::hypot(north, east);
    const double their_mps = std::hypot(their_north, their_east);
    if (their_mps < std::max(kStandsMps, kHardlyMoves * speed_mps)) return true;
    const double same = (north * their_north + east * their_east) / std::max(1.0, speed_mps * their_mps);
    const double line = std::cos(kSameLineDeg * std::numbers::pi / 180.0);
    return same < -line || (same > line && speed_mps > their_mps);
  };
  if (!along(meets_s)) return false;
  const auto [north, east] = own.VelocityAt(meets_s);
  const auto [their_north, their_east] = other.VelocityAt(meets_s);
  return along(meets_s + past_m / std::max(1.0, std::hypot(north - their_north, east - their_east)));
}

double WayToLane(const FlownWay& own, const FlownWay& other, const AirLimits& limits) {
  constexpr double kPartM = 25.0;
  using Place = FlownWay::Place;
  const auto seen = [&](const FlownWay& way) {
    return std::min(way.places_.size(), static_cast<std::size_t>(limits.horizon_s / kStepS) + 1);
  };
  const std::size_t lane = seen(other);
  const auto in_the_lane = [&](const Place& here) {
    for (std::size_t at = 1; at < lane; ++at) {
      const Place &from = other.places_[at - 1], &to = other.places_[at];
      const double north_m = to.north_m - from.north_m, east_m = to.east_m - from.east_m;
      const double squared = north_m * north_m + east_m * east_m;
      const double share = squared > 0.0 ? std::clamp(((here.north_m - from.north_m) * north_m + (here.east_m - from.east_m) * east_m) / squared, 0.0, 1.0)
                                         : 0.0;
      if (std::hypot(here.north_m - from.north_m - share * north_m, here.east_m - from.east_m - share * east_m) < limits.horizontal_m &&
          std::abs(here.up_m - from.up_m - share * (to.up_m - from.up_m)) < limits.vertical_m) {
        return true;
      }
    }
    return false;
  };
  double way_m = 0.0;
  for (std::size_t at = 1; at < seen(own); ++at) {
    const Place &from = own.places_[at - 1], &to = own.places_[at];
    const double length_m = std::hypot(to.north_m - from.north_m, to.east_m - from.east_m);
    const int parts = std::max(1, static_cast<int>(std::ceil(length_m / kPartM)));
    for (int part = 0; part < parts; ++part) {
      const double share = static_cast<double>(part) / parts;
      if (in_the_lane({from.north_m + share * (to.north_m - from.north_m), from.east_m + share * (to.east_m - from.east_m),
                       from.up_m + share * (to.up_m - from.up_m)})) {
        return way_m + share * length_m;
      }
    }
    way_m += length_m;
  }
  return std::numeric_limits<double>::infinity();
}

TurnGap GapBetween(const FlownWay& first, const FlownWay& second, const AirLimits& limits, bool with_stays) {
  TurnGap gap;
  const double limit_m2 = limits.horizontal_m * limits.horizontal_m;
  const auto last = static_cast<std::size_t>(limits.horizon_s / kStepS);
  const std::size_t first_end = std::min(first.places_.size(), last + 1), second_end = std::min(second.places_.size(), last + 1);
  const auto close = [&](const FlownWay::Place& one, const FlownWay::Place& other) {
    const double north = one.north_m - other.north_m, east = one.east_m - other.east_m;
    return std::abs(one.up_m - other.up_m) < limits.vertical_m && north * north + east * east < limit_m2;
  };
  // They are there at the same time when the second one begins this long after the first.
  const auto after_s = [](std::size_t i, std::size_t j) { return (static_cast<double>(i) - static_cast<double>(j)) * kStepS; };
  const auto slack_s = [&](std::size_t i, std::size_t j) {
    return limits.slack_s + limits.slack_growth * kStepS * static_cast<double>(std::max(i, j));
  };
  for (std::size_t a = 0; a * kStretch < first_end; ++a) {
    for (std::size_t b = 0; b * kStretch < second_end; ++b) {
      const FlownWay::Stretch &p = first.stretches_[a], &q = second.stretches_[b];
      if (FarApart(p.low.up_m, p.high.up_m, q.low.up_m, q.high.up_m, limits.vertical_m) ||
          FarApart(p.low.north_m, p.high.north_m, q.low.north_m, q.high.north_m, limits.horizontal_m) ||
          FarApart(p.low.east_m, p.high.east_m, q.low.east_m, q.high.east_m, limits.horizontal_m)) {
        continue;
      }
      for (std::size_t i = a * kStretch; i < std::min(first_end, (a + 1) * kStretch); ++i) {
        for (std::size_t j = b * kStretch; j < std::min(second_end, (b + 1) * kStretch); ++j) {
          if (!close(first.places_[i], second.places_[j])) continue;
          const double after = after_s(i, j), slack = slack_s(i, j);
          gap.until_s = std::min(gap.until_s, after - slack);
          gap.from_s = std::max(gap.from_s, after + slack);
          if (std::abs(after) <= slack) gap.meets_s = std::min(gap.meets_s, static_cast<double>(j) * kStepS);
        }
      }
    }
  }
  // Of one that is in the way when the view ends nobody could tell how much later the other one has to come.
  if (const auto on = static_cast<std::size_t>(limits.follows_on_s / kStepS); on > 0 && !std::isinf(gap.meets_s)) {
    bool in_the_way = true;
    for (std::size_t i = first_end; in_the_way && i < std::min(first.places_.size(), last + 1 + on); ++i) {
      in_the_way = false;
      for (std::size_t j = 0; j < second_end; ++j) {
        if (!close(first.places_[i], second.places_[j])) continue;
        in_the_way = true;
        gap.from_s = std::max(gap.from_s, after_s(i, j) + slack_s(i, j));
      }
    }
    in_the_way = true;
    for (std::size_t j = second_end; in_the_way && j < std::min(second.places_.size(), last + 1 + on); ++j) {
      in_the_way = false;
      for (std::size_t i = 0; i < first_end; ++i) {
        if (!close(first.places_[i], second.places_[j])) continue;
        in_the_way = true;
        gap.until_s = std::min(gap.until_s, after_s(i, j) - slack_s(i, j));
      }
    }
  }
  constexpr double kNever = std::numeric_limits<double>::infinity();
  if (with_stays && first.stays_ && first.places_.size() <= last) {
    const std::size_t i = first.places_.size() - 1;
    for (std::size_t j = 0; j < second_end; ++j) {
      if (!close(first.places_[i], second.places_[j])) continue;
      gap = {std::min(gap.until_s, after_s(i, j) - slack_s(i, j)), kNever, gap.meets_s};
      if (after_s(i, j) <= slack_s(i, j)) gap.meets_s = std::min(gap.meets_s, static_cast<double>(j) * kStepS);
    }
  }
  if (with_stays && second.stays_ && second.places_.size() <= last) {
    const std::size_t j = second.places_.size() - 1;
    for (std::size_t i = 0; i < first_end; ++i) {
      if (!close(first.places_[i], second.places_[j])) continue;
      gap = {-kNever, std::max(gap.from_s, after_s(i, j) + slack_s(i, j)), gap.meets_s};
      if (after_s(i, j) >= -slack_s(i, j)) gap.meets_s = std::min(gap.meets_s, static_cast<double>(std::max(i, j)) * kStepS);
    }
  }
  return gap;
}

}  // namespace aerodt::engine::simulation
