#pragma once

// Sums, means and percentiles of the times of a day, as the analysis shows them.
//
// A time recorded as a whole number stays one (records/number.hpp). What the analysis answers is written as text, for a browser
// and for the identity of a day, and there 40 and 40.0 are two answers.

#include <cstddef>
#include <optional>
#include <span>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"

namespace aerodt::solutions::aam::mission {

using foundation::records::Number;

// A sum or a difference of two whole numbers is whole, any other is not.
[[nodiscard]] constexpr Number Added(const Number& a, const Number& b) {
  return a.IsWhole() && b.IsWhole() ? Number(a.Whole() + b.Whole()) : Number(a.Real() + b.Real());
}
[[nodiscard]] constexpr Number Subtracted(const Number& a, const Number& b) {
  return a.IsWhole() && b.IsWhole() ? Number(a.Whole() - b.Whole()) : Number(a.Real() - b.Real());
}
// The value, or a whole zero when it is not above zero.
[[nodiscard]] constexpr Number AtLeastZero(const Number& value) { return value.Real() > 0.0 ? value : Number(0); }
[[nodiscard]] Number Rounded(const Number& value, int digits);  // a whole number stays one

// `sum()` of Python: compensated, and whole as long as every number in it is.
class NumberSum {
 public:
  void Add(const Number& value);
  [[nodiscard]] Number Value() const;

 private:
  foundation::numeric::CompensatedSum total_;
  bool whole_{true};
};

// The share of the whole in per cent with one decimal; nothing when the whole is zero.
[[nodiscard]] std::optional<double> Percentage(double part, double whole);

// The value below which `share` of the values lie, between two neighbours in proportion, with one decimal.
[[nodiscard]] std::optional<double> Percentile(std::span<const Number> values, double share);

struct DurationStatistics {
  std::size_t count{};
  // Without a value when there was nothing to count: unknown, not zero.
  std::optional<double> mean_s;
  std::optional<double> p50_s;
  std::optional<double> p80_s;
  std::optional<double> p95_s;
  std::optional<Number> max_s;

  // The report shows them without the 80 % value, the diagnostics with it.
  [[nodiscard]] foundation::records::Json ToRecord(bool with_p80) const;
};
[[nodiscard]] DurationStatistics StatisticsOf(std::span<const Number> values);

}  // namespace aerodt::solutions::aam::mission
