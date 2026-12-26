#include "rotation_dispatch_day.hpp"

#include <algorithm>
#include <array>
#include <functional>
#include <iterator>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_schedule.hpp"
#include "aerodt/models/planning_energy.hpp"

namespace aerodt::models::dispatch {
namespace {

namespace numeric = foundation::numeric;
using numeric::MaxOf;
using numeric::MinOf;

constexpr std::int64_t kNoLimit = std::int64_t{1} << 60;
constexpr int kGroupTrials = 5;
constexpr std::int64_t kLargestExchange = 6;
constexpr std::size_t kDenseLegs = 36;  // in one hour
constexpr std::int64_t kLongestGroupingS = 3 * kDispatchWaveS;

// By Reason.
constexpr std::array<std::string_view, 11> kReasonTexts{
    "기종과 주기장 또는 FATO 규격 불일치",
    "다른 버티포트의 마지막 도착 주기장 확보",
    "도착 전 주기장 미확보",
    "도착지 기체 크기 제한",
    "사용 가능한 지상, 공중 경로 없음",
    "시간대별 목표 인원 도달",
    "운영 종료 전 회전 완료 불가",
    "주기장 맞교환을 위한 동시 출발 경로 미확보",
    "지상, 공중 자원 시간대 중복",
    "출발 주기장에 충전기 없음",
    "필요 출발 잔량 미확보",
};
static_assert(std::ranges::is_sorted(kReasonTexts, [](std::string_view a, std::string_view b) {
  const auto byte = [](char letter) { return static_cast<unsigned char>(letter); };
  return std::ranges::lexicographical_compare(a, b, {}, byte, byte);
}));
constexpr std::string_view kNobodyFree = "가용 기체, 주기장 순환 미확보";

[[nodiscard]] std::vector<std::string> TextsOf(std::uint16_t reasons) {
  std::vector<std::string> texts;
  for (std::size_t i = 0; i < kReasonTexts.size(); ++i) {
    if ((reasons >> i) & 1u) texts.emplace_back(kReasonTexts[i]);
  }
  if (texts.empty()) texts.emplace_back(kNobodyFree);
  return texts;
}

}  // namespace

// ------------------------------------------------------------------------------------------------- before the day

Day::Day(const DayPlan& plan, Ranking ranking)
    : plan_(plan),
      ranking_(ranking),
      visits_(plan.network.Visits()),
      recovery_s_(plan.network.Planning().turnaround_recovery_s),
      by_passengers_(plan.request.objective == SearchObjective::kPassengers),
      manual_(plan.request.manual),
      free_(plan.decks.size()),
      book_(plan.network.Resources()),
      ready_(plan.decks.size()),
      next_(plan.decks.size()) {
  day_.scenario_date = plan.request.scenario_date;
  day_.release = plan.request.release;
  day_.objective = plan.request.objective;
  for (std::size_t deck = 0; deck < plan.decks.size(); ++deck) {
    for (std::size_t stand = 0; stand < plan.decks[deck].stands.size(); ++stand) free_[deck].Add(stand, plan.start_s);
  }
  PlaceFleet();
  for (const FreeStands& free : free_) {
    free_count_.push_back(free.Count());
    spare_stands_ += free.Count();
  }
}

void Day::PlaceFleet() {
  std::map<std::string_view, std::size_t> names;
  fleet_.reserve(plan_.request.fleet.size());  // they are pointed at
  for (std::size_t row = 0; row < plan_.request.fleet.size(); ++row) {
    const auto& [place, soc_pct, asset_id] = plan_.request.fleet[row];
    const auto deck = static_cast<std::size_t>(
        std::ranges::lower_bound(plan_.decks, place.vertiport, {}, &DeckOfDay::vertiport) - plan_.decks.begin());
    FreeStands& free = free_[deck];
    if (free.Count() == 0) {
      day_.notes.push_back(place.vertiport + " 주기장 부족으로 " + place.aircraft_id + " 배치 제외");
      continue;
    }
    const std::vector<std::string>& stands = plan_.decks[deck].stands;
    auto stand = static_cast<std::size_t>(std::ranges::lower_bound(stands, place.stand) - stands.begin());
    if (stand == stands.size() || stands[stand] != place.stand || !free.Has(stand)) {
      stand = 0;
      while (!free.Has(stand)) ++stand;
    }
    free.Take(stand);

    Tail& tail = fleet_.emplace_back();
    tail.identifier = &place.aircraft_id;
    tail.name = names.try_emplace(place.aircraft_id, names.size()).first->second;
    tail.variant = &plan_.variants[plan_.variant_of[row]];
    tail.deck = deck;
    tail.stand = stand;
    tail.available_s = static_cast<double>(plan_.start_s);
    tail.soc_pct = numeric::ClampOf(soc_pct, 0.0, 100.0);
    // A carried-over aircraft can use its actual stand from opening, with the same hookup and recovery margins as later
    // rotations.
    if (Powered(deck, stand) && tail.soc_pct < tail.Pack().charge_target_pct)
      tail.charging_since_s = static_cast<double>(plan_.start_s) + tail.Pack().connect_delay_s;

    airframe_of_.resize(names.size());
    energy_wait_.resize(names.size());
    if (!asset_id.empty()) {
      const auto [airframe, is_new] = airframes_.try_emplace(asset_id, Airframe{asset_id, std::nullopt});
      if (is_new && visits_) {
        std::vector<bool>& reach = airframe->second.reach.emplace();
        for (const DeckOfDay& other : plan_.decks)
          reach.push_back(other.open && visits_->Fits(other.vertiport, asset_id, {}, {}));
      }
      airframe_of_[tail.name] = &airframe->second;
      model_of_tail_.Set(place.aircraft_id, asset_id);
    }
    SetOffers(tail);
    tail.on_carrier = visits_ && visits_->OnCarrier(tail.Seats(), place.aircraft_id, asset_id);
  }
}

bool Day::Preferred(const Tail& tail) const {
  return manual_ && tail.flights == 0 && (!manual_->seats || *manual_->seats == tail.Seats()) &&
         (!manual_->vertiport || *manual_->vertiport == plan_.decks[tail.deck].vertiport);
}

// A stand's charge ceiling and feasible load stay constant while charging. Do not split a queue to avoid an ordinary charging
// wait.
void Day::SetOffers(Tail& tail) {
  double ceiling_pct = tail.soc_pct;
  if (tail.charging_since_s != kNever) ceiling_pct = MaxOf(ceiling_pct, tail.Pack().charge_target_pct);
  const Airframe* airframe = AirframeOf(tail);
  if (airframe && !airframe->reach) airframe = nullptr;
  std::unique_ptr<Offers>& offers = offers_[{tail.deck, tail.variant, ceiling_pct, airframe}];
  if (!offers) {
    offers = std::make_unique<Offers>();
    const std::size_t decks = plan_.decks.size();
    offers->most_passengers.assign(decks, -1);
    offers->needed_pct.assign(decks, nullptr);
    offers->wave_needs_pct.assign(decks, kNever);
    offers->asked.assign(decks, false);
    for (std::size_t to = 0; to < decks; ++to) {
      const std::vector<double>& needed_pct = tail.variant->legs[plan_.PairOf(tail.deck, to)].needed_pct;
      if (needed_pct.empty() || (airframe && !(*airframe->reach)[to])) continue;
      const auto enough = std::ranges::upper_bound(needed_pct, ceiling_pct + kSocTolerancePct) - needed_pct.begin();
      offers->most_passengers[to] = std::max<std::int64_t>(0, enough - 1);
      offers->needed_pct[to] = &needed_pct;
    }
  }
  tail.offers = offers.get();
}

// Preserve the recovery margin even on energy-limited rotations: useful charge time ends this far before the next dispatch.
double Day::SocAt(const Tail& tail, std::int64_t when_s) const {
  const double charged_until_s = static_cast<double>(when_s) - recovery_s_;
  if (tail.charging_since_s >= charged_until_s || !Powered(tail.deck, tail.stand)) return tail.soc_pct;
  return ChargeStep(tail.Pack(), tail.soc_pct, charged_until_s - tail.charging_since_s).soc_pct;
}

// ------------------------------------------------------------------------------------------------- one flight

// The best way from the tail's stand to this one, `now_s` or later.
std::optional<Day::Booking> Day::Insert(Tail& tail, std::size_t destination, std::size_t stand, std::int64_t now_s,
                                        std::int64_t latest_s) {
  const std::size_t origin = tail.deck;
  const DeckOfDay& from = plan_.decks[origin];
  const DeckOfDay& to = plan_.decks[destination];
  const CabinLeg& leg = tail.variant->legs[plan_.PairOf(origin, destination)];
  // At least one: only who can carry somebody is asked.
  const std::int64_t passengers =
      std::min({waiting_.Count(origin, destination), tail.offers->most_passengers[destination], allowed_});
  const double soc_pct = SocAt(tail, now_s);
  const Airframe* const airframe = visits_ ? AirframeOf(tail) : nullptr;
  std::optional<Booking> best;
  for (std::size_t i = 0; i < leg.options.size(); ++i) {
    const PricedOption& option = *leg.options[i];
    if (airframe && (!visits_->Fits(from.vertiport, airframe->asset_id, from.stands[tail.stand], option.from_fato) ||
                     !visits_->Fits(to.vertiport, airframe->asset_id, to.stands[stand], option.to_fato))) {
      Tell(origin, destination, Reason::kDoesNotFit);
      continue;
    }
    const LoadedCost& cost = leg.costs[i][static_cast<std::size_t>(passengers)];
    if (soc_pct + kSocTolerancePct < cost.required_pct) {
      ++day_.summary.energy_rejected_options;
      Tell(origin, destination, Reason::kLowBattery);
      continue;
    }
    auto flight = plan_.network.Plan(*leg.leg, i, from.stands[tail.stand], to.stands[stand], tail.variant->cabin,
                                     tail.on_carrier);
    if (!flight) {
      Tell(origin, destination, Reason::kNoWay);
      continue;
    }
    const double block_s = flight->BlockSeconds();
    const double turn_s = MaxOf(*option.turnaround_s, SeatClassFor(tail.Seats()).turnaround_seconds) + recovery_s_;
    double limit_s = MinOf(static_cast<double>(latest_s), static_cast<double>(plan_.end_s) - block_s - turn_s);
    if (limit_s < static_cast<double>(now_s)) {
      ++day_.summary.closing_rejections;
      Tell(origin, destination, Reason::kClosing);
      continue;
    }
    if (best) limit_s = MinOf(limit_s, best->ready_s - block_s - turn_s);
    auto opening = book_.Find(now_s, flight->slots, limit_s);
    if (!opening) {
      if (!best) {
        ++day_.summary.capacity_spill_events;
        Tell(origin, destination, Reason::kResourcesBusy);
      }
      continue;
    }
    const double in_block_s = static_cast<double>(opening->start_s) + block_s;
    const double ready_s = in_block_s + turn_s;
    if (best && !(ready_s < best->ready_s)) continue;
    const double touchdown_s = in_block_s - static_cast<double>(flight->gate_in_s);
    best = Booking{.tail = &tail,
                   .destination = destination,
                   .stand = stand,
                   .option = i,
                   .flight = std::move(*flight),
                   .slots = std::move(opening->slots),
                   .start_s = opening->start_s,
                   .touchdown_s = touchdown_s,
                   .ready_s = ready_s,
                   .soc_pct = SocAt(tail, opening->start_s),
                   .kwh = cost.kwh,
                   .passengers = passengers};
  }
  return best;
}

// Prefer powered gates, but a disconnected first gate must not hide a second path. A slot already claimed by a future departure
// is not a parking credit before that departure.
std::optional<Day::Booking> Day::ToFreeStand(Tail& tail, std::size_t destination, std::int64_t now_s,
                                             std::int64_t latest_s) {
  // On a small network, one long-range port can accumulate *all* empty stands. Short-range tails on the other decks then have
  // nowhere to land, even after a full recharge.
  if (balance_ && free_[tail.deck].Count() + 1 == spare_stands_ && !Preferred(tail)) {
    Tell(tail.deck, destination, Reason::kLastFreeStand);
    return std::nullopt;
  }
  const FreeStands& free = free_[destination];
  std::vector<std::tuple<bool, std::int64_t, std::size_t>> stands;
  for (std::size_t stand = 0; stand < free.Stands(); ++stand) {
    if (free.Has(stand)) stands.emplace_back(!Powered(destination, stand), free.Since(stand), stand);
  }
  std::ranges::sort(stands);
  for (const auto& [unpowered, since_s, stand] : stands) {
    if (since_s > latest_s) {
      Tell(tail.deck, destination, Reason::kNoArrivalStand);
      continue;
    }
    if (auto booking = Insert(tail, destination, stand, std::max(now_s, since_s), latest_s)) return booking;
  }
  return std::nullopt;
}

// ------------------------------------------------------------------------------------------------- flights that go together

Day::Bookings Day::Group(const std::vector<Tail*>& members, std::size_t last, const Wave& wave) {
  // The native PSU admits full-deck exchanges as a single bundle. If only one side was delayed, retry once at the latest
  // member's time. Never count on a departure that will not yet be eligible.
  if (members.size() == 2 && visits_) {
    const auto standing = [&](const Tail& tail) {
      const DeckOfDay& deck = plan_.decks[tail.deck];
      return StandingAircraft{deck.vertiport, deck.stands[tail.stand], tail.variant->cabin, tail.on_carrier};
    };
    if (!plan_.network.CanExchange(standing(*members[0]), standing(*members[1]))) {
      Tell(members[0]->deck, members[1]->deck, Reason::kNoCommonStart);
      Tell(members[1]->deck, members[0]->deck, Reason::kNoCommonStart);
      return {};
    }
  }
  Bookings bookings = TryGroup(members, last, wave.now_s, wave.latest_s);
  if (bookings.size() < 2 || !visits_) return bookings;
  const std::int64_t start_s = std::ranges::max_element(bookings, {}, &Booking::start_s)->start_s;
  if (std::ranges::all_of(bookings, [&](const Booking& booking) { return booking.start_s == start_s; })) return bookings;
  Undo(bookings);
  return TryGroup(members, last, start_s, start_s);
}

Day::Bookings Day::TryGroup(const std::vector<Tail*>& members, std::size_t last, std::int64_t now_s, std::int64_t latest_s) {
  Bookings bookings;
  for (std::size_t i = 0; i < members.size(); ++i) {
    Tail& tail = *members[i];
    const Tail& next = *members[(i + 1) % members.size()];
    auto booking = members.size() > 1 ? Insert(tail, next.deck, next.stand, now_s, latest_s)
                                      : ToFreeStand(tail, last, now_s, latest_s);
    if (!booking) break;
    book_.Reserve(booking->start_s, booking->slots);
    bookings.push_back(std::move(*booking));
  }
  bool valid = bookings.size() == members.size();
  for (std::size_t i = 0; valid && i < bookings.size(); ++i) {
    // Require the outgoing aircraft to have reached its pad by the start of landing. Never depend on a speculative vacancy.
    const Booking& booking = bookings[i];
    const Booking& prior = bookings[(i + 1) % bookings.size()];
    const std::int64_t clear_s =
        bookings.size() > 1 ? prior.start_s + prior.flight.gate_out_s : free_[last].Since(booking.stand);
    if (booking.touchdown_s - booking.flight.option->landing_s < static_cast<double>(clear_s)) {
      ++day_.summary.arrival_gate_rejections;
      Tell(booking.tail->deck, booking.destination, Reason::kNoArrivalStand);
      valid = false;
    }
  }
  if (valid) return bookings;
  Undo(bookings);
  return {};
}

void Day::Undo(const Bookings& bookings) {
  for (auto booking = bookings.rbegin(); booking != bookings.rend(); ++booking) book_.Undo(booking->start_s, booking->slots);
}

// ------------------------------------------------------------------------------------------------- the waves of an hour

void Day::Fill(const HourPlan& hour) {
  allowed_ = hour.passengers_allowed ? allowed_ + *hour.passengers_allowed : kNoLimit;
  const std::size_t pairs = plan_.decks.size() * plan_.decks.size();
  const bool spread = plan_.request.release == DemandRelease::kSpread;
  waiting_.Reset(plan_.decks.size());
  next_release_ = 0;
  lots_.assign(spread ? pairs : 0, {});
  to_come_.assign(ranking_ == Ranking::kDemand && by_passengers_ ? pairs : 0, {});
  served_.assign(pairs, 0);
  reasons_.assign(pairs, 0);
  if (!spread) {
    for (const auto& [from, to, passengers] : hour.requested) waiting_.Add(from, to, passengers);
  }
  if (!to_come_.empty()) {
    for (const PassengerRelease& release : hour.releases)
      to_come_[plan_.PairOf(release.from, release.to)].push_back(release.at_s);
  }
  const auto open_decks = static_cast<std::size_t>(std::ranges::count_if(plan_.decks, &DeckOfDay::open));
  balance_ = ranking_ == Ranking::kDemand && !model_of_tail_.Empty() && open_decks >= 3 && spare_stands_ >= 2;

  const bool dense = hour.requested.size() >= kDenseLegs;
  for (std::int64_t now_s = hour.begin_s; now_s < hour.end_s && allowed_ > 0; now_s += kDispatchWaveS) {
    // Limit advance commitments on dense networks so newer arrivals can still fill a near-term opening.
    const Wave wave{now_s, hour, dense, dense ? std::min(hour.end_s - 1, now_s + kDispatchLookaheadS) : hour.end_s - 1};
    Release(hour, now_s);
    GatherReady(wave);
    RankDestinations(wave);
    // Rebuild at each minute. Within a wave each port contributes at most one tail.
    for (const std::size_t origin : OrderOfOrigins(now_s)) {
      if (allowed_ != 0 && !next_[origin].decks.empty()) Dispatch(origin, wave);
    }
  }
  Review(hour);
}

void Day::Release(const HourPlan& hour, std::int64_t now_s) {
  for (; next_release_ < hour.releases.size() && hour.releases[next_release_].at_s <= now_s; ++next_release_) {
    const auto& [at_s, from, to, passengers] = hour.releases[next_release_];
    const std::size_t pair = plan_.PairOf(from, to);
    if (!to_come_.empty()) to_come_[pair].pop_front();
    waiting_.Add(from, to, passengers);
    lots_[pair].push_back({at_s, passengers});
  }
}

void Day::GatherReady(const Wave& wave) {
  for (std::vector<Tail*>& tails : ready_) tails.clear();
  std::set<std::pair<std::size_t, bool>> told;
  for (Tail& tail : fleet_) {
    if (tail.available_s > static_cast<double>(wave.now_s) || !waiting_.AnyFrom(tail.deck)) continue;
    tail.wave_soc_pct = SocAt(tail, wave.now_s) + kSocTolerancePct;
    PriceOffers(tail, wave.now_s);
    if (!tail.offers->any_asked) continue;
    if (tail.wave_soc_pct < tail.offers->lowest_needs_pct) {
      WaitForCharge(tail, wave, told);
    } else {
      ready_[tail.deck].push_back(&tail);
    }
  }
}

void Day::PriceOffers(const Tail& tail, std::int64_t now_s) {
  Offers& offers = *tail.offers;
  if (offers.wave_s == now_s) return;
  offers.wave_s = now_s;
  offers.any_asked = false;
  offers.lowest_needs_pct = kNever;
  for (std::size_t to = 0; to < plan_.decks.size(); ++to) {
    offers.asked[to] = false;
    offers.wave_needs_pct[to] = kNever;
    if (!waiting_.Asked(tail.deck, to)) continue;
    if (offers.most_passengers[to] < 0) {
      if (plan_.shortest_s[plan_.PairOf(tail.deck, to)] != kNever) Tell(tail.deck, to, Reason::kTooLargeForDeck);
      continue;
    }
    offers.asked[to] = offers.any_asked = true;
    const std::int64_t passengers = std::min({offers.most_passengers[to], waiting_.Count(tail.deck, to), allowed_});
    if (passengers == 0) continue;
    offers.wave_needs_pct[to] = (*offers.needed_pct[to])[static_cast<std::size_t>(passengers)];
    offers.lowest_needs_pct = MinOf(offers.lowest_needs_pct, offers.wave_needs_pct[to]);
  }
}

// Count only the part of this wave spent charging for released demand. An unavailable charger cannot provide a future departure
// and must not accrue fictitious wait.
void Day::WaitForCharge(Tail& tail, const Wave& wave, std::set<std::pair<std::size_t, bool>>& told) {
  const bool powered = Powered(tail.deck, tail.stand);
  const double required_pct = tail.offers->lowest_needs_pct;
  if (told.emplace(tail.deck, powered).second) {
    for (std::size_t to = 0; to < plan_.decks.size(); ++to) {
      if (!tail.offers->asked[to]) continue;
      Tell(tail.deck, to, Reason::kLowBattery);
      if (!powered) Tell(tail.deck, to, Reason::kNoCharger);
    }
  }
  if (!powered || tail.charging_since_s == kNever || required_pct > tail.Pack().charge_target_pct) {
    ++day_.summary.energy_rejected_options;
    return;
  }
  EnergyWait& wait = energy_wait_[tail.name];
  wait.open = true;
  const std::int64_t wave_end_s = std::min(wave.hour.end_s, wave.now_s + kDispatchWaveS);
  if (SocAt(tail, wave_end_s) >= required_pct) {
    if (const auto duration_s = ChargeWaitSeconds(tail.Pack(), tail.soc_pct, required_pct)) {
      const double charged_s = tail.charging_since_s + *duration_s + recovery_s_;
      if (charged_s < static_cast<double>(wave_end_s)) {
        wait.seconds += MaxOf(0.0, charged_s - static_cast<double>(wave.now_s));
        wait.whole = false;
        return;
      }
    }
  }
  wait.seconds += static_cast<double>(wave_end_s - wave.now_s);
}

// One alternative batches partial loads for up to three minutes. A passenger never boards before release.
bool Day::IsWorthWaiting(std::size_t from, std::size_t to, std::int64_t now_s) const {
  const std::size_t pair = plan_.PairOf(from, to);
  if (to_come_.empty() || to_come_[pair].empty() || to_come_[pair].front() - now_s > kLongestGroupingS) return false;
  const std::vector<Tail*>& tails = ready_[from];
  const std::int64_t largest = (*std::ranges::max_element(tails, {}, &Tail::Seats))->Seats();
  return !Preferred(*tails.front()) && waiting_.Count(from, to) < std::min(allowed_, largest) &&
         now_s - lots_[pair].front().at_s < kLongestGroupingS;
}

void Day::RankDestinations(const Wave& wave) {
  for (std::size_t from = 0; from < plan_.decks.size(); ++from) {
    std::vector<Tail*>& tails = ready_[from];
    NextDecks& next = next_[from];
    next.ready = !tails.empty();
    next.decks.clear();
    if (tails.empty()) continue;
    std::ranges::stable_sort(tails, {}, [&](const Tail* tail) {
      return std::tuple<bool, double, std::int64_t, const std::string&>(!Preferred(*tail), tail->available_s, -tail->Seats(),
                                                                        *tail->identifier);
    });
    for (std::size_t to = 0; to < plan_.decks.size(); ++to) {
      if (!waiting_.Asked(from, to) || plan_.shortest_s[plan_.PairOf(from, to)] == kNever) continue;
      if (free_[to].Count() == 0 && ready_[to].empty()) {
        Tell(from, to, Reason::kNoArrivalStand);
        ++day_.summary.arrival_gate_rejections;
        continue;
      }
      if (IsWorthWaiting(from, to, wave.now_s)) continue;
      const auto can_go = [&](const Tail* tail) { return tail->wave_soc_pct >= tail->offers->wave_needs_pct[to]; };
      if (std::ranges::any_of(tails, can_go)) {
        next.decks.push_back(to);
      } else if (std::ranges::any_of(tails, [&](const Tail* tail) { return tail->offers->asked[to]; })) {
        Tell(from, to, Reason::kLowBattery);
      }
    }
    std::ranges::sort(next.decks, {}, [&](std::size_t to) {
      const double shortest_s = plan_.shortest_s[plan_.PairOf(from, to)];
      const auto queue = static_cast<double>(-waiting_.Count(from, to));
      return ranking_ == Ranking::kShortest ? std::tuple(shortest_s, queue, to) : std::tuple(queue, shortest_s, to);
    });
    if (balance_) std::ranges::stable_sort(next.decks, std::greater(), [&](std::size_t to) { return free_[to].Count(); });
    if (wave.dense && next.decks.size() > 2) {
      // Shift the shortlist each wave so a blocked pair cannot indefinitely hide a viable third destination.
      const std::int64_t offset = wave.now_s / kDispatchWaveS % std::min<std::int64_t>(3, std::ssize(next.decks));
      std::ranges::rotate(next.decks, next.decks.begin() + offset);
    }
  }
}

// Rotate equal-priority origins to avoid ID bias.
std::vector<std::size_t> Day::OrderOfOrigins(std::int64_t now_s) const {
  std::vector<std::size_t> order;
  for (std::size_t deck = 0; deck < ready_.size(); ++deck) {
    if (!ready_[deck].empty()) order.push_back(deck);
  }
  if (order.empty()) return order;
  std::ranges::rotate(order, order.begin() + now_s / kDispatchWaveS % std::ssize(order));
  std::ranges::stable_sort(order, {}, [&](std::size_t deck) {
    const Tail& first = *ready_[deck].front();
    return std::tuple(!Preferred(first), balance_ ? free_[deck].Count() : 0, first.available_s);
  });
  return order;
}

// Counts possible next legs; this ranks tails, never reserves a future gate.
int Day::OnwardLegs(const Tail& tail, std::size_t from) const {
  if (!plan_.decks[from].has_charger) return 0;
  const double target_pct = tail.Pack().charge_target_pct;
  const Airframe* const airframe = AirframeOf(tail);
  int legs = 0;
  for (std::size_t to = 0; to < plan_.decks.size(); ++to) {
    const std::vector<double>& needed_pct = tail.variant->legs[plan_.PairOf(from, to)].needed_pct;
    if (!needed_pct.empty() && needed_pct[1] <= target_pct && (to == tail.deck || free_[to].Count() > 0) &&
        (!airframe || !airframe->reach || (*airframe->reach)[to]))
      ++legs;
  }
  return legs;
}

std::vector<Day::Tail*> Day::Eligible(std::size_t from, std::size_t to, bool dense) const {
  std::vector<Tail*> tails;
  std::ranges::copy_if(ready_[from], std::back_inserter(tails),
                       [&](const Tail* tail) { return tail->wave_soc_pct >= tail->offers->wave_needs_pct[to]; });
  if (by_passengers_ || (dense && !model_of_tail_.Empty())) {
    // For a mixed fleet, rank by the number able to board this leg after reserve, not just cabin size. The day still gets
    // scored by the chosen objective.
    std::ranges::stable_sort(tails, {}, [&](const Tail* tail) {
      const std::int64_t boarding = std::min(waiting_.Count(from, to), tail->offers->most_passengers[to]);
      return std::tuple(!Preferred(*tail), -boarding, dense ? tail->Seats() : 0);
    });
  }
  if (balance_ && !dense) {
    std::ranges::stable_sort(tails, {},
                             [&](const Tail* tail) { return std::tuple(!Preferred(*tail), -OnwardLegs(*tail, to)); });
  }
  return tails;
}

void Day::Dispatch(std::size_t origin, const Wave& wave) {
  RotationSearch search(origin, next_, free_count_, static_cast<std::size_t>(std::min(kLargestExchange, allowed_)));
  const int most_trials = wave.dense ? kDenseGroupTrials : kGroupTrials;
  for (int trial = 0; trial < most_trials; ++trial) {
    const auto rotation = search.Next();
    if (!rotation) return;
    // Choose a charged tail for each edge before opening any tentative slot. Avoid blocking a port on its oldest tail.
    std::vector<Tail*> members;
    std::vector<Tail*> alternate;
    for (std::size_t i = 0; i < rotation->origins.size(); ++i) {
      const std::size_t to = i + 1 < rotation->origins.size() ? rotation->origins[i + 1] : rotation->last;
      const std::vector<Tail*> tails = Eligible(rotation->origins[i], to, wave.dense);
      members.push_back(tails.front());
      alternate.push_back(tails[std::min<std::size_t>(1, tails.size() - 1)]);
    }
    Bookings group = Group(members, rotation->last, wave);
    // A second stand or cabin class may avoid a blocked taxi route or an energy deficit on the same exchange.
    if (group.empty() && !wave.dense && alternate != members) group = Group(alternate, rotation->last, wave);
    if (group.empty()) continue;
    Commit(group, rotation->last, wave);
    return;
  }
}

// ------------------------------------------------------------------------------------------------- what is agreed

void Day::Commit(Bookings& group, std::size_t last, const Wave& wave) {
  if (group.size() > 1) {
    ++day_.summary.exchange_groups;
    day_.summary.exchange_flights += std::ssize(group);
  } else {
    const Booking& booking = group.front();
    const Tail& tail = *booking.tail;
    free_[last].Take(booking.stand);
    free_[tail.deck].Add(tail.stand, booking.start_s + booking.flight.gate_out_s);
    free_count_[last] = free_[last].Count();
    free_count_[tail.deck] = free_[tail.deck].Count();
  }
  for (std::size_t i = 0; i < group.size(); ++i) {
    Booking& booking = group[i];
    const std::size_t from = booking.tail->deck;
    const std::size_t to = booking.destination;
    const std::size_t pair = plan_.PairOf(from, to);
    // One at least for each of those that go with it.
    const auto others = static_cast<std::int64_t>(group.size() - i - 1);
    const std::int64_t passengers = std::min(booking.passengers, allowed_ - others);
    if (passengers != booking.passengers) {
      booking.passengers = passengers;
      booking.kwh = booking.tail->variant->legs[pair].costs[booking.option][static_cast<std::size_t>(passengers)].kwh;
    }
    allowed_ -= passengers;
    waiting_.Take(from, to, passengers);
    served_[pair] += passengers;
    std::int64_t demand_ready_s = wave.hour.begin_s;
    if (!lots_.empty()) {
      std::deque<Lot>& lots = lots_[pair];
      for (std::int64_t rest = passengers; rest > 0;) {
        Lot& lot = lots.front();
        demand_ready_s = lot.at_s;
        const std::int64_t taken = std::min(rest, lot.passengers);
        rest -= taken;
        lot.passengers -= taken;
        if (lot.passengers == 0) lots.pop_front();
      }
    }
    next_[from] = {};
    Write(booking, wave, demand_ready_s);
  }
}

void Day::Write(const Booking& booking, const Wave& wave, std::int64_t demand_ready_s) {
  Tail& tail = *booking.tail;
  if (Preferred(tail)) manual_.reset();
  const DeckOfDay& from = plan_.decks[tail.deck];
  const DeckOfDay& to = plan_.decks[booking.destination];
  const PricedOption& option = *booking.flight.option;
  const EnergyProfile& pack = tail.Pack();
  const LoadedCost& cost = tail.variant->legs[plan_.PairOf(tail.deck, booking.destination)]
                               .costs[booking.option][static_cast<std::size_t>(booking.passengers)];
  const auto start_s = static_cast<double>(booking.start_s);
  const double lift_off_s = static_cast<double>(booking.start_s + booking.flight.gate_out_s);
  const double in_block_s = booking.touchdown_s + static_cast<double>(booking.flight.gate_in_s);
  const double after_pct = booking.soc_pct - 100. * booking.kwh / pack.capacity_kwh;
  const Airframe* const airframe = AirframeOf(tail);

  TimetableFlight& flight = day_.flights.emplace_back();
  flight.plan = PlannedFlight{.flight_plan_id = {},  // numbered in the order of the whole day
                              .aircraft_id = *tail.identifier,
                              .aircraft_type_id = std::string(SeatClassFor(tail.Seats()).type_id),
                              .aircraft_asset_id = airframe ? airframe->asset_id : std::string(),
                              .seat_capacity = tail.Seats(),
                              .passenger_count = booking.passengers,
                              .origin_vertiport_id = from.vertiport,
                              .origin_vertiport_name = from.name,
                              .destination_vertiport_id = to.vertiport,
                              .destination_vertiport_name = to.name,
                              .demand_hour = wave.hour.clock_hour,
                              .departure_stand_id = from.stands[tail.stand],
                              .departure_fato_id = option.from_fato,
                              .arrival_stand_id = to.stands[booking.stand],
                              .arrival_fato_id = option.to_fato,
                              .off_block_s = start_s,
                              .lift_off_s = lift_off_s,
                              .departure_handoff_s = lift_off_s + option.takeoff_s,
                              .touchdown_s = booking.touchdown_s,
                              .in_block_s = in_block_s,
                              .turnaround_complete_s = booking.ready_s,
                              .departure_resource_wait_s = static_cast<double>(booking.start_s - wave.now_s),
                              .arrival_resource_wait_s = 0.0,
                              .flight_status = std::string(kReadyStatus),
                              .route_path = *option.route_path,
                              .required_departure_soc_pct = numeric::RoundToDigits(cost.required_pct, 6)};
  flight.departure_soc_pct = numeric::RoundToDigits(booking.soc_pct, 3);
  flight.arrival_soc_pct = numeric::RoundToDigits(after_pct, 3);
  flight.charge_window_s =
      book_.Charge(from.vertiport, from.stands[tail.stand], tail.charging_since_s, start_s, recovery_s_);
  flight.demand_service_hour = wave.hour.ServiceHour();
  flight.demand_ready_s = demand_ready_s;
  flight.whole_handoff = option.whole_takeoff_s;
  flight.route_distance_m = option.route_distance_m;
  flight.on_carrier = tail.on_carrier;

  day_.summary.scheduled_kwh += booking.kwh;
  if (EnergyWait& wait = energy_wait_[tail.name]; wait.open) {
    day_.summary.energy_wait_s += wait.seconds;
    day_.summary.whole_energy_wait = day_.summary.whole_energy_wait && wait.whole;
    ++day_.summary.energy_delayed_flights;
    wait = {};
  }
  tail.soc_pct = after_pct;
  tail.charging_since_s =
      Powered(booking.destination, booking.stand)
          ? in_block_s + MaxOf(pack.connect_delay_s, static_cast<double>(booking.flight.alighting_s))
          : kNever;
  tail.deck = booking.destination;
  tail.stand = booking.stand;
  tail.available_s = booking.ready_s;
  ++tail.flights;
  SetOffers(tail);
}

void Day::Review(const HourPlan& hour) {
  for (const auto& [from, to, passengers] : hour.requested) {
    const std::size_t pair = plan_.PairOf(from, to);
    if (allowed_ == 0) Tell(from, to, Reason::kTargetReached);
    day_.review.push_back({.leg = {plan_.decks[from].vertiport, plan_.decks[to].vertiport},
                           .hour = hour.clock_hour,
                           .service_hour = hour.ServiceHour(),
                           .passengers = passengers,
                           .carried = served_[pair],
                           .reasons = passengers > served_[pair] ? TextsOf(reasons_[pair]) : std::vector<std::string>()});
  }
}

// ------------------------------------------------------------------------------------------------- the end of the day

Timetable Day::Finish() {
  std::vector<TimetableFlight>& flights = day_.flights;
  std::ranges::stable_sort(flights, {}, [](const TimetableFlight& flight) {
    return std::pair<double, const std::string&>(*flight.plan.off_block_s, flight.plan.aircraft_id);
  });
  TimetableSummary& summary = day_.summary;
  std::vector<ServedFlight> served;
  for (std::size_t i = 0; i < flights.size(); ++i) {
    PlannedFlight& plan = flights[i].plan;
    const std::string number = std::to_string(i + 1);
    plan.flight_plan_id = "FPL" + std::string(number.size() < 6 ? 6 - number.size() : 0, '0') + number;
    const auto delay_s = static_cast<std::int64_t>(plan.departure_resource_wait_s);
    summary.carried_passengers += plan.passenger_count;
    summary.delayed_flights += delay_s != 0;
    summary.delay_total_s += delay_s;
    summary.delay_max_s = std::max(summary.delay_max_s, delay_s);
    served.push_back({plan.aircraft_id, plan.passenger_count, flights[i].on_carrier});
  }
  summary.method = TextOf(ranking_);
  summary.start_s = plan_.start_s;
  summary.end_s = plan_.end_s;
  summary.recovery_s = recovery_s_;
  summary.reservations = book_.Audit();
  for (const DemandReview& row : day_.review) summary.demand_passengers += row.passengers;
  summary.aircraft = std::ssize(fleet_);
  if (!fleet_.empty()) {
    const auto [fewest, most] = std::ranges::minmax_element(fleet_, {}, &Tail::flights);
    summary.rotation_flights_min = fewest->flights;
    summary.rotation_flights_max = most->flights;
    summary.rotation_flights_mean =
        numeric::RoundToDigits(static_cast<double>(flights.size()) / static_cast<double>(fleet_.size()), 2);
    summary.charger_kw = fleet_.front().Pack().record.At("charger_kw");
  }
  summary.used_aircraft = std::ranges::count_if(fleet_, [](const Tail& tail) { return tail.flights > 0; });
  summary.energy_spill_events = std::ranges::count_if(energy_wait_, &EnergyWait::open);
  if (!model_of_tail_.Empty()) {
    summary.models = FleetBreakdown(*plan_.catalog, model_of_tail_, served);
    // Use the cheapest one-passenger departure on a *full* battery, not today's SOC, charger availability, demand or gate
    // calendar.
    for (const Tail& tail : fleet_) {
      if (tail.flights > 0) continue;
      const auto offered = [](const std::vector<double>* needed_pct) { return needed_pct != nullptr; };
      const auto beyond = [](const std::vector<double>* needed_pct) {
        return !needed_pct || (*needed_pct)[1] > 100. + kSocTolerancePct;
      };
      const auto& needed_pct = tail.offers->needed_pct;
      if (std::ranges::any_of(needed_pct, offered) && std::ranges::all_of(needed_pct, beyond))
        ++summary.range_limited_aircraft[plan_.decks[tail.deck].vertiport];
    }
  }
  if (manual_) day_.notes.emplace_back("수동 우선 배치 조건에 맞는 편을 만들지 못했습니다.");
  return std::move(day_);
}

}  // namespace aerodt::models::dispatch
