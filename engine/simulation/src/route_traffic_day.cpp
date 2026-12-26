// How a day of study traffic is planned: which aircraft flies which request when.
#include <algorithm>
#include <deque>
#include <functional>
#include <map>
#include <queue>
#include <tuple>
#include <unordered_map>
#include <utility>

#include "aerodt/engine/simulation/route_traffic.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::MaxOf;
using foundation::numeric::RoundToInteger;
using models::PathsByDestination;
using models::RoutePath;

namespace {

constexpr double kSlackS = 1e-6;

class DayPlanner {
 public:
  DayPlanner(const models::StudyNetwork& network, const models::RouteGraph& graph, const StudyTraffic& traffic)
      : network_(network), graph_(graph), traffic_(traffic), closes_s_(traffic.ClosingS()) {
    ReachableVertiports reachable;
    std::vector<std::string> ports;
    for (std::size_t i = 0; i < network.vertiports.size(); ++i) {
      const std::string& id = network.vertiports[i].id;
      port_index_[id] = i;
      ports.push_back(id);
      reachable.Set(id, RoutesFrom(i, traffic.cruise_mps).Keys());
    }
    for (StudyRequest& request : StudyRequests(traffic, reachable, ports))
      day_.flights.emplace_back().request = std::move(request);
    fleet_ = std::make_unique<StudyFleet>(FleetPortsOf(network), traffic.fleet, traffic.seats, traffic.cruise_mps);
    for (const models::StudyVertiport& port : network.vertiports) surfaces_.emplace_back(port, traffic.taxi_speed_mps);
    air_.emplace(network, graph, traffic);
  }

  StudyDay Run() && {
    QueueRequests();
    while (!waiting_.empty()) {
      const Head head = waiting_.top();
      waiting_.pop();
      if (pairs_[head.pair].queued != head.request) continue;  // An exchange consumed this head.
      pairs_[head.pair].queued.reset();
      if (!pairs_[head.pair].requests.empty()) Serve(head.pair);
    }
    for (const Pair& pair : pairs_)
      for (const std::size_t request : pair.requests)
        day_.flights[request].unserved = pair.blocked.value_or(UnservedReason::kNoAircraft);
    MeasureUse();
    day_.fleet = std::move(fleet_);
    return std::move(day_);
  }

 private:
  // The requests from one vertiport to another, the first of which is waiting to be served.
  struct Pair {
    std::size_t origin{};
    std::size_t destination{};
    std::deque<std::size_t> requests;
    std::optional<std::size_t> queued;  // the head that was put up last
    std::optional<UnservedReason> blocked;
  };
  struct Head {
    double requested_s{};
    std::size_t request{};
    std::size_t pair{};
    friend bool operator>(const Head& a, const Head& b) {
      return std::tie(a.requested_s, a.request) > std::tie(b.requested_s, b.request);
    }
  };
  struct Choice {
    StudyAircraft* aircraft{};
    StudyPlan plan;
  };

  // The route tables of an aircraft type are those of its cruise speed.
  const PathsByDestination& RoutesFrom(std::size_t origin, double cruise_mps) {
    auto& tables = routes_by_speed_[cruise_mps];
    if (tables.empty()) tables.resize(network_.vertiports.size());
    std::optional<PathsByDestination>& table = tables[origin];
    if (!table) {
      models::SegmentSpeeds speeds = traffic_.Speeds();
      speeds.cruise_mps = cruise_mps;
      table = graph_.PathsFrom(network_.vertiports[origin].id, speeds, true);
    }
    return *table;
  }
  [[nodiscard]] const std::string& NameOfPort(std::size_t port) const { return network_.vertiports[port].id; }
  [[nodiscard]] bool IsConnected(const Pair& pair) {
    return RoutesFrom(pair.origin, traffic_.cruise_mps).Contains(NameOfPort(pair.destination));
  }

  void QueueRequests() {
    std::map<std::pair<std::size_t, std::size_t>, std::size_t> known;
    for (std::size_t i = 0; i < day_.flights.size(); ++i) {
      const StudyRequest& request = day_.flights[i].request;
      const std::pair ends(port_index_.at(request.origin), port_index_.at(request.destination));
      const auto [at, is_new] = known.try_emplace(ends, pairs_.size());
      if (is_new) pairs_.push_back({ends.first, ends.second, {}, {}, {}});
      pairs_[at->second].requests.push_back(i);
    }
    // In the order of the names, in which full_cycle looks at them.
    std::vector<std::size_t> ordered(pairs_.size());
    for (std::size_t i = 0; i < ordered.size(); ++i) ordered[i] = i;
    std::sort(ordered.begin(), ordered.end(), [this](std::size_t a, std::size_t b) {
      return std::tie(NameOfPort(pairs_[a].origin), NameOfPort(pairs_[a].destination)) <
             std::tie(NameOfPort(pairs_[b].origin), NameOfPort(pairs_[b].destination));
    });
    leaving_.resize(network_.vertiports.size());
    touching_.resize(network_.vertiports.size());
    for (const std::size_t pair : ordered) {
      leaving_[pairs_[pair].origin].push_back(pair);
      touching_[pairs_[pair].origin].push_back(pair);
      touching_[pairs_[pair].destination].push_back(pair);
    }
    for (std::size_t i = 0; i < pairs_.size(); ++i) Wake(i);
  }

  void Wake(std::size_t number) {
    Pair& pair = pairs_[number];
    if (pair.requests.empty() || pair.queued == pair.requests.front()) return;
    pair.queued = pair.requests.front();
    waiting_.push({day_.flights[*pair.queued].request.requested_s, *pair.queued, number});
  }

  void Serve(std::size_t number) {
    Pair& pair = pairs_[number];
    const std::string &origin = NameOfPort(pair.origin), &destination = NameOfPort(pair.destination);
    const std::size_t request = pair.requests.front();
    const std::vector<StudyAircraft*> tails = fleet_->Candidates(origin);
    std::vector<std::size_t> consumed{number};
    std::vector<StudyMove> moves;
    auto reason = UnservedReason::kNoAircraft;
    if (!IsConnected(pair)) {
      reason = UnservedReason::kNoRoute;
    } else if (tails.empty()) {
      reason = UnservedReason::kNoAircraft;
    } else if (!fleet_->FreeStand(destination)) {
      reason = UnservedReason::kDestinationFull;
      if (!fleet_->FreeStand(origin)) {
        std::vector<std::size_t> cycle = FullCycle(number);
        const bool all_have_aircraft = std::all_of(cycle.begin(), cycle.end(), [this](std::size_t member) {
          return !fleet_->Candidates(NameOfPort(pairs_[member].origin)).empty();
        });
        if (!cycle.empty() && all_have_aircraft) moves = Exchange(cycle);
        if (!moves.empty()) consumed = std::move(cycle);
      }
    } else {
      for (StudyStand* const target : fleet_->FreeStands(destination)) {
        reason = UnservedReason::kNoAircraft;
        auto choice = Choose(request, pair, tails, *target, target->free_s, reason);
        if (!choice) continue;
        StudyAirspace::Commit(choice->plan);
        moves = {Finish(request, *choice->aircraft, *target, choice->plan)};
        break;
      }
    }
    if (moves.empty()) {
      pair.blocked = reason;
      return;
    }
    for (const std::size_t member : consumed) pairs_[member].requests.pop_front();
    StudyFleet::Dispatch(moves, traffic_.turnaround_s);
    // Whatever begins or ends where something has moved may be possible now. Heads have a fixed order, so the order in which
    // they are woken does not matter.
    for (const std::size_t member : consumed) {
      for (const std::size_t port : {pairs_[member].origin, pairs_[member].destination}) {
        for (const std::size_t changed : touching_[port]) {
          const bool is_consumed = std::find(consumed.begin(), consumed.end(), changed) != consumed.end();
          if (!pairs_[changed].blocked && !is_consumed) continue;
          pairs_[changed].blocked.reset();
          Wake(changed);
        }
      }
    }
  }

  // The aircraft, route and layer that carry the most people and then arrive first. `rejected` is the last reason met.
  [[nodiscard]] std::optional<Choice> Choose(std::size_t number, const Pair& pair, std::span<StudyAircraft* const> tails,
                                             const StudyStand& target, double stand_free_s, UnservedReason& rejected) {
    using Score = std::tuple<std::int64_t, double, double, std::string_view, int>;
    const StudyRequest& request = day_.flights[number].request;
    TaxiSurface &from = surfaces_[pair.origin], &to = surfaces_[pair.destination];
    std::optional<Score> best;
    std::optional<Choice> choice;
    for (StudyAircraft* const aircraft : tails) {
      const double ready_s = MaxOf(request.requested_s, aircraft->ready_s);
      if (ready_s >= closes_s_) {
        rejected = UnservedReason::kOperatingWindow;
        continue;
      }
      const double cruise_mps = aircraft->type->cruise_mps;
      const std::int64_t seats_used = std::min<std::int64_t>(aircraft->type->seats, request.passengers);
      for (const RoutePath& path : RoutesFrom(pair.origin, cruise_mps).At(request.destination)) {
        const TimedTaxi* const out = from.Path(aircraft->stand->gate, graph_.Ends()[path.ends.front()].fato);
        const TimedTaxi* const in = to.Path(graph_.Ends()[path.ends.back()].fato, target.gate);
        if (!out || !in) {
          if (rejected == UnservedReason::kNoAircraft) rejected = UnservedReason::kNoTaxiPath;
          continue;
        }
        const double earliest_lift_s =
            MaxOf(ready_s, MaxOf(aircraft->ready_s, traffic_.OpeningS()) + out->duration_s);
        const double ideal_s =
            MaxOf(earliest_lift_s + traffic_.takeoff_s + path.time_s, stand_free_s) + traffic_.landing_s;
        for (int layer = 0; layer < traffic_.altitude_layers; ++layer) {
          if (best && Score(-seats_used, ideal_s, earliest_lift_s, aircraft->id, layer) >= *best) break;
          StudyPlan plan = air_->Plan({.path = &path,
                                       .cruise_mps = cruise_mps,
                                       .requested_s = request.requested_s,
                                       .aircraft_ready_s = aircraft->ready_s,
                                       .aircraft_has_flown = aircraft->flights != 0,
                                       .stand_free_s = stand_free_s,
                                       .layer = layer,
                                       .out = *out,
                                       .in = *in,
                                       .single_pad = from.HasSinglePad()});
          if (plan.lift_off_s >= closes_s_) {
            rejected = UnservedReason::kOperatingWindow;
            continue;
          }
          if (plan.hold_s > traffic_.max_hold_s + kSlackS) {
            rejected = UnservedReason::kHoldLimit;
            continue;
          }
          const Score score(-seats_used, plan.touchdown_s, plan.lift_off_s, aircraft->id, layer);
          if (best && !(score < *best)) continue;
          best = score;
          choice = Choice{aircraft, std::move(plan)};
        }
      }
    }
    return choice;
  }

  StudyMove Finish(std::size_t number, StudyAircraft& aircraft, StudyStand& stand, const StudyPlan& plan) {
    StudyFlight& flight = day_.flights[number];
    const RoutePath& path = *plan.path;
    flight.aircraft_id = aircraft.id;
    flight.type_id = aircraft.type->id;
    flight.origin_stand = aircraft.stand->id;
    flight.destination_stand = stand.id;
    flight.passengers = std::min<std::int64_t>(aircraft.type->seats, flight.request.passengers);
    flight.distance_m = RoundToInteger(path.distance_m);
    flight.lift_off_s = plan.lift_off_s;
    flight.touchdown_s = plan.touchdown_s;
    flight.hold_s = plan.hold_s;
    flight.taxi_out_s = plan.taxi_out_s;
    flight.stand_release_s = plan.stand_release_s;
    flight.at_stand_s = plan.at_stand_s;
    flight.departure_delay_s = plan.departure_delay_s;
    flight.arrival_delay_s = plan.arrival_delay_s;
    flight.layer = plan.layer;
    flight.waited_for = plan.reasons;
    flight.times_s = plan.times_s;
    flight.taxi_out_points = plan.out->points;
    flight.taxi_in_points = plan.in->points;
    for (const std::size_t end : path.ends) {
      flight.ends.push_back(graph_.Ends()[end].id);
      const bool is_waypoint = !graph_.Ends()[end].pad;  // those come first among the ends
      flight.altitudes_m.push_back(is_waypoint ? std::optional(network_.waypoints[end].altitude_m +
                                                               plan.layer * traffic_.layer_spacing_m.Real())
                                               : std::nullopt);
    }
    for (const models::RouteLeg& leg : path.legs) flight.links.push_back(graph_.LinkIds()[leg.link]);
    return {&aircraft, &stand, plan.stand_release_s, plan.at_stand_s};
  }

  // The shortest chain of pending departures that closes a loop of full facilities, starting with the requested destination.
  [[nodiscard]] std::vector<std::size_t> FullCycle(std::size_t wanted) {
    const std::size_t origin = pairs_[wanted].origin, destination = pairs_[wanted].destination;
    std::map<std::size_t, std::optional<std::size_t>> previous{{destination, std::nullopt}};
    std::deque<std::size_t> open{destination};
    while (!open.empty()) {
      std::size_t here = open.front();
      open.pop_front();
      for (const std::size_t next : leaving_[here]) {
        const Pair& pair = pairs_[next];
        if (pair.requests.empty() || !IsConnected(pair)) continue;
        if (pair.destination == origin) {
          std::vector<std::size_t> cycle{next};
          while (const auto step = previous.at(here)) {
            cycle.push_back(*step);
            here = pairs_[*step].origin;
          }
          cycle.push_back(wanted);
          std::reverse(cycle.begin(), cycle.end());
          return cycle;
        }
        if (previous.contains(pair.destination) || fleet_->FreeStand(NameOfPort(pair.destination))) continue;
        previous[pair.destination] = next;
        open.push_back(pair.destination);
      }
    }
    return {};
  }

  // Binds each inbound flight to the stand its successor actually frees. Nothing when no order of them works.
  [[nodiscard]] std::vector<StudyMove> Exchange(const std::vector<std::size_t>& cycle) {
    const std::size_t n = cycle.size();
    std::vector<std::size_t> requests;
    std::vector<StudyAircraft*> tails;
    for (const std::size_t member : cycle) {
      requests.push_back(pairs_[member].requests.front());
      const std::int64_t passengers = day_.flights[requests.back()].request.passengers;
      const auto candidates = fleet_->Candidates(NameOfPort(pairs_[member].origin));
      tails.push_back(*std::min_element(candidates.begin(), candidates.end(), [&](const auto* a, const auto* b) {
        const auto left_empty = [&](const StudyAircraft* one) { return -std::min<std::int64_t>(one->type->seats, passengers); };
        return std::tuple(left_empty(a), a->ready_s, std::string_view(a->id)) <
               std::tuple(left_empty(b), b->ready_s, std::string_view(b->id));
      }));
    }
    for (std::size_t first = 0; first < n; ++first) {
      std::vector<double> floor_s(n, 0.0);  // when the stand each one goes to is free
      for (std::size_t round = 0; round < n + 2; ++round) {
        std::vector<Booking> booked;
        std::vector<std::optional<StudyPlan>> plans(n);
        std::size_t planned = 0;
        for (; planned < n; ++planned) {
          const std::size_t i = (first + planned) % n;
          auto unused = UnservedReason::kNoAircraft;
          auto choice = Choose(requests[i], pairs_[cycle[i]], std::span(&tails[i], 1), *tails[(i + 1) % n]->stand, floor_s[i],
                               unused);
          if (!choice) break;
          const auto bookings = StudyAirspace::Commit(choice->plan);
          booked.insert(booked.end(), bookings.begin(), bookings.end());
          plans[i] = std::move(choice->plan);
        }
        const bool all_fly = planned == n;
        if (all_fly) {
          bool all_free = true;
          for (std::size_t i = 0; i < n; ++i) {
            floor_s[i] = plans[(i + 1) % n]->stand_release_s;
            all_free = all_free && plans[i]->touchdown_s - traffic_.landing_s + kSlackS >= floor_s[i];
          }
          if (all_free) {
            std::vector<StudyMove> moves;
            for (std::size_t i = 0; i < n; ++i)
              moves.push_back(Finish(requests[i], *tails[i], *tails[(i + 1) % n]->stand, *plans[i]));
            return moves;
          }
        }
        StudyAirspace::Undo(booked);
        if (!all_fly) break;
      }
    }
    return {};
  }

  void MeasureUse() {
    const double opens_s = traffic_.OpeningS();
    for (std::size_t i = 0; i < network_.vertiports.size(); ++i) {
      const models::StudyVertiport& port = network_.vertiports[i];
      std::vector<double>& busy_s = day_.pads_busy_s.emplace_back();
      for (const models::StudyFato& fato : port.fatos)
        busy_s.push_back(air_->Pad(graph_.Find(models::FatoId(port.id, fato.id)).value()).BusyS(opens_s, closes_s_));
      day_.surfaces.push_back(surfaces_[i].Model());
    }
    for (std::size_t i = 0; i < network_.links.size(); ++i) {
      const int layers = network_.links[i].segment == models::RouteSegment::kCruise ? traffic_.altitude_layers : 1;
      std::vector<double>& busy_s = day_.links_busy_s.emplace_back();
      for (int layer = 0; layer < layers; ++layer) busy_s.push_back(air_->Lane(i, layer).BusyS(opens_s, closes_s_));
    }
    for (std::size_t i = 0; i < network_.vertiports.size(); ++i)
      day_.connected_pairs += std::ssize(RoutesFrom(i, traffic_.cruise_mps));
  }

  const models::StudyNetwork& network_;
  const models::RouteGraph& graph_;
  const StudyTraffic& traffic_;
  double closes_s_;
  std::unordered_map<std::string, std::size_t> port_index_;
  std::map<double, std::vector<std::optional<PathsByDestination>>> routes_by_speed_;  // plans point into them
  std::unique_ptr<StudyFleet> fleet_;
  std::deque<TaxiSurface> surfaces_;     // by vertiport; claims point into them
  std::optional<StudyAirspace> air_;
  std::vector<Pair> pairs_;              // in the order of their first requests
  std::vector<std::vector<std::size_t>> leaving_;   // the pairs from each vertiport, by name
  std::vector<std::vector<std::size_t>> touching_;  // those from and to it
  std::priority_queue<Head, std::vector<Head>, std::greater<>> waiting_;
  StudyDay day_;
};

}  // namespace

StudyDay PlanStudyDay(const models::StudyNetwork& network, const models::RouteGraph& graph, const StudyTraffic& traffic) {
  return DayPlanner(network, graph, traffic).Run();
}

}  // namespace aerodt::engine::simulation
