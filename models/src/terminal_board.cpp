#include "aerodt/models/terminal_board.hpp"

#include <algorithm>
#include <initializer_list>
#include <tuple>
#include <type_traits>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_schedule.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::MaxOf;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::OrNull;
using foundation::records::TextOrNull;

template <typename Value>
[[nodiscard]] bool OneOf(Value value, std::initializer_list<std::type_identity_t<Value>> values) {
  return std::find(values.begin(), values.end(), value) != values.end();
}

[[nodiscard]] BoardStatus StatusOfDeparture(const BoardFlightState& live, double due_s, double now_s) {
  using enum FlightStage;
  const bool late = now_s >= due_s + kBoardLateS;
  if (live.stage == kGateOut) {
    const bool on_stand = live.carrier_pending || OneOf(live.carrier_phase, {"approach", "engage", "secured", "lift"});
    if (!on_stand) return BoardStatus::kTaxi;
    if (late) return BoardStatus::kLate;
    return live.carrier_phase == "secured" ? BoardStatus::kBoarding : BoardStatus::kScheduled;
  }
  if (live.airborne || OneOf(live.stage, {kTakeoff, kClimb, kCruise})) return BoardStatus::kAirborne;
  // Standing on its stand. Whether that reads as boarding or as late is the clock's business, not the aircraft's.
  if (late) return BoardStatus::kLate;
  return now_s >= due_s - kBoardBoardingOpensS ? BoardStatus::kBoarding : BoardStatus::kScheduled;
}

[[nodiscard]] BoardStatus StatusOfArrival(const BoardFlightState& live, double due_s, double now_s) {
  using enum FlightStage;
  if (OneOf(live.stage, {kGateIn, kCharge, kParked})) return BoardStatus::kArrived;
  if (live.holding) return BoardStatus::kHolding;
  if (live.stage == kLanding) return BoardStatus::kLanding;
  if (live.airborne || OneOf(live.stage, {kDescent, kCruise, kClimb, kTakeoff})) return BoardStatus::kApproach;
  return now_s >= due_s + kBoardLateS ? BoardStatus::kLate : BoardStatus::kScheduled;
}

[[nodiscard]] BoardRow RowOf(const BoardFlight& flight, BoardDirection direction, double due_s, double now_s) {
  static const BoardFlightState kNothingKnown;
  const bool leaving = direction == BoardDirection::kDeparture;
  const BoardFlightEnd& here = leaving ? flight.departure : flight.arrival;
  const BoardFlightEnd& there = leaving ? flight.arrival : flight.departure;
  const BoardFlightState& live = flight.live ? *flight.live : kNothingKnown;
  BoardRow row;
  row.flight_id = flight.flight_id;
  row.aircraft_id = live.aircraft_id.empty() ? flight.aircraft_id : live.aircraft_id;
  row.direction = direction;
  row.time_s = RoundToDigits(due_s, 1);
  row.time = ClockText(due_s);
  row.counterpart = there.vertiport_id;
  row.counterpart_name = there.name.empty() ? there.vertiport_id : there.name;
  row.gate = here.stand;
  row.fato = here.fato;
  row.passengers = flight.passengers;
  row.seats = flight.seats;
  row.status = leaving ? StatusOfDeparture(live, due_s, now_s) : StatusOfArrival(live, due_s, now_s);
  if (row.status == BoardStatus::kLate) row.late_s = RoundToDigits(MaxOf(0.0, now_s - due_s), 1);
  return row;
}

// Every movement of the day at one deck: `use(flight, direction, due_s)`. A flight that comes back to the deck it left
// has two of them, and one without a time has none. What has no name is not a flight.
template <typename Use>
void ForEachMovement(std::span<const BoardFlight> day, std::string_view vertiport_id, Use&& use) {
  for (const BoardFlight& flight : day) {
    if (flight.flight_id.empty()) continue;
    for (const BoardDirection direction : {BoardDirection::kDeparture, BoardDirection::kArrival}) {
      const BoardFlightEnd& here = direction == BoardDirection::kDeparture ? flight.departure : flight.arrival;
      if (here.vertiport_id != vertiport_id) continue;
      if (const std::optional<double> due = here.Due()) use(flight, direction, *due);
    }
  }
}

// Soonest first, and a tie broken by flight id so two clients never disagree about which of two 07:30 departures is the
// upper line.
[[nodiscard]] auto PlaceInOrder(const BoardRow& row) { return std::tie(row.time_s, row.flight_id); }

[[nodiscard]] std::vector<BoardRow> SoonestOf(std::vector<BoardRow> rows, std::size_t count) {
  std::stable_sort(rows.begin(), rows.end(),
                   [](const BoardRow& a, const BoardRow& b) { return PlaceInOrder(a) < PlaceInOrder(b); });
  if (rows.size() > count) rows.erase(rows.begin() + static_cast<std::ptrdiff_t>(count), rows.end());
  return rows;
}

// What has been seen by now. An absent observation stays unknown even when a later event proves the flight finished.
[[nodiscard]] ObservedFlightTimes SeenBy(double now_s, const ObservedFlightTimes& observed) {
  const auto seen = [now_s](const std::optional<double>& stamp) { return stamp && *stamp <= now_s ? stamp : std::nullopt; };
  return {seen(observed.off_block_s), seen(observed.takeoff_s), seen(observed.touchdown_s), seen(observed.in_block_s)};
}

template <typename Rows>
[[nodiscard]] Json RecordsOf(const Rows& rows) {
  Json::List records;
  records.reserve(rows.size());
  for (const auto& row : rows) records.push_back(row.ToRecord());
  return records;
}

struct StatusText {
  const char* name;
  const char* word;
};

[[nodiscard]] StatusText TextOf(BoardStatus status) {
  switch (status) {
    case BoardStatus::kScheduled: return {"scheduled", "예정"};
    case BoardStatus::kBoarding: return {"boarding", "탑승"};
    case BoardStatus::kTaxi: return {"taxi", "이동"};
    case BoardStatus::kAirborne: return {"airborne", "출발"};
    case BoardStatus::kApproach: return {"approach", "접근"};
    case BoardStatus::kHolding: return {"holding", "대기"};
    case BoardStatus::kLanding: return {"landing", "착륙"};
    case BoardStatus::kArrived: return {"arrived", "도착"};
    case BoardStatus::kLate: return {"late", "지연"};
    case BoardStatus::kDeparted: return {"departed", "출발"};
    case BoardStatus::kCancelled: return {"cancelled", "취소"};
  }
  return {"", ""};
}

}  // namespace

const char* NameOf(BoardDirection direction) { return direction == BoardDirection::kDeparture ? "departure" : "arrival"; }
const char* NameOf(BoardStatus status) { return TextOf(status).name; }
const char* WordOf(BoardStatus status) { return TextOf(status).word; }

bool BoardWindow::Shows(double due_s, double now_s) const {
  const double away_s = due_s - now_s;
  return -behind_s <= away_s && away_s <= ahead_s;
}

TerminalBoard TerminalBoardOf(std::span<const BoardFlight> day, std::string_view vertiport_id, double now_s,
                              const BoardWindow& window) {
  TerminalBoard board;
  ForEachMovement(day, vertiport_id, [&](const BoardFlight& flight, BoardDirection direction, double due_s) {
    if (!window.Shows(due_s, now_s)) return;
    (direction == BoardDirection::kDeparture ? board.departures : board.arrivals)
        .push_back(RowOf(flight, direction, due_s, now_s));
  });
  board.vertiport_id = vertiport_id;
  board.time_s = RoundToDigits(now_s, 1);
  board.clock = ClockText(now_s);
  board.departures = SoonestOf(std::move(board.departures), window.rows);
  board.arrivals = SoonestOf(std::move(board.arrivals), window.rows);
  board.waiting = WaitingByGate(board.departures);
  return board;
}

DeckDaySchedule DeckDayScheduleOf(std::span<const BoardFlight> day, std::string_view vertiport_id, double now_s) {
  DeckDaySchedule schedule;
  ForEachMovement(day, vertiport_id, [&](const BoardFlight& flight, BoardDirection direction, double due_s) {
    DeckMovement movement{RowOf(flight, direction, due_s, now_s), SeenBy(now_s, flight.observed)};
    if (flight.outcome != BoardFlightOutcome::kUnknown) {
      movement.row.late_s = 0.0;
      movement.row.status = flight.outcome == BoardFlightOutcome::kCancelled ? BoardStatus::kCancelled
                            : direction == BoardDirection::kDeparture        ? BoardStatus::kDeparted
                                                                             : BoardStatus::kArrived;
    }
    schedule.movements.push_back(std::move(movement));
  });
  const auto place = [](const DeckMovement& movement) {
    return std::tuple_cat(PlaceInOrder(movement.row), std::tuple(movement.row.direction));
  };
  std::stable_sort(schedule.movements.begin(), schedule.movements.end(),
                   [&](const DeckMovement& a, const DeckMovement& b) { return place(a) < place(b); });
  schedule.vertiport_id = vertiport_id;
  schedule.time_s = RoundToDigits(now_s, 1);
  schedule.clock = ClockText(now_s);
  return schedule;
}

PeopleByGate WaitingByGate(std::span<const BoardRow> rows) {
  PeopleByGate waiting;
  for (const BoardRow& row : rows) {
    const bool called = row.status == BoardStatus::kBoarding || row.status == BoardStatus::kLate;
    if (row.direction != BoardDirection::kDeparture || !called || row.gate.empty()) continue;
    waiting[row.gate] += row.passengers;
  }
  return waiting;
}

Json BoardRow::ToRecord() const {
  Json::Record record;
  record.Append("flight_id", flight_id);
  record.Append("aircraft_id", OrNull(aircraft_id));
  record.Append("direction", NameOf(direction));
  record.Append("time_s", time_s);
  record.Append("time", time);
  record.Append("counterpart", TextOrNull(counterpart));
  record.Append("counterpart_name", TextOrNull(counterpart_name));
  record.Append("gate", TextOrNull(gate));
  record.Append("fato", TextOrNull(fato));
  record.Append("passengers", passengers);
  record.Append("seats", seats);
  record.Append("status", NameOf(status));
  record.Append("status_text", WordOf(status));
  record.Append("late_s", late_s);
  return record;
}

Json TerminalBoard::ToRecord() const {
  Json::Record people;
  for (const auto& [gate, count] : waiting) people.Append(gate, count);
  Json::Record record;
  record.Append("vertiport_id", vertiport_id);
  record.Append("time_s", time_s);
  record.Append("clock", clock);
  record.Append("departures", RecordsOf(departures));
  record.Append("arrivals", RecordsOf(arrivals));
  record.Append("waiting", std::move(people));
  return record;
}

Json DeckMovement::ToRecord() const {
  // Stand and runway times are reported separately.
  Json record = row.ToRecord();
  Json::Record& members = record.AsRecord();
  members.Append("atd_s", OrNull(observed.off_block_s));
  members.Append("ata_s", OrNull(observed.in_block_s));
  members.Append("actual_takeoff_s", OrNull(observed.takeoff_s));
  members.Append("actual_touchdown_s", OrNull(observed.touchdown_s));
  return record;
}

Json DeckDaySchedule::ToRecord() const {
  Json::Record record;
  record.Append("vertiport_id", vertiport_id);
  record.Append("time_s", time_s);
  record.Append("clock", clock);
  record.Append("movements", RecordsOf(movements));
  return record;
}

}  // namespace aerodt::models
