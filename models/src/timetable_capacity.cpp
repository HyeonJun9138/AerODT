#include "aerodt/models/timetable_capacity.hpp"

#include <algorithm>
#include <numeric>
#include <set>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::FloorDivide;
using foundation::numeric::FloorModulo;
using foundation::numeric::RoundToDigits;

[[nodiscard]] std::int64_t Total(const HourlyPassengers& hours) {
  return std::accumulate(hours.begin(), hours.end(), std::int64_t{0},
                         [](std::int64_t sum, const auto& hour) { return sum + hour.second; });
}

[[nodiscard]] std::int64_t PercentOf(std::int64_t count, std::int64_t percent) {
  return FloorDivide(count * percent + 50, std::int64_t{100});
}

[[nodiscard]] std::int64_t At(const HourlyPassengers& hours, std::int64_t hour) {
  const auto found = hours.find(hour);
  return found == hours.end() ? 0 : found->second;
}

}  // namespace

void CheckCapacityPercent(std::int64_t percent) {
  if (percent < 1 || percent > 100) throw std::invalid_argument("수송력 비율은 1~100 사이의 정수로 입력하세요");
}

ProbeSizes ProbeSizesFor(std::span<const std::int64_t> cabin_seats, std::int64_t leg_count, std::int64_t start_minutes,
                         std::int64_t end_minutes) {
  static constexpr std::int64_t kDayMinutes = 1440;
  const std::int64_t minutes = FloorModulo(end_minutes - start_minutes, kDayMinutes);
  // Stretches of this length, the last one cut short.
  const auto begun = [minutes](std::int64_t length) { return (minutes + length - 1) / length; };
  const std::int64_t seats = std::accumulate(cabin_seats.begin(), cabin_seats.end(), std::int64_t{0});
  const std::int64_t largest = cabin_seats.empty() ? 1 : *std::max_element(cabin_seats.begin(), cabin_seats.end());
  const std::int64_t base = std::max({seats * begun(30), leg_count * begun(60) * largest, std::int64_t{1}});
  return {4 * base, 12 * base};
}

std::int64_t TargetCount(std::int64_t reference, std::int64_t percent) {
  CheckCapacityPercent(percent);
  return std::max<std::int64_t>(reference > 0 ? 1 : 0, PercentOf(reference, percent));
}

HourlyPassengers HourlyLimits(const HourlyPassengers& reference, std::int64_t percent) {
  const std::int64_t goal = TargetCount(Total(reference), percent);
  HourlyPassengers limits;
  std::int64_t total = 0;
  std::int64_t released = 0;
  for (const auto& [hour, passengers] : reference) {
    total += passengers;
    const std::int64_t count = PercentOf(total, percent);
    limits[hour] = count - released;
    released = count;
  }
  if (goal > released) {
    // A tiny experiment still needs one passenger in a non-empty hour: the first of the busiest.
    const auto busiest =
        std::max_element(reference.begin(), reference.end(), [](const auto& a, const auto& b) { return a.second < b.second; });
    limits[busiest->first] += goal - released;
  }
  return limits;
}

CapacityReport DescribeCapacity(const HourlyPassengers& reference, std::int64_t percent, std::span<const CapacityTrial> trials,
                                const HourlyPassengers* assigned) {
  const HourlyPassengers quotas = HourlyLimits(reference, percent);
  if (trials.empty()) throw std::invalid_argument("max() iterable argument is empty");
  CapacityReport report;
  report.reference_passengers = Total(reference);
  report.target_passengers = Total(quotas);
  report.percent = percent;
  const auto fewer = [](const CapacityTrial& a, const CapacityTrial& b) { return a.passengers < b.passengers; };
  report.reference_flights = std::max_element(trials.begin(), trials.end(), fewer)->flights;
  std::set<std::int64_t> hours;
  for (const auto& hour : reference) hours.insert(hour.first);
  if (assigned) {
    CapacityReport::Result& result = report.result.emplace();
    result.assigned_passengers = Total(*assigned);
    result.shortfall_passengers = report.target_passengers - result.assigned_passengers;
    if (report.target_passengers != 0) {
      result.achieved_pct = RoundToDigits(
          static_cast<double>(100 * result.assigned_passengers) / static_cast<double>(report.target_passengers), 2);
    }
    for (const auto& hour : *assigned) hours.insert(hour.first);
  }
  for (const std::int64_t hour : hours) {
    report.hours.push_back({.service_hour = hour,
                            .reference = At(reference, hour),
                            .target = At(quotas, hour),
                            .assigned = assigned ? std::optional(At(*assigned, hour)) : std::nullopt});
  }
  return report;
}

}  // namespace aerodt::models
