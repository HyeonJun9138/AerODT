#include "aerodt/engine/simulation/route_airspace.hpp"

#include <algorithm>
#include <cmath>
#include <map>
#include <stdexcept>
#include <string>
#include <tuple>

#include "aerodt/engine/simulation/route_surface.hpp"
#include "aerodt/engine/simulation/route_traffic.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

namespace {

constexpr double kSameMomentS = 1e-6;
constexpr double kTouchingS = 1e-7;

}  // namespace

std::string_view NameOf(WaitReason reason) {
  static constexpr std::array<std::string_view, 6> kNames{"aircraft_turnaround", "arrival_fato", "corridor",
                                                          "departure_fato",      "ground_taxi",  "stand"};
  return kNames[static_cast<std::size_t>(reason)];
}

std::optional<WaitReason> WaitReasonNamed(std::string_view name) {
  for (const WaitReason reason : kWaitReasons)
    if (NameOf(reason) == name) return reason;
  return std::nullopt;
}

// ----------------------------------------------------------------------------------------------------------- the calendar

double ReservationCalendar::Earliest(double at_s, double duration_s, int direction, double gap_s) const {
  // A preceding flight can only constrain a candidate inside this bound.
  auto run = std::lower_bound(runs_.begin(), runs_.end(), at_s - longest_span_s_ - gap_s,
                              [](const Reservation& one, double enter_s) { return one.enter_s < enter_s; });
  for (; run != runs_.end(); ++run) {
    const double apart = MaxOf(gap_s, run->headway_s);
    double before, after;
    if (direction != 0 && direction == run->direction) {
      // Check both ends: the follower cannot catch or overtake a slower leader between them at constant segment speeds.
      before = MinOf(run->enter_s - apart, run->leave_s - duration_s - apart);
      after = MaxOf(run->enter_s + apart, run->leave_s - duration_s + apart);
    } else {
      before = run->enter_s - duration_s - apart;
      after = run->leave_s + apart;
    }
    if (at_s <= before + kTouchingS) {
      // Later bookings may have a larger headway.
      if (run->enter_s > at_s + duration_s + gap_s + longest_span_s_) break;
    } else if (at_s < after - kTouchingS) {
      at_s = after;
    }
  }
  return at_s;
}

Reservation ReservationCalendar::Add(double at_s, double duration_s, int direction, double gap_s) {
  const Reservation run{at_s, at_s + duration_s, direction, gap_s};
  runs_.insert(std::upper_bound(runs_.begin(), runs_.end(), run), run);
  longest_span_s_ = MaxOf(longest_span_s_, duration_s + gap_s);
  return run;
}

void ReservationCalendar::Remove(const Reservation& reservation) {
  const auto held = std::lower_bound(runs_.begin(), runs_.end(), reservation);
  if (held == runs_.end() || *held != reservation) throw std::out_of_range("this calendar does not hold that reservation");
  runs_.erase(held);
}

double ReservationCalendar::BusyS(double start_s, double end_s) const {
  double total_s = 0.0, accounted_s = start_s;
  for (const Reservation& run : runs_) {
    if (run.enter_s >= end_s) break;
    const double stop_s = MinOf(end_s, run.leave_s);
    total_s += MaxOf(0.0, stop_s - MaxOf(run.enter_s, accounted_s));
    accounted_s = MaxOf(accounted_s, stop_s);
  }
  return total_s;
}

double SettleClaims(double start_s, std::span<const ReservationClaim> claims, WaitReasons& reasons) {
  while (true) {
    const double previous_s = start_s;
    for (const ReservationClaim& claim : claims) {
      const double allowed_s =
          claim.calendar->Earliest(start_s + claim.offset_s, claim.duration_s, claim.direction, claim.gap_s) - claim.offset_s;
      if (allowed_s > start_s + kSameMomentS) {
        start_s = allowed_s;
        reasons.Add(claim.reason);
      }
    }
    if (start_s <= previous_s + kSameMomentS) return start_s;
  }
}

// --------------------------------------------------------------------------------------------------------- the crossings

std::optional<LinkCrossing> CrossingOf(const models::StudyPlace& a, const models::StudyPlace& b, const models::StudyPlace& c,
                                       const models::StudyPlace& d) {
  constexpr double kSlack = 1e-8;
  const double x = b.longitude_deg - a.longitude_deg, y = b.latitude_deg - a.latitude_deg;
  const double u = d.longitude_deg - c.longitude_deg, v = d.latitude_deg - c.latitude_deg;
  const double h = c.longitude_deg - a.longitude_deg, k = c.latitude_deg - a.latitude_deg;
  const double determinant = x * v - y * u;
  if (std::abs(determinant) > 1e-14) {
    const double t = (h * v - k * u) / determinant, w = (h * y - k * x) / determinant;
    if (-kSlack <= t && t <= 1 + kSlack && -kSlack <= w && w <= 1 + kSlack) return LinkCrossing{{t, t}, {w, w}};
    return std::nullopt;
  }
  if (std::abs(h * y - k * x) > 1e-12 || x * x + y * y < 1e-18 || u * u + v * v < 1e-18) return std::nullopt;
  // On one line: where they overlap.
  const auto ordered = [](double one, double other) { return other < one ? LinkStretch{other, one} : LinkStretch{one, other}; };
  const LinkStretch first = ordered((h * x + k * y) / (x * x + y * y), ((d.longitude_deg - a.longitude_deg) * x +
                                                                        (d.latitude_deg - a.latitude_deg) * y) /
                                                                           (x * x + y * y));
  const LinkStretch second = ordered((-h * u - k * v) / (u * u + v * v), ((b.longitude_deg - c.longitude_deg) * u +
                                                                          (b.latitude_deg - c.latitude_deg) * v) /
                                                                             (u * u + v * v));
  if (first.end < -kSlack || first.begin > 1 + kSlack) return std::nullopt;
  return LinkCrossing{{MaxOf(0.0, first.begin), MinOf(1.0, first.end)}, {MaxOf(0.0, second.begin), MinOf(1.0, second.end)}};
}

// ---------------------------------------------------------------------------------------------------------- the airspace

StudyAirspace::StudyAirspace(const models::StudyNetwork& network, const models::RouteGraph& graph, const StudyTraffic& traffic)
    : graph_(graph), traffic_(traffic), layers_(traffic.altitude_layers) {
  const auto& ends = graph.Ends();
  const auto add = [this] {
    calendars_.emplace_back();
    return calendars_.size() - 1;
  };
  for (const models::RouteEnd& end : ends) pads_.push_back(end.pad ? add() : kNone);
  std::map<std::pair<double, double>, std::size_t> places;
  for (const models::RouteEnd& end : ends) {
    const auto [place, is_new] = places.try_emplace({end.place.longitude_deg, end.place.latitude_deg}, 0);
    if (is_new) place->second = add();
    fixes_.push_back(place->second);
  }
  lanes_ = calendars_.size();
  calendars_.resize(lanes_ + network.links.size() * static_cast<std::size_t>(layers_));
  crossings_.resize(network.links.size() * static_cast<std::size_t>(layers_));
  FindCrossings(network);
}

void StudyAirspace::FindCrossings(const models::StudyNetwork& network) {
  // Sweep longitude bounding boxes, then intersect in the local chart.
  struct Segment {
    double left, right, bottom, top;
    std::size_t link, from, to;
  };
  const auto& ends = graph_.Ends();
  std::vector<Segment> segments;
  for (std::size_t i = 0; i < network.links.size(); ++i) {
    const std::size_t from = graph_.Find(network.links[i].from).value(), to = graph_.Find(network.links[i].to).value();
    link_starts_.push_back(from);
    const models::StudyPlace &a = ends[from].place, &b = ends[to].place;
    segments.push_back({MinOf(a.longitude_deg, b.longitude_deg), MaxOf(a.longitude_deg, b.longitude_deg),
                        MinOf(a.latitude_deg, b.latitude_deg), MaxOf(a.latitude_deg, b.latitude_deg), i, from, to});
  }
  std::sort(segments.begin(), segments.end(), [&](const Segment& one, const Segment& other) {
    return std::tie(one.left, one.right, one.bottom, one.top, network.links[one.link].id) <
           std::tie(other.left, other.right, other.bottom, other.top, network.links[other.link].id);
  });

  const double spacing_m = traffic_.layer_spacing_m;
  // The heights a link has over a part of it. Its ends are waypoints, which come first among the ends.
  const auto band = [&](const Segment& segment, const LinkStretch& stretch, int layer) {
    const double base_m = network.waypoints[segment.from].altitude_m;
    const double climb_m = network.waypoints[segment.to].altitude_m - base_m;
    const double one = base_m + stretch.begin * climb_m + layer * spacing_m;
    const double other = base_m + stretch.end * climb_m + layer * spacing_m;
    return std::pair(MinOf(one, other), MaxOf(one, other));
  };
  const auto same = [](const models::StudyPlace& one, const models::StudyPlace& other) {
    return one.longitude_deg == other.longitude_deg && one.latitude_deg == other.latitude_deg;
  };
  for (std::size_t i = 0; i < segments.size(); ++i) {
    const Segment& first = segments[i];
    const models::StudyPlace &a = ends[first.from].place, &b = ends[first.to].place;
    for (std::size_t j = i + 1; j < segments.size(); ++j) {
      const Segment& second = segments[j];
      if (second.left > first.right) break;
      if (second.top < first.bottom || second.bottom > first.top) continue;
      const models::StudyPlace &c = ends[second.from].place, &d = ends[second.to].place;
      const auto spans = CrossingOf(a, b, c, d);
      if (!spans) continue;
      // Physical FATOs share a port's schematic map coordinate. The pad calendars identify them; a common line beyond it is
      // still protected.
      if ((same(a, c) || same(a, d) || same(b, c) || same(b, d)) &&
          std::abs(spans->first.end - spans->first.begin) < 1e-8)
        continue;
      const std::array<std::size_t, 4> four{first.from, first.to, second.from, second.to};
      const bool comparable =
          std::none_of(four.begin(), four.end(), [&](std::size_t end) { return ends[end].pad; }) &&
          std::all_of(four.begin(), four.end(), [&](std::size_t end) {
            return network.waypoints[end].above_sea_level == network.waypoints[first.from].above_sea_level;
          });
      if (!comparable) {
        ReservationCalendar* const calendar = &calendars_.emplace_back();
        for (int layer = 0; layer < layers_; ++layer) {
          CrossingsOf(first.link, layer).push_back({calendar, spans->first});
          CrossingsOf(second.link, layer).push_back({calendar, spans->second});
        }
        continue;
      }
      for (int one = 0; one < layers_; ++one) {
        const auto [low_a, high_a] = band(first, spans->first, one);
        for (int other = 0; other < layers_; ++other) {
          const auto [low_b, high_b] = band(second, spans->second, other);
          if (MaxOf(low_b - high_a, low_a - high_b) >= spacing_m - 1e-6) continue;
          ReservationCalendar* const calendar = &calendars_.emplace_back();
          CrossingsOf(first.link, one).push_back({calendar, spans->first});
          CrossingsOf(second.link, other).push_back({calendar, spans->second});
        }
      }
    }
  }
}

const StudyAirspace::Profile& StudyAirspace::ProfileOf(const models::RoutePath& path, double cruise_mps, int layer) {
  auto& layers = profiles_[&path];
  if (layers.empty()) layers.resize(static_cast<std::size_t>(layers_));
  std::optional<Profile>& kept = layers[static_cast<std::size_t>(layer)];
  if (kept) {
    if (kept->cruise_mps != cruise_mps) throw std::logic_error("a path was planned at two cruise speeds");
    return *kept;
  }
  Profile& profile = kept.emplace();
  profile.cruise_mps = cruise_mps;
  double at_s = traffic_.takeoff_s;
  profile.early.push_back({&calendars_[pads_[path.ends.front()]], 0.0,
                           MaxOf(traffic_.takeoff_s, traffic_.departure_separation_s), 0, 0.0, WaitReason::kDepartureFato});
  profile.times_s.push_back(at_s);
  for (std::size_t index = 0; index < path.legs.size(); ++index) {
    const models::RouteLeg& leg = path.legs[index];
    const bool is_cruise = leg.segment == models::RouteSegment::kCruise;
    const bool is_last = index + 1 == path.legs.size();
    const bool leads_to_last = index + 2 == path.legs.size();
    const double speed_mps = is_cruise ? cruise_mps : traffic_.terminal_mps;
    const double duration_s = leg.length_m / speed_mps, gap_s = traffic_.link_separation_m / speed_mps;
    auto& claims = is_last ? profile.last : profile.early;
    const bool forward = link_starts_[leg.link] == leg.from;
    claims.push_back({&calendars_[LaneOf(leg.link, is_cruise ? layer : 0)], at_s, duration_s, forward ? 1 : -1, gap_s,
                      WaitReason::kCorridor});
    for (const Crossing& crossing : CrossingsOf(leg.link, layer)) {
      double low = crossing.stretch.begin, high = crossing.stretch.end;
      if (!forward) {
        low = 1 - crossing.stretch.end;
        high = 1 - crossing.stretch.begin;
      }
      claims.push_back({crossing.calendar, at_s + low * duration_s - gap_s / 2, (high - low) * duration_s + gap_s, 0, 0.0,
                        WaitReason::kCorridor});
      if ((leads_to_last && high >= 1 - 1e-8) || (is_last && low <= 1e-8)) profile.hold_points.push_back(crossing.calendar);
    }
    at_s += duration_s;
    profile.times_s.push_back(at_s);
    if (is_last) continue;
    // Unlayered terminal fixes mediate merges into or out of cruise.
    ReservationCalendar* const fix = &calendars_[fixes_[leg.to]];
    claims.push_back({fix, at_s - gap_s / 2, gap_s, 0, 0.0, WaitReason::kCorridor});
    if (leads_to_last) profile.hold_points.push_back(fix);
  }
  profile.last.push_back({&calendars_[pads_[path.ends.back()]], at_s,
                          MaxOf(traffic_.landing_s, traffic_.arrival_separation_s), 0, 0.0, WaitReason::kArrivalFato});
  return profile;
}

StudyPlan StudyAirspace::Plan(const StudyPlanRequest& request) {
  const Profile& profile = ProfileOf(*request.path, request.cruise_mps, request.layer);
  const TimedTaxi &out = request.out, &in = request.in;
  const double landing_s = traffic_.landing_s;
  const double arrival_s = profile.times_s.back();  // over the landing FATO, from the lift-off

  // The taxi to the pad comes before the lift-off.
  const double taxi_s = out.duration_s;
  const double pad_lead_s = request.single_pad ? taxi_s : out.clear_s;
  early_.clear();
  for (ReservationClaim claim : out.claims) {
    claim.offset_s -= taxi_s;
    early_.push_back(claim);
  }
  early_.push_back(profile.early.front());
  early_.back().offset_s = -pad_lead_s;
  early_.back().duration_s += pad_lead_s;
  early_.insert(early_.end(), profile.early.begin() + 1, profile.early.end());
  last_.assign(profile.last.begin(), profile.last.end());
  last_.back().duration_s = MaxOf(profile.last.back().duration_s, landing_s + in.clear_s);
  for (ReservationClaim claim : in.claims) {
    claim.offset_s = arrival_s + landing_s + claim.offset_s;
    last_.push_back(claim);
  }

  StudyPlan plan;
  double ready_s = MaxOf(request.requested_s, MaxOf(request.aircraft_ready_s, traffic_.OpeningS()) + taxi_s);
  if (ready_s > request.requested_s + kSameMomentS)
    plan.reasons.Add(request.aircraft_has_flown ? WaitReason::kAircraftTurnaround : WaitReason::kGroundTaxi);
  const bool waits_on_ground = traffic_.arrival_management == ArrivalManagement::kGroundDelay;
  if (waits_on_ground && request.stand_free_s > ready_s + arrival_s) {
    ready_s = request.stand_free_s - arrival_s;
    plan.reasons.Add(WaitReason::kStand);
  }
  const std::size_t early_count = early_.size();
  if (waits_on_ground) early_.insert(early_.end(), last_.begin(), last_.end());  // everything has to be free before it leaves
  double lift_off_s, delayed_s, hold_s;
  while (true) {
    lift_off_s = SettleClaims(ready_s, early_, plan.reasons);
    const double wanted_s = MaxOf(lift_off_s, request.stand_free_s - arrival_s);
    if (wanted_s > lift_off_s + kSameMomentS) plan.reasons.Add(WaitReason::kStand);
    delayed_s = waits_on_ground ? lift_off_s : SettleClaims(wanted_s, last_, plan.reasons);
    hold_s = delayed_s - lift_off_s;
    const double gap_s = traffic_.link_separation_m / traffic_.terminal_mps;
    protected_.clear();
    if (hold_s > kSameMomentS)
      for (ReservationCalendar* const calendar : profile.hold_points)
        protected_.push_back({calendar, profile.times_s[profile.times_s.size() - 2] - gap_s / 2, hold_s + gap_s, 0, 0.0,
                              WaitReason::kCorridor});
    ready_s = SettleClaims(lift_off_s, protected_, plan.reasons);
    if (ready_s <= lift_off_s + kSameMomentS) break;
  }
  early_.resize(early_count);

  plan.path = request.path;
  plan.out = &out;
  plan.in = &in;
  plan.layer = request.layer;
  plan.lift_off_s = lift_off_s;
  plan.touchdown_s = delayed_s + arrival_s + landing_s;
  plan.hold_s = hold_s;
  plan.taxi_out_s = lift_off_s - taxi_s;
  plan.stand_release_s = lift_off_s - taxi_s + out.clear_s;
  plan.at_stand_s = plan.touchdown_s + in.duration_s;
  plan.departure_delay_s = lift_off_s - request.requested_s;
  plan.arrival_delay_s = lift_off_s - request.requested_s + hold_s;
  plan.times_s = profile.times_s;
  for (double& time_s : plan.times_s) time_s = lift_off_s + time_s;
  plan.times_s.back() = delayed_s + arrival_s;
  plan.bookings.reserve(early_.size() + last_.size() + protected_.size());
  const auto book = [&plan](const std::vector<ReservationClaim>& claims, double start_s) {
    for (ReservationClaim claim : claims) {
      claim.offset_s = start_s + claim.offset_s;
      plan.bookings.push_back(claim);
    }
  };
  book(early_, lift_off_s);
  book(last_, delayed_s);
  book(protected_, lift_off_s);
  return plan;
}

std::vector<Booking> StudyAirspace::Commit(const StudyPlan& plan) {
  std::vector<Booking> bookings;
  bookings.reserve(plan.bookings.size());
  for (const ReservationClaim& claim : plan.bookings)
    bookings.push_back({claim.calendar, claim.calendar->Add(claim.offset_s, claim.duration_s, claim.direction, claim.gap_s)});
  return bookings;
}

void StudyAirspace::Undo(std::span<const Booking> bookings) {
  for (std::size_t i = bookings.size(); i-- > 0;) bookings[i].calendar->Remove(bookings[i].reservation);
}

}  // namespace aerodt::engine::simulation
