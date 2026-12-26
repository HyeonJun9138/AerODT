#pragma once

// One case of a flight test: a planned flight from its start to its end, kept in a record.
//
//   FlightRecord record(profile.mass_kg);
//   const CaseEnd end = FlyCase(flight, record, [](double time_s, std::string_view stage) { ... });

#include <functional>
#include <optional>
#include <span>
#include <string>
#include <string_view>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/flight_profile.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/flight_record.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

inline constexpr double kCaseStepS = 0.04;
inline constexpr double kProgressPeriodS = 0.5;  // on the clock of the wall

struct CaseEnd {
  std::string stage;  // "complete", "failed", or where the longest allowed flight stopped
  std::optional<std::string> failure;
  std::optional<std::string> failed_stage;
  foundation::records::Json metrics;    // what the flight measured (TestMetrics)
  std::optional<std::string> diverged;  // the dynamics left the finite range: what they said
};
using CaseProgress = std::function<void(double time_s, std::string_view stage)>;

[[nodiscard]] CaseEnd FlyCase(ProfileFlight& flight, FlightRecord& record, const CaseProgress& progress);

// Whether a flight that ended on the ground sank there with its drives at their limits: it ran out of power.
struct LimitSample {
  double time_s{};
  double drives_limited{};
};
[[nodiscard]] bool SankAtDriveLimits(std::span<const LimitSample> samples);
[[nodiscard]] bool SankAtDriveLimits(const FlightRecord& record);

}  // namespace aerodt::solutions::aam::aircraft_analysis
