#pragma once

// Every event of a day in the order it happened, from the first to the last.
//
// The engine keeps only its latest events: when 20,000 are there, the first 5,000 go at once. The history looks at that list
// after each step of the day and takes in what came after the last event it knows. It shares the records with the engine, so
// a whole day goes to the analysis or to a file by copying pointers.
//
// The number of an event is its place in the day, counted from 0. It stays when the engine lets go of its oldest.
//
// It has no lock of its own: it belongs to whoever holds the lock of the day. A record never changes, and the list only
// grows, so a reader who copied the pointers under that lock may go on without it.

#include <cstddef>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::data::simulation {

// A finished record that several keep.
using SharedRecord = std::shared_ptr<const foundation::records::Json>;

class OperationsHistory {
 public:
  using Number = foundation::records::Number;

  // How a flight ended.
  enum class Outcome { kInBlock, kCancelled };
  // When a flight was seen for the first time to do this, in seconds of the day.
  struct FlightTimes {
    std::optional<Number> off_block_s;
    std::optional<Number> takeoff_s;
    std::optional<Number> touchdown_s;
    std::optional<Number> in_block_s;
  };

  OperationsHistory() = default;
  virtual ~OperationsHistory() = default;  // Python has rows of its own beside it
  OperationsHistory(const OperationsHistory&) = default;
  OperationsHistory& operator=(const OperationsHistory&) = default;

  // `latest`: all that the engine still has. Another list, one without the last known event, is new from its beginning.
  void Observe(std::span<const SharedRecord> latest);
  // What happened next, for somebody who found it himself. `engine_has`: how many events the engine keeps now.
  void Append(std::span<const SharedRecord> events, std::size_t engine_has);

  [[nodiscard]] const std::vector<SharedRecord>& Events() const { return events_; }
  // By flight, in the order in which the flights ended or were first seen moving.
  [[nodiscard]] const foundation::records::OrderedMap<std::string, Outcome>& Outcomes() const { return outcomes_; }
  [[nodiscard]] const foundation::records::OrderedMap<std::string, FlightTimes>& Times() const { return times_; }

 private:
  void Note(const foundation::records::Json& event);

  std::vector<SharedRecord> events_;
  // The number of the first event that the engine still had at the last look.
  std::size_t first_of_latest_{0};
  foundation::records::OrderedMap<std::string, Outcome> outcomes_;
  foundation::records::OrderedMap<std::string, FlightTimes> times_;
};

}  // namespace aerodt::data::simulation
