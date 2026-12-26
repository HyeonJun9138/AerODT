#include "aerodt/solutions/aam/aircraft_analysis/flight_worker.hpp"

#include <chrono>
#include <exception>
#include <vector>

#include "aerodt/foundation/records/problem.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using flight_simulation::NameOf;
using flight_simulation::TestStage;

namespace {

constexpr double kLastSinkS = 8.0;
constexpr double kLimitedDrives = 3.0;

void KeepVerdict(const ProfileFlight& flight, CaseEnd& end) {
  end.stage = NameOf(flight.Stage());
  end.metrics = flight.Metrics().ToRecord();
  if (const auto failure = flight.Failure()) end.failure = std::string(NameOf(*failure));
  if (const auto stage = flight.FailedStage()) end.failed_stage = std::string(NameOf(*stage));
}

}  // namespace

CaseEnd FlyCase(ProfileFlight& flight, FlightRecord& record, const CaseProgress& progress) {
  using Clock = std::chrono::steady_clock;
  flight.Step(kCaseStepS);
  flight.Action("takeoff", {});
  double time_s = flight.Observe().time_s;
  CaseEnd end;
  KeepVerdict(flight, end);
  std::optional<Clock::time_point> told;
  try {
    while (time_s < kMaxFlightS) {
      const ProfileFlight::State state = flight.Step(kCaseStepS);
      time_s = state.time_s;
      KeepVerdict(flight, end);
      record.Sample(end.stage, static_cast<const engine::runtime::Kp2Observation&>(*state.report), flight.HeightReferenceM());
      if (flight.Stage() == TestStage::kComplete || flight.Stage() == TestStage::kFailed) break;
      const Clock::time_point now = Clock::now();
      if (!told || std::chrono::duration<double>(now - *told).count() > kProgressPeriodS) {
        told = now;
        if (progress) progress(time_s, end.stage);
      }
    }
  } catch (const std::exception& error) {
    // The plant left the numbers: its own error, or that of a plant in Python.
    if (!foundation::records::IsOneOf(error, {foundation::records::ProblemKind::kRuntime})) throw;
    end.stage = NameOf(TestStage::kFailed);
    end.failure = "diverged";
    end.diverged = error.what();
  }
  return end;
}

bool SankAtDriveLimits(std::span<const LimitSample> samples) {
  if (samples.empty()) return false;
  std::size_t last = 0, at_limits = 0;
  for (const auto& [time_s, drives_limited] : samples) {
    if (time_s < samples.back().time_s - kLastSinkS) continue;
    ++last;
    if (drives_limited >= kLimitedDrives) ++at_limits;
  }
  return static_cast<double>(at_limits) >= 0.5 * static_cast<double>(last);
}

bool SankAtDriveLimits(const FlightRecord& record) {
  static const std::size_t kLimited = ColumnNamed("drives_limited");
  std::vector<LimitSample> samples;
  for (const FlightRecord::Row& row : record.Rows()) samples.push_back({row[0], row[kLimited]});
  return SankAtDriveLimits(samples);
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
