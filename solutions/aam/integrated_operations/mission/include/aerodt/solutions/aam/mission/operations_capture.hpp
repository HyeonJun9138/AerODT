#pragma once

// A day that is still being flown, handed over for its analysis.
//
// RunningDay is what the engine and the schedule know at this moment. Whoever holds the day fills it while nothing moves: the
// pointers of the events and a few values of every aircraft and vertiport. The records are made of it while the day goes on:
//
//   RunningDay now = ...;                                                                // the day stands still
//   const auto day = std::make_shared<const OperationsDay>(RecordsOf(std::move(now)));   // the day goes on
//
// `capture` in operations_analysis.py is this for whoever has an engine and no session.

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/foundation/records/number.hpp"
#include "aerodt/models/flight_schedule.hpp"
#include "aerodt/solutions/aam/mission/operations_day.hpp"

namespace aerodt::solutions::aam::mission {

struct RunningDay {
  struct Battery {
    std::string flight_id;  // the flight it is counted for; empty for none
    SharedRecord state;     // what it says about this flight, needed only when there is one
    SharedRecord model;     // what it is calculated with
  };
  struct Aircraft {
    std::string seat_class;              // of its cabin: "4"
    std::string flight_id;               // the flight it has; empty for none
    foundation::records::Number hold_s;  // how long this flight has waited in the air so far
    std::string phase;                   // `cruise` ...
    bool failed{false};
    std::optional<Battery> battery;
  };
  struct Pad {
    std::string id;
    std::optional<std::string> role;
  };
  struct Vertiport {
    std::string id;
    std::string name;  // empty: shown with its id
    std::vector<Pad> pads;
  };

  std::string scenario_id;
  std::string name;  // empty: the schedule's
  std::string state{"finished"};
  foundation::records::Number time_s;  // the clock of the day, and when it opens and closes
  foundation::records::Number opens_s;
  foundation::records::Number closes_s;
  bool flight_models{false};  // the aircraft fly; otherwise they are moved along their routes, a rehearsal
  std::shared_ptr<const models::DaySchedule> schedule;
  // PlansOf(*schedule). The schedule does not change while the day runs, so whoever evaluates it again and again keeps them.
  std::vector<SharedRecord> plans;
  std::vector<SharedRecord> events;   // the whole day, from the first to the last
  std::vector<Aircraft> aircraft;     // in the order of the fleet
  std::vector<Vertiport> vertiports;  // in the order of the engine
};

// The flights of the plan with what an analysis reads of them.
[[nodiscard]] std::vector<SharedRecord> PlansOf(const models::DaySchedule& schedule);
[[nodiscard]] OperationsRecords RecordsOf(RunningDay now);

}  // namespace aerodt::solutions::aam::mission
