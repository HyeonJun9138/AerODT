#include "aerodt/engine/simulation/arrival_sequence.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <functional>
#include <limits>
#include <numeric>
#include <queue>
#include <string_view>
#include <tuple>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using contracts::ArrivalForecast;
using contracts::ArrivalObservation;
using contracts::ArrivalSequencePolicy;
using contracts::GroupWarning;
using foundation::numeric::CompensatedSum;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;

constexpr double kInfinity = std::numeric_limits<double>::infinity();
// Up to this many pending arrivals every order is looked at.
constexpr std::size_t kAllOrdersUpTo = 4;
constexpr std::size_t kMostExchanges = 32;

struct Battery {
  double direct_pct;  // at touchdown when there is no wait
  double burn_pct_per_s;
  double reserve_pct;
  double critical_pct;
};

[[nodiscard]] std::optional<Battery> BatteryOf(const ArrivalObservation& observed) {
  const auto& direct = observed.unimpeded_touchdown_soc_pct;
  const auto& burn = observed.hold_soc_pct_per_s;
  const auto& reserve = observed.reserve_soc_pct;
  const auto& critical = observed.critical_soc_pct;
  for (const auto* number : {&direct, &burn, &reserve, &critical}) {
    if (!*number || !std::isfinite(**number)) return std::nullopt;
  }
  if (*direct <= 100 && *burn > 0 && 0 <= *critical && *critical <= *reserve && *reserve <= 100) {
    return Battery{*direct, *burn, *reserve, *critical};
  }
  return std::nullopt;
}

[[nodiscard]] double DurationOr(const std::optional<double>& seconds, double otherwise) {
  return seconds && std::isfinite(*seconds) && *seconds >= 0 ? *seconds : otherwise;
}

// One arrival with everything that does not depend on the order.
struct Contender {
  const WaitingArrival* arrival;
  std::size_t place;  // in the queue
  double eta_s;
  double available_s;
  double soonest_s;   // the earliest slot
  double direct_s;    // the touchdown if it was cleared now
  double descent_s;
  double vacate_s;
  std::optional<Battery> battery;
  double earliest_s{};  // the slot it gets when nobody else is waiting; only set when orders are compared

  [[nodiscard]] bool Fixed() const { return arrival->approach_started_s || arrival->final_authorized_s; }
};

using Order = std::vector<const Contender*>;

struct Booking {
  const Contender* contender;
  double slot_s;
  double touchdown_s;
  double wait_s;
  std::optional<double> soc_pct;
};

// Where the next booking has to begin.
struct Front {
  double slot_s{-kInfinity};
  double touchdown_s{-kInfinity};
  double clear_s{-kInfinity};
};

// The smaller, the better; the first of the six that differs decides.
using Score = std::array<double, 6>;

template <typename Key>
[[nodiscard]] Order Sorted(Order order, Key key) {
  std::stable_sort(order.begin(), order.end(), [&key](const Contender* a, const Contender* b) { return key(*a) < key(*b); });
  return order;
}

class Contest {
 public:
  Contest(const PadTimeline& pad, double now_s, double buffer_s, const Tuning& tuning)
      : pad_(pad), now_(now_s), buffer_(buffer_s), tuning_(tuning), separation_(tuning.landing_separation_s) {}

  [[nodiscard]] double SlotFrom(double wanted_s) const { return pad_.Earliest(wanted_s, PadOperation::kArrival, separation_); }

  [[nodiscard]] std::vector<Booking> Allocate(const Order& order, Front front) const {
    std::vector<Booking> bookings;
    bookings.reserve(order.size());
    for (const Contender* const c : order) {
      const double slot = SlotFrom(MaxOf(MaxOf(now_, c->soonest_s), front.slot_s + separation_));
      // The dispatch buffer is slack. A fresh path estimate can refine when a pilot will actually arrive without changing
      // this booking.
      const double scheduled_delay = MaxOf(0.0, slot - buffer_ - c->eta_s);
      // The next final may begin only after the previous aircraft has taxied out. Touchdown separation and vacate+descent
      // overlap; whichever takes longer determines this forecast.
      const double touchdown = SlotFrom(
          MaxOf(MaxOf(MaxOf(c->direct_s + scheduled_delay, front.touchdown_s + separation_), front.clear_s + c->descent_s),
                c->available_s));
      const double wait = touchdown - c->direct_s;
      std::optional<double> soc;
      if (c->battery) soc = c->battery->direct_pct - wait * c->battery->burn_pct_per_s;
      bookings.push_back({c, slot, touchdown, wait, soc});
      front = {slot, touchdown, touchdown + c->vacate_s};
    }
    return bookings;
  }

  // Only for arrivals whose battery is known, and at least one of them.
  [[nodiscard]] Score ScoreOf(const std::vector<Booking>& bookings) const {
    double worst_critical = -kInfinity;
    double worst_reserve = -kInfinity;
    double longest_wait = -kInfinity;
    CompensatedSum all_critical;
    CompensatedSum all_reserve;
    CompensatedSum all_waits;
    for (const Booking& booking : bookings) {
      const Battery& battery = *booking.contender->battery;
      const double critical = MaxOf(0.0, battery.critical_pct - *booking.soc_pct);
      const double reserve = battery.reserve_pct - *booking.soc_pct;
      // Count delay already experienced relative to the first requested touchdown, including this candidate's remaining slot
      // delay.
      const double wait = booking.wait_s + MaxOf(0.0, booking.contender->eta_s - booking.contender->arrival->wanted_s);
      worst_critical = MaxOf(worst_critical, critical);
      worst_reserve = MaxOf(worst_reserve, reserve);
      longest_wait = MaxOf(longest_wait, wait);
      all_critical.Add(critical);
      all_reserve.Add(MaxOf(0.0, reserve));
      all_waits.Add(wait);
    }
    return {worst_critical,
            all_critical.Value(),
            MaxOf(0.0, longest_wait - tuning_.maximum_hold_s),
            tuning_.arrival_sequence_policy == ArrivalSequencePolicy::kReserve ? worst_reserve : MaxOf(0.0, worst_reserve),
            all_reserve.Value(),
            longest_wait + all_waits.Value()};
  }

  // Flights separated by a whole free slot do not compete. A later arrival must not strand an earlier aircraft beside an idle
  // pad: a later element with an entire free slot before this one is a missed predecessor. A suffix minimum suffices for all
  // pairs.
  [[nodiscard]] bool Admissible(const Order& order) const {
    double following = kInfinity;
    for (auto c = order.rbegin(); c != order.rend(); ++c) {
      if (following + separation_ <= (*c)->earliest_s) return false;
      following = MinOf(following, (*c)->earliest_s);
    }
    return true;
  }

  // Time left to a limit of the battery depends on both the charge and the hold burn rate. Select the earliest deadline among
  // eligible flights so that a tail can advance several positions in one refresh.
  [[nodiscard]] Order ByDeadline(const Order& pending, double Battery::* limit) const {
    const Order released = Sorted(pending, [](const Contender& c) { return std::tuple(c.earliest_s, c.arrival->sequence); });
    using Entry =
        std::tuple<double, double, std::int64_t, std::size_t>;  // deadline, earliest slot, number, place in `released`
    std::priority_queue<Entry, std::vector<Entry>, std::greater<>> eligible;
    std::vector<bool> placed(released.size(), false);
    Order result;
    result.reserve(released.size());
    std::size_t front = 0;
    std::size_t seen = 0;
    while (result.size() < released.size()) {
      while (placed[front]) ++front;
      const double end = released[front]->earliest_s + separation_;
      for (; seen < released.size() && (seen == front || released[seen]->earliest_s < end); ++seen) {
        const Contender& c = *released[seen];
        const double deadline = c.direct_s + (c.battery->direct_pct - (*c.battery).*limit) / c.battery->burn_pct_per_s;
        eligible.emplace(deadline, c.earliest_s, c.arrival->sequence, seen);
      }
      const std::size_t next = std::get<3>(eligible.top());
      eligible.pop();
      placed[next] = true;
      result.push_back(released[next]);
    }
    return result;
  }

 private:
  const PadTimeline& pad_;
  double now_;
  double buffer_;
  const Tuning& tuning_;
  double separation_;
};

[[nodiscard]] GroupWarning WarningOf(const std::vector<Booking>& bookings) {
  GroupWarning worst = GroupWarning::kNone;
  for (const Booking& booking : bookings) {
    const Battery& battery = *booking.contender->battery;
    worst = std::max(worst, *booking.soc_pct < battery.critical_pct  ? GroupWarning::kCritical
                            : *booking.soc_pct < battery.reserve_pct ? GroupWarning::kReserve
                                                                     : GroupWarning::kNone);
  }
  return worst;
}

// The best order of the pending arrivals that is worth telling the pilots. `unavoidable` comes in as the warning of the present
// order and is lowered to that of the most favourable one.
[[nodiscard]] std::vector<Booking> CompareOrders(const Contest& contest, const Order& pending, const Front& front,
                                                 std::vector<Booking> selected, const Tuning& tuning,
                                                 GroupWarning& unavoidable) {
  // The last issued order is the tie breaker. Small fluctuations in ETA or extrapolated state of charge should not alternate
  // the next pilot.
  const Order previous = Sorted(pending, [](const Contender& c) {
    return std::tuple(c.arrival->cleared_s.value_or(kInfinity), c.arrival->requested_s, c.arrival->sequence);
  });
  const bool issued = std::all_of(pending.begin(), pending.end(), [&tuning](const Contender* c) {
    return c->arrival->forecast_policy == tuning.arrival_sequence_policy;
  });
  if (issued && contest.Admissible(previous)) selected = contest.Allocate(previous, front);

  const Score initial = contest.ScoreOf(selected);
  std::vector<Booking> best = selected;
  Score best_score = initial;
  const auto consider = [&](const Order& candidate) {
    if (!contest.Admissible(candidate)) return;
    std::vector<Booking> proposed = contest.Allocate(candidate, front);
    const Score value = contest.ScoreOf(proposed);
    if (unavoidable != GroupWarning::kNone) unavoidable = std::min(unavoidable, WarningOf(proposed));
    if (value < best_score) {
      best = std::move(proposed);
      best_score = value;
    }
  };
  if (pending.size() <= kAllOrdersUpTo) {
    std::vector<std::size_t> places(pending.size());
    std::iota(places.begin(), places.end(), std::size_t{0});
    Order candidate(pending.size());
    do {
      std::transform(places.begin(), places.end(), candidate.begin(), [&pending](std::size_t place) { return pending[place]; });
      consider(candidate);
    } while (std::next_permutation(places.begin(), places.end()));
  } else {
    Order order;
    order.reserve(selected.size());
    for (const Booking& booking : selected) order.push_back(booking.contender);
    consider(pending);
    consider(Sorted(pending, [](const Contender& c) {
      return std::tuple(c.arrival->requested_s, c.soonest_s, c.arrival->sequence);
    }));
    consider(Sorted(pending, [](const Contender& c) {
      return std::tuple(c.battery->direct_pct - c.battery->reserve_pct, c.soonest_s, c.arrival->sequence);
    }));
    consider(contest.ByDeadline(pending, &Battery::reserve_pct));
    consider(contest.ByDeadline(pending, &Battery::critical_pct));
    for (std::size_t i = 0; i < std::min(order.size() - 1, kMostExchanges); ++i) {
      std::swap(order[i], order[i + 1]);
      consider(order);
      std::swap(order[i], order[i + 1]);
    }
  }

  // Percentage-point noise and little changes inside the EAT revision window leave the previous advice intact. Critical
  // deficits always take precedence over lower-ranked objectives.
  const Score tolerances{0.1, 0.1, 1.0, 0.25, 0.25, tuning.eat_revision_s};
  for (std::size_t i = 0; i < tolerances.size(); ++i) {
    if (std::abs(initial[i] - best_score[i]) > tolerances[i]) return best_score[i] < initial[i] ? best : selected;
  }
  return selected;
}

[[nodiscard]] ArrivalForecast ForecastOf(const Booking& booking, std::int64_t order, ArrivalSequencePolicy policy,
                                         GroupWarning warning, std::string_view reason) {
  const Contender& c = *booking.contender;
  ArrivalForecast forecast;
  forecast.policy = policy;
  forecast.order = order;
  forecast.expected_wait_s = RoundToDigits(booking.wait_s, 1);
  forecast.group_warning = warning;
  if (c.battery) {
    forecast.touchdown_soc_pct = RoundToDigits(MaxOf(0.0, *booking.soc_pct), 2);
    forecast.direct_touchdown_soc_pct = RoundToDigits(MaxOf(0.0, c.battery->direct_pct), 2);
    forecast.touchdown_shortfall_pct = RoundToDigits(MaxOf(0.0, -*booking.soc_pct), 2);
    forecast.reserve_soc_pct = c.battery->reserve_pct;
    forecast.critical_soc_pct = c.battery->critical_pct;
  }
  forecast.expected_touchdown_s = RoundToDigits(booking.touchdown_s, 1);
  forecast.pad_vacate_s = RoundToDigits(c.vacate_s, 1);
  forecast.reason = c.Fixed() ? std::string_view("기발행 접근 허가 유지") : reason;
  return forecast;
}

}  // namespace

std::vector<PlannedArrival> PlanArrivals(std::span<const WaitingArrival> queue, const PadTimeline& pad, double now_s,
                                         double buffer_s, const Tuning& tuning, std::optional<double> occupied_until_s) {
  const ArrivalSequencePolicy policy = tuning.arrival_sequence_policy;
  std::vector<Contender> contenders;
  contenders.reserve(queue.size());
  for (std::size_t place = 0; place < queue.size(); ++place) {
    const ArrivalObservation& observed = *queue[place].observed;
    Contender c{};
    c.arrival = &queue[place];
    c.place = place;
    c.eta_s = MaxOf(now_s, observed.eta_s);
    c.available_s = observed.pad_available_s.value_or(now_s);
    c.soonest_s = MaxOf(c.eta_s + buffer_s, c.available_s);
    c.direct_s = now_s + DurationOr(observed.unimpeded_duration_s, c.eta_s - now_s);
    c.descent_s = DurationOr(observed.final_descent_s, 0.0);
    c.vacate_s = DurationOr(observed.pad_vacate_s, 0.0);
    c.battery = BatteryOf(observed);
    contenders.push_back(c);
  }
  Order fixed;
  Order pending;
  for (const Contender& c : contenders) (c.Fixed() ? fixed : pending).push_back(&c);
  const auto known = [](const Contender* c) { return c->battery.has_value(); };
  const bool manual = tuning.manual_arrival_priority && std::any_of(pending.begin(), pending.end(), [](const Contender* c) {
                        return c->arrival->observed->manual;
                      });
  const bool compare = policy != ArrivalSequencePolicy::kEta && !manual && std::all_of(pending.begin(), pending.end(), known);
  if (compare) {
    fixed = Sorted(std::move(fixed), [](const Contender& c) {
      return std::tuple(!c.arrival->final_authorized_s, c.arrival->final_authorized_s.value_or(0.0),
                        c.arrival->approach_started_s.value_or(0.0));
    });
  } else {
    // The caller supplies the existing committed/manual/ETA ordering. Missing telemetry or explicit ETA mode must reproduce
    // its bookings.
    fixed.clear();
    pending.clear();
    for (const Contender& c : contenders) pending.push_back(&c);
  }

  const Contest contest(pad, now_s, buffer_s, tuning);
  Front front;
  if (occupied_until_s) front.clear_s = *occupied_until_s;
  const std::vector<Booking> granted = contest.Allocate(fixed, front);
  if (!granted.empty()) {
    const Booking& last = granted.back();
    front = {last.slot_s, last.touchdown_s, last.touchdown_s + last.contender->vacate_s};
  }

  std::vector<Booking> selected = contest.Allocate(pending, front);
  const bool exhaustive =
      compare && queue.size() > 1 && pending.size() <= kAllOrdersUpTo &&
      std::all_of(contenders.begin(), contenders.end(), [](const Contender& c) { return c.battery.has_value(); });
  GroupWarning unavoidable = exhaustive ? WarningOf(selected) : GroupWarning::kNone;
  std::string_view reason = "접지 가능 시각과 패드 간격";
  if (compare && pending.size() > 1) {
    for (const Contender* const c : pending) {
      contenders[c->place].earliest_s = contest.SlotFrom(MaxOf(c->soonest_s, front.slot_s + tuning.landing_separation_s));
    }
    selected = CompareOrders(contest, pending, front, std::move(selected), tuning, unavoidable);
    reason = policy == ArrivalSequencePolicy::kBalanced ? "예상 착륙 잔량과 누적 대기시간 비교" : "최저 예상 착륙 예비량 우선";
  } else if (manual) {
    reason = "수동 접근 우선순위 유지";
  } else if (policy != ArrivalSequencePolicy::kEta && !std::all_of(pending.begin(), pending.end(), known)) {
    reason = "배터리 예측 자료 부족, 접지 가능 시각 적용";
  }
  if (exhaustive) unavoidable = std::max(unavoidable, WarningOf(granted));

  std::vector<PlannedArrival> plan;
  plan.reserve(queue.size());
  const auto add = [&](const std::vector<Booking>& bookings) {
    for (const Booking& booking : bookings) {
      const auto order = static_cast<std::int64_t>(plan.size()) + 1;
      plan.push_back({booking.contender->place, booking.slot_s, ForecastOf(booking, order, policy, unavoidable, reason)});
    }
  };
  add(granted);
  add(selected);
  return plan;
}

}  // namespace aerodt::engine::simulation
