#pragma once

// Where a flight leaves what happened in it: the log of its run, the list of a test.

#include <functional>
#include <optional>
#include <string>
#include <string_view>

#include "aerodt/foundation/records/record_writer.hpp"

namespace aerodt::engine::contracts {

class FlightLog {
 public:
  virtual ~FlightLog() = default;

  // One event. `fill` writes what belongs to it, at once.
  virtual void Event(std::string_view name, const std::function<void(foundation::records::RecordWriter&)>& fill) = 0;

  // The last word: "completed", "failed" or how else it ended, and the error if there was one.
  virtual void Finish(std::string_view status, const std::optional<std::string>& error) = 0;
};

}  // namespace aerodt::engine::contracts
