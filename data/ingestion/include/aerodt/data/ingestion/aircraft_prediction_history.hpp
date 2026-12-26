#pragma once

// Bounded past provider reports of each aircraft, never a copy of the current World state.
//
// The live tick writes it on its own thread while a page that asks for a predicted path reads it, so every call takes the lock
// of the history for itself.

#include <cstddef>
#include <functional>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"

namespace aerodt::data::ingestion {

struct AircraftReport {
  double time_s{};
  foundation::geodesy::Ecef position_m{};
  foundation::geodesy::Ecef velocity_mps{};
};

class AircraftPredictionHistory {
 public:
  static constexpr std::size_t kMostReports = 32;
  // After a longer silence the reports before it say nothing about the flight any more.
  static constexpr double kLongestGapS = 45.0;

  void Clear();
  // Forgets every aircraft that is not wanted any more.
  void Keep(const std::function<bool(const std::string&)>& wanted);
  // Adds a report. One that is not newer than the last is left out; `reset` forgets what was there before.
  void Observe(const std::string& identifier, const AircraftReport& report, bool reset = false);
  // Oldest first; empty for an aircraft nobody has reported.
  [[nodiscard]] std::vector<AircraftReport> Read(const std::string& identifier) const;
  [[nodiscard]] std::vector<std::string> Identifiers() const;

 private:
  mutable std::mutex lock_;
  std::unordered_map<std::string, std::vector<AircraftReport>> reports_;
};

}  // namespace aerodt::data::ingestion
