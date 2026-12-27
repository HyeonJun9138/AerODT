#include "aerodt/solutions/aam/mission/departure_conflict.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <map>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using engine::contracts::DescentInSight;
using engine::contracts::FlightInSight;
using engine::contracts::Geodetic;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::CeilToInteger;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using models::FlightStage;

struct Offset {
  double north{};
  double east{};
  double up{};

  [[nodiscard]] double Level() const { return Hypot(north, east); }
};

// Metres from one place to another, with the length of a degree of longitude at one latitude for all of them.
class FlatEarth {
 public:
  explicit FlatEarth(double latitude_deg) : east_m_(kMetresPerDegree * std::cos(Radians(latitude_deg))) {}
  [[nodiscard]] Offset Between(const Geodetic& a, const Geodetic& b) const {
    return {(b.latitude_deg - a.latitude_deg) * kMetresPerDegree, (b.longitude_deg - a.longitude_deg) * east_m_,
            b.altitude_m - a.altitude_m};
  }

 private:
  double east_m_;
};

// The part of [low, high] in which something that changes by `rate`, never 0, lies between the two limits.
void Narrow(double& low, double& high, double to_first_limit, double to_second_limit, double rate) {
  const double first = to_first_limit / rate;
  const double second = to_second_limit / rate;
  low = MaxOf(low, second < first ? second : first);
  high = MinOf(high, second < first ? first : second);
}

// A leg of the climb, seen from its beginning.
struct ClimbLeg {
  double from_s{};
  double to_s{};
  Offset start;
  Offset run;
  double length_m{};
};

}  // namespace

std::string_view NameOf(DepartureRisk risk) {
  switch (risk) {
    case DepartureRisk::kClimbMerge:
      return "climb_merge";
    case DepartureRisk::kArrivalFix:
      return "arrival_fix";
    case DepartureRisk::kApproachCrossing:
      return "approach_crossing";
    case DepartureRisk::kEntryMerge:
      return "entry_merge";
    case DepartureRisk::kPadMerge:
      return "pad_merge";
    case DepartureRisk::kSharedLeg:
      return "shared_leg";
    case DepartureRisk::kRouteCrossing:
      return "route_crossing";
  }
  return "";
}

// ---- an arrival that comes down beside the pad -------------------------------------------------------------------------

bool HasGapAtBay(std::span<const TimedPoint> climb, std::span<const Geodetic> approach,
                 const std::optional<std::array<double, 3>>& velocity_ned_mps, const PilotPolicy& policy) {
  if (approach.size() != 4 || climb.size() < 3 || !velocity_ned_mps) return false;
  const double horizontal = policy.traffic_horizontal_m;
  const double speed = policy.approach_horizontal_speed_mps;
  const double guard = policy.traffic_clear_s;
  const double margin = policy.traffic_lookahead_s;
  const Geodetic& origin = climb[0].place;
  const FlatEarth earth(origin.latitude_deg);
  std::array<Offset, 4> points;
  std::ranges::transform(approach, points.begin(), [&](const Geodetic& point) { return earth.Between(origin, point); });

  const double north = points[1].north - points[0].north;
  const double east = points[1].east - points[0].east;
  const double first_m = Hypot(north, east);
  if (first_m < horizontal || MinOf(MinOf(MinOf(horizontal, speed), guard), margin) <= 0.0) return false;
  const auto& velocity = *velocity_ned_mps;
  const double closing = (north * velocity[0] + east * velocity[1]) / first_m;
  if (!std::isfinite(closing) || closing <= 0.0) return false;
  const double slow = MinOf(closing, speed);
  const double fast = MaxOf(Hypot(velocity[0], velocity[1]), speed);

  std::vector<ClimbLeg> legs;
  for (std::size_t at = 1; at < climb.size(); ++at) {
    ClimbLeg& leg = legs.emplace_back();
    leg.from_s = climb[at - 1].seconds;
    leg.to_s = climb[at].seconds;
    leg.start = earth.Between(origin, climb[at - 1].place);
    const Offset end = earth.Between(origin, climb[at].place);
    leg.run = {end.north - leg.start.north, end.east - leg.start.east, 0.0};
    leg.length_m = leg.run.Level();
  }
  // Each sample of the arrival stands for half a step on either side: distance and time are widened by that. The disk it covers
  // is projected on every leg of the climb, which gives the first and the last time at which the departure is inside.
  double travelled = 0.0;
  for (std::size_t k = 0; k + 1 < points.size(); ++k) {
    const Offset& a = points[k];
    const Offset& b = points[k + 1];
    const double length = Hypot(b.north - a.north, b.east - a.east);
    const auto steps = std::max<std::int64_t>(1, CeilToInteger(length / (horizontal / 10.0)));
    const auto count = static_cast<double>(steps);
    const double extra = length / (2.0 * count);
    for (std::int64_t step = 0; step <= steps; ++step) {
      const auto i = static_cast<double>(step);
      const double gone = travelled + length * i / count;
      for (const ClimbLeg& leg : legs) {
        const double n = a.north + (b.north - a.north) * i / count - leg.start.north;
        const double e = a.east + (b.east - a.east) * i / count - leg.start.east;
        const double span = leg.length_m;
        const double along = span != 0.0 ? (n * leg.run.north + e * leg.run.east) / span : 0.0;
        const double left = Power(horizontal + extra, 2) - (n * n + e * e - along * along);
        if (left < 0.0) continue;
        const double reach = std::sqrt(left);
        if (along + reach < 0.0 || along - reach > span) continue;
        const double lasts = leg.to_s - leg.from_s;
        if (k < 2) {
          const double enters = span != 0.0 ? leg.from_s + lasts * MaxOf(0.0, (along - reach) / span) : leg.from_s;
          if (enters <= (gone + extra) / slow + guard) return false;
        } else {
          const double leaves = span != 0.0 ? leg.from_s + lasts * MinOf(1.0, (along + reach) / span) : leg.to_s;
          if (leaves + margin >= (gone - extra) / fast) return false;
        }
      }
    }
    travelled += length;
  }
  return true;
}

bool ApproachReachesClimb(std::span<const Geodetic> climb, std::span<const Geodetic> approach,
                          const std::optional<double>& heading_deg, double speed_mps, double horizontal_m, double vertical_m,
                          double horizon_s) {
  if (climb.size() < 3 || approach.empty()) return false;
  const Geodetic& base = climb[0];
  const Geodetic& top = climb[1];
  const Geodetic& here = approach[0];
  const FlatEarth earth(top.latitude_deg);
  const Offset lane = earth.Between(base, climb.back());
  const Offset arrival = earth.Between(base, here);
  const double distance = arrival.Level();
  const double length = lane.Level();
  // A slow arrival near the top may stop there, also while it turns.
  const bool near_top =
      std::abs(here.altitude_m - top.altitude_m) < vertical_m && distance < horizontal_m + horizon_s * speed_mps;
  if (!near_top) {
    if (length < 1.0 || distance > horizontal_m + horizon_s * speed_mps) return false;
    if (std::abs(arrival.north * lane.east - arrival.east * lane.north) > horizontal_m * length ||
        arrival.north * lane.north + arrival.east * lane.east <= 0.0) {
      return false;
    }
    const double bearing = Radians(heading_deg.value_or(0.0));
    if (lane.north * std::cos(bearing) + lane.east * std::sin(bearing) > -0.98 * length) {
      // While it turns at the entry it still has the heading of its cruise: the next leg says whether it comes down this lane.
      if (approach.size() < 2) return false;
      const Offset next = earth.Between(here, approach[1]);
      const double leg = next.Level();
      if (leg < 1.0 || lane.north * next.north + lane.east * next.east > -0.98 * length * leg) return false;
    }
  }
  return ApproachCrossesClimb(climb, approach, horizontal_m, vertical_m);
}

// The approach is sampled at half the two distances, and every sample is projected on the part of each leg of the climb whose
// heights are too close to it. A leg may be vertical.
bool ApproachCrossesClimb(std::span<const Geodetic> climb, std::span<const Geodetic> approach, double horizontal_m,
                          double vertical_m) {
  if (climb.empty() || approach.empty() || horizontal_m <= 0.0 || vertical_m <= 0.0) return false;
  const FlatEarth earth(climb[0].latitude_deg);
  const auto local = [&](const Geodetic& point) {
    Offset place = earth.Between(climb[0], point);
    place.up = point.altitude_m;
    return place;
  };
  struct Leg {
    Offset start;
    Offset run;
    double square_m2{};
  };
  std::vector<Leg> legs;
  for (std::size_t at = 1; at < climb.size(); ++at) {
    const Offset start = local(climb[at - 1]);
    const Offset end = local(climb[at]);
    const Offset run{end.north - start.north, end.east - start.east, end.up - start.up};
    legs.push_back({start, run, MaxOf(1.e-9, run.north * run.north + run.east * run.east)});
  }
  const auto too_close = [&](const Offset& at) {
    return std::ranges::any_of(legs, [&](const Leg& leg) {
      double low = 0.0;
      double high = 1.0;
      if (std::abs(leg.run.up) > 1.e-8) {
        Narrow(low, high, at.up - leg.start.up - vertical_m, at.up - leg.start.up + vertical_m, leg.run.up);
      } else if (std::abs(at.up - leg.start.up) >= vertical_m) {
        return false;
      }
      if (high <= low) return false;
      const double t =
          MaxOf(low, MinOf(high, ((at.north - leg.start.north) * leg.run.north + (at.east - leg.start.east) * leg.run.east) /
                                     leg.square_m2));
      return Hypot(at.north - leg.start.north - leg.run.north * t, at.east - leg.start.east - leg.run.east * t) < horizontal_m;
    });
  };
  Offset a = local(approach[0]);
  if (too_close(a)) return true;
  for (const Geodetic& point : approach.subspan(1)) {
    const Offset b = local(point);
    const Offset run{b.north - a.north, b.east - a.east, b.up - a.up};
    const auto steps =
        std::max<std::int64_t>(1, CeilToInteger(2.0 * MaxOf(run.Level() / horizontal_m, std::abs(run.up) / vertical_m)));
    const auto count = static_cast<double>(steps);
    for (std::int64_t step = 1; step <= steps; ++step) {
      const auto i = static_cast<double>(step);
      if (too_close({a.north + run.north * i / count, a.east + run.east * i / count, a.up + run.up * i / count})) return true;
    }
    a = b;
  }
  return false;
}

// ---- two paths in time -------------------------------------------------------------------------------------------------

namespace {

class PathPair {
 public:
  PathPair(std::span<const TimedPoint> own, std::span<const TimedPoint> other, const PathRules& rules)
      : own_(own), other_(other), rules_(rules), earth_(own[0].place.latitude_deg) {
    common_fix_ = rules.shared_entry && Near(own.back().place, other.back().place);
    // One stream of arrivals from different origins has the whole spacing at its entry already: the margin is not added again.
    leg_gap_s_ = common_fix_ && !rules.same_origin ? rules.spacing_s : rules.spacing_s + rules.merge_margin_s;
  }

  [[nodiscard]] std::optional<DepartureRisk> Risk() const {
    const double entry_gap_s = std::abs(own_.back().seconds - other_.back().seconds);
    if (common_fix_ && entry_gap_s < rules_.spacing_s) return DepartureRisk::kEntryMerge;
    if (rules_.shared_entry && !common_fix_ && rules_.touchdown_gap_s && std::abs(*rules_.touchdown_gap_s) < rules_.spacing_s) {
      return DepartureRisk::kPadMerge;
    }
    if (StopsAtClimbExit()) return DepartureRisk::kArrivalFix;
    if (SharesLeg()) return DepartureRisk::kSharedLeg;
    if (rules_.cruise_speed_mps > 0.0 && (!rules_.shared_entry || rules_.climbing)) {
      if (const auto risk = Merges()) return risk;
    }
    if (Crosses()) return DepartureRisk::kRouteCrossing;
    return std::nullopt;
  }

 private:
  [[nodiscard]] bool Near(const Geodetic& a, const Geodetic& b) const {
    const Offset apart = earth_.Between(a, b);
    return std::abs(apart.up) < rules_.vertical_m && apart.Level() < rules_.horizontal_m;
  }

  // The other one may stop at the very point where the departure turns its rotors forward. A crossing in one moment misses that.
  [[nodiscard]] bool StopsAtClimbExit() const {
    if (!rules_.climb_exit || !Near(*rules_.climb_exit, other_.back().place)) return false;
    const auto passes =
        std::ranges::find_if(own_, [this](const TimedPoint& point) { return SamePlace(point.place, *rules_.climb_exit); });
    return passes != own_.end() && std::abs(passes->seconds - other_.back().seconds) < rules_.spacing_s;
  }

  [[nodiscard]] bool SharesLeg() const {
    for (std::size_t i = 0; i + 1 < own_.size(); ++i) {
      const auto& [ta, a] = own_[i];
      const auto& [tb, b] = own_[i + 1];
      if (earth_.Between(a, b).Level() < rules_.horizontal_m) continue;
      for (std::size_t j = 0; j + 1 < other_.size(); ++j) {
        const auto& [tc, c] = other_[j];
        const auto& [td, d] = other_[j + 1];
        if (MinOf(std::abs(ta - tc), std::abs(tb - td)) < leg_gap_s_ && Near(a, c) && Near(b, d)) return true;
      }
    }
    return false;
  }

  // One of two tracks that merge may have a point more in its turn. So two common points in the same order are looked for, also
  // when they are not neighbours. A single common point is a crossing and needs both of them there at once.
  [[nodiscard]] std::optional<DepartureRisk> Merges() const {
    std::map<std::pair<std::size_t, std::size_t>, std::pair<double, double>> common;
    for (std::size_t i = 0; i < own_.size(); ++i) {
      const auto& [ta, a] = own_[i];
      for (std::size_t j = 0; j < other_.size(); ++j) {
        const auto& [tb, b] = other_[j];
        if (!Near(a, b)) continue;
        for (const std::size_t step : {std::size_t{1}, std::size_t{2}}) {
          for (const std::size_t advance : {std::size_t{1}, std::size_t{2}}) {
            if (step > i || advance > j) continue;
            const auto previous = common.find({i - step, j - advance});
            if (previous == common.end()) continue;
            if (earth_.Between(own_[i - step].place, a).Level() < rules_.horizontal_m) continue;
            if (rules_.climbing && ChangesHeight(j)) return DepartureRisk::kSharedLeg;
            if (rules_.shared_entry) continue;
            const auto [first, second] = previous->second;
            const double earliest = earth_.Between(other_[0].place, b).Level() / rules_.cruise_speed_mps;
            if (MinOf(std::abs(first - second), std::abs(ta - tb)) < leg_gap_s_ || (earliest <= ta && ta < tb)) {
              return DepartureRisk::kSharedLeg;
            }
          }
        }
        common[{i, j}] = {ta, tb};
      }
    }
    // A short way out can end on the last turn of an arrival. An aircraft that waits there does not get out of that turn.
    if (!rules_.climb_exit || rules_.shared_entry) return std::nullopt;
    for (const auto& [at, times] : common) {
      const auto [i, j] = at;
      if (i == own_.size() - 1 && j + 1 < other_.size() && std::abs(own_[i].seconds - other_[j].seconds) < leg_gap_s_) {
        return DepartureRisk::kArrivalFix;
      }
    }
    return std::nullopt;
  }

  // Much up and down before the merge makes its time uncertain: it is judged again in level flight.
  [[nodiscard]] bool ChangesHeight(std::size_t last) const {
    double low = other_[0].place.altitude_m;
    double high = low;
    for (const TimedPoint& point : other_.first(last + 1)) {
      low = MinOf(low, point.place.altitude_m);
      high = MaxOf(high, point.place.altitude_m);
    }
    return high - low > 2 * rules_.vertical_m;
  }

  // Walks along both paths once. Only the time in which the heights are too close counts, also in a climb through a crossing.
  [[nodiscard]] bool Crosses() const {
    std::size_t i = 0;
    std::size_t j = 0;
    while (i + 1 < own_.size() && j + 1 < other_.size()) {
      const auto& [ta, a] = own_[i];
      const auto& [tb, b] = own_[i + 1];
      const auto& [tc, c] = other_[j];
      const auto& [td, d] = other_[j + 1];
      if (tb <= td) ++i;
      if (td <= tb) ++j;
      const double start = MaxOf(ta, tc);
      const double end = MinOf(tb, td);
      if (end <= start) continue;
      const Offset own = PerSecond(earth_.Between(a, b), tb - ta);
      const Offset other = PerSecond(earth_.Between(c, d), td - tc);
      const Offset apart = earth_.Between(a, c);
      const auto at_start = [&](double x, double u, double v) { return x + (start - tc) * v - (start - ta) * u; };
      const double n = at_start(apart.north, own.north, other.north);
      const double e = at_start(apart.east, own.east, other.east);
      const double z = at_start(apart.up, own.up, other.up);
      const Offset drift{other.north - own.north, other.east - own.east, other.up - own.up};
      double low = 0.0;
      double high = end - start;
      if (std::abs(drift.up) > 1e-8) {
        Narrow(low, high, -rules_.vertical_m - z, rules_.vertical_m - z, drift.up);
      } else if (std::abs(z) >= rules_.vertical_m) {
        continue;
      }
      if (low >= high) continue;
      const double nearest =
          -(n * drift.north + e * drift.east) / MaxOf(1e-9, drift.north * drift.north + drift.east * drift.east);
      const double t = MaxOf(low, MinOf(high, nearest));
      if (Hypot(n + t * drift.north, e + t * drift.east) < rules_.horizontal_m) return true;
    }
    return false;
  }
  [[nodiscard]] static Offset PerSecond(const Offset& way, double seconds) {
    return {way.north / seconds, way.east / seconds, way.up / seconds};
  }

  std::span<const TimedPoint> own_;
  std::span<const TimedPoint> other_;
  const PathRules& rules_;
  FlatEarth earth_;
  bool common_fix_{};  // they enter the destination at one place
  double leg_gap_s_{};
};

}  // namespace

std::optional<DepartureRisk> RiskBetween(std::span<const TimedPoint> own, std::span<const TimedPoint> other,
                                         const PathRules& rules) {
  if (own.size() < 2 || other.size() < 2) return std::nullopt;
  return PathPair(own, other, rules).Risk();
}

// ---- one departure and everybody else ----------------------------------------------------------------------------------

bool DepartureOutlook::MeetsDescent(const DescentInSight& descent) const {
  return ApproachReachesClimb(descent.climb, descent.way, descent.heading_deg, policy_.approach_horizontal_speed_mps,
                              policy_.traffic_horizontal_m, policy_.traffic_vertical_m, descent.entry_spacing_s);
}

bool DepartureOutlook::LeavesBehind(const DescentInSight& descent) const {
  if (!descent.to_bay || !descent.to_bay->velocity_ned_mps) return false;
  const auto& [route, takeoff_index, heading_deg] = descent.to_bay->departure;
  const auto climb = std::ranges::find_if(route->phases, [](const auto& phase) { return phase->stage == FlightStage::kClimb; });
  EtaObservation observed;
  observed.first_index = takeoff_index;
  observed.heading_deg = heading_deg;
  observed.end_index = climb - route->phases.begin() + 1;
  const std::vector<TimedPoint> path = TimedPath(*route, policy_, models_.TimingOf(route->flight_model), observed, start_);
  return HasGapAtBay(path, descent.way, descent.to_bay->velocity_ned_mps, policy_);
}

std::optional<DepartureRisk> DepartureOutlook::RiskWith(const FlightInSight& flight, bool inbound) {
  const Route& departure = *flight.departure.route;
  if (!own_) {
    EtaObservation observed;
    observed.first_index = flight.departure.takeoff_index;
    observed.heading_deg = flight.departure.heading_deg;
    own_ = PathOf(departure, observed);
  }
  const std::vector<TimedPoint> path = PathOf(*flight.route, flight.observed);
  PathRules rules{.horizontal_m = policy_.traffic_horizontal_m,
                  .vertical_m = policy_.traffic_vertical_m,
                  .spacing_s = flight.entry_spacing_s,
                  .shared_entry = flight.shared_entry,
                  .merge_margin_s = policy_.traffic_lookahead_s,
                  .climb_exit = inbound ? std::optional(climb_end_) : std::nullopt,
                  .same_origin = flight.same_origin,
                  .touchdown_gap_s = std::nullopt,
                  .cruise_speed_mps = policy_.max_speed_mps,
                  .climbing = false};
  const FlightStage stage = flight.route->phases.at(static_cast<std::size_t>(flight.observed.first_index))->stage;
  rules.climbing = stage == FlightStage::kTakeoff || stage == FlightStage::kClimb;
  if (flight.shared_entry && flight.same_fato && !path.empty() && !own_->empty()) {
    rules.touchdown_gap_s =
        own_->back().seconds - path.back().seconds + DescentSeconds(departure) - DescentSeconds(*flight.route);
  }
  return RiskBetween(*own_, path, rules);
}

std::vector<TimedPoint> DepartureOutlook::PathOf(const Route& route, const EtaObservation& observed) const {
  return EntryPath(route, policy_, models_.TimingOf(route.flight_model), observed);
}

double DepartureOutlook::DescentSeconds(const Route& route) const {
  EtaObservation observed;
  observed.first_index = static_cast<std::int64_t>(route.descent_index.value());
  observed.end_index = static_cast<std::int64_t>(route.landing_index.value()) + 1;
  return RemainingSeconds(route, policy_, models_.TimingOf(route.flight_model), observed);
}

}  // namespace aerodt::solutions::aam::mission
