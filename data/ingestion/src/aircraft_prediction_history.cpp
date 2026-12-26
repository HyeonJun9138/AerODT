#include "aerodt/data/ingestion/aircraft_prediction_history.hpp"

namespace aerodt::data::ingestion {

void AircraftPredictionHistory::Clear() {
  const std::scoped_lock locked(lock_);
  reports_.clear();
}

void AircraftPredictionHistory::Keep(const std::function<bool(const std::string&)>& wanted) {
  const std::scoped_lock locked(lock_);
  std::erase_if(reports_, [&wanted](const auto& entry) { return !wanted(entry.first); });
}

void AircraftPredictionHistory::Observe(const std::string& identifier, const AircraftReport& report, bool reset) {
  const std::scoped_lock locked(lock_);
  std::vector<AircraftReport>& kept = reports_[identifier];
  if (reset) kept.clear();
  if (!kept.empty()) {
    if (report.time_s <= kept.back().time_s) return;
    if (report.time_s - kept.back().time_s > kLongestGapS) kept.clear();
  }
  if (kept.size() == kMostReports) kept.erase(kept.begin());
  kept.push_back(report);
}

std::vector<AircraftReport> AircraftPredictionHistory::Read(const std::string& identifier) const {
  const std::scoped_lock locked(lock_);
  const auto found = reports_.find(identifier);
  return found == reports_.end() ? std::vector<AircraftReport>{} : found->second;
}

std::vector<std::string> AircraftPredictionHistory::Identifiers() const {
  const std::scoped_lock locked(lock_);
  std::vector<std::string> identifiers;
  identifiers.reserve(reports_.size());
  for (const auto& [identifier, reports] : reports_) identifiers.push_back(identifier);
  return identifiers;
}

}  // namespace aerodt::data::ingestion
