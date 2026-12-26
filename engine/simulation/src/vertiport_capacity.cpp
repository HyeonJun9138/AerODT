#include "aerodt/engine/simulation/vertiport_capacity.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "vertiport_capacity_deck.hpp"

namespace aerodt::engine::simulation {

using capacity::Deck;
using capacity::DeckPath;
using capacity::kToleranceS;
using foundation::numeric::CeilToInteger;
using foundation::numeric::CompensatedSum;
using foundation::numeric::FloorDivide;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::Sum;
using foundation::numeric::SumOf;
using foundation::records::Number;
using models::VertiportDesign;

namespace {

constexpr double kHourS = 3600.0;
constexpr int kMostRounds = 200000;

[[nodiscard]] double MeanOf(const std::vector<double>& values) {
  return values.empty() ? 0.0 : Sum(values) / static_cast<double>(values.size());
}

// `values` is not empty.
[[nodiscard]] double LargestOf(const std::vector<double>& values) { return *std::max_element(values.begin(), values.end()); }

// ------------------------------------------------------------------------------------------------- the schedule

// What is over first, and of two at one time the one asked for first (an arrival: the one at its stand first).
using Order = std::pair<double, double>;

struct ArrivalPlan {
  Order order;
  std::size_t fato{};
  std::size_t stand{};
  const DeckPath* path{};
  double landing_s{};
  double pad_end_s{};  // it has left the pad
  double taxi_s{};
};

struct DeparturePlan {
  Order order;
  std::size_t fato{};
  std::size_t parked{};  // which of the parked aircraft
  const DeckPath* path{};
  double pad_start_s{};
  double taxi_s{};
  double takeoff_s{};
  double ready_s{};
};

// The deck worked full, one movement after another.
class Schedule {
 public:
  Schedule(const VertiportDesign& design, const DeckOperations& operations)
      : design_(design),
        operations_(operations),
        deck_(design, operations),
        horizon_s_(operations.hours * kHourS),
        turnaround_s_(SumOf(operations.turnaround, [](const TurnaroundStep& step) { return step.seconds; })),
        stand_free_s_(design.stands.size()) {
    for (const std::size_t stand : deck_.Stands()) stand_free_s_[stand] = 0.0;
    if (operations.demand_per_hour) {
      interval_s_ = kHourS / *operations.demand_per_hour;
      max_hold_s_ = operations.max_hold_s;
    }
  }

  void Run() {
    ParkTheFirst();
    for (int round = 0; round < kMostRounds; ++round) {
      std::optional<ArrivalPlan> arrival = NextArrival();
      std::optional<DeparturePlan> departure = NextDeparture();
      if (arrival && arrival->landing_s >= horizon_s_) arrival.reset();
      if (departure && departure->takeoff_s >= horizon_s_) departure.reset();
      if (!arrival && !departure) return LeaveTheRestWaiting();
      if (!departure || (arrival && LandsFirst(*arrival, *departure)))
        Land(*arrival);
      else
        TakeOff(*departure);
    }
    throw std::runtime_error("the schedule did not finish");
  }

  [[nodiscard]] Deck& UsedDeck() { return deck_; }
  [[nodiscard]] double HorizonS() const { return horizon_s_; }
  [[nodiscard]] double TurnaroundS() const { return turnaround_s_; }

  std::vector<CapacityFlight> flights;
  std::vector<UnservedArrival> unserved;
  std::vector<std::string> unplaced;
  int parked_at_start{};
  int diverted{};

 private:
  [[nodiscard]] std::string NextName() {
    const std::string number = std::to_string(++named_);
    return "A" + std::string(number.size() < 3 ? 3 - number.size() : 0, '0') + number;
  }

  // The aircraft already on the deck: on the stands named (a stand this deck cannot use is reported, not filled), or, as
  // studies saved before stands could be named, on the first stands.
  void ParkTheFirst() {
    const std::vector<std::size_t>& stands = deck_.Stands();
    if (!operations_.initial_stands) {
      const std::size_t count = std::min(stands.size(), static_cast<std::size_t>(operations_.initial_aircraft));
      for (std::size_t i = 0; i < count; ++i) Park(stands[i], operations_.initial_ready_s);
      return;
    }
    for (const DeckOperations::Parked& place : *operations_.initial_stands) {
      const auto stand = std::find_if(stands.begin(), stands.end(),
                                      [&](std::size_t known) { return design_.stands[known].id == place.stand; });
      if (stand != stands.end())
        Park(*stand, place.ready_s);
      else
        unplaced.push_back(place.stand);
    }
  }

  void Park(std::size_t stand, double ready_s) {
    CapacityFlight flight;
    flight.aircraft = NextName();
    flight.stand = design_.stands[stand].id;
    flight.ready_s = ready_s + operations_.departure_hold_s;
    Hold(stand, std::move(flight));
    ++parked_at_start;
  }

  void Hold(std::size_t stand, CapacityFlight flight) {
    parked_.push_back({flights.size(), stand});
    flights.push_back(std::move(flight));
    stand_free_s_[stand].reset();
  }

  [[nodiscard]] std::optional<ArrivalPlan> NextArrival() {
    if (interval_s_ && request_s_ >= horizon_s_) return std::nullopt;
    const double landing_s = operations_.landing_s;
    std::optional<ArrivalPlan> best;
    for (const std::size_t stand : deck_.Stands()) {
      if (!stand_free_s_[stand]) continue;
      for (const std::size_t fato : deck_.Landing()) {
        DeckPath* const path = deck_.PathIn(fato, stand);
        if (!path) continue;
        const double clear_s = MinOf(deck_.ClearanceS(), path->duration_s);
        // Reserve stand, pad and complete taxi route together. Any wait happens before landing, so traffic never queues on a
        // junction.
        const double earliest = MaxOf(request_s_, *stand_free_s_[stand]) + landing_s;
        const double lower_bound = MaxOf(earliest, path->earliest_start_s);
        if (best && Order(lower_bound - landing_s, lower_bound + path->duration_s) >= best->order) continue;
        const double taxi =
            deck_.TaxiStart(*path, earliest, deck_.PadClaim(fato, -landing_s, landing_s + clear_s + operations_.fato_buffer_s));
        const double landing = taxi - landing_s;
        const Order order(landing, taxi + path->duration_s);
        if (!best || order < best->order) best = ArrivalPlan{order, fato, stand, path, landing, taxi + clear_s, taxi};
      }
    }
    return best;
  }

  [[nodiscard]] std::optional<DeparturePlan> NextDeparture() {
    std::optional<DeparturePlan> best;
    for (std::size_t parked = 0; parked < parked_.size(); ++parked) {
      const double ready_s = flights[parked_[parked].flight].ready_s;
      for (const std::size_t fato : deck_.Takeoff()) {
        DeckPath* const path = deck_.PathOut(parked_[parked].stand, fato);
        if (!path) continue;
        const double earliest = MaxOf(path->earliest_start_s, ready_s);
        if (best && Order(earliest + path->duration_s, ready_s) >= best->order) continue;
        // On a lone mixed pad, a dispatched departure owns the pad through liftoff. An arrival cannot slip in front of it.
        const double approach = deck_.LoneFato() ? path->duration_s : MinOf(deck_.ClearanceS(), path->duration_s);
        const double offset = path->duration_s - approach;
        const double taxi = deck_.TaxiStart(
            *path, ready_s, deck_.PadClaim(fato, offset, approach + operations_.takeoff_s + operations_.fato_buffer_s));
        const Order order(taxi + path->duration_s, ready_s);
        if (!best || order < best->order)
          best = DeparturePlan{order, fato, parked, path, taxi + offset, taxi, taxi + path->duration_s, ready_s};
      }
    }
    return best;
  }

  [[nodiscard]] bool LandsFirst(const ArrivalPlan& arrival, const DeparturePlan& departure) const {
    switch (operations_.priority) {
      case DeckPriority::kArrivalFirst:
        return arrival.landing_s <= departure.takeoff_s + operations_.takeoff_s + operations_.fato_buffer_s;
      case DeckPriority::kDepartureFirst:
        return !(departure.takeoff_s <= arrival.landing_s + operations_.landing_s + operations_.fato_buffer_s);
      case DeckPriority::kFirstAsked:
        break;
    }
    return Order(arrival.landing_s, request_s_) <= Order(departure.takeoff_s, departure.ready_s);
  }

  void Land(const ArrivalPlan& plan) {
    if (max_hold_s_ && plan.landing_s - request_s_ > *max_hold_s_ + kToleranceS) {
      // The earliest it could land is final once it is the next thing on the deck: waiting longer than the limit, it goes
      // elsewhere and takes nothing here.
      unserved.push_back({NextName(), std::nullopt, request_s_, request_s_ + *max_hold_s_});
      ++diverted;
      request_s_ = ++offered_ * *interval_s_;
      return;
    }
    const double pad_clear = plan.pad_end_s + operations_.fato_buffer_s;
    deck_.TakePad(plan.fato, plan.landing_s, pad_clear);
    deck_.CountPadUse(plan.fato, plan.landing_s, plan.pad_end_s);
    deck_.CommitTaxi(*plan.path, plan.taxi_s);
    CapacityFlight flight;
    flight.aircraft = NextName();
    flight.stand = design_.stands[plan.stand].id;
    flight.arrival = CapacityFlight::Arrival{
        design_.fatos[plan.fato].id, request_s_, plan.landing_s, pad_clear, plan.taxi_s, plan.path->nodes};
    flight.at_stand_s = plan.taxi_s + plan.path->duration_s;
    flight.ready_s = flight.at_stand_s + turnaround_s_ + operations_.departure_hold_s;
    Hold(plan.stand, std::move(flight));
    ++offered_;
    request_s_ = interval_s_ ? offered_ * *interval_s_ : plan.landing_s;
  }

  void TakeOff(const DeparturePlan& plan) {
    const auto [flight, stand] = parked_[plan.parked];
    const double roll = plan.takeoff_s;
    const double pad_clear = roll + operations_.takeoff_s + operations_.fato_buffer_s;
    const double rolling_on = MinOf(deck_.ClearanceS(), plan.path->duration_s);
    const double stand_release = plan.taxi_s + MaxOf(operations_.stand_buffer_s, rolling_on);
    deck_.TakePad(plan.fato, plan.pad_start_s, pad_clear);
    deck_.CountPadUse(plan.fato, roll - rolling_on, roll + operations_.takeoff_s);
    deck_.CommitTaxi(*plan.path, plan.taxi_s);
    flights[flight].departure =
        CapacityFlight::Departure{design_.fatos[plan.fato].id,  plan.pad_start_s, pad_clear, stand_release, plan.taxi_s, roll,
                                  roll + operations_.takeoff_s, plan.path->nodes};
    parked_.erase(parked_.begin() + static_cast<std::ptrdiff_t>(plan.parked));
    stand_free_s_[stand] = stand_release;
  }

  void LeaveTheRestWaiting() {
    std::optional<std::string> fato;
    if (deck_.Landing().size() == 1) fato = design_.fatos[deck_.Landing().front()].id;
    while (request_s_ < horizon_s_) {
      unserved.push_back({NextName(), fato, request_s_, std::nullopt});
      if (!interval_s_) break;  // Saturated demand generates one new request per admission.
      request_s_ = ++offered_ * *interval_s_;
    }
  }

  struct ParkedAircraft {
    std::size_t flight;
    std::size_t stand;
  };

  const VertiportDesign& design_;
  const DeckOperations& operations_;
  Deck deck_;
  double horizon_s_;
  double turnaround_s_;
  std::vector<std::optional<double>> stand_free_s_;  // nothing while an aircraft with no departure yet holds it
  std::optional<double> interval_s_;                 // between two arrivals, with a set demand
  std::optional<double> max_hold_s_;
  std::vector<ParkedAircraft> parked_;
  int named_{};
  int offered_{};
  double request_s_{};
};

// --------------------------------------------------------------------------------------------- what it adds up to

struct TaxiTimes {
  std::vector<double> in_s;
  std::vector<double> out_s;
};

[[nodiscard]] TaxiTimes TaxiTimesOf(Deck& deck) {
  TaxiTimes times;
  for (const std::size_t fato : deck.Landing())
    for (const std::size_t stand : deck.Stands())
      if (const DeckPath* const path = deck.PathIn(fato, stand)) times.in_s.push_back(path->duration_s);
  for (const std::size_t fato : deck.Takeoff())
    for (const std::size_t stand : deck.Stands())
      if (const DeckPath* const path = deck.PathOut(stand, fato)) times.out_s.push_back(path->duration_s);
  return times;
}

[[nodiscard]] double SmallestOf(const std::vector<double>& values) { return *std::min_element(values.begin(), values.end()); }

// Turnarounds an hour the FATOs alone could carry.
[[nodiscard]] double FatoBound(const Deck& deck, const DeckOperations& operations, const TaxiTimes& taxi) {
  const double shortest_out = SmallestOf(taxi.out_s);
  const double landing = operations.landing_s + operations.fato_buffer_s + MinOf(deck.ClearanceS(), SmallestOf(taxi.in_s));
  const double approach = deck.LoneFato() ? shortest_out : MinOf(deck.ClearanceS(), shortest_out);
  const double takeoff = operations.takeoff_s + operations.fato_buffer_s + approach;
  if (operations.fato_rule == FatoRule::kOneAtATime) return kHourS / (landing + takeoff);
  const auto both = std::count_if(deck.Landing().begin(), deck.Landing().end(), [&](std::size_t fato) {
    return std::find(deck.Takeoff().begin(), deck.Takeoff().end(), fato) != deck.Takeoff().end();
  });
  const auto only = [&](const std::vector<std::size_t>& fatos) {
    return static_cast<double>(static_cast<std::ptrdiff_t>(fatos.size()) - both);
  };
  const double landing_cap = only(deck.Landing()) * kHourS / landing;
  const double takeoff_cap = only(deck.Takeoff()) * kHourS / takeoff;
  const double pool = static_cast<double>(both) * kHourS;
  double low = 0.0;
  double high = landing_cap + takeoff_cap + pool / MinOf(landing, takeoff) + 1.0;
  for (int step = 0; step < 60; ++step) {
    const double mid = (low + high) / 2;
    const double need = MaxOf(0.0, mid - landing_cap) * landing + MaxOf(0.0, mid - takeoff_cap) * takeoff;
    (need <= pool ? low : high) = mid;
  }
  return low;
}

// Turnarounds an hour the stands alone could carry.
[[nodiscard]] double StandBound(Deck& deck, const DeckOperations& operations, double turnaround_s) {
  double bound = 0.0;
  for (const std::size_t stand : deck.Stands()) {
    std::vector<double> in_s;
    std::vector<double> out_s;
    for (const std::size_t fato : deck.Landing())
      if (const DeckPath* const path = deck.PathIn(fato, stand)) in_s.push_back(path->duration_s);
    for (const std::size_t fato : deck.Takeoff())
      if (const DeckPath* const path = deck.PathOut(stand, fato)) out_s.push_back(path->duration_s);
    const double release = MaxOf(operations.stand_buffer_s, MinOf(deck.ClearanceS(), SmallestOf(out_s)));
    bound += kHourS / (operations.landing_s + SmallestOf(in_s) + turnaround_s + operations.departure_hold_s + release);
  }
  return bound;
}

[[nodiscard]] CapacityReport::Limits LimitsOf(Deck& deck, const DeckOperations& operations, const TaxiTimes& taxi,
                                              double turnaround_s) {
  CapacityReport::Limits limits;
  limits.fato = RoundToDigits(FatoBound(deck, operations, taxi), 2);
  limits.stand = RoundToDigits(StandBound(deck, operations, turnaround_s), 2);
  double lowest = limits.fato;
  if (limits.stand < lowest) {
    lowest = limits.stand;
    limits.limiting = CapacityLimit::kStand;
  }
  if (operations.demand_per_hour) {
    limits.demand = RoundToDigits(*operations.demand_per_hour, 2);
    if (*limits.demand < lowest) limits.limiting = CapacityLimit::kDemand;
  }
  return limits;
}

[[nodiscard]] std::vector<CapacityReport::Hour> HourlyOf(const std::vector<CapacityFlight>& flights, double horizon_s) {
  std::vector<CapacityReport::Hour> hourly(static_cast<std::size_t>(CeilToInteger(horizon_s / kHourS - 1e-9)));
  const auto hour_of = [&](double moment_s) -> CapacityReport::Hour& {
    return hourly[std::min(hourly.size() - 1, static_cast<std::size_t>(FloorDivide(moment_s, kHourS)))];
  };
  for (const CapacityFlight& flight : flights) {
    if (flight.arrival) ++hour_of(flight.arrival->landing_s).arrivals;
    if (flight.departure) ++hour_of(flight.departure->takeoff_s).departures;
  }
  return hourly;
}

void CountResources(Deck& deck, double horizon_s, CapacityReport& report) {
  const auto share_of = [horizon_s](double busy_s) { return RoundToDigits(MinOf(1.0, busy_s / horizon_s), 4); };
  const VertiportDesign& design = report.design;
  for (const std::size_t stand : deck.Stands()) report.stands[stand].used = true;
  for (const CapacityFlight& flight : report.flights) {
    const auto stand = std::find_if(report.stands.begin(), report.stands.end(),
                                    [&](const CapacityReport::StandUse& row) { return row.id == flight.stand; });
    const double end = flight.departure ? flight.departure->taxi_out_s : horizon_s;
    stand->busy_s += MaxOf(0.0, MinOf(end, horizon_s) - flight.at_stand_s);
    if (flight.departure) ++stand->turns;
  }
  for (CapacityReport::StandUse& stand : report.stands) {
    stand.utilization = share_of(stand.busy_s);
    stand.busy_s = RoundToDigits(stand.busy_s, 1);
  }
  for (std::size_t i = 0; i < design.fatos.size(); ++i) {
    CapacityReport::FatoUse use{design.fatos[i].id, design.fatos[i].role, 0, 0, deck.PadUse(i).Total(horizon_s), 0.0};
    for (const CapacityFlight& flight : report.flights) {
      if (flight.arrival && flight.arrival->fato == use.id) ++use.landings;
      if (flight.departure && flight.departure->fato == use.id) ++use.takeoffs;
    }
    use.utilization = share_of(use.busy_s);
    if (!use.busy_s.IsWhole()) use.busy_s = RoundToDigits(use.busy_s, 1);
    report.fatos.push_back(std::move(use));
  }
  const std::vector<models::DesignPoint> points = design.Points();
  const auto place = [&](const std::string& id) {
    return std::find_if(points.begin(), points.end(), [&](const models::DesignPoint& point) { return point.id == id; })->at;
  };
  for (std::size_t i = 0; i < design.links.size(); ++i) {
    const models::DesignLink& link = design.links[i];
    const models::DeckPoint from = place(link.from);
    const models::DeckPoint to = place(link.to);
    report.links.push_back({link.id, link.from, link.to, RoundToDigits(Hypot(to.x_m - from.x_m, to.y_m - from.y_m), 2),
                            deck.LinkRuns(i), share_of(deck.LinkUse(i).Total(horizon_s))});
  }
}

[[nodiscard]] CapacityReport::Charges ChargesOf(const CapacityReport& report) {
  const DeckOperations& operations = report.operations;
  const DeckFees& fees = report.fees;
  const double passengers_per_flight = operations.seats * operations.load_factor;
  const int landings = report.summary.arrivals;
  const int takeoffs = report.summary.departures;
  CompensatedSum parking;
  for (const CapacityFlight& flight : report.flights)
    if (flight.departure)
      parking.Add(MaxOf(0.0, (flight.departure->taxi_out_s - flight.at_stand_s) / 60.0 - fees.parking_free_min));
  const double parking_min = parking.Value();
  const double energy_kwh = fees.energy_per_turn_kwh * (operations.Charges() ? takeoffs : 0);
  const double passengers = passengers_per_flight * (landings + takeoffs);
  const Number parking_shown = takeoffs > 0 ? Number(RoundToDigits(parking_min, 1)) : Number(0);
  CapacityReport::Charges charges{
      {{{"landing", "착륙료", landings, "회", landings * fees.landing_fee},
        {"parking", "주기료", parking_shown, "분", parking_min * fees.parking_fee_per_min},
        {"charging", "충전료", RoundToDigits(energy_kwh, 1), "kWh", energy_kwh * fees.charging_price_per_kwh},
        {"passenger", "여객 이용료", RoundToDigits(passengers, 1), "명", passengers * fees.passenger_fee}}},
      0.0,
      0.0,
      0.0,
      0.0};
  const auto whole = [](double amount) { return RoundToDigits(amount, 0); };
  const double total = SumOf(charges.items, [](const CapacityReport::Charge& item) { return item.amount; });
  for (CapacityReport::Charge& item : charges.items) item.amount = whole(item.amount);
  const double per_turn = takeoffs > 0 ? total / takeoffs : 0.0;
  // One turnaround carries an arriving and a departing load.
  const double per_passenger = passengers_per_flight > 0 ? per_turn / (2 * passengers_per_flight) : 0.0;
  charges.total = whole(total);
  charges.per_hour = whole(total / operations.hours);
  charges.per_turnaround = whole(per_turn);
  charges.per_passenger = whole(per_passenger);
  return charges;
}

[[nodiscard]] CapacityReport::Summary SummaryOf(const Schedule& schedule, const Deck& deck, const CapacityReport& report,
                                                const TaxiTimes& taxi) {
  CapacityReport::Summary summary;
  std::vector<double> stand_time;
  std::vector<double> departure_waits;
  std::vector<double> holds;
  for (const CapacityFlight& flight : report.flights) {
    if (flight.arrival) {
      ++summary.arrivals;
      holds.push_back(flight.arrival->landing_s - flight.arrival->requested_s);
    }
    if (flight.departure) {
      ++summary.departures;
      departure_waits.push_back(flight.departure->taxi_out_s - flight.ready_s);
      stand_time.push_back(flight.departure->taxi_out_s - flight.at_stand_s);
    }
  }
  // The first hour fills an empty deck and the last may be cut short: the steady figure is the mean of the whole hours between
  // them.
  std::size_t whole_hours = 0;
  while (whole_hours < report.hourly.size() && static_cast<double>(whole_hours + 1) * kHourS <= report.window_s + 1e-6)
    ++whole_hours;
  int movements = 0;
  int turnarounds = 0;
  const std::size_t first = whole_hours >= 3 ? 1 : 0;
  for (std::size_t hour = first; hour < whole_hours; ++hour) {
    movements += report.hourly[hour].Movements();
    turnarounds += report.hourly[hour].departures;
  }
  const auto steady_hours = static_cast<double>(whole_hours - first);
  for (const CapacityReport::Hour& hour : report.hourly)
    summary.peak_hour_movements = std::max(summary.peak_hour_movements, hour.Movements());
  summary.movements_per_hour = RoundToDigits(movements / steady_hours, 2);
  summary.turnarounds_per_hour = RoundToDigits(turnarounds / steady_hours, 2);
  summary.passengers =
      RoundToDigits(report.operations.seats * report.operations.load_factor * (summary.arrivals + summary.departures), 1);
  summary.turnaround_s = RoundToDigits(schedule.TurnaroundS(), 1);
  summary.mean_stand_time_s = RoundToDigits(MeanOf(stand_time), 1);
  summary.mean_departure_wait_s = RoundToDigits(MeanOf(departure_waits), 1);
  summary.max_departure_wait_s = departure_waits.empty() ? 0.0 : RoundToDigits(LargestOf(departure_waits), 1);
  if (report.operations.demand_per_hour && !holds.empty()) {
    summary.mean_arrival_hold_s = RoundToDigits(MeanOf(holds), 1);
    summary.max_arrival_hold_s = RoundToDigits(LargestOf(holds), 1);
  }
  summary.mean_taxi_in_s = RoundToDigits(MeanOf(taxi.in_s), 1);
  summary.mean_taxi_out_s = RoundToDigits(MeanOf(taxi.out_s), 1);
  summary.stands_in_use = static_cast<int>(deck.Stands().size());
  summary.stands_without_charger = deck.WithoutCharger();
  summary.initial_parked = schedule.parked_at_start;
  summary.initial_unplaced = schedule.unplaced;
  summary.diverted = schedule.diverted;
  return summary;
}

// Say so when the taxi rule, not a pad, is what holds the deck back. The FATO and stand figures are what each could carry
// alone. When the deck-wide taxi restriction limits the schedule, the normal single-lane schedule on the same deck provides
// the comparison.
void CompareWithFreeGround(CapacityReport& report) {
  CapacityReport::Limits& limits = report.limits;
  const double achieved = report.summary.turnarounds_per_hour;
  double lowest = MinOf(limits.fato, limits.stand);
  if (limits.demand) lowest = MinOf(lowest, *limits.demand);
  if (report.operations.ground_rule != GroundRule::kOneAtATime || achieved >= 0.95 * lowest) return;
  DeckOperations free_ground = report.operations;
  free_ground.ground_rule = GroundRule::kOnePerLink;
  limits.free_ground = AnalyzeCapacity(report.design, free_ground, report.fees).summary.turnarounds_per_hour;
  if (*limits.free_ground > achieved * 1.03) limits.limiting = CapacityLimit::kGround;
}

}  // namespace

CapacityReport AnalyzeCapacity(const VertiportDesign& design, const DeckOperations& operations, const DeckFees& fees) {
  CapacityReport report;
  report.checks = models::CheckDesign(design);
  for (const models::DesignFinding& finding : report.checks)
    if (finding.is_error) throw std::invalid_argument("design: " + finding.message);
  Schedule schedule(design, operations);
  schedule.Run();
  Deck& deck = schedule.UsedDeck();
  const TaxiTimes taxi = TaxiTimesOf(deck);

  report.design = design;
  report.operations = operations;
  report.fees = fees;
  report.window_s = schedule.HorizonS();
  report.flights = std::move(schedule.flights);
  report.unserved = std::move(schedule.unserved);
  report.hourly = HourlyOf(report.flights, report.window_s);
  for (const models::DesignStand& stand : design.stands) report.stands.push_back({stand.id, 0, 0.0, stand.charger, false, 0.0});
  CountResources(deck, report.window_s, report);
  report.summary = SummaryOf(schedule, deck, report, taxi);
  report.limits = LimitsOf(deck, operations, taxi, schedule.TurnaroundS());
  report.charges = ChargesOf(report);
  CompareWithFreeGround(report);
  return report;
}

}  // namespace aerodt::engine::simulation
