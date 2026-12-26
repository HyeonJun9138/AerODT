#include "vertiport_capacity_deck.hpp"

#include <algorithm>
#include <stdexcept>
#include <unordered_map>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation::capacity {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::records::Number;
using models::PadRole;

// ----------------------------------------------------------------------------------------------- the calendars

double Calendar::Earliest(double start, double duration) const {
  double at = start;
  auto next = std::upper_bound(busy_.begin(), busy_.end(), start,
                               [](double moment, const Interval& interval) { return moment < interval.begin; });
  if (next != busy_.begin()) at = MaxOf(at, std::prev(next)->end);
  for (; next != busy_.end(); ++next) {
    if (next->begin >= at + duration - kToleranceS) break;
    at = next->end;
  }
  return at;
}

void Calendar::Add(double begin, double end) {
  if (end <= begin) return;
  const auto before = [](const Interval& a, const Interval& b) {
    return a.begin != b.begin ? a.begin < b.begin : a.end < b.end;
  };
  const Interval taken{begin, end};
  busy_.insert(std::upper_bound(busy_.begin(), busy_.end(), taken, before), taken);
}

Number Calendar::Total(double until) const {
  if (busy_.empty()) return 0;
  return foundation::numeric::SumOf(
      busy_, [until](const Interval& interval) { return MaxOf(0.0, MinOf(interval.end, until) - MaxOf(0.0, interval.begin)); });
}

// ---------------------------------------------------------------------------------------------------- the deck

Deck::Deck(const models::VertiportDesign& design, const DeckOperations& operations)
    : stand_count_(design.stands.size()),
      clearance_s_(design.vehicle_d_m / operations.taxi_speed_mps),
      one_taxi_at_a_time_(operations.ground_rule == GroundRule::kOneAtATime),
      ground_calendar_(design.links.size()),
      fato_use_(design.fatos.size()),
      link_runs_(design.links.size()),
      in_(design.fatos.size() * design.stands.size()),
      out_(design.fatos.size() * design.stands.size()) {
  for (std::size_t fato = 0; fato < design.fatos.size(); ++fato) {
    const PadRole role = design.fatos[fato].role;
    if (role == PadRole::kLanding || role == PadRole::kBoth) landing_.push_back(fato);
    if (role == PadRole::kTakeoff || role == PadRole::kBoth) takeoff_.push_back(fato);
  }
  const bool charging = operations.Charges();
  for (std::size_t stand = 0; stand < stand_count_; ++stand) {
    if (charging && !design.stands[stand].charger)
      without_charger_.push_back(design.stands[stand].id);
    else
      stands_.push_back(stand);
  }
  if (stands_.empty()) throw std::invalid_argument("design: 충전 단계가 있는데 충전기가 있는 주기장이 없습니다");

  const bool one_for_all = operations.fato_rule == FatoRule::kOneAtATime;
  for (std::size_t fato = 0; fato < design.fatos.size(); ++fato)
    fato_calendar_.push_back(ground_calendar_ + 1 + (one_for_all ? 0 : fato));
  calendars_.resize(ground_calendar_ + 1 + design.fatos.size());

  FindMeetingLinks(design);
  const models::TaxiNetwork network(design);
  const auto way = [&](const std::string& from, const std::string& to) -> std::optional<DeckPath> {
    const auto legs = network.Path(from, to);
    if (!legs) return std::nullopt;
    return PathOf(*legs, design, operations.taxi_speed_mps);
  };
  for (const std::size_t stand : stands_) {
    const std::string& id = design.stands[stand].id;
    for (const std::size_t fato : landing_) in_[Pair(fato, stand)] = way(design.fatos[fato].id, id);
    for (const std::size_t fato : takeoff_) out_[Pair(fato, stand)] = way(id, design.fatos[fato].id);
  }

  std::erase_if(stands_, [this](std::size_t stand) {
    const auto open = [&](const std::vector<std::size_t>& fatos, const std::vector<std::optional<DeckPath>>& paths) {
      return std::any_of(fatos.begin(), fatos.end(), [&](std::size_t fato) { return paths[Pair(fato, stand)].has_value(); });
    };
    return !open(landing_, in_) || !open(takeoff_, out_);
  });
  if (stands_.empty()) throw std::invalid_argument("design: 착륙 FATO에서 진입하여 이륙 FATO로 나갈 수 있는 주기장이 없습니다");
  const auto leave_out_unused = [this](std::vector<std::size_t>& fatos, const std::vector<std::optional<DeckPath>>& paths) {
    std::erase_if(fatos, [&](std::size_t fato) {
      return std::none_of(stands_.begin(), stands_.end(),
                          [&](std::size_t stand) { return paths[Pair(fato, stand)].has_value(); });
    });
  };
  leave_out_unused(landing_, in_);
  leave_out_unused(takeoff_, out_);
  lone_fato_ = landing_.size() == 1 && landing_ == takeoff_;
}

void Deck::FindMeetingLinks(const models::VertiportDesign& design) {
  std::unordered_map<std::string, models::DeckPoint> located;
  for (const models::DesignPoint& point : design.Points()) located.emplace(point.id, point.at);
  struct Segment {
    models::DeckPoint from;
    models::DeckPoint to;
  };
  std::vector<Segment> segments;
  for (const models::DesignLink& link : design.links) segments.push_back({located.at(link.from), located.at(link.to)});
  for (std::size_t link = 0; link < segments.size(); ++link) conflicts_.push_back({link});
  for (std::size_t i = 0; i < segments.size(); ++i) {
    for (std::size_t k = i + 1; k < segments.size(); ++k) {
      if (!models::LinksMeet(segments[i].from, segments[i].to, segments[k].from, segments[k].to)) continue;
      conflicts_[i].push_back(k);
      conflicts_[k].push_back(i);
    }
  }
}

DeckPath Deck::PathOf(const std::vector<models::TaxiLeg>& way, const models::VertiportDesign& design, double speed_mps) const {
  struct Span {
    double begin;
    double end;
  };
  struct Blocked {
    std::size_t calendar;
    std::vector<Span> spans;
  };
  std::vector<Blocked> blocked;  // in the order in which the path first meets them
  const auto spans_of = [&](std::size_t calendar) -> std::vector<Span>& {
    const auto known =
        std::find_if(blocked.begin(), blocked.end(), [&](const Blocked& one) { return one.calendar == calendar; });
    return known != blocked.end() ? known->spans : blocked.emplace_back(Blocked{calendar, {}}).spans;
  };
  DeckPath path;
  path.nodes.push_back(way.front().from);
  double offset = 0.0;
  for (const models::TaxiLeg& leg : way) {
    const double duration = leg.length_m / speed_mps;
    const auto link = static_cast<std::size_t>(
        std::find_if(design.links.begin(), design.links.end(), [&](const auto& drawn) { return drawn.id == leg.link; }) -
        design.links.begin());
    path.legs.push_back({link, offset, duration});
    path.nodes.push_back(leg.to);
    // The whole segment is an exclusive block. Allow a vehicle length to clear a shared endpoint before another aircraft
    // enters it.
    for (const std::size_t calendar : conflicts_[link]) {
      std::vector<Span>& spans = spans_of(calendar);
      Span span{offset - clearance_s_, offset + duration + clearance_s_};
      if (!spans.empty() && span.begin <= spans.back().end) {
        span.begin = spans.back().begin;
        spans.pop_back();
      }
      spans.push_back(span);
    }
    offset += duration;
  }
  path.duration_s = offset;
  for (const Blocked& one : blocked)
    for (const Span& span : one.spans) path.claims.push_back({one.calendar, span.begin, span.end - span.begin});
  if (one_taxi_at_a_time_) path.claims.push_back({ground_calendar_, 0.0, offset});
  return path;
}

double Deck::TaxiStart(DeckPath& path, double earliest, const Claim& pad) const {
  // Reservations only accumulate, and successive requests using this directed pad-to-stand route have nondecreasing release
  // times.
  double start = MaxOf(path.earliest_start_s, earliest);
  const auto waits = [&](const Claim& claim) {
    const double wanted = start + claim.offset_s;
    const double at = calendars_[claim.calendar].Earliest(wanted, claim.duration_s);
    if (!(at > wanted + kToleranceS)) return false;
    start = at - claim.offset_s;
    return true;
  };
  for (bool moved = true; moved;) {
    moved = waits(pad);
    for (const Claim& claim : path.claims)
      if (waits(claim)) moved = true;
  }
  path.earliest_start_s = start;
  return start;
}

void Deck::CommitTaxi(const DeckPath& path, double start) {
  for (const DeckPath::Leg& leg : path.legs) {
    ++link_runs_[leg.link];
    const double begin = start + leg.offset_s;
    calendars_[leg.link].Add(begin, begin + MaxOf(leg.duration_s, kToleranceS));
  }
  if (one_taxi_at_a_time_) calendars_[ground_calendar_].Add(start, start + path.duration_s);
}

}  // namespace aerodt::engine::simulation::capacity
