#include "aerodt/models/rotation_dispatch.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <future>
#include <iterator>
#include <set>
#include <tuple>
#include <unordered_map>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/random/mersenne_twister.hpp"
#include "rotation_dispatch_day.hpp"

namespace aerodt::models {
namespace {

namespace numeric = foundation::numeric;
using dispatch::DayPlan;
using dispatch::HourPlan;
using dispatch::Ranking;

constexpr std::int64_t kMinutesPerDay = 24 * 60;
constexpr int kMostExamined = 48;
constexpr std::size_t kWidestFrontier = 48;
constexpr std::int64_t kSeatsWithoutFleet = 4;

[[nodiscard]] bool Contains(const std::vector<std::size_t>& decks, std::size_t deck) {
  return std::ranges::find(decks, deck) != decks.end();
}

// ------------------------------------------------------------------------------------------------- what both rankings share

// All decks that anybody speaks of, by name.
void NumberDecks(DayPlan& plan) {
  std::set<std::string> names;
  for (const DispatchDeck& deck : plan.request.decks) names.insert(deck.vertiport);
  for (const FleetAircraft& aircraft : plan.request.fleet) names.insert(aircraft.place.vertiport);
  for (const DemandRow& row : plan.request.demand) names.insert({row.leg.from, row.leg.to});
  for (const RotationLeg& leg : plan.network.Legs()) names.insert({leg.origin, leg.destination});
  for (const std::string& name : names) plan.decks.emplace_back().vertiport = name;
}

[[nodiscard]] std::size_t NumberOf(const DayPlan& plan, const std::string& vertiport) {
  return static_cast<std::size_t>(std::ranges::lower_bound(plan.decks, vertiport, {}, &dispatch::DeckOfDay::vertiport) -
                                  plan.decks.begin());
}

void OpenDecks(DayPlan& plan) {
  for (const DispatchDeck& given : plan.request.decks) {
    dispatch::DeckOfDay& deck = plan.decks[NumberOf(plan, given.vertiport)];
    deck.name = given.name;
    deck.open = true;
    deck.has_charger = !given.chargers.empty();
    const std::set<std::string> stands(given.stands.begin(), given.stands.end());
    deck.stands.assign(stands.begin(), stands.end());
    const std::set<std::string> chargers(given.chargers.begin(), given.chargers.end());
    for (const std::string& stand : deck.stands) deck.powered.push_back(chargers.contains(stand));
  }
}

// The people of a service hour by leg: the origins as they come in the demand, then the destinations of each.
[[nodiscard]] std::vector<dispatch::RequestedLeg> RequestedIn(const DayPlan& plan, std::int64_t service_hour) {
  std::vector<dispatch::RequestedLeg> legs;
  std::unordered_map<std::size_t, std::size_t> places;  // by pair of decks
  std::vector<std::size_t> origins;
  for (const DemandRow& row : plan.request.demand) {
    if (row.service_hour != service_hour) continue;
    const std::size_t from = NumberOf(plan, row.leg.from);
    const std::size_t to = NumberOf(plan, row.leg.to);
    const auto [place, is_new] = places.try_emplace(plan.PairOf(from, to), legs.size());
    if (is_new) legs.push_back({from, to, 0});
    legs[place->second].passengers += row.passengers;
    if (!Contains(origins, from)) origins.push_back(from);
  }
  std::ranges::stable_sort(legs, {}, [&](const dispatch::RequestedLeg& leg) {
    return std::ranges::find(origins, leg.from) - origins.begin();
  });
  return legs;
}

// Estimates cabin-sized groups inside the observed OD and hour, at minute resolution.
[[nodiscard]] std::vector<dispatch::PassengerRelease> ReleasesOf(const HourPlan& hour, std::int64_t cabin,
                                                                 foundation::random::MersenneTwister& random) {
  const std::int64_t minutes = std::max<std::int64_t>(1, (hour.end_s - hour.begin_s) / 60);
  std::vector<dispatch::RequestedLeg> legs = hour.requested;
  std::ranges::sort(legs, {}, [](const dispatch::RequestedLeg& leg) { return std::pair(leg.from, leg.to); });
  std::vector<dispatch::PassengerRelease> releases;
  for (const auto& [from, to, passengers] : legs) {
    if (passengers <= 0) continue;
    const std::int64_t groups =
        std::min(minutes, numeric::CeilToInteger(static_cast<double>(passengers) / static_cast<double>(cabin)));
    for (std::int64_t i = 0; i < groups; ++i) {
      const std::int64_t first = i * minutes / groups;
      const std::int64_t stop = (i + 1) * minutes / groups;
      const std::int64_t minute = first + static_cast<std::int64_t>(random.Below(static_cast<std::uint64_t>(stop - first)));
      const std::int64_t size = (i + 1) * passengers / groups - i * passengers / groups;
      releases.push_back({hour.begin_s + minute * 60, from, to, size});
    }
  }
  std::ranges::sort(releases);
  return releases;
}

// The hours of the operating day, each with the seconds it runs between.
void PlanHours(DayPlan& plan, std::int64_t cabin) {
  const DispatchRequest& request = plan.request;
  const std::int64_t span = numeric::FloorModulo(request.end_minutes - request.start_minutes, kMinutesPerDay);
  plan.start_s = request.start_minutes * 60;
  plan.end_s = plan.start_s + (span != 0 ? span : kMinutesPerDay) * 60;
  std::int64_t hour_begin_s = numeric::FloorDivide(request.start_minutes, 60) * 3600;
  foundation::random::MersenneTwister random(request.seed);
  for (const WindowHour& held : WindowHours(request.start_minutes, request.end_minutes)) {
    HourPlan& hour = plan.hours.emplace_back();
    hour.clock_hour = held.hour;
    hour.begin_s = std::max(hour_begin_s, plan.start_s);
    hour.end_s = std::min(hour_begin_s + 3600, plan.end_s);
    hour.requested = RequestedIn(plan, hour.ServiceHour());
    if (request.release == DemandRelease::kSpread) hour.releases = ReleasesOf(hour, cabin, random);
    if (request.passenger_limits) {
      const auto limit = request.passenger_limits->find(hour.ServiceHour());
      hour.passengers_allowed = limit == request.passenger_limits->end() ? 0 : limit->second;
    }
    hour_begin_s += 3600;
  }
}

[[nodiscard]] dispatch::CabinLeg CabinLegOf(const LegNetwork& network, const RotationLeg& leg, const FlownCabin& cabin) {
  dispatch::CabinLeg flown;
  flown.leg = &leg;
  const auto loads = static_cast<std::size_t>(cabin.seats) + 1;
  for (std::size_t i = 0; i < leg.options.size(); ++i) {
    const PricedOption& option = network.Price(leg, i, cabin);
    flown.options.push_back(&option);
    std::vector<LoadedCost>& costs = flown.costs.emplace_back();
    for (std::size_t load = 0; load < loads; ++load)
      costs.push_back(LoadedCostOf(option.energy, *cabin.pack, cabin.seats, static_cast<std::int64_t>(load)));
    if (i == 0) {
      for (const LoadedCost& cost : costs) flown.needed_pct.push_back(cost.required_pct);
    } else {
      for (std::size_t load = 0; load < loads; ++load)
        flown.needed_pct[load] = numeric::MinOf(flown.needed_pct[load], costs[load].required_pct);
    }
  }
  return flown;
}

void PriceFleet(DayPlan& plan, std::int64_t cabin) {
  std::map<std::pair<std::int64_t, std::string>, std::size_t> places;
  const auto place_of = [&](std::int64_t seats, const std::string& flight_model) {
    const auto [place, is_new] = places.try_emplace({seats, flight_model}, plan.variants.size());
    if (is_new) plan.variants.emplace_back().cabin = plan.network.CabinOf(seats, flight_model);
    return place->second;
  };
  for (const FleetAircraft& aircraft : plan.request.fleet) {
    const std::string flight_model = aircraft.asset_id.empty() ? "" : plan.catalog->At(aircraft.asset_id).flight_model;
    plan.variant_of.push_back(place_of(aircraft.place.seats, flight_model));
  }
  if (plan.variants.empty()) place_of(cabin, "");

  const std::size_t pairs = plan.decks.size() * plan.decks.size();
  plan.shortest_s.assign(pairs, dispatch::kNever);
  for (dispatch::Variant& variant : plan.variants) variant.legs.resize(pairs);
  for (const RotationLeg& leg : plan.network.Legs()) {
    const std::size_t pair = plan.PairOf(NumberOf(plan, leg.origin), NumberOf(plan, leg.destination));
    for (dispatch::Variant& variant : plan.variants) {
      variant.legs[pair] = CabinLegOf(plan.network, leg, variant.cabin);
      for (const PricedOption* const option : variant.legs[pair].options)
        plan.shortest_s[pair] = numeric::MinOf(plan.shortest_s[pair], BlockSeconds(*option));
    }
  }
}

[[nodiscard]] DayPlan PlanOf(const LegNetwork& network, const DispatchRequest& request, const CatalogSource& catalog) {
  DayPlan plan(network, request);
  std::vector<std::int64_t> seats;
  for (const FleetAircraft& aircraft : request.fleet) {
    seats.push_back(aircraft.place.seats);
    if (!aircraft.asset_id.empty() && !plan.catalog) plan.catalog = catalog();
  }
  std::ranges::sort(seats);
  const std::int64_t cabin = seats.empty() ? kSeatsWithoutFleet : seats[(seats.size() - 1) / 2];
  NumberDecks(plan);
  OpenDecks(plan);
  PlanHours(plan, cabin);
  PriceFleet(plan, cabin);
  return plan;
}

// ------------------------------------------------------------------------------------------------- which day is better

[[nodiscard]] auto ScoreOf(const Timetable& day) {
  const std::int64_t flights = std::ssize(day.flights);
  const std::int64_t passengers = day.summary.carried_passengers;
  const bool by_passengers = day.objective == SearchObjective::kPassengers;
  return std::tuple(by_passengers ? passengers : flights, by_passengers ? flights : passengers, -day.summary.delay_total_s);
}

[[nodiscard]] RankingTrial TrialOf(const Timetable& day) {
  return {day.summary.method, std::ssize(day.flights), day.summary.carried_passengers, day.summary.delay_total_s};
}

// Thrown in the run whose answer nobody waits for any more.
struct GivenUp {};

}  // namespace

// ------------------------------------------------------------------------------------------------- the search

std::string_view TextOf(DemandRelease release) { return release == DemandRelease::kSpread ? "spread" : "hour_start"; }
std::string_view TextOf(SearchObjective objective) {
  return objective == SearchObjective::kPassengers ? "passengers" : "max_flights";
}

Timetable Optimize(const LegNetwork& network, const DispatchRequest& request, const CatalogSource& catalog,
                   const DispatchProgress& progress) {
  const DayPlan plan = PlanOf(network, request, catalog);
  std::atomic<std::int64_t> hours_done{0};
  std::atomic<bool> given_up{false};
  const auto run = [&](Ranking ranking, const auto& before_hour) {
    dispatch::Day day(plan, ranking);
    for (const HourPlan& hour : plan.hours) {
      before_hour();
      day.Fill(hour);
      ++hours_done;
    }
    return day.Finish();
  };
  std::int64_t told = 0;
  const auto tell = [&] {
    for (; progress && told <= hours_done; ++told) progress(told, 2 * std::ssize(plan.hours));
  };

  std::future<Timetable> other = std::async(std::launch::async, [&] {
    return run(Ranking::kDemand, [&] {
      if (given_up) throw GivenUp();
    });
  });
  // Whatever goes wrong here, the other run ends before what it uses does: the future waits for it.
  struct GiveUp {
    std::atomic<bool>& given_up;
    ~GiveUp() { given_up = true; }
  } const give_up{given_up};
  Timetable shortest = run(Ranking::kShortest, tell);
  while (other.wait_for(std::chrono::milliseconds(50)) != std::future_status::ready) tell();
  Timetable by_demand = other.get();
  tell();

  std::vector<RankingTrial> trials{TrialOf(shortest), TrialOf(by_demand)};
  Timetable best = ScoreOf(by_demand) > ScoreOf(shortest) ? std::move(by_demand) : std::move(shortest);
  best.summary.trials = std::move(trials);
  return best;
}

std::optional<RotationSearch::Rotation> RotationSearch::Next() {
  while (true) {
    if (path_.empty()) {
      if (paths_.empty() || examined_ == kMostExamined) return std::nullopt;
      path_ = std::move(paths_.front());
      paths_.pop_front();
      looked_at_ = 0;
      ++examined_;
      if (path_.size() > 1 && Contains(next_[path_.back()].decks, origin_)) return Rotation{path_, origin_};
    }
    const std::vector<std::size_t>& decks = next_[path_.back()].decks;
    while (looked_at_ < decks.size()) {
      const std::size_t deck = decks[looked_at_++];
      if (free_stands_[deck] > 0) {
        if (path_.size() == 1) return Rotation{path_, deck};
        continue;
      }
      // Never promise a staggered stand swap where a single departure into a vacant deck can open the return trip instead.
      if (free_stands_[origin_] == 0 && next_[deck].ready && !Contains(path_, deck) && path_.size() < most_aircraft_ &&
          paths_.size() < kWidestFrontier) {
        paths_.push_back(path_);
        paths_.back().push_back(deck);
      }
    }
    path_.clear();
  }
}

}  // namespace aerodt::models
