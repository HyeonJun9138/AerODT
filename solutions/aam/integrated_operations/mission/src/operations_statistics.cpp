#include "aerodt/solutions/aam/mission/operations_statistics.hpp"

#include <algorithm>
#include <vector>

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::OrNull;

[[nodiscard]] std::vector<double> InOrder(std::span<const Number> values) {
  std::vector<double> sorted;
  sorted.reserve(values.size());
  for (const Number& value : values) sorted.push_back(value.Real());
  std::stable_sort(sorted.begin(), sorted.end());
  return sorted;
}

[[nodiscard]] std::optional<double> PercentileInOrder(const std::vector<double>& sorted, double share) {
  if (sorted.empty()) return std::nullopt;
  const double place = static_cast<double>(sorted.size() - 1) * share;
  const auto low = static_cast<std::size_t>(place);
  const double next = sorted[std::min(low + 1, sorted.size() - 1)];
  return RoundToDigits(sorted[low] + (next - sorted[low]) * (place - static_cast<double>(low)), 1);
}

}  // namespace

Number Rounded(const Number& value, int digits) {
  return value.IsWhole() ? value : Number(RoundToDigits(value.Real(), digits));
}

void NumberSum::Add(const Number& value) {
  if (value.IsWhole()) {
    total_.AddInteger(value.Whole());
  } else {
    total_.Add(value.Real());
    whole_ = false;
  }
}

Number NumberSum::Value() const {
  return whole_ ? Number(static_cast<std::int64_t>(total_.Value())) : Number(total_.Value());
}

std::optional<double> Percentage(double part, double whole) {
  if (whole == 0.0) return std::nullopt;
  return RoundToDigits(100.0 * part / whole, 1);
}

std::optional<double> Percentile(std::span<const Number> values, double share) {
  return PercentileInOrder(InOrder(values), share);
}

DurationStatistics StatisticsOf(std::span<const Number> values) {
  DurationStatistics statistics;
  statistics.count = values.size();
  if (values.empty()) return statistics;
  NumberSum total;
  Number longest = values.front();
  for (const Number& value : values) {
    total.Add(value);
    if (value.Real() > longest.Real()) longest = value;
  }
  const std::vector<double> sorted = InOrder(values);
  statistics.mean_s = RoundToDigits(total.Value().Real() / static_cast<double>(values.size()), 1);
  statistics.p50_s = PercentileInOrder(sorted, 0.5);
  statistics.p80_s = PercentileInOrder(sorted, 0.8);
  statistics.p95_s = PercentileInOrder(sorted, 0.95);
  statistics.max_s = Rounded(longest, 1);
  return statistics;
}

Json DurationStatistics::ToRecord(bool with_p80) const {
  Json record = Json::Object({{"count", count}, {"mean_s", OrNull(mean_s)}, {"p50_s", OrNull(p50_s)}});
  if (with_p80) record.Set("p80_s", OrNull(p80_s));
  record.Set("p95_s", OrNull(p95_s));
  record.Set("max_s", OrNull(max_s));
  return record;
}

}  // namespace aerodt::solutions::aam::mission
