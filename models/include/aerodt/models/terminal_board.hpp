#pragma once

// The departures and arrivals board for one deck.
//
// A pure reading of the day. It takes the flights as written, whatever the engine currently says each one is doing, and
// the clock, and answers the rows a board would show -- which is also what says how many people are waiting at which
// gate, because a row carries its own passenger count.
//
// Kept out of the engine and out of the observation on purpose. The board is the one part of the terminal a person reads
// for a fact, so the rule that turns a phase and a clock into a word on a screen has to be testable without standing up a
// scenario. Nothing here decides anything about the flight; a status is a reading of state that already exists.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/flight_mode.hpp"

namespace aerodt::models {

// How far either side of now a board is worth showing, and how many rows of it. A flight three hours out is not
// information, and one that left half an hour ago is not either -- but a departure stays up a while after it goes,
// because the first thing somebody does on reaching a board is look for the flight they think they missed.
struct BoardWindow {
  double ahead_s{3 * 3600};
  double behind_s{20 * 60};
  std::size_t rows{10};

  // Whether a flight due at that time is on the board now.
  [[nodiscard]] bool Shows(double due_s, double now_s) const;
};

// Boarding is called this far before off-block, and a flight is late this far after it. Both are display thresholds;
// neither moves an aircraft.
inline constexpr double kBoardBoardingOpensS = 12 * 60;
inline constexpr double kBoardLateS = 3 * 60;

// What a board reads of a flight. The text is borrowed: it belongs to whoever holds the day, and has to stay until the
// board is made. Empty text stands for something that is not known.

// One end of a flight: the deck, and where on it and when.
struct BoardFlightEnd {
  std::string_view vertiport_id;
  std::string_view name;  // of the deck
  std::string_view stand;
  std::string_view fato;
  std::optional<double> block_s;   // leaving the stand, or reaching it
  std::optional<double> runway_s;  // lifting off, or touching down

  // The first of these times the schedule actually carries.
  [[nodiscard]] std::optional<double> Due() const { return block_s ? block_s : runway_s; }
};

// What the engine says a flight is doing right now.
struct BoardFlightState {
  std::string_view aircraft_id;
  FlightStage stage{FlightStage::kOther};
  std::string_view carrier_phase;  // of the carrier that moves it on the deck: "secured"
  bool carrier_pending{};
  bool airborne{};
  bool holding{};
};

enum class BoardFlightOutcome { kUnknown, kInBlock, kCancelled };

// When it really left its stand, lifted off, touched down and reached its stand, as far as somebody saw it.
struct ObservedFlightTimes {
  std::optional<double> off_block_s;
  std::optional<double> takeoff_s;
  std::optional<double> touchdown_s;
  std::optional<double> in_block_s;
};

// A flight of the day with what is known about it. `live` is not there for a day that is loaded but not running;
// `outcome` and `observed` are read by the day's schedule only. Without a `flight_id` it is not shown.
struct BoardFlight {
  std::string_view flight_id;
  std::optional<std::string_view> aircraft_id;
  BoardFlightEnd departure;
  BoardFlightEnd arrival;
  std::int64_t passengers{};
  std::int64_t seats{};
  std::optional<BoardFlightState> live;
  BoardFlightOutcome outcome{BoardFlightOutcome::kUnknown};
  ObservedFlightTimes observed;
};

// Arrivals come first where everything else is equal.
enum class BoardDirection { kArrival, kDeparture };
enum class BoardStatus {
  kScheduled,
  kBoarding,
  kTaxi,
  kAirborne,
  kApproach,
  kHolding,
  kLanding,
  kArrived,
  kLate,
  kDeparted,
  kCancelled
};
[[nodiscard]] const char* NameOf(BoardDirection direction);  // "departure"
[[nodiscard]] const char* NameOf(BoardStatus status);        // "boarding"
[[nodiscard]] const char* WordOf(BoardStatus status);        // as the screen shows it: "탑승"

struct BoardRow {
  std::string flight_id;
  std::optional<std::string> aircraft_id;
  BoardDirection direction{BoardDirection::kDeparture};
  double time_s{};
  std::string time;         // "07:30:00"
  std::string counterpart;  // the deck at the other end
  std::string counterpart_name;
  // The stand is what a gate lounge is named for, so it is what the people waiting are counted against.
  std::string gate;
  std::string fato;
  std::int64_t passengers{};
  std::int64_t seats{};
  BoardStatus status{BoardStatus::kScheduled};
  double late_s{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

using PeopleByGate = foundation::records::OrderedMap<std::string, std::int64_t>;

struct TerminalBoard {
  std::string vertiport_id;
  double time_s{};
  std::string clock;
  std::vector<BoardRow> departures;
  std::vector<BoardRow> arrivals;
  // Who is standing at which gate, from the rows above. It travels with them so the room and the wall cannot disagree
  // about it, and so the browser does not need a second copy of this rule.
  PeopleByGate waiting;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct DeckMovement {
  BoardRow row;
  ObservedFlightTimes observed;  // what has been seen by now

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct DeckDaySchedule {
  std::string vertiport_id;
  double time_s{};
  std::string clock;
  std::vector<DeckMovement> movements;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The rows one deck's board shows now, soonest first. Flights of other decks may be in `day` and do not matter.
[[nodiscard]] TerminalBoard TerminalBoardOf(std::span<const BoardFlight> day, std::string_view vertiport_id, double now_s,
                                            const BoardWindow& window = {});

// All planned movements for a deck, including past and future flights.
//
// Unlike the passenger board this is an on-demand PSU view; it must not truncate to the next ten flights or turn
// completed flights into late ones.
[[nodiscard]] DeckDaySchedule DeckDayScheduleOf(std::span<const BoardFlight> day, std::string_view vertiport_id, double now_s);

// How many passengers are waiting at each gate, from the board's own rows.
//
// Only the flights that have actually been called: a gate whose flight is two hours out has nobody at it, and putting the
// whole day's passengers in the lounges at once would fill a terminal that is empty in real life.
[[nodiscard]] PeopleByGate WaitingByGate(std::span<const BoardRow> rows);

}  // namespace aerodt::models
