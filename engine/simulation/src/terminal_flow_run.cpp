#include "terminal_flow_run.hpp"

#include <cmath>
#include <numbers>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation::terminal_flow {

using foundation::numeric::Degrees;
using foundation::numeric::Distance;
using foundation::numeric::FloorModulo;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using models::FacilityRole;

namespace {

constexpr double kLateCapS = 600.0;  // assumption: a flight waits at most this long for a passenger, then leaves without them
constexpr double kSlotStepS = 0.8;   // how long a step forward in a queue is drawn to take
constexpr double kShortestStayS = 30.0;
constexpr double kAtGateBeforeCallS = 60.0;
constexpr Spread kUnknownService{10.0, 0.0};  // guessed for a facility whose record says no time
constexpr double kDetour = 1.3;  // a walk between the facilities, against the straight line
constexpr std::uint64_t kLooks = 1 << 16;

// What a departing passenger goes through, in this order. Not a braced list in the loop: PassScreening gives way inside it.
constexpr std::array<FacilityKind, 2> kScreening{FacilityKind::kIdCheck, FacilityKind::kSecurityLane};

}  // namespace

const Spread& Station::ServiceTime() const {
  if (!item->service_s) throw foundation::records::MissingField("service_s");
  return *item->service_s;
}

double Station::Facing() const { return FloorModulo(item->heading_deg + 180.0, 360.0); }

void TerminalRun::PauseCommand::await_suspend(std::coroutine_handle<> here) const {
  person.next = here;
  run.Schedule(run.now_ + MaxOf(0.0, seconds), person);
}

void TerminalRun::ServedCommand::await_suspend(std::coroutine_handle<> here) const {
  person.next = here;
  run.Join(person, station, service_s);
}

TerminalRun::TerminalRun(const TerminalDesign& terminal, const std::vector<PlannedFlight>& flights,
                         const TerminalOperations& operations, std::int64_t seed, TerminalFloor& floor, bool record)
    : flight_late_s(flights.size()), terminal_(terminal), flights_(flights), floor_(floor), random_(seed), record_(record) {
  for (const Facility& item : terminal.facilities) {
    const FacilityRole role = item.Spec().role;
    if (role == FacilityRole::kServer || role == FacilityRole::kDwell || role == FacilityRole::kGate) {
      stations.push_back(std::make_unique<Station>(item));
      by_kind_[static_cast<std::size_t>(item.kind)].push_back(stations.back().get());
    } else if (role == FacilityRole::kSource) {
      entrances_.push_back(item.ServicePoint());
    } else if (role == FacilityRole::kSink) {
      exits_.push_back(item.ServicePoint());
    }
  }
  if (exits_.empty()) exits_ = entrances_;
  for (const Facility& item : terminal.facilities) {
    // A table belongs to the café, beam seats and sofas to the lounge.
    const bool at_table = item.kind == FacilityKind::kTableSet && !Of(FacilityKind::kCafeCounter).empty();
    for (const models::FacilitySeat& seat : item.Spec().seats)
      (at_table ? tables_ : lounge_)
          .push_back({item.OnFloor(seat.at), FloorModulo(item.heading_deg + seat.heading_deg, 360.0), false});
  }
  for (std::size_t i = 0; i < flights.size(); ++i) CreatePassengers(flights[i], i, operations);
}

Passenger& TerminalRun::AddPassenger(std::size_t flight, bool departs) {
  Passenger& person = passengers.emplace_back();
  person.id = "P" + std::to_string(passengers.size());
  person.flight = flight;
  person.departs = departs;
  person.pace = random_.Uniform(0.85, 1.15);
  person.look = static_cast<std::uint32_t>(random_.Below(kLooks));
  return person;
}

void TerminalRun::CreatePassengers(const PlannedFlight& flight, std::size_t index, const TerminalOperations& operations) {
  const auto draw_party = [&] {
    int count = 0;
    for (int seat = 0; seat < operations.seats; ++seat)
      if (random_.Random() < operations.load_factor) ++count;
    return count;
  };
  const models::PassengerHabits& habits = terminal_.passengers;
  const int departing = draw_party();
  const int arriving = flight.arrives ? draw_party() : 0;
  for (int k = 0; k < departing; ++k) {
    Passenger& person = AddPassenger(index, true);
    const double comes_s = flight.board_s - MaxOf(3.0, Draw(habits.arrive_before_min, 3.0)) * 60.0;
    person.errand = Depart(person, flight);
    person.next = person.errand.Start();
    Schedule(comes_s, person);
  }
  for (int k = 0; k < arriving; ++k) {
    Passenger& person = AddPassenger(index, false);
    const double down_s = flight.at_stand_s + operations.deboard_s * (k + 1) / (arriving + 1) + habits.deck_walk_s;
    person.errand = Arrive(person, flight);
    person.next = person.errand.Start();
    Schedule(down_s, person);
  }
}

// ----------------------------------------------------------------------------------------------- the events

void TerminalRun::Run() {
  while (!agenda_.empty()) {
    const Event event = agenda_.top();
    agenda_.pop();
    now_ = event.time_s;
    if (event.station)
      Finish(event);
    else
      Resume(*event.passenger);
  }
}

void TerminalRun::Schedule(double time_s, Passenger& passenger, Station* station, double service_s, double wait_s) {
  agenda_.push({time_s, ++scheduled_, &passenger, station, service_s, wait_s});
}

void TerminalRun::Resume(Passenger& passenger) {
  passenger.next.resume();
  passenger.errand.RethrowError();
}

void TerminalRun::Join(Passenger& passenger, Station& station, double service_s) {
  station.queue.push_back({&passenger, service_s, now_});
  station.max_queue = std::max(station.max_queue, station.queue.size());
  Count(*station.item->Spec().area, 0, +1);
  if (station.busy < station.servers && station.queue.size() == 1)
    ServeNext(station);
  else
    Mark(passenger, WalkerState::kQueue, station.item->QueueSlot(station.queue.size() - 1), now_, station.Facing());
}

void TerminalRun::ServeNext(Station& station) {
  const auto [passenger, service_s, joined_s] = station.queue.front();
  station.queue.pop_front();
  ++station.busy;
  const double wait_s = now_ - joined_s;
  station.waits_s.push_back(wait_s);
  const TerminalArea area = *station.item->Spec().area;
  waits[static_cast<std::size_t>(area)].push_back({now_, wait_s});
  passenger->waits_s.push_back(wait_s);
  Count(area, +1, -1);
  const double look = station.Facing();
  Mark(*passenger, WalkerState::kService, station.point, now_, look);
  if (record_) {
    for (std::size_t k = 0; k < station.queue.size(); ++k) {  // everyone behind takes a step forward
      Passenger& other = *station.queue[k].passenger;
      Mark(other, WalkerState::kQueue, station.item->QueueSlot(k + 1), now_, look);
      Mark(other, WalkerState::kQueue, station.item->QueueSlot(k), now_ + kSlotStepS, look);
    }
  }
  Schedule(now_ + service_s, *passenger, &station, service_s, wait_s);
}

void TerminalRun::Finish(const Event& done) {
  Station& station = *done.station;
  Count(*station.item->Spec().area, -1);
  --station.busy;
  ++station.served;
  station.busy_s += done.service_s;
  if (!station.queue.empty() && station.busy < station.servers) ServeNext(station);
  Resume(*done.passenger);
}

// ----------------------------------------------------------------------------------------- on the floor

void TerminalRun::Mark(Passenger& person, WalkerState state, const FloorPoint& at, double time_s,
                       std::optional<double> heading_deg) {
  if (record_) {
    // Somebody who stands and looks to the west has a heading below zero here and is shown as looking the way he walks.
    if (heading_deg)
      heading_deg = *heading_deg >= 0 ? std::optional(RoundToDigits(FloorModulo(*heading_deg, 360.0), 1)) : std::nullopt;
    person.track.push_back({RoundToDigits(time_s, 1), {RoundToDigits(at[0], 2), RoundToDigits(at[1], 2)}, state, heading_deg});
  }
  person.at = at;
}

double TerminalRun::Walk(Passenger& person, const FloorPoint& target, const std::optional<FloorPoint>& anchor) {
  std::vector<FloorPoint> path = floor_.Path(*person.at, anchor.value_or(target));
  if (anchor && Distance(path.back(), target) > 1e-6) path.push_back(target);
  const double speed = terminal_.passengers.walk_mps * person.pace;
  double time_s = now_;
  Mark(person, WalkerState::kWalk, path.front(), time_s);
  for (std::size_t i = 1; i < path.size(); ++i) {
    time_s += Distance(path[i - 1], path[i]) / speed;
    Mark(person, WalkerState::kWalk, path[i], time_s);
  }
  person.at = target;
  return time_s - now_;
}

Station* TerminalRun::Choose(FacilityKind kind, const Passenger& person) const {
  Station* best = nullptr;
  int least = 0;
  double nearest = 0.0;
  for (Station* const station : Of(kind)) {
    const int ahead = static_cast<int>(station->queue.size()) + station->busy - station->servers;
    const double distance = Distance(*person.at, station->point);
    if (best && !(ahead < least || (ahead == least && distance < nearest))) continue;
    best = station;
    least = ahead;
    nearest = distance;
  }
  return best;
}

Station* TerminalRun::GateFor(const PlannedFlight& flight, const Passenger& person) const {
  const std::vector<Station*>& gates = Of(FacilityKind::kGate);
  const auto named =
      std::find_if(gates.begin(), gates.end(), [&](const Station* gate) { return gate->item->stand == flight.stand; });
  if (named != gates.end()) return *named;
  // The reference has no place yet for somebody who is only just coming down, and stops there.
  if (!gates.empty() && !person.at) throw foundation::records::MissingField("at");
  const auto nearest = std::min_element(gates.begin(), gates.end(), [&](const Station* a, const Station* b) {
    return Distance(*person.at, a->point) < Distance(*person.at, b->point);
  });
  return nearest == gates.end() ? nullptr : *nearest;
}

Seat* TerminalRun::TakeSeat(const Passenger& person, std::vector<Seat>& seats) {
  Seat* best = nullptr;
  double nearest = 0.0;
  for (Seat& seat : seats) {
    if (seat.taken) continue;
    const double distance = Distance(*person.at, seat.at);
    if (best && !(distance < nearest)) continue;
    best = &seat;
    nearest = distance;
  }
  if (best) best->taken = true;
  return best;
}

FloorPoint TerminalRun::SpotNear(const FloorPoint& point, double radius_m) {
  for (int attempt = 0; attempt < 12; ++attempt) {
    const double angle = random_.Uniform(0, 2 * std::numbers::pi);
    const double radius = random_.Uniform(0.6, radius_m);
    const FloorPoint candidate{point[0] + radius * std::cos(angle), point[1] + radius * std::sin(angle)};
    if (floor_.IsOpen(candidate)) return candidate;
  }
  return point;
}

double TerminalRun::NeededAfter(const Passenger& person) const {
  double needed_s = 120.0;
  if (person.screened) return needed_s;
  for (const FacilityKind kind : kScreening) {
    const Station* const station = Choose(kind, person);
    if (!station) continue;
    needed_s += Distance(*person.at, station->point) * kDetour / terminal_.passengers.walk_mps;
    needed_s += static_cast<double>(station->queue.size() + 1) * station->item->service_s.value_or(kUnknownService).mean / std::max(1, station->servers);
  }
  return needed_s;
}

double TerminalRun::Draw(const Spread& spread, double low) {
  return MaxOf(low, spread.deviation > 0 ? random_.Gauss(spread.mean, spread.deviation) : spread.mean);
}

// ------------------------------------------------------------------------------------------ what people do

Errand TerminalRun::Depart(Passenger& person, const PlannedFlight& flight) {
  const models::PassengerHabits& habits = terminal_.passengers;
  Mark(person, WalkerState::kWalk, entrances_.empty() ? FloorPoint{0.0, 0.0} : random_.Choice(entrances_));
  if (random_.Random() < habits.kiosk_share && !Of(FacilityKind::kKiosk).empty()) {
    Station& kiosk = *Choose(FacilityKind::kKiosk, person);
    co_await Pause(person, WalkToQueue(person, kiosk));
    co_await Served(person, kiosk, Draw(kiosk.ServiceTime(), 5.0));
  }
  if (habits.screening == models::ScreeningOrder::kBeforeAmenities) {
    co_await PassScreening(person);
    co_await UseAmenities(person, flight.call_s);
  } else {
    co_await UseAmenities(person, flight.call_s);
    co_await PassScreening(person);
  }

  // The lounge, until the flight is called.
  Count(TerminalArea::kLounge, +1);
  Seat* const seat = TakeSeat(person, lounge_);
  Station* const gate = GateFor(flight, person);
  if (seat) {
    co_await Pause(person, Walk(person, seat->at));
    Mark(person, WalkerState::kSit, seat->at, now_, seat->heading_deg);
  } else {
    const FloorPoint spot = SpotNear(gate ? gate->point : *person.at, 3.0);
    co_await Pause(person, Walk(person, spot, gate ? std::optional(gate->point) : std::nullopt));
    Mark(person, WalkerState::kStand, spot);
    person.unseated = true;
  }
  if (now_ < flight.call_s) co_await Pause(person, flight.call_s - now_);
  if (seat) seat->taken = false;
  Count(TerminalArea::kLounge, -1);
  if (gate) {
    co_await Pause(person, WalkToQueue(person, *gate));
    co_await Served(person, *gate, Draw(gate->ServiceTime(), 1.0));
    Mark(person, WalkerState::kWalk, gate->point);
  }
  const double at_stand_s = now_ + habits.deck_walk_s;
  Mark(person, WalkerState::kGone, *person.at, now_ + 1.0);
  const double late_s = at_stand_s - flight.ready_s;
  if (late_s > kLateCapS) {
    person.missed = true;
    ++missed;
  } else {
    std::optional<double>& latest = flight_late_s[person.flight];
    latest = MaxOf(latest.value_or(0.0), late_s);
  }
}

Errand TerminalRun::Arrive(Passenger& person, const PlannedFlight& flight) {
  const models::PassengerHabits& habits = terminal_.passengers;
  const Station* const gate = GateFor(flight, person);
  Mark(person, WalkerState::kWalk, gate ? gate->point : exits_.empty() ? FloorPoint{0.0, 0.0} : exits_.front());
  Count(TerminalArea::kArrivals, +1);
  if (random_.Random() < habits.arrival_restroom_share && !Of(FacilityKind::kRestroom).empty()) {
    Station& restroom = *Choose(FacilityKind::kRestroom, person);
    co_await Pause(person, WalkToQueue(person, restroom));
    co_await Served(person, restroom, Draw(habits.restroom_min) * 60.0 + 30.0);
  }
  if (!exits_.empty()) {
    const FloorPoint way_out = random_.Choice(exits_);
    co_await Pause(person, Walk(person, way_out));
  }
  Count(TerminalArea::kArrivals, -1);
  Mark(person, WalkerState::kGone, *person.at, now_ + 1.0);
}

Errand TerminalRun::PassScreening(Passenger& person) {
  for (const FacilityKind kind : kScreening) {
    Station* const station = Choose(kind, person);
    if (!station) continue;
    co_await Pause(person, WalkToQueue(person, *station));
    co_await Served(person, *station, Draw(station->ServiceTime(), 1.0));
    if (const auto& through = station->item->Spec().through) {
      Mark(person, WalkerState::kWalk, station->item->OnFloor(*through), now_ + 2.0);
      co_await Pause(person, 2.0);
    }
  }
  person.screened = true;
}

Errand TerminalRun::UseAmenities(Passenger& person, double call_s) {
  const models::PassengerHabits& habits = terminal_.passengers;
  co_await Stay(person, FacilityKind::kCafeCounter, habits.fnb_share, habits.fnb_min, call_s);
  co_await Stay(person, FacilityKind::kShop, habits.shop_share, habits.shop_min, call_s);
  co_await Stay(person, FacilityKind::kRestroom, habits.restroom_share, habits.restroom_min, call_s);
}

// An optional stop. Nobody makes one there is no time for before the flight is called.
Errand TerminalRun::Stay(Passenger& person, FacilityKind kind, double share, Spread minutes, double call_s) {
  if (random_.Random() >= share) co_return;
  Station* const station = Choose(kind, person);
  if (!station) co_return;
  const double wanted_s = Draw(minutes) * 60.0;
  const double planned_s = MinOf(wanted_s, call_s - now_ - NeededAfter(person) - kAtGateBeforeCallS);
  if (planned_s < kShortestStayS) co_return;
  co_await Pause(person, WalkToQueue(person, *station));
  if (kind == FacilityKind::kCafeCounter)
    co_await EatAndDrink(person, *station, planned_s);
  else if (kind == FacilityKind::kShop)
    co_await Shop(person, *station, planned_s);
  else
    co_await Served(person, *station, planned_s);  // a stall is the server; the visit is the service
  Mark(person, WalkerState::kWalk, *person.at);
}

Errand TerminalRun::EatAndDrink(Passenger& person, Station& counter, double planned_s) {
  const double started_s = now_;
  co_await Served(person, counter, Draw(counter.ServiceTime(), 5.0));
  ++fnb_visits;
  Count(TerminalArea::kFood, +1);
  Seat* const seat = TakeSeat(person, tables_);
  if (seat) {
    co_await Pause(person, Walk(person, seat->at));
    Mark(person, WalkerState::kSit, seat->at, now_, seat->heading_deg);
  } else {
    const FloorPoint spot = SpotNear(counter.point, 2.5);
    co_await Pause(person, Walk(person, spot, counter.point));
    Mark(person, WalkerState::kStand, spot, now_, Degrees(std::atan2(counter.point[0] - spot[0], counter.point[1] - spot[1])));
  }
  co_await Pause(person, MaxOf(10.0, planned_s - (now_ - started_s)));
  if (seat) seat->taken = false;
  Count(TerminalArea::kFood, -1);
}

Errand TerminalRun::Shop(Passenger& person, Station& shop, double planned_s) {
  Count(TerminalArea::kShop, +1);
  const double across = random_.Uniform(-1.4, 1.4);
  const double deep = random_.Uniform(-0.8, 0.8);
  co_await Pause(person, Walk(person, shop.point));
  Mark(person, WalkerState::kStand, shop.item->OnFloor({across, deep}), now_ + 3.0);
  co_await Pause(person, planned_s);
  Count(TerminalArea::kShop, -1);
  if (random_.Random() < terminal_.economics.shop_buy_share) {
    ++shop_buyers;
    Mark(person, WalkerState::kWalk, shop.point);
    co_await Served(person, shop, Draw(shop.ServiceTime(), 5.0));
  }
}

}  // namespace aerodt::engine::simulation::terminal_flow
