#pragma once

// Passenger targets from complete trial timetables. Never a certified throughput limit.

#include <cstdint>
#include <map>
#include <optional>
#include <span>
#include <vector>

namespace aerodt::models {

// Passengers by the hour of the day they travel in.
using HourlyPassengers = std::map<std::int64_t, std::int64_t>;

// The share of a day's capacity that a request may ask for is a whole percentage from 1 to 100. Throws std::invalid_argument,
// in the words the page shows, for any other.
void CheckCapacityPercent(std::int64_t percent);

// How many passengers the two trials of a timetable ask for: a small queue and a large one.
//
// They size test queues, not the capacity; the scheduler measures the latter. Cover sparse networks as well as a fleet with
// many short rotations. Two different loads matter because greedy dispatch is not monotone. `start_minutes` and `end_minutes`
// are minutes of a day, and an end before the start is on the next one.
struct ProbeSizes {
  std::int64_t small{};
  std::int64_t large{};
};
[[nodiscard]] ProbeSizes ProbeSizesFor(std::span<const std::int64_t> cabin_seats, std::int64_t leg_count,
                                       std::int64_t start_minutes, std::int64_t end_minutes);

// `percent` of `reference` rounded half up, and at least one passenger of a day that has any.
[[nodiscard]] std::int64_t TargetCount(std::int64_t reference, std::int64_t percent);

// The passengers each hour may carry for the day to reach `percent` of the reference. The totals up to an hour are rounded, not
// the hours themselves, with a one-person minimum for small experiments.
[[nodiscard]] HourlyPassengers HourlyLimits(const HourlyPassengers& reference, std::int64_t percent);

struct CapacityTrial {
  std::int64_t passengers{};
  std::int64_t flights{};
};

// What the page shows about a day flown at a share of its capacity.
struct CapacityReport {
  struct Hour {
    std::int64_t service_hour{};
    std::int64_t reference{};
    std::int64_t target{};
    std::optional<std::int64_t> assigned;  // passengers with a flight, once the day is built
  };
  std::int64_t reference_passengers{};
  std::int64_t target_passengers{};
  std::int64_t percent{};
  std::int64_t reference_flights{};  // of the trial that carried the most
  std::vector<Hour> hours;
  struct Result {
    std::int64_t assigned_passengers{};
    std::int64_t shortfall_passengers{};
    std::optional<double> achieved_pct;  // of the target; none without one
  };
  std::optional<Result> result;  // once the day is built
};
// Throws std::invalid_argument without trials.
[[nodiscard]] CapacityReport DescribeCapacity(const HourlyPassengers& reference, std::int64_t percent,
                                              std::span<const CapacityTrial> trials,
                                              const HourlyPassengers* assigned = nullptr);

}  // namespace aerodt::models
