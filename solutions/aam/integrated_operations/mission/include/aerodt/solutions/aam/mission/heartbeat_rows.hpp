#pragma once

// Where the time of the heartbeats went, for AERODT_HEARTBEAT_TIMING=1: any thread adds, and whoever writes the log takes the
// rows away once a second. The day reads nothing of it, so it flies the same with it or without.

#include <cstdint>
#include <map>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/number.hpp"

namespace aerodt::solutions::aam::mission {

class HeartbeatRows {
 public:
  struct Row {
    std::int64_t count{0};
    double total_ms{0.0};
    double longest_ms{0.0};
  };

  void Add(const std::string& name, double seconds, std::int64_t count = 1);
  // A reading and not a sum: the last one counts, in the order of their first coming.
  void Note(const std::string& name, const foundation::records::Number& value);
  // The rows since the last time, by name.
  [[nodiscard]] std::map<std::string, Row> Take();
  [[nodiscard]] std::vector<std::pair<std::string, foundation::records::Number>> Notes() const;

 private:
  mutable std::mutex mutex_;  // for the two below
  std::map<std::string, Row> rows_;
  std::vector<std::pair<std::string, foundation::records::Number>> notes_;
};

}  // namespace aerodt::solutions::aam::mission
