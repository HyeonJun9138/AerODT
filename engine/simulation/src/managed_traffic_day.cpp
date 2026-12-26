// The calendars of the network, and how a flight is planned between what is in them.
#include <algorithm>
#include <set>
#include <tuple>

#include "aerodt/engine/simulation/managed_traffic.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::FloorDivide;
using foundation::numeric::FloorToInteger;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;
using foundation::numeric::SumOf;
using models::PadRole;
using models::PadUse;
using models::RouteLeg;
using models::RoutePath;
using models::RouteSegment;

namespace {

constexpr double kTinyS = 1e-6;
constexpr int kPlanRounds = 60;  // clashes a flight may solve before it is given up
constexpr int kAnswersAsked = 12;
constexpr double kDefaultFatoWaitS = 30.0;
constexpr double kDefaultSlowDownPercent = 20.0;

void Remember(FreeTime& free, const std::string& flight) {
  if (free.blocker.empty()) free.blocker = flight;
}

[[nodiscard]] double RoundedToTenth(double value) { return RoundToDigits(value, 1); }

[[nodiscard]] std::vector<double> RoundedToTenths(const std::vector<double>& values) {
  std::vector<double> rounded;
  rounded.reserve(values.size());
  for (const double value : values) rounded.push_back(RoundedToTenth(value));
  return rounded;
}

// Passing calendars and use calendars are sorted; a new entry goes before those of the same moment.
template <typename Entry>
void InsertAt(std::vector<Entry>& entries, double Entry::*time, Entry entry) {
  const auto at = std::lower_bound(entries.begin(), entries.end(), entry.*time,
                                   [&](const Entry& other, double moment) { return other.*time < moment; });
  entries.insert(at, std::move(entry));
}
template <typename Entry>
[[nodiscard]] std::size_t FirstFrom(const std::vector<Entry>& entries, double Entry::*time, double moment) {
  return static_cast<std::size_t>(std::lower_bound(entries.begin(), entries.end(), moment,
                                                   [&](const Entry& other, double wanted) { return other.*time < wanted; }) -
                                  entries.begin());
}

}  // namespace

// --------------------------------------------------------------------------------------------------------- calendars

FreeTime PassingCalendar::Earliest(double at_s, double gap_s) const {
  FreeTime free{at_s, {}};
  for (std::size_t i = FirstFrom(passings_, &Passing::at_s, at_s - gap_s + kTinyS);
       i < passings_.size() && passings_[i].at_s < free.at_s + gap_s - kTinyS; ++i) {
    Remember(free, passings_[i].flight);
    free.at_s = passings_[i].at_s + gap_s;
  }
  return free;
}
void PassingCalendar::Add(double at_s, const std::string& flight) { InsertAt(passings_, &Passing::at_s, {at_s, flight}); }

FreeTime UseCalendar::Earliest(double at_s, double duration_s) const {
  FreeTime free{at_s, {}};
  const auto after = std::upper_bound(uses_.begin(), uses_.end(), at_s,
                                      [](double moment, const Use& use) { return moment < use.start_s; });
  for (std::size_t i = after == uses_.begin() ? 0 : static_cast<std::size_t>(after - uses_.begin()) - 1; i < uses_.size();
       ++i) {
    if (uses_[i].end_s <= free.at_s + kTinyS) continue;
    if (uses_[i].start_s >= free.at_s + duration_s - kTinyS) break;
    Remember(free, uses_[i].flight);
    free.at_s = uses_[i].end_s;
  }
  return free;
}
void UseCalendar::Add(double start_s, double end_s, const std::string& flight) {
  InsertAt(uses_, &Use::start_s, {start_s, end_s, flight});
}

FatoCalendar::FatoCalendar(const TrafficProfile& traffic)
    : mixed_gap_s_(traffic.mixed_separation_s),
      operations_{{{PadUse::kTakeoff, traffic.departure_separation_s, traffic.takeoff_s, {}},
                   {PadUse::kLanding, traffic.arrival_separation_s, traffic.landing_s, {}}}} {}

FreeTime FatoCalendar::Earliest(double at_s, PadUse use, double extra_s) const {
  const Operation& wanted = Of(use);
  if (!mixed_gap_s_)
    return occupancy_.Earliest(at_s, extra_s != 0 ? MaxOf(wanted.gap_s, wanted.duration_s + extra_s) : wanted.gap_s);
  FreeTime free{at_s, {}};
  while (true) {
    FreeTime next = occupancy_.Earliest(free.at_s, wanted.duration_s + extra_s);
    Remember(free, next.blocker);
    for (const Operation& earlier : operations_) {
      next = earlier.starts.Earliest(next.at_s, earlier.use == use ? wanted.gap_s : *mixed_gap_s_);
      Remember(free, next.blocker);
    }
    if (next.at_s <= free.at_s + kTinyS) return free;
    free.at_s = next.at_s;
  }
}

void FatoCalendar::Add(double at_s, PadUse use, const std::string& flight, double extra_s) {
  Operation& operation = operations_[use == PadUse::kTakeoff ? 0 : 1];
  double duration_s = mixed_gap_s_ ? operation.duration_s : operation.gap_s;
  if (extra_s != 0) duration_s = MaxOf(duration_s, operation.duration_s + extra_s);
  occupancy_.Add(at_s, at_s + duration_s, flight);
  if (mixed_gap_s_) operation.starts.Add(at_s, flight);
}

FreeTime CrossingCalendar::Earliest(double at_s, double gap_s, std::size_t came, std::size_t went) const {
  FreeTime free{at_s, {}};
  for (bool moved = true; moved;) {
    moved = false;
    for (std::size_t i = FirstFrom(passings_, &Passing::at_s, free.at_s - gap_s + kTinyS);
         i < passings_.size() && passings_[i].at_s < free.at_s + gap_s - kTinyS; ++i) {
      const Passing& other = passings_[i];
      // Following along the same way is the link's own spacing; the exact reverse is the opposite lane. Anything else crosses
      // or merges here.
      if ((other.came == came && other.went == went) || (other.came == went && other.went == came)) continue;
      Remember(free, other.flight);
      free.at_s = other.at_s + gap_s;
      moved = true;
      break;
    }
  }
  return free;
}
void CrossingCalendar::Add(double at_s, const std::string& flight, std::size_t came, std::size_t went) {
  InsertAt(passings_, &Passing::at_s, {at_s, flight, came, went});
}

// -------------------------------------------------------------------------------------------------- the plan of a flight

class TrafficDay::Stretches {
 public:
  [[nodiscard]] double At(std::size_t place) const {
    for (const auto& [at, seconds] : entries_)
      if (at == place) return seconds;
    return 0.0;
  }
  void Add(std::size_t place, double seconds) {
    for (auto& [at, held] : entries_)
      if (at == place) {
        held += seconds;
        return;
      }
    entries_.emplace_back(place, 0.0 + seconds);
  }
  [[nodiscard]] double Total() const {
    return SumOf(entries_, [](const auto& entry) { return entry.second; });
  }
  void Clear() { entries_.clear(); }

 private:
  std::vector<std::pair<std::size_t, double>> entries_;
};

struct TrafficDay::Plan {
  const RoutePath* path{};
  std::size_t destination{};  // its vertiport
  double lift_s{};
  Stretches hold;  // by the end where it waits
  Stretches slow;  // by the leg
  double fato_wait_s{};
  int level{};
  std::set<std::size_t> tried{0};  // routes to the destination
  std::set<int> levels_tried{0};
  bool diverted{};

  void Take(const RoutePath& other) {
    path = &other;
    hold.Clear();
    slow.Clear();
    fato_wait_s = 0.0;
  }
  [[nodiscard]] std::size_t LandingPad() const { return path->ends.back(); }
};

struct TrafficDay::Clash {
  TrafficSituation situation;
  double at_s;
  double needed_s;
  TrafficPlace place;
  std::string blocker;
  std::size_t index;  // of the end of the route it happens at
};

TrafficDay::TrafficDay(const models::StudyNetwork& network, const TrafficProfile& traffic, TrafficSeat& seat,
                       bool all_arrival_fatos)
    : traffic_(traffic), seat_(seat), speeds_(traffic.Speeds()), graph_(network) {
  for (const models::StudyVertiport& port : network.vertiports) {
    port_index_[port.id] = ports_.size();
    ports_.push_back({port.id, port.place, graph_.PathsFrom(port.id, speeds_, all_arrival_fatos),
                      std::vector<UseCalendar>(static_cast<std::size_t>(std::max(0, port.stands)))});
  }
  const std::size_t ends = graph_.Ends().size();
  const auto levels = static_cast<std::size_t>(traffic.altitude_levels);
  port_of_end_.resize(ends);
  for (std::size_t i = 0; i < ends; ++i)
    if (graph_.Ends()[i].pad) port_of_end_[i] = port_index_.at(graph_.Ends()[i].vertiport);
  fatos_.assign(ends, FatoCalendar(traffic));
  entries_.resize(std::max(ends, ports_.size()));
  lanes_.resize(graph_.LinkIds().size() * 2 * levels);
  crossings_.resize(ends * levels);
}

ReachableVertiports TrafficDay::Reachable() const {
  ReachableVertiports reachable;
  for (const Port& port : ports_)
    if (!port.routes.empty()) reachable.Set(port.id, port.routes.Keys());
  return reachable;
}

const std::vector<RoutePath>* TrafficDay::RoutesBetween(const std::string& origin, const std::string& destination) const {
  const auto port = port_index_.find(origin);
  return port == port_index_.end() ? nullptr : ports_[port->second].routes.Find(destination);
}

FatoCalendar& TrafficDay::Fato(std::string_view end) {
  const auto found = graph_.Find(end);
  if (!found || !graph_.Ends()[*found].pad) throw foundation::records::MissingField(std::string(end));
  return fatos_[*found];
}

std::vector<UseCalendar>& TrafficDay::Stands(const std::string& vertiport) {
  const auto port = port_index_.find(vertiport);
  if (port == port_index_.end()) throw foundation::records::MissingField(vertiport);
  return ports_[port->second].stands;
}

PassingCalendar& TrafficDay::Lane(const RouteLeg& leg, int level) {
  return lanes_[(leg.link * 2 + (leg.from < leg.to ? 0 : 1)) * static_cast<std::size_t>(traffic_.altitude_levels) +
                static_cast<std::size_t>(level)];
}
const PassingCalendar& TrafficDay::Lane(const RouteLeg& leg, int level) const {
  return const_cast<TrafficDay*>(this)->Lane(leg, level);
}

std::size_t TrafficDay::EntryOf(std::size_t landing_end) const {
  return traffic_.entry_per_fato ? landing_end : port_of_end_[landing_end];
}

// Arrival and leaving time at every end of the route, with holds and slow legs applied.
TrafficDay::Timetable TrafficDay::TimetableOf(const Plan& plan) const {
  Timetable table;
  const std::size_t ends = plan.path->ends.size();
  table.arrive_s.reserve(ends);
  table.leave_s.reserve(ends);
  double at_s = plan.lift_s + traffic_.takeoff_s;
  table.arrive_s.push_back(plan.lift_s);
  table.leave_s.push_back(at_s);
  for (std::size_t i = 0; i < plan.path->legs.size(); ++i) {
    const RouteLeg& leg = plan.path->legs[i];
    at_s += leg.length_m / speeds_.Of(leg.segment) + plan.slow.At(i);
    table.arrive_s.push_back(at_s);
    at_s += plan.hold.At(i + 1);
    table.leave_s.push_back(at_s);
  }
  return table;
}

std::pair<std::size_t, FreeTime> TrafficDay::FreeStand(std::size_t port, double on_stand_s) const {
  const std::vector<UseCalendar>& stands = ports_[port].stands;
  std::pair<std::size_t, FreeTime> best;
  for (std::size_t i = 0; i < stands.size(); ++i) {
    FreeTime free = stands[i].Earliest(on_stand_s, traffic_.turnaround_s + kTinyS);
    if (i == 0 || free.at_s < best.second.at_s) best = {i, std::move(free)};
  }
  return best;
}

// The earliest thing in the flight's way.
std::optional<TrafficDay::Clash> TrafficDay::FirstClash(const Plan& plan) const {
  const std::vector<std::size_t>& ends = plan.path->ends;
  const auto name = [&](std::size_t end) { return graph_.Ends()[end].id; };
  const std::size_t last = ends.size() - 1;
  const Timetable table = TimetableOf(plan);
  FreeTime free = fatos_[ends[0]].Earliest(plan.lift_s, PadUse::kTakeoff);
  if (free.at_s > plan.lift_s + kTinyS)
    return Clash{TrafficSituation::kDepartureFato, plan.lift_s, free.at_s - plan.lift_s,
                 {TrafficPlaceKind::kFato, name(ends[0])}, free.blocker, 0};
  const double landing_s = table.leave_s.back();
  if (traffic_.entry_separation_s.value_or(0.0) != 0) {
    free = entries_[EntryOf(ends[last])].Earliest(landing_s, *traffic_.entry_separation_s);
    if (free.at_s > landing_s + kTinyS)
      return Clash{TrafficSituation::kArrivalEntry, plan.lift_s, free.at_s - landing_s,
                   {TrafficPlaceKind::kFato, name(ends[last])}, free.blocker, 0};
  }
  for (std::size_t i = 0; i < plan.path->legs.size(); ++i) {
    const RouteLeg& leg = plan.path->legs[i];
    const int level = leg.segment == RouteSegment::kCruise ? plan.level : 0;
    free = Lane(leg, level).Earliest(table.leave_s[i], traffic_.link_separation_m / speeds_.Of(leg.segment));
    if (free.at_s > table.leave_s[i] + kTinyS)
      return Clash{TrafficSituation::kInTrail, table.leave_s[i], free.at_s - table.leave_s[i],
                   {TrafficPlaceKind::kLink, graph_.LinkIds()[leg.link]}, free.blocker, i};
    if (i + 1 < last && traffic_.crossing_separation_s > 0) {
      const CrossingCalendar& crossing =
          crossings_[leg.to * static_cast<std::size_t>(traffic_.altitude_levels) + static_cast<std::size_t>(level)];
      free = crossing.Earliest(table.arrive_s[i + 1], traffic_.crossing_separation_s, leg.from, ends[i + 2]);
      if (free.at_s > table.arrive_s[i + 1] + kTinyS)
        return Clash{TrafficSituation::kCrossing, table.arrive_s[i + 1], free.at_s - table.arrive_s[i + 1],
                     {TrafficPlaceKind::kWaypoint, name(leg.to)}, free.blocker, i + 1};
    }
  }
  free = fatos_[ends[last]].Earliest(landing_s, PadUse::kLanding, plan.fato_wait_s);
  if (free.at_s > landing_s + kTinyS)
    return Clash{TrafficSituation::kArrivalFato, landing_s, free.at_s - landing_s,
                 {TrafficPlaceKind::kFato, name(ends[last])}, free.blocker, last};
  const std::size_t port = port_of_end_[ends[last]];
  const double on_stand_s = landing_s + traffic_.landing_s + plan.fato_wait_s;
  free = FreeStand(port, on_stand_s).second;
  if (free.at_s > on_stand_s + kTinyS)
    return Clash{TrafficSituation::kNoStand, on_stand_s, free.at_s - on_stand_s,
                 {TrafficPlaceKind::kVertiport, ports_[port].id}, free.blocker, last};
  return std::nullopt;
}

TrafficDay::Timetable TrafficDay::Commit(const std::string& flight, const Plan& plan) {
  const std::vector<std::size_t>& ends = plan.path->ends;
  Timetable table = TimetableOf(plan);
  fatos_[ends.front()].Add(plan.lift_s, PadUse::kTakeoff, flight);
  for (std::size_t i = 0; i < plan.path->legs.size(); ++i) {
    const RouteLeg& leg = plan.path->legs[i];
    const int level = leg.segment == RouteSegment::kCruise ? plan.level : 0;
    Lane(leg, level).Add(table.leave_s[i], flight);
    if (i + 2 < ends.size())
      crossings_[leg.to * static_cast<std::size_t>(traffic_.altitude_levels) + static_cast<std::size_t>(level)].Add(
          table.arrive_s[i + 1], flight, leg.from, ends[i + 2]);
  }
  const double landing_s = table.leave_s.back();
  fatos_[ends.back()].Add(landing_s, PadUse::kLanding, flight, plan.fato_wait_s);
  if (traffic_.entry_separation_s.value_or(0.0) != 0) entries_[EntryOf(ends.back())].Add(landing_s, flight);
  const std::size_t port = port_of_end_[ends.back()];
  const double on_stand_s = landing_s + traffic_.landing_s + plan.fato_wait_s;
  ports_[port].stands[FreeStand(port, on_stand_s).first].Add(on_stand_s, on_stand_s + traffic_.turnaround_s, flight);
  return table;
}

// Does what the seat said. Nothing when it cannot be done.
std::optional<AbsorbedDelay> TrafficDay::Apply(const TrafficRequest& flight, Plan& plan, const Clash& clash,
                                               const TrafficAnswer& answer) {
  const double needed_s = clash.needed_s;
  const std::optional<double>& limit = answer.limit;
  const std::vector<RoutePath>& options = *RoutesBetween(flight.origin, ports_[plan.destination].id);
  const bool at_the_end = clash.situation == TrafficSituation::kArrivalFato || clash.situation == TrafficSituation::kNoStand;
  const std::size_t legs = plan.path->legs.size();
  AbsorbedDelay absorbed;
  switch (answer.action) {
    case TrafficAction::kGroundWait:
      if (limit && plan.lift_s - flight.requested_s + needed_s > *limit + kTinyS) return std::nullopt;
      plan.lift_s += needed_s;
      absorbed.ground_s = needed_s;
      return absorbed;
    case TrafficAction::kAirHold: {
      // At the waypoint before the trouble; a flight still on the pad has none.
      const std::size_t at = at_the_end ? legs - 1 : clash.index;
      if (at < 1) return std::nullopt;
      const double most_s = limit ? MinOf(*limit, traffic_.endurance_s) : traffic_.endurance_s;
      if (plan.hold.Total() + needed_s > most_s + kTinyS) return std::nullopt;
      plan.hold.Add(at, needed_s);
      absorbed.hold_s = needed_s;
      return absorbed;
    }
    case TrafficAction::kWaitOnFato: {
      // This timetable can prove a reserved stand release and a landing-only pad. It has no moving taxi traffic; the rehearsal
      // checks that separately.
      const double total_s = plan.fato_wait_s + needed_s;
      const double most_s = limit.value_or(0.0) != 0 ? *limit : kDefaultFatoWaitS;
      if (graph_.Ends()[plan.LandingPad()].role != PadRole::kLanding || total_s > most_s + kTinyS) return std::nullopt;
      const double landing_s = TimetableOf(plan).leave_s.back();
      if (fatos_[plan.LandingPad()].Earliest(landing_s, PadUse::kLanding, total_s).at_s > landing_s + kTinyS)
        return std::nullopt;
      plan.fato_wait_s = total_s;
      absorbed.fato_wait_s = needed_s;
      return absorbed;
    }
    case TrafficAction::kSlowDown: {
      // Stretch the legs flown before the trouble, each by up to `limit` percent.
      const double share = limit.value_or(kDefaultSlowDownPercent) / 100.0;
      std::vector<double> room(at_the_end ? legs : clash.index);
      for (std::size_t i = 0; i < room.size(); ++i) {
        const RouteLeg& leg = plan.path->legs[i];
        room[i] = MaxOf(0.0, leg.length_m / speeds_.Of(leg.segment) * share - plan.slow.At(i));
      }
      if (foundation::numeric::Sum(room) + kTinyS < needed_s) return std::nullopt;
      double left_s = needed_s;
      for (std::size_t i = room.size(); i-- > 0;) {
        const double take_s = MinOf(room[i], left_s);
        if (!(take_s > 0)) continue;
        plan.slow.Add(i, take_s);
        left_s -= take_s;
      }
      absorbed.slow_s = needed_s;
      return absorbed;
    }
    case TrafficAction::kReroute:
    case TrafficAction::kOtherFato: {
      const RoutePath& current = *plan.path;
      const bool other_fato = answer.action == TrafficAction::kOtherFato;
      const auto pad_of = [&](const RoutePath& path) {
        return clash.situation == TrafficSituation::kDepartureFato ? path.ends.front() : path.ends.back();
      };
      for (std::size_t i = 0; i < options.size(); ++i) {
        const RoutePath& path = options[i];
        if (plan.tried.contains(i) || &path == &current) continue;
        const bool same_pads = path.ends.front() == current.ends.front() && path.ends.back() == current.ends.back();
        if (other_fato ? same_pads || pad_of(path) == pad_of(current) : !same_pads) continue;
        if (limit && path.time_s - options[0].time_s > *limit + kTinyS) continue;
        plan.tried.insert(i);
        plan.Take(path);
        absorbed.extra_m = MaxOf(0.0, path.distance_m - options[0].distance_m);
        return absorbed;
      }
      return std::nullopt;
    }
    case TrafficAction::kChangeLevel:
      for (int level = 0; level < traffic_.altitude_levels; ++level)
        if (level != plan.level && plan.levels_tried.insert(level).second) {
          plan.level = level;
          return absorbed;
        }
      return std::nullopt;
    case TrafficAction::kDivert: {
      if (plan.diverted) return std::nullopt;
      // The vertiport nearest to where it was going.
      const Port& home = ports_[plan.destination];
      const std::vector<RoutePath>* nearest = nullptr;
      double nearest_m = 0.0;
      for (const auto& [id, routes] : ports_[port_index_.at(flight.origin)].routes) {
        if (id == home.id) continue;
        const std::size_t port = port_index_.at(id);
        const double distance_m = models::StudyDistanceM(home.place, ports_[port].place);
        if (nearest && !(distance_m < nearest_m)) continue;
        nearest = &routes;
        nearest_m = distance_m;
        plan.destination = port;
      }
      if (!nearest) return std::nullopt;
      plan.Take(nearest->front());
      plan.tried = {0};
      plan.diverted = true;
      absorbed.extra_m = MaxOf(0.0, plan.path->distance_m - options[0].distance_m);
      return absorbed;
    }
    case TrafficAction::kCancel:
    case TrafficAction::kCarryOn: break;
  }
  return std::nullopt;
}

std::optional<TrafficAction> TrafficDay::Ask(const TrafficRequest& flight, Plan& plan, const Clash& clash) {
  const double held_s = plan.hold.Total();
  const double ground_s = plan.lift_s - flight.requested_s;
  const std::size_t options = RoutesBetween(flight.origin, ports_[plan.destination].id)->size();
  TrafficEvent event;
  TrafficFigures& figures = event.figures;
  figures.needed_s = RoundedToTenth(clash.needed_s);
  figures.delay_s = RoundedToTenth(ground_s + held_s + plan.slow.Total());
  figures.ground_wait_s = RoundedToTenth(ground_s);
  figures.held_s = RoundedToTenth(held_s);
  figures.passengers = flight.passengers;
  figures.distance_km = RoundedToTenth(plan.path->distance_m / 1000.0);
  figures.flight_time_s = RoundedToTenth(plan.path->time_s);
  figures.reserve_s = RoundedToTenth(traffic_.endurance_s - plan.path->time_s - held_s);
  figures.alternatives = static_cast<std::int64_t>(options - plan.tried.size());
  figures.levels = traffic_.altitude_levels;
  figures.hour =
      static_cast<int>(foundation::numeric::FloorModulo(FloorToInteger(FloorDivide(clash.at_s, 3600.0)), std::int64_t{24}));
  figures.airborne = clash.index >= 1;
  figures.landing_only_fato = graph_.Ends()[plan.LandingPad()].role == PadRole::kLanding;

  std::vector<std::string> refused;
  for (int round = 0; round < kAnswersAsked; ++round) {
    const std::optional<TrafficAnswer> answer = seat_.Decide(clash.situation, figures, refused);
    if (!answer || !IsAllowed(clash.situation, answer->action)) break;
    if (answer->action != TrafficAction::kCancel && answer->action != TrafficAction::kCarryOn) {
      const auto absorbed = Apply(flight, plan, clash, *answer);
      if (!absorbed) {
        refused.push_back(answer->rule.value_or(std::string()));
        continue;
      }
      event.absorbed = *absorbed;
    }
    event.action = answer->action;
    event.rule = answer->rule;
    break;
  }
  const std::optional<TrafficAction> action = event.action;
  if (events_.size() < kMaxTrafficEvents) {
    std::erase(refused, std::string());
    event.flight = flight.id;
    event.situation = clash.situation;
    event.at_s = clash.at_s;
    event.needed_s = clash.needed_s;
    event.place = clash.place;
    event.other = clash.blocker;
    event.refused = std::move(refused);
    events_.push_back(std::move(event));
  }
  return action;
}

void TrafficDay::PlanFlight(const TrafficRequest& request, std::size_t number) {
  const std::vector<RoutePath>* const options = RoutesBetween(request.origin, request.destination);
  if (!options) return;
  const RoutePath& shortest = options->front();
  Plan plan;
  plan.path = &shortest;
  plan.destination = port_index_.at(request.destination);
  plan.lift_s = request.requested_s;
  TrafficFlight& flight = flights_.emplace_back(TrafficFlight{number, request, TrafficFlightStatus::kUnresolved, {}, {}});
  bool judged_late = false;
  for (int round = 0; round < kPlanRounds; ++round) {
    const std::optional<Clash> clash = FirstClash(plan);
    const double delay_s = plan.lift_s - request.requested_s + plan.hold.Total() + plan.slow.Total();
    if (!judged_late && delay_s >= traffic_.late_s - kTinyS) {
      // Asked once, when the delay first passes the threshold.
      judged_late = true;
      const Clash late{TrafficSituation::kLate, plan.lift_s, delay_s, {TrafficPlaceKind::kVertiport, request.origin}, {}, 0};
      if (Ask(request, plan, late) == TrafficAction::kCancel) {
        flight.status = TrafficFlightStatus::kCancelled;
        return;
      }
    }
    if (!clash) {
      flight.status = TrafficFlightStatus::kCompleted;
      break;
    }
    const auto action = Ask(request, plan, *clash);
    if (!action) return;
    if (*action == TrafficAction::kCancel) {
      flight.status = TrafficFlightStatus::kCancelled;
      return;
    }
  }
  if (flight.status != TrafficFlightStatus::kCompleted) return;
  const Timetable table = Commit(request.id, plan);
  const double touchdown_s = table.leave_s.back() + traffic_.landing_s;
  const double ideal_s = request.requested_s + traffic_.takeoff_s + shortest.time_s + traffic_.landing_s;
  if (plan.diverted) {
    flight.status = TrafficFlightStatus::kDiverted;
    flight.diverted_to = ports_[plan.destination].id;
  }
  FlownTraffic& flown = flight.flown.emplace();
  flown.lift_off_s = RoundedToTenth(plan.lift_s);
  flown.touchdown_s = RoundedToTenth(touchdown_s);
  flown.pad_release_s = RoundedToTenth(touchdown_s + plan.fato_wait_s);
  flown.fato_wait_s = RoundedToTenth(plan.fato_wait_s);
  flown.ground_delay_s = RoundedToTenth(plan.lift_s - request.requested_s);
  flown.hold_s = RoundedToTenth(plan.hold.Total());
  flown.slow_s = RoundedToTenth(plan.slow.Total());
  flown.arrival_delay_s = RoundedToTenth(touchdown_s - ideal_s);
  flown.level = plan.level;
  flown.extra_m = RoundToInteger(MaxOf(0.0, plan.path->distance_m - shortest.distance_m));
  for (const std::size_t end : plan.path->ends) flown.ends.push_back(graph_.Ends()[end].id);
  flown.arrive_s = RoundedToTenths(table.arrive_s);
  flown.leave_s = RoundedToTenths(table.leave_s);
}

void TrafficDay::Run(const std::vector<TrafficRequest>& requests, const TrafficOrder& order) {
  struct Turn {
    std::size_t number;
    double window;
    double rank;
  };
  std::vector<Turn> turns;
  turns.reserve(requests.size());
  for (std::size_t i = 0; i < requests.size(); ++i) turns.push_back({i, 0, 0});
  if (order.key != TrafficOrderKey::kRequest && order.window_s > 0) {
    for (Turn& turn : turns) {
      const TrafficRequest& request = requests[turn.number];
      turn.window = FloorDivide(request.requested_s, order.window_s);
      if (order.key == TrafficOrderKey::kPassengers) {
        turn.rank = -static_cast<double>(request.passengers);
      } else {
        const auto* const routes = RoutesBetween(request.origin, request.destination);
        if (!routes) throw foundation::records::MissingField(request.origin + " " + request.destination);
        turn.rank = -routes->front().distance_m;
      }
    }
    std::stable_sort(turns.begin(), turns.end(), [&](const Turn& a, const Turn& b) {
      return std::tuple(a.window, a.rank, requests[a.number].requested_s) <
             std::tuple(b.window, b.rank, requests[b.number].requested_s);
    });
  }
  flights_.reserve(flights_.size() + requests.size());
  for (const Turn& turn : turns) PlanFlight(requests[turn.number], turn.number);
}

}  // namespace aerodt::engine::simulation
