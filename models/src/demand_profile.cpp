#include "aerodt/models/demand_profile.hpp"

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstddef>
#include <iterator>
#include <map>
#include <set>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {
namespace {

namespace numeric = foundation::numeric;
using Counts = std::vector<std::int64_t>;

constexpr std::int64_t kMinutesPerDay = 24 * 60;

[[nodiscard]] int BinaryDigits(std::int64_t count) { return std::bit_width(static_cast<std::uint64_t>(count)); }

struct Division {
  std::int64_t whole;
  std::int64_t rest;
};

// a * b / c for 0 <= b <= c. A request may ask for as many people as a JavaScript number counts (2^53), and two such counts
// multiplied do not fit 64 bits: then one binary digit of `a` after the other.
[[nodiscard]] Division MultiplyDivide(std::int64_t a, std::int64_t b, std::int64_t c) {
  if (BinaryDigits(a) + BinaryDigits(b) < 64) return {a * b / c, a * b % c};
  Division result{0, 0};
  for (int digit = BinaryDigits(a) - 1; digit >= 0; --digit) {
    const std::int64_t rest = 2 * result.rest + ((a >> digit) & 1) * b;  // less than 3 * c
    result = {2 * result.whole + rest / c, rest % c};
  }
  return result;
}

// The double nearest to a * b / c for 0 <= b <= c, as dividing unbounded whole numbers gives it: rounded once.
[[nodiscard]] double NearestQuotient(std::int64_t a, std::int64_t b, std::int64_t c) {
  if (BinaryDigits(a) + BinaryDigits(b) <= 53 && BinaryDigits(c) <= 53) {
    return static_cast<double>(a * b) / static_cast<double>(c);
  }
  Division result = MultiplyDivide(a, b, c);
  int behind_the_point = 0;
  while (result.rest != 0 && BinaryDigits(result.whole) < 55) {  // two more than a double keeps
    result = {2 * result.whole + 2 * result.rest / c, 2 * result.rest % c};
    ++behind_the_point;
  }
  if (result.rest != 0) result.whole |= 1;  // so that what is left can still decide between two neighbours
  return std::ldexp(static_cast<double>(result.whole), -behind_the_point);
}

[[nodiscard]] std::int64_t WholePart(double value) { return numeric::RoundToInteger(std::floor(value)); }

// Somebody a unit can go to: what is still owed after the whole units, and the turn that decides between equals.
struct Claim {
  double owed;
  std::int64_t turn;
  std::size_t index;
};

[[nodiscard]] bool NextInLine(const Claim& a, const Claim& b) { return a.owed != b.owed ? a.owed > b.owed : a.turn < b.turn; }

// `total` as whole units: the whole part of each exact amount, and one more for those with the most left over.
[[nodiscard]] Counts RoundedToTotal(std::int64_t total, const std::vector<double>& exact) {
  Counts counts;
  std::vector<Claim> claims;
  std::int64_t missing = total;
  for (std::size_t i = 0; i < exact.size(); ++i) {
    counts.push_back(WholePart(exact[i]));
    claims.push_back({exact[i] - static_cast<double>(counts[i]), static_cast<std::int64_t>(i), i});
    missing -= counts[i];
  }
  std::sort(claims.begin(), claims.end(), NextInLine);
  // Beyond some 6e15 units the rounding of a double is as large as a unit, and the whole parts can pass the total. Then as
  // many of the last in line go without as there are units too many.
  const std::int64_t given = missing < 0 ? std::ssize(claims) + missing : std::min<std::int64_t>(missing, std::ssize(claims));
  for (std::int64_t i = 0; i < given; ++i) ++counts[claims[static_cast<std::size_t>(i)].index];
  return counts;
}

// The largest remainder where the shares are people themselves.
[[nodiscard]] Counts LargestRemainderOfCounts(std::int64_t total, const std::vector<HourTrips>& hours) {
  std::int64_t weight = 0;
  for (const HourTrips& hour : hours) weight += hour.trips;
  if (total <= 0 || weight <= 0) return Counts(hours.size(), 0);
  std::vector<double> exact;
  for (const HourTrips& hour : hours) exact.push_back(NearestQuotient(total, hour.trips, weight));
  return RoundedToTotal(total, exact);
}

// Shares out whole units hour after hour, carrying the rounding over.
//
// Each unit goes to whoever has the most owed, so the sum is exact in every hour and, across hours, each share gets what it is
// owed to within one unit. `turns` orders those owed the same; not given, their position does.
class CarriedRemainder {
 public:
  explicit CarriedRemainder(std::vector<double> shares, std::vector<std::int64_t> turns = {})
      : shares_(std::move(shares)), turns_(std::move(turns)), owed_(shares_.size(), 0.0) {
    for (std::size_t i = turns_.size(); i < shares_.size(); ++i) turns_.push_back(static_cast<std::int64_t>(i));
    for (double& share : shares_) share = numeric::MaxOf(0.0, share);
    weight_ = numeric::Sum(shares_);
  }

  [[nodiscard]] Counts Next(std::int64_t total) {
    Counts counts(shares_.size(), 0);
    if (total <= 0 || weight_ <= 0.0) return counts;
    std::int64_t missing = total;
    std::vector<Claim> claims;
    claims.reserve(shares_.size());
    for (std::size_t i = 0; i < shares_.size(); ++i) {
      owed_[i] += static_cast<double>(total) * shares_[i] / weight_;
      counts[i] = std::max<std::int64_t>(0, WholePart(owed_[i]));
      claims.push_back({numeric::RoundToDigits(owed_[i] - static_cast<double>(counts[i]), 9), turns_[i], i});
      missing -= counts[i];
    }
    if (missing < 0) {
      // Floating drift could floor to one more than the hour holds: take it back where the most is left over, which makes that
      // share the first to be served in the next hour.
      std::sort(claims.begin(), claims.end(),
                [](const Claim& a, const Claim& b) { return a.owed != b.owed ? a.owed > b.owed : a.turn > b.turn; });
      for (const Claim& claim : claims) {
        if (missing >= 0) break;
        if (counts[claim.index] == 0) continue;
        --counts[claim.index];
        ++missing;
      }
    } else {
      std::sort(claims.begin(), claims.end(), NextInLine);
      claims.resize(std::min(claims.size(), static_cast<std::size_t>(missing)));
      for (const Claim& claim : claims) ++counts[claim.index];
    }
    for (std::size_t i = 0; i < counts.size(); ++i) owed_[i] -= static_cast<double>(counts[i]);
    return counts;
  }

 private:
  std::vector<double> shares_;
  std::vector<std::int64_t> turns_;
  std::vector<double> owed_;
  double weight_{};
};

// The largest share first, equal ones by name.
template <typename Leg>
void SortByShare(std::vector<Leg>& legs) {
  std::stable_sort(legs.begin(), legs.end(),
                   [](const Leg& a, const Leg& b) { return a.share != b.share ? a.share > b.share : a.leg < b.leg; });
}

// The unconstrained OD market over every selected vertiport.
[[nodiscard]] std::vector<LegShare> PotentialLegs(const std::vector<DeckShare>& listed) {
  foundation::records::OrderedMap<std::string, DeckShare> decks;  // of a deck listed twice the last shares count
  for (const DeckShare& deck : listed) decks.Set(deck.vertiport, deck);
  std::vector<LegShare> legs;
  for (const auto& [origin, start] : decks) {
    numeric::CompensatedSum rest;
    for (const auto& [name, deck] : decks) {
      if (name != origin) rest.Add(deck.arrival_share);
    }
    for (const auto& [destination, end] : decks) {
      if (destination == origin) continue;
      const double share = rest.Value() > 0.0 ? start.departure_share * end.arrival_share / rest.Value() : 0.0;
      legs.push_back({{origin, destination}, share});
    }
  }
  const double total = numeric::SumOf(legs, [](const LegShare& leg) { return leg.share; });
  for (LegShare& leg : legs) leg.share = total > 0.0 ? leg.share / total : 0.0;
  SortByShare(legs);
  return legs;
}

[[nodiscard]] std::set<DeckLeg> ConnectedLegs(const OdNetwork& network) {
  std::set<DeckLeg> connected;
  for (const DeckLeg& pair : network.pairs) {
    if (pair.from == pair.to) continue;
    connected.insert(pair);
    connected.insert({pair.to, pair.from});
  }
  if (!network.available_legs) return connected;
  std::set<DeckLeg> available;
  for (const DeckLeg& leg : *network.available_legs) {
    if (connected.contains(leg)) available.insert(leg);
  }
  return available;
}

template <typename Condition>
[[nodiscard]] std::vector<LegDemand*> LegsInUse(std::vector<LegDemand>& legs, Condition&& condition) {
  std::vector<LegDemand*> found;
  for (LegDemand& leg : legs) {
    if (leg.direct_share > 0.0 && condition(leg.leg)) found.push_back(&leg);
  }
  return found;
}

// Legs that are owed the same come up in rounds, like the games of a tournament: within a round no deck is left twice or
// reached twice, where the order of names would serve every leg of the first deck before the second one's.
[[nodiscard]] std::vector<std::int64_t> TurnsOf(const std::vector<LegDemand>& legs) {
  std::map<std::string, std::int64_t> place;
  for (const LegDemand& leg : legs) {
    place[leg.leg.from] = 0;
    place[leg.leg.to] = 0;
  }
  const std::int64_t count = std::ssize(place);
  std::int64_t next = 0;
  for (auto& [deck, position] : place) position = next++;
  std::vector<std::int64_t> turns;
  for (const LegDemand& leg : legs) {
    const std::int64_t from = place[leg.leg.from];
    turns.push_back((from + place[leg.leg.to]) % count * count + from);
  }
  return turns;
}

template <typename Leg>
void AppendRows(std::vector<DemandRow>& rows, std::int64_t service_hour, const std::vector<Leg>& legs, const Counts& counts) {
  for (std::size_t i = 0; i < legs.size(); ++i) {
    if (counts[i] > 0) rows.push_back({service_hour, legs[i].leg, counts[i]});
  }
}

template <typename Leg>
[[nodiscard]] std::vector<double> SharesOf(const std::vector<Leg>& legs) {
  std::vector<double> shares;
  for (const Leg& leg : legs) shares.push_back(leg.share);
  return shares;
}

// Shares the people of each hour out to the directions of the day, a cabin at a time.
class CabinSharing {
 public:
  CabinSharing(const std::vector<DemandRow>& rows, std::int64_t size) : size_(size) {
    for (const DemandRow& row : rows) {
      if (row.passengers < 0) throw std::invalid_argument("passengers: a row cannot have fewer than none");
      by_hour_[row.service_hour] += row.passengers;
      routes_[row.leg].wanted += row.passengers;
      total_ += row.passengers;
    }
    // Both directions of a pair stand next to each other when the need is the same.
    std::map<std::pair<DeckLeg, DeckLeg>, Route*> pairs;
    for (auto& [leg, route] : routes_) {
      const DeckLeg reverse{leg.to, leg.from};
      const auto back = routes_.find(reverse);
      if (back != routes_.end()) route.back = &back->second;
      pairs[{std::min(leg, reverse), leg}] = &route;
    }
    std::int64_t turn = 0;
    for (const auto& [pair, route] : pairs) route->turn = turn++;
  }

  [[nodiscard]] std::vector<DemandRow> Groups() {
    std::vector<DemandRow> groups;
    std::int64_t cumulative = 0;
    for (const auto& [service_hour, count] : by_hour_) {
      cumulative += count;
      Owe(cumulative);
      if (FillUp(FillWholeCabins(count)) != 0) throw std::logic_error("the passengers of an hour did not all find a direction");
      for (auto& [leg, route] : routes_) {
        if (route.batch == 0) continue;
        groups.push_back({service_hour, leg, route.batch});
        route.allocated += route.batch;
      }
    }
    return groups;
  }

 private:
  // People, and parts of a person in units of 1 / total: never rounded, so even the smallest OD pair keeps its fraction.
  struct Owed {
    std::int64_t people{};
    std::int64_t parts{};
    auto operator<=>(const Owed&) const = default;
  };
  struct Route {
    std::int64_t wanted{};     // people of the day
    std::int64_t allocated{};  // of the hours before
    std::int64_t batch{};      // of this hour
    Owed owed;
    Owed need;
    const Route* back{};
    std::int64_t turn{};
    [[nodiscard]] bool Open() const { return allocated < wanted; }
  };

  // What each direction should have had by the end of the hour and has not.
  void Owe(std::int64_t cumulative) {
    open_.clear();
    for (auto& [leg, route] : routes_) {
      route.batch = 0;
      if (!route.Open()) continue;
      const Division due = MultiplyDivide(cumulative, route.wanted, total_);
      route.owed = {due.whole - route.allocated, due.rest};
      open_.push_back(&route);
    }
  }

  // Whole cabins, to whoever is owed the most first. Answers how many people are left, as the next step does.
  [[nodiscard]] std::int64_t FillWholeCabins(std::int64_t left) {
    std::stable_sort(open_.begin(), open_.end(), [](const Route* a, const Route* b) { return a->owed > b->owed; });
    for (Route* route : open_) {
      route->batch = std::min(left, std::max<std::int64_t>(0, route->owed.people) / size_ * size_);
      left -= route->batch;
    }
    return left;
  }

  // Alongside the unmet share, favor a return load. A full deck often needs that exchange before an incoming aircraft can get a
  // stand.
  [[nodiscard]] std::int64_t FillUp(std::int64_t left) {
    for (Route* route : open_) {
      route->need = {route->owed.people - route->batch, route->owed.parts};
      const Route* back = route->back;
      if (back == nullptr || !back->Open() || back->owed.people < back->batch) continue;
      route->need.people += back->owed.people - back->batch;
      route->need.parts += back->owed.parts;
      if (route->need.parts >= total_) {
        route->need.parts -= total_;
        ++route->need.people;
      }
    }
    std::sort(open_.begin(), open_.end(),
              [](const Route* a, const Route* b) { return a->need != b->need ? a->need > b->need : a->turn < b->turn; });
    for (Route* route : open_) {
      if (left == 0) break;
      const std::int64_t extra = std::min({left, size_, route->wanted - route->allocated - route->batch});
      route->batch += extra;
      left -= extra;
    }
    return left;
  }

  std::int64_t size_;
  std::int64_t total_{};
  std::map<std::int64_t, std::int64_t> by_hour_;
  std::map<DeckLeg, Route> routes_;
  std::vector<Route*> open_;  // directions that have not had everybody yet
};

}  // namespace

std::vector<std::int64_t> LargestRemainder(std::int64_t total, std::span<const double> shares) {
  const double weight = numeric::SumOf(shares, [](double share) { return numeric::MaxOf(0.0, share); });
  if (total <= 0 || weight <= 0.0) return Counts(shares.size(), 0);
  std::vector<double> exact;
  for (const double share : shares) exact.push_back(static_cast<double>(total) * numeric::MaxOf(0.0, share) / weight);
  return RoundedToTotal(total, exact);
}

std::vector<WindowHour> WindowHours(std::int64_t start_minutes, std::int64_t end_minutes) {
  std::vector<WindowHour> hours;
  if (start_minutes == end_minutes) return hours;
  const std::int64_t span = numeric::FloorModulo(end_minutes - start_minutes, kMinutesPerDay);
  const std::int64_t close = start_minutes + (span != 0 ? span : kMinutesPerDay);
  for (std::int64_t minute = start_minutes; minute < close;) {
    const std::int64_t hour = numeric::FloorDivide(minute, std::int64_t{60});
    const std::int64_t edge = (hour + 1) * 60;
    const auto held = static_cast<double>(std::min(edge, close) - minute);
    hours.push_back({numeric::FloorModulo(hour, std::int64_t{24}), numeric::RoundToDigits(held / 60.0, 6)});
    minute = edge;
  }
  return hours;
}

double WindowShare(std::int64_t start_minutes, std::int64_t end_minutes) {
  const double covered = numeric::SumOf(WindowHours(start_minutes, end_minutes), [](const WindowHour& hour) {
    return kHourlyDeparturePct[static_cast<std::size_t>(hour.hour)] * hour.held;
  });
  return covered / numeric::Sum(kHourlyDeparturePct);
}

std::int64_t WindowDemand(std::int64_t daily_trips, std::int64_t start_minutes, std::int64_t end_minutes) {
  const auto trips = static_cast<double>(std::max<std::int64_t>(0, daily_trips));
  return numeric::RoundToInteger(trips * WindowShare(start_minutes, end_minutes));
}

std::vector<HourTrips> TripsByHour(std::int64_t window_trips, std::int64_t start_minutes, std::int64_t end_minutes) {
  std::vector<double> weights;
  for (const WindowHour& hour : WindowHours(start_minutes, end_minutes)) {
    weights.push_back(kHourlyDeparturePct[static_cast<std::size_t>(hour.hour)] * hour.held);
  }
  std::vector<HourTrips> hours;
  std::int64_t service_hour = numeric::FloorDivide(start_minutes, std::int64_t{60});
  for (const std::int64_t trips : LargestRemainder(window_trips, weights)) hours.push_back({service_hour++, trips});
  return hours;
}

foundation::records::OrderedMap<std::int64_t, std::int64_t> HourlyTrips(std::int64_t daily_trips, std::int64_t start_minutes,
                                                                        std::int64_t end_minutes) {
  foundation::records::OrderedMap<std::int64_t, std::int64_t> by_clock;
  const std::int64_t window_trips = WindowDemand(daily_trips, start_minutes, end_minutes);
  for (const HourTrips& hour : TripsByHour(window_trips, start_minutes, end_minutes)) {
    by_clock[numeric::FloorModulo(hour.service_hour, std::int64_t{24})] += hour.trips;
  }
  return by_clock;
}

OdAllocation AllocateOd(const OdNetwork& network) {
  const std::set<DeckLeg> connected = ConnectedLegs(network);
  OdAllocation allocation;
  allocation.redistribution_rate = numeric::MinOf(1.0, numeric::MaxOf(0.0, network.redistribution_rate));
  std::vector<LegShare> disconnected;
  for (LegShare& leg : PotentialLegs(network.decks)) {
    if (connected.contains(leg.leg)) {
      allocation.legs.push_back({std::move(leg.leg), leg.share, leg.share, 0.0});
    } else {
      disconnected.push_back(std::move(leg));
    }
  }

  for (const LegShare& missing : disconnected) {
    std::vector<LegDemand*> candidates =
        LegsInUse(allocation.legs, [&](const DeckLeg& leg) { return leg.from == missing.leg.from; });
    if (candidates.empty()) {
      candidates = LegsInUse(allocation.legs, [&](const DeckLeg& leg) { return leg.to == missing.leg.to; });
    }
    const double transferable = candidates.empty() ? 0.0 : missing.share * allocation.redistribution_rate;
    const double remainder = missing.share - transferable;
    if (remainder > 0.0) allocation.lost_legs.push_back({missing.leg, remainder});
    const double weight = numeric::SumOf(candidates, [](const LegDemand* leg) { return leg->direct_share; });
    for (LegDemand* leg : candidates) leg->redistributed_share += transferable * (leg->direct_share / weight);
  }

  for (LegDemand& leg : allocation.legs) leg.share = leg.direct_share + leg.redistributed_share;
  SortByShare(allocation.legs);
  allocation.direct_share = numeric::SumOf(allocation.legs, [](const LegDemand& leg) { return leg.direct_share; });
  allocation.disconnected_share = numeric::SumOf(disconnected, [](const LegShare& leg) { return leg.share; });
  allocation.redistributed_share =
      numeric::SumOf(allocation.legs, [](const LegDemand& leg) { return leg.redistributed_share; });
  allocation.lost_share = numeric::MaxOf(0.0, 1.0 - allocation.direct_share - allocation.redistributed_share);
  return allocation;
}

std::int64_t DemandRow::Hour() const { return numeric::FloorModulo(service_hour, std::int64_t{24}); }

DemandPlan PlanDemand(const OdAllocation& allocation, const std::vector<HourTrips>& hours) {
  DemandPlan plan;
  plan.redistribution_rate = allocation.redistribution_rate;
  for (const HourTrips& hour : hours) plan.window += hour.trips;
  const std::array<double, 3> shares{allocation.direct_share, allocation.redistributed_share, allocation.lost_share};
  const Counts parts = LargestRemainder(plan.window, shares);
  plan.direct = parts[0];
  plan.redistributed = parts[1];
  plan.lost = parts[2];

  const Counts served = LargestRemainderOfCounts(plan.Schedulable(), hours);
  CarriedRemainder scheduled(SharesOf(allocation.legs), TurnsOf(allocation.legs));
  for (std::size_t i = 0; i < hours.size(); ++i) {
    AppendRows(plan.rows, hours[i].service_hour, allocation.legs, scheduled.Next(served[i]));
  }
  // Attribute the network loss to the direction originally requested. Each service-hour total then reconciles with the input
  // demand curve.
  if (plan.lost > 0) {
    CarriedRemainder left(SharesOf(allocation.lost_legs));
    for (std::size_t i = 0; i < hours.size(); ++i) {
      AppendRows(plan.lost_rows, hours[i].service_hour, allocation.lost_legs, left.Next(hours[i].trips - served[i]));
    }
  }
  return plan;
}

std::vector<DemandRow> CabinGroups(const std::vector<DemandRow>& rows, std::int64_t size) {
  return size <= 1 ? rows : CabinSharing(rows, size).Groups();
}

}  // namespace aerodt::models
