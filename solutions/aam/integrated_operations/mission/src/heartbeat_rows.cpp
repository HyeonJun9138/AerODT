#include "aerodt/solutions/aam/mission/heartbeat_rows.hpp"

#include <algorithm>

namespace aerodt::solutions::aam::mission {

void HeartbeatRows::Add(const std::string& name, double seconds, std::int64_t count) {
  const double ms = seconds * 1000.0;
  const std::lock_guard guard(mutex_);
  const auto [found, is_new] = rows_.try_emplace(name, Row{0, 0.0, ms});
  Row& row = found->second;
  row.count += count;
  row.total_ms = is_new ? ms : row.total_ms + ms;
  row.longest_ms = std::max(row.longest_ms, ms);
}

void HeartbeatRows::Note(const std::string& name, const foundation::records::Number& value) {
  const std::lock_guard guard(mutex_);
  const auto found = std::find_if(notes_.begin(), notes_.end(), [&](const auto& note) { return note.first == name; });
  if (found != notes_.end()) {
    found->second = value;
  } else {
    notes_.emplace_back(name, value);
  }
}

std::map<std::string, HeartbeatRows::Row> HeartbeatRows::Take() {
  const std::lock_guard guard(mutex_);
  return std::exchange(rows_, {});
}

std::vector<std::pair<std::string, foundation::records::Number>> HeartbeatRows::Notes() const {
  const std::lock_guard guard(mutex_);
  return notes_;
}

}  // namespace aerodt::solutions::aam::mission
